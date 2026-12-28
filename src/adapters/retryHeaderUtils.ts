/**
 * Parses HTTP Retry-After / Groq x-ratelimit-reset-* headers into milliseconds.
 * Handles numeric seconds ("12", "1.5"), Go-style durations ("1m20s", "450ms"),
 * and HTTP-date timestamps.
 */
export function parseRetryAfterMs(rawHeader: string | null | undefined): number | undefined {
  if (!rawHeader) return undefined;
  const clean = rawHeader.trim().toLowerCase();
  if (!clean) return undefined;

  // Go-style duration: e.g. "2m30.5s", "450ms", "12s", "1h"
  if (/^(\d+(\.\d+)?(h|m|s|ms))+$/.test(clean)) {
    let totalMs = 0;
    const regex = /(\d+(?:\.\d+)?)(ms|h|m|s)/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(clean)) !== null) {
      const value = Number(match[1]);
      const unit = match[2];
      if (!Number.isFinite(value)) continue;
      if (unit === "h") totalMs += value * 3_600_000;
      else if (unit === "m") totalMs += value * 60_000;
      else if (unit === "s") totalMs += value * 1_000;
      else if (unit === "ms") totalMs += value;
    }
    return totalMs > 0 ? Math.max(1_000, Math.round(totalMs)) : undefined;
  }

  // Plain numeric seconds
  const asNum = Number(clean);
  if (Number.isFinite(asNum) && asNum > 0) {
    return Math.max(1_000, Math.round(asNum * 1_000));
  }

  // HTTP date
  const parsedDate = Date.parse(rawHeader);
  if (!Number.isNaN(parsedDate)) {
    const delta = parsedDate - Date.now();
    return delta > 0 ? Math.max(1_000, delta) : undefined;
  }

  return undefined;
}

export function isDailyQuotaErrorMessage(text: string): boolean {
  return /quota_exceeded|insufficient_quota|per day|per-day|free-models-per-day|daily|tokens per day|\btpd\b|\brpd\b|requests per day|neurons|free_tier_requests.*day/i.test(
    text
  );
}
