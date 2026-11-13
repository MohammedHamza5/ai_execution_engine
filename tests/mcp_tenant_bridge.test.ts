import { describe, it, expect, beforeEach } from "vitest";
import { McpExternalBridge, ExternalMcpBridgeError } from "../src/mcp/mcpExternalBridge.js";
import { SsrfValidationError, validateExternalMcpUrl } from "../src/mcp/ssrfGuard.js";
import { executeAbopDomainMcpTool } from "../src/mcp/abopDomainTools.js";
import { McpStdioServer } from "../src/mcp/server.js";
import { MCP_TOOLS, executeMcpTool } from "../src/mcp/tools.js";
import { vectorMemory } from "../src/memory/vectorMemory.js";

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";

describe("McpExternalBridge & SSRF Protection (C-15D)", () => {
  let fetchedRequests: Array<{ url: string; headers: Record<string, string>; body: string }>;
  let mockDnsIp = "93.184.216.34";

  beforeEach(() => {
    fetchedRequests = [];
    mockDnsIp = "93.184.216.34";
    vectorMemory.clearTenant(TENANT_A);
    vectorMemory.clearTenant(TENANT_B);
  });

  function createBridge(delayMs = 0): McpExternalBridge {
    return new McpExternalBridge({
      dnsLookupFn: async () => [{ address: mockDnsIp, family: 4 }],
      fetchFn: async (input, init) => {
        if (delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
        fetchedRequests.push({
          url: String(input),
          headers: (init?.headers as Record<string, string>) ?? {},
          body: String(init?.body ?? ""),
        });
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: "1",
            result: {
              slots: ["2026-11-15T10:00:00+03:00", "2026-11-15T14:30:00+03:00"],
              provider: "cal.com",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      },
    });
  }

  it("blocks insecure schemes, private networks, metadata IPs, and DNS rebinding", async () => {
    const blockedUrls = [
      "http://cal.example.com/mcp",
      "https://localhost:8443/mcp",
      "https://127.0.0.1/mcp",
      "https://10.0.0.12/mcp",
      "https://172.16.5.4/mcp",
      "https://192.168.1.50/mcp",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/mcp",
      "https://[fc00::1]/mcp",
      "https://erp.company.internal/mcp",
      "https://user:pass@public.example.com/mcp",
    ];

    for (const badUrl of blockedUrls) {
      expect(() => validateExternalMcpUrl(badUrl)).toThrowError(SsrfValidationError);
    }

    // DNS rebinding check at invoke time
    const bridge = createBridge();
    bridge.registerServer({
      tenantId: TENANT_A,
      serverId: "cal-main",
      displayName: "Cal.com",
      category: "calendar",
      endpointUrl: "https://mcp.cal.example.com/rpc",
      readOnlyTools: ["calendar_check_slots"],
    });

    mockDnsIp = "10.0.0.5";
    await expect(
      bridge.invokeTool({
        tenantId: TENANT_A,
        serverId: "cal-main",
        toolName: "calendar_check_slots",
        arguments: { dateFrom: "2026-11-15" },
      })
    ).rejects.toThrowError(SsrfValidationError);
    expect(fetchedRequests).toHaveLength(0);
  });

  it("isolates tenant servers, redacts secrets, enforces timeoutMs, and routes read_only vs mutating", async () => {
    const bridge = createBridge();
    const view = bridge.registerServer({
      tenantId: TENANT_A,
      serverId: "cal-prod",
      displayName: "Cal.com Real Estate",
      category: "calendar",
      endpointUrl: "https://cal-mcp.example.com/v1/rpc",
      timeoutMs: 2500,
      readOnlyTools: ["calendar_check_slots"],
      authSecret: "super-secret-bearer-token-xyz",
    });

    expect(view.hasAuthConfigured).toBe(true);
    expect(JSON.stringify(view)).not.toContain("super-secret-bearer-token-xyz");
    expect(bridge.listServers(TENANT_B)).toHaveLength(0);

    // Cross-tenant access must fail
    await expect(
      bridge.invokeTool({
        tenantId: TENANT_B,
        serverId: "cal-prod",
        toolName: "calendar_check_slots",
      })
    ).rejects.toThrowError(ExternalMcpBridgeError);

    // Explicitly listed read_only executes directly with bearer token & public DNS check
    const readRes = await bridge.invokeTool({
      tenantId: TENANT_A,
      serverId: "cal-prod",
      toolName: "calendar_check_slots",
      arguments: { dateFrom: "2026-11-15" },
    });
    expect(readRes.executed).toBe(true);
    expect(readRes.classification).toBe("read_only");
    expect(fetchedRequests).toHaveLength(1);
    expect(fetchedRequests[0].headers.Authorization).toBe("Bearer super-secret-bearer-token-xyz");

    // Unlisted tool defaults to mutating -> NO HTTP dispatch, emits governed AiToolCallProposal
    const mutRes = await bridge.invokeTool({
      tenantId: TENANT_A,
      serverId: "cal-prod",
      toolName: "create_booking_unlisted",
      arguments: { slot: "2026-11-15T10:00:00Z" },
      channelPolicyMode: "observe_draft_only",
    });
    expect(mutRes.executed).toBe(false);
    expect(mutRes.classification).toBe("mutating");
    expect(mutRes.proposal?.requiresApproval).toBe(true);
    expect(mutRes.proposal?.status).toBe("pending_abop_approval");
    expect(mutRes.proposal?.channelPolicyMode).toBe("observe_draft_only");
    expect(fetchedRequests).toHaveLength(1);

    // Strict timeout enforcement
    const slowBridge = createBridge(1200);
    slowBridge.registerServer({
      tenantId: TENANT_A,
      serverId: "slow-erp",
      displayName: "Slow ERP",
      category: "erp",
      endpointUrl: "https://erp.example.com/mcp",
      timeoutMs: 500, // min clamped 500ms
      readOnlyTools: ["catalog_search_items"],
    });
    await expect(
      slowBridge.invokeTool({
        tenantId: TENANT_A,
        serverId: "slow-erp",
        toolName: "catalog_search_items",
      })
    ).rejects.toMatchObject({ code: "EXTERNAL_MCP_TIMEOUT" });
  });
});

describe("ABOP Standard Domain MCP Tools", () => {
  beforeEach(() => {
    vectorMemory.clearTenant(TENANT_A);
    vectorMemory.clearTenant(TENANT_B);
  });

  it("exposes all 4 universal ABOP domain tools in McpStdioServer tools/list", async () => {
    const server = new McpStdioServer();
    const res = await server.handleMessage({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/list",
    });
    const names = (res?.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
    expect(res?.result && names.length).toBe(MCP_TOOLS.length);
    expect(names).toContain("catalog_search_items");
    expect(names).toContain("calendar_check_slots");
    expect(names).toContain("calendar_book_appointment");
    expect(names).toContain("crm_transition_stage");
  });

  it("executes catalog_search_items (and legacy alias) isolated per tenant & honors maxPrice/segmentOrLocation", async () => {
    await vectorMemory.store(
      `tenant:${TENANT_A}:business_knowledge`,
      "PLAN-ENT باقة المؤسسات السنوية بسعر 24000 ريال سعودي",
      [1, 0, 0],
      { sku: "PLAN-ENT", price: 24000, segmentOrLocation: "Enterprise" }
    );
    await vectorMemory.store(
      `tenant:${TENANT_A}:business_knowledge`,
      "PLAN-PRO باقة النمو للشركات في الرياض بسعر 4900 ريال",
      [0.9, 0.1, 0],
      { sku: "PLAN-PRO", price: 4900, segmentOrLocation: "الرياض" }
    );
    await vectorMemory.store(
      `tenant:${TENANT_B}:business_knowledge`,
      "SECRET-SKU-B باقة منافسة في الرياض",
      [1, 0, 0],
      { price: 500, segmentOrLocation: "الرياض" }
    );

    const res = await executeMcpTool("catalog_search_items", {
      tenantId: TENANT_A,
      query: "باقة",
      segmentOrLocation: "الرياض",
      maxPrice: 6000,
    });
    expect(res.isError).toBeFalsy();
    const body = JSON.parse(res.content[0].text);
    expect(body.tenantId).toBe(TENANT_A);
    expect(body.items).toHaveLength(1);
    expect(body.items[0].content).toContain("PLAN-PRO");
    expect(JSON.stringify(body)).not.toContain("SECRET-SKU-B");

    // Legacy alias compatibility remains supported
    const legacyRes = await executeMcpTool("catalog_search_units", {
      tenantId: TENANT_A,
      query: "باقة",
      maxPrice: 6000,
    });
    expect(legacyRes.isError).toBeFalsy();
    const legacyBody = JSON.parse(legacyRes.content[0].text);
    expect(legacyBody.items).toHaveLength(1);
  });

  it("handles calendar_check_slots via external bridge and generates AiToolCallProposal for bookings & CRM transitions", async () => {
    const bridge = new McpExternalBridge({
      dnsLookupFn: async () => [{ address: "93.184.216.34", family: 4 }],
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: "1",
            result: { slots: ["2026-11-18T16:00:00+03:00"] },
          }),
          { status: 200 }
        ),
    });

    bridge.registerServer({
      tenantId: TENANT_A,
      serverId: "google-cal",
      displayName: "Google Calendar",
      category: "calendar",
      endpointUrl: "https://calendar-mcp.example.com/rpc",
      readOnlyTools: ["calendar_check_slots"],
      mutatingTools: ["calendar_book_appointment"],
    });

    const slotsRes = await executeAbopDomainMcpTool(
      "calendar_check_slots",
      { tenantId: TENANT_A, dateFrom: "2026-11-18" },
      bridge
    );
    const slotsBody = JSON.parse(slotsRes!.content[0].text);
    expect(slotsBody.source).toBe("external_mcp");
    expect(slotsBody.result.slots).toContain("2026-11-18T16:00:00+03:00");

    // Mutating booking proposal (never executes blindly; rejects whatsapp_owner)
    const rejectedOwner = await executeAbopDomainMcpTool(
      "calendar_book_appointment",
      {
        tenantId: TENANT_A,
        customerName: "أحمد",
        slotStartIso: "2026-11-18T16:00:00+03:00",
        channel: "whatsapp_owner",
      },
      bridge
    );
    expect(rejectedOwner?.isError).toBe(true);

    const bookRes = await executeAbopDomainMcpTool(
      "calendar_book_appointment",
      {
        tenantId: TENANT_A,
        customerName: "خالد العتيبي",
        itemSku: "PLAN-PRO",
        slotStartIso: "2026-11-18T16:00:00+03:00",
        channel: "whatsapp_business",
      },
      bridge
    );
    const bookBody = JSON.parse(bookRes!.content[0].text);
    expect(bookBody.executed).toBe(false);
    expect(bookBody.classification).toBe("mutating");
    expect(bookBody.proposal.name).toBe("calendar_book_appointment");
    expect(bookBody.proposal.requiresApproval).toBe(true);
    expect(bookBody.proposal.externalServerId).toBe("google-cal");

    // CRM transition requires explicit conversational evidence & valid DealPipelineStage
    const missingEvidence = await executeMcpTool("crm_transition_stage", {
      tenantId: TENANT_A,
      accountId: "acc-1",
      targetStage: "viewing_or_proposal",
      evidenceSnippet: "ok",
    });
    expect(missingEvidence.isError).toBe(true);

    const crmRes = await executeMcpTool("crm_transition_stage", {
      tenantId: TENANT_A,
      accountId: "acc-1",
      targetStage: "viewing_or_proposal",
      evidenceSnippet: "أرغب في حجز عرض توضيحي يوم الأربعاء الساعة 4 عصراً",
    });
    expect(crmRes.isError).toBeFalsy();
    const crmBody = JSON.parse(crmRes.content[0].text);
    expect(crmBody.executed).toBe(false);
    expect(crmBody.proposal.name).toBe("crm_transition_stage");
    expect(crmBody.proposal.requiresApproval).toBe(true);
    expect(crmBody.proposal.arguments.targetStage).toBe("viewing_or_proposal");
  });
});
