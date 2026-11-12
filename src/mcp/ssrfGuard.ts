import dns from "node:dns/promises";
import net from "node:net";

export class SsrfValidationError extends Error {
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "SsrfValidationError";
    this.code = code;
  }
}

export type DnsLookupFn = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
  "metadata",
  "169.254.169.254",
]);

const BLOCKED_HOSTNAME_SUFFIXES = [".local", ".internal", ".localhost", ".arpa", ".lan", ".home"];

function ipv4ToInt(ip: string): number {
  const parts = ip.split(".").map((p) => Number.parseInt(p, 10));
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function inCidr4(ipInt: number, base: string, prefixLen: number): boolean {
  const mask = prefixLen === 0 ? 0 : (0xffffffff << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (ipv4ToInt(base) & mask);
}

/**
 * Returns true if the given IPv4 or IPv6 literal falls in loopback, private, link-local,
 * CGNAT, documentation, multicast, or unspecified address ranges.
 */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  const version = net.isIP(ip);
  if (version === 0) return false;

  if (version === 4) {
    const n = ipv4ToInt(ip);
    return (
      inCidr4(n, "0.0.0.0", 8) || // "this" network
      inCidr4(n, "10.0.0.0", 8) || // RFC 1918
      inCidr4(n, "100.64.0.0", 10) || // CGNAT RFC 6598
      inCidr4(n, "127.0.0.0", 8) || // Loopback
      inCidr4(n, "169.254.0.0", 16) || // Link-local & AWS/GCP metadata
      inCidr4(n, "172.16.0.0", 12) || // RFC 1918
      inCidr4(n, "192.0.0.0", 24) || // IETF protocol assignments
      inCidr4(n, "192.0.2.0", 24) || // TEST-NET-1
      inCidr4(n, "192.168.0.0", 16) || // RFC 1918
      inCidr4(n, "198.18.0.0", 15) || // Benchmarking
      inCidr4(n, "224.0.0.0", 4) || // Multicast
      inCidr4(n, "240.0.0.0", 4) // Reserved / broadcast
    );
  }

  // IPv6 checks (loopback ::1, unspecified ::, IPv4-mapped ::ffff:x.x.x.x, ULA fc00::/7, link-local fe80::/10, multicast ff00::/8)
  if (ip === "::" || ip === "::1") return true;
  if (ip.startsWith("::ffff:")) {
    const v4 = ip.slice("::ffff:".length);
    if (net.isIPv4(v4)) return isPrivateOrReservedIp(v4);
  }
  if (ip.startsWith("fc") || ip.startsWith("fd")) return true;
  if (ip.startsWith("fe8") || ip.startsWith("fe9") || ip.startsWith("fea") || ip.startsWith("feb")) {
    return true;
  }
  if (ip.startsWith("ff")) return true;
  return false;
}

/**
 * Validates external MCP server URL strictly against SSRF and insecure schemes.
 * Allows public `https://` endpoints only (no credentials, no loopback/private IPs/internal suffixes).
 */
export function validateExternalMcpUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new SsrfValidationError("INVALID_URL", "External MCP endpointUrl cannot be empty.");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new SsrfValidationError("INVALID_URL", `Malformed external MCP URL: '${rawUrl}'.`);
  }

  if (parsed.protocol !== "https:") {
    throw new SsrfValidationError(
      "INSECURE_SCHEME_FORBIDDEN",
      `External MCP endpoints must use https:// (received '${parsed.protocol}').`
    );
  }

  if (parsed.username || parsed.password) {
    throw new SsrfValidationError(
      "URL_CREDENTIALS_FORBIDDEN",
      "Embedded credentials in external MCP URLs are strictly forbidden."
    );
  }

  const hostname = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!hostname) {
    throw new SsrfValidationError("INVALID_HOST", "External MCP URL is missing a valid hostname.");
  }

  if (BLOCKED_HOSTNAMES.has(hostname)) {
    throw new SsrfValidationError("SSRF_BLOCKED_HOST", `Blocked internal hostname '${hostname}'.`);
  }

  for (const suffix of BLOCKED_HOSTNAME_SUFFIXES) {
    if (hostname.endsWith(suffix)) {
      throw new SsrfValidationError(
        "SSRF_BLOCKED_INTERNAL_SUFFIX",
        `Blocked private DNS suffix in hostname '${hostname}'.`
      );
    }
  }

  if (net.isIP(hostname) !== 0 && isPrivateOrReservedIp(hostname)) {
    throw new SsrfValidationError(
      "SSRF_PRIVATE_IP_FORBIDDEN",
      `Target IP '${hostname}' is in a private, loopback, or link-local range.`
    );
  }

  return parsed;
}

const defaultDnsLookup: DnsLookupFn = async (hostname) => {
  const records = await dns.lookup(hostname, { all: true });
  return records.map((r) => ({ address: r.address, family: r.family }));
};

/**
 * Resolves the hostname immediately prior to outbound network I/O to mitigate DNS rebinding attacks.
 */
export async function assertPublicDnsResolution(
  url: URL,
  lookupFn: DnsLookupFn = defaultDnsLookup
): Promise<void> {
  const hostname = url.hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (net.isIP(hostname) !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new SsrfValidationError("SSRF_PRIVATE_IP_FORBIDDEN", `Blocked IP literal '${hostname}'.`);
    }
    return;
  }

  let resolved: Array<{ address: string; family: number }>;
  try {
    resolved = await lookupFn(hostname);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw new SsrfValidationError(
      "DNS_RESOLUTION_FAILED",
      `Failed to resolve external MCP host '${hostname}': ${message}`
    );
  }

  if (resolved.length === 0) {
    throw new SsrfValidationError("DNS_RESOLUTION_EMPTY", `No DNS records returned for '${hostname}'.`);
  }

  for (const rec of resolved) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new SsrfValidationError(
        "SSRF_DNS_REBINDING_BLOCKED",
        `Host '${hostname}' resolved to private/reserved IP '${rec.address}'.`
      );
    }
  }
}
