import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createCompound1031HttpServer } from "../src/http.js";
import { STATE_1031_RULES } from "../src/data/states.js";
import { runScreenExchange } from "../src/tools/screenExchange.js";
import { runCalculateScenario } from "../src/tools/calculateScenario.js";
import { runValidateIdentification } from "../src/tools/validateIdentification.js";
import { runCheckStateRules } from "../src/tools/checkStateRules.js";
import { runBuildClosingPacket } from "../src/tools/buildClosingPacket.js";
import { runStartExchange } from "../src/tools/startExchange.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STDIO_BIN = path.resolve(__dirname, "../src/stdio.js");

const FORBIDDEN_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  { name: "tax-free phrase", regex: /tax[\s-]?free/i },
  { name: "DST mention", regex: /\bDSTs?\b|Delaware Statutory Trust/i },
  { name: "RIA or referral kickback", regex: /\bRIAs?\b|referral fee|kickback/i },
  { name: "phone number", regex: /\b(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/ },
];

function assertCompliantText(label: string, payload: unknown): void {
  const serialized = typeof payload === "string" ? payload : JSON.stringify(payload);
  for (const { name, regex } of FORBIDDEN_PATTERNS) {
    assert.equal(
      regex.test(serialized),
      false,
      `Compliance violation (${name}) found in ${label}: ${serialized.match(regex)?.[0]}`
    );
  }
}

test("Dataset covers all 51 US jurisdictions (50 states + DC)", () => {
  assert.equal(STATE_1031_RULES.length, 51);
  const codes = new Set(STATE_1031_RULES.map((s) => s.code));
  assert.equal(codes.size, 51);
  assert.ok(codes.has("CA"));
  assert.ok(codes.has("DC"));
  assert.ok(codes.has("PA"));
  assert.ok(codes.has("TX"));
});

test("screen_1031_exchange catches constructive receipt, drop-and-swap, related party, FIRPTA, and reverse", () => {
  const clean = runScreenExchange({
    holding_purpose: "investment_or_business",
    already_closed: false,
    relinquished_owner_entity: "individual",
    replacement_owner_entity: "same_as_relinquished",
    partnership_drop_and_swap_planned: false,
    involves_related_party: false,
    is_foreign_seller_firpta: false,
    exchange_structure: "forward",
    months_held: 36,
    property_location_us: true,
  });
  assert.equal(clean.overall_status, "clear_to_proceed");
  assert.equal(clean.eligible_for_compound1031_forward_exchange, true);
  assertCompliantText("screen clean", clean);

  const closed = runScreenExchange({
    holding_purpose: "investment_or_business",
    already_closed: true,
    relinquished_owner_entity: "individual",
    replacement_owner_entity: "same_as_relinquished",
    partnership_drop_and_swap_planned: false,
    involves_related_party: false,
    is_foreign_seller_firpta: false,
    exchange_structure: "forward",
    property_location_us: true,
  });
  assert.equal(closed.overall_status, "fatal_blocker");
  assert.equal(closed.eligible_for_compound1031_forward_exchange, false);
  assert.ok(closed.findings.some((f) => f.code === "CONSTRUCTIVE_RECEIPT_ALREADY_CLOSED"));
  assertCompliantText("screen already_closed", closed);

  const complex = runScreenExchange({
    holding_purpose: "investment_or_business",
    already_closed: false,
    relinquished_owner_entity: "multi_member_llc_partnership",
    replacement_owner_entity: "individual",
    partnership_drop_and_swap_planned: true,
    involves_related_party: true,
    is_foreign_seller_firpta: true,
    exchange_structure: "reverse",
    property_location_us: true,
  });
  assert.equal(complex.overall_status, "high_risk_needs_structuring");
  assert.equal(complex.eligible_for_compound1031_forward_exchange, false);
  const codes = new Set(complex.findings.map((f) => f.code));
  assert.ok(codes.has("SAME_TAXPAYER_ENTITY_MISMATCH"));
  assert.ok(codes.has("PARTNERSHIP_DROP_AND_SWAP_HIGH_RISK"));
  assert.ok(codes.has("RELATED_PARTY_IRC_1031F"));
  assert.ok(codes.has("FIRPTA_WITHHOLDING_COORDINATION"));
  assert.ok(codes.has("COMPLEX_EXCHANGE_STRUCTURE_SCOPE"));
  assertCompliantText("screen complex", complex);
});

test("calculate_1031_scenario catches Q4 tax-return due-date trap and computes boot accurately", async () => {
  const q4Trap = await runCalculateScenario({
    sale_price: 2_000_000,
    selling_expenses: 100_000,
    mortgage_payoff: 800_000,
    original_purchase_price: 1_000_000,
    capital_improvements: 100_000,
    accumulated_depreciation: 300_000,
    closing_date: "2026-11-15",
    will_file_tax_extension: false,
    federal_ltcg_rate: 0.2,
    include_niit: true,
    state_tax_rate: 0.133,
    replacement_purchase_price: 1_750_000,
    replacement_debt: 700_000,
    replacement_cash_equity: 1_050_000,
    cross_check_live_api: false,
  });
  assert.equal(q4Trap.financials.adjusted_basis, 800_000);
  assert.equal(q4Trap.financials.net_sale_price, 1_900_000);
  assert.equal(q4Trap.financials.net_equity_to_qi, 1_100_000);
  assert.equal(q4Trap.financials.realized_gain, 1_100_000);
  assert.equal(q4Trap.deadlines!.day_45_identification_deadline, "2026-12-30");
  assert.equal(q4Trap.deadlines!.day_180_raw_deadline, "2027-05-14");
  assert.equal(q4Trap.deadlines!.tax_return_due_date_trap_triggered, true);
  assert.equal(q4Trap.deadlines!.effective_completion_deadline, "2027-04-15");
  assert.ok(q4Trap.deadlines!.extension_action_required?.includes("Form 4868"));
  assert.equal(q4Trap.replacement_analysis?.cash_boot, 50_000);
  assert.equal(q4Trap.replacement_analysis?.net_mortgage_boot, 100_000);
  assert.equal(q4Trap.replacement_analysis?.total_taxable_boot, 150_000);
  assertCompliantText("calculate q4Trap", q4Trap);

  const q4Extended = await runCalculateScenario({
    sale_price: 2_000_000,
    selling_expenses: 100_000,
    mortgage_payoff: 800_000,
    original_purchase_price: 1_000_000,
    capital_improvements: 100_000,
    accumulated_depreciation: 300_000,
    closing_date: "2026-11-15",
    will_file_tax_extension: true,
    federal_ltcg_rate: 0.2,
    include_niit: true,
    state_tax_rate: 0,
    cross_check_live_api: false,
  });
  assert.equal(q4Extended.deadlines!.tax_return_due_date_trap_triggered, false);
  assert.equal(q4Extended.deadlines!.effective_completion_deadline, "2027-05-14");
  assertCompliantText("calculate q4Extended", q4Extended);
});

test("validate_1031_identification enforces 3-Property, 200%, 95%, and Day-45 timeliness", () => {
  const failBoth = runValidateIdentification({
    relinquished_sale_price: 1_000_000,
    closing_date: "2026-06-01",
    identification_submission_date: "2026-07-10",
    identified_properties: [
      { label: "100 Main St", fair_market_value: 700_000, planned_to_acquire: true },
      { label: "200 Oak Ave", fair_market_value: 700_000, planned_to_acquire: true },
      { label: "300 Pine Rd", fair_market_value: 700_000, planned_to_acquire: false },
      { label: "400 Elm Blvd", fair_market_value: 500_000, planned_to_acquire: false },
    ],
  });
  assert.equal(failBoth.overall_valid, false);
  assert.equal(failBoth.rule_results.three_property_rule.passed, false);
  assert.equal(failBoth.rule_results.two_hundred_percent_rule.passed, false);
  assert.equal(failBoth.rule_results.two_hundred_percent_rule.headroom_or_overage_usd, -600_000);
  assertCompliantText("validate failBoth", failBoth);

  const lateSub = runValidateIdentification({
    relinquished_sale_price: 1_000_000,
    closing_date: "2026-06-01",
    identification_submission_date: "2026-07-17", // Day 46
    identified_properties: [{ label: "100 Main St", fair_market_value: 1_200_000, planned_to_acquire: true }],
  });
  assert.equal(lateSub.timeliness.is_timely, false);
  assert.equal(lateSub.overall_valid, false);
  assertCompliantText("validate lateSub", lateSub);
});

test("check_state_1031_rules covers CA FTB 3840 clawback, PA conformity, and actionable invalid state error", () => {
  const caToTx = runCheckStateRules({ relinquished_state: "CA", replacement_state: "TX" });
  assert.equal(caToTx.relinquished_state.withholding_at_closing, "yes");
  assert.equal(caToTx.relinquished_state.deferred_gain_tracking, "yes_clawback");
  assert.ok(caToTx.interstate_clawback_alert?.includes("FTB 3840"));
  assertCompliantText("state caToTx", caToTx);

  const pa = runCheckStateRules({ relinquished_state: "Pennsylvania" });
  assert.equal(pa.relinquished_state.code, "PA");
  assert.ok(pa.relinquished_state.conformity_summary.includes("2023"));
  assertCompliantText("state pa", pa);

  assert.throws(() => runCheckStateRules({ relinquished_state: "Narnia" }), /Unrecognized relinquished_state/);
});

test("build_closing_readiness_packet & start_compound1031_exchange work across roles and stay compliant", () => {
  for (const role of ["seller", "broker", "title_escrow", "cpa"] as const) {
    const pkt = runBuildClosingPacket({
      role,
      relinquished_state: "MD",
      closing_date: "2026-10-15",
      has_existing_mortgage: true,
    });
    assert.equal(pkt.role, role);
    assert.ok(pkt.state_withholding_alert?.includes("21 days"));
    assert.ok(pkt.schedule_url.startsWith("https://compound1031.com/schedule"));
    assertCompliantText(`packet ${role}`, pkt);
  }

  const start = runStartExchange({ role: "broker", relinquished_state: "CO", agent_name: "claude" });
  assert.equal(start.flat_fee_usd, 1195);
  assert.equal(start.guarantee, "No Completed Exchange, No Fee.");
  assert.ok(start.schedule_url.startsWith("https://compound1031.com/schedule"));
  assertCompliantText("start_compound1031_exchange", start);
});

test("End-to-end live MCP protocol test over stdio transport", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [STDIO_BIN],
  });
  const client = new Client({ name: "test-stdio-client", version: "1.0.0" });
  await client.connect(transport);

  try {
    const tools = await client.listTools();
    assert.equal(tools.tools.length, 7);

    const resources = await client.listResources();
    assert.equal(resources.resources.length, 4);
    for (const r of resources.resources) {
      const readRes = await client.readResource({ uri: r.uri });
      assert.ok(readRes.contents.length > 0);
      assertCompliantText(`stdio resource ${r.uri}`, readRes);
    }

    const prompts = await client.listPrompts();
    assert.equal(prompts.prompts.length, 4);
    const promptRes = await client.getPrompt({
      name: "review-1031-deal",
      arguments: { relinquished_state: "CA", sale_price: "2000000", closing_date: "2026-11-15" },
    });
    assert.ok(promptRes.messages.length > 0);
    assertCompliantText("stdio prompt review-1031-deal", promptRes);

    // Invoke all 6 tools over live stdio
    const calls: Array<[string, Record<string, unknown>]> = [
      ["screen_1031_exchange", { holding_purpose: "investment_or_business", relinquished_owner_entity: "individual" }],
      ["calculate_1031_scenario", { sale_price: 1500000, original_purchase_price: 900000, accumulated_depreciation: 200000, closing_date: "2026-11-01" }],
      ["validate_1031_identification", { relinquished_sale_price: 1500000, closing_date: "2026-11-01", identified_properties: [{ label: "500 Market St", fair_market_value: 1600000 }] }],
      ["check_state_1031_rules", { relinquished_state: "OR", replacement_state: "FL" }],
      ["build_closing_readiness_packet", { role: "title_escrow", relinquished_state: "CA", closing_date: "2026-11-01" }],
      ["start_compound1031_exchange", { role: "seller", relinquished_state: "CA", agent_name: "cursor" }],
    ];

    for (const [name, args] of calls) {
      const res = await client.callTool({ name, arguments: args });
      assert.ok(!res.isError, `Tool ${name} returned error over stdio`);
      assert.ok(res.structuredContent, `Tool ${name} missing structuredContent`);
      assertCompliantText(`stdio tool ${name}`, res);
    }
  } finally {
    await client.close();
  }
});

test("End-to-end live MCP protocol test over Streamable HTTP transport", async () => {
  const httpServer = createCompound1031HttpServer();
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", () => resolve()));
  const address = httpServer.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    // Health, discovery, CORS
    const healthResp = await fetch(`${baseUrl}/health`);
    assert.equal(healthResp.status, 200);
    const health = (await healthResp.json()) as { ok: boolean; mode: string };
    assert.equal(health.ok, true);
    assert.equal(health.mode, "stateless");

    const discoveryResp = await fetch(`${baseUrl}/.well-known/mcp.json`);
    assert.equal(discoveryResp.status, 200);
    const discovery = (await discoveryResp.json()) as { tools: string[]; transport: string };
    assert.equal(discovery.tools.length, 7);
    assert.equal(discovery.transport, "streamable-http");

    const corsResp = await fetch(`${baseUrl}/mcp`, { method: "OPTIONS" });
    assert.equal(corsResp.status, 204);
    assert.equal(corsResp.headers.get("access-control-allow-origin"), "*");

    // Live Streamable HTTP MCP client
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`));
    const client = new Client({ name: "test-http-client", version: "1.0.0" });
    await client.connect(transport);

    try {
      const tools = await client.listTools();
      assert.equal(tools.tools.length, 7);

      const calcRes = await client.callTool({
        name: "calculate_1031_scenario",
        arguments: {
          sale_price: 2500000,
          selling_expenses: 125000,
          mortgage_payoff: 1000000,
          original_purchase_price: 1400000,
          accumulated_depreciation: 350000,
          closing_date: "2026-12-01",
        },
      });
      assert.ok(!calcRes.isError);
      assert.ok(calcRes.structuredContent);
      assertCompliantText("http calculate_1031_scenario", calcRes);

      const stateRes = await client.callTool({
        name: "check_state_1031_rules",
        arguments: { relinquished_state: "CA", replacement_state: "CO" },
      });
      assert.ok(!stateRes.isError);
      assertCompliantText("http check_state_1031_rules", stateRes);
    } finally {
      await client.close();
    }
  } finally {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  }
});

test("Demand prompt: pure straight-sale question (no replacement inputs, no closing date) returns tax owed + 1031 advantage", async () => {
  // "I bought a duplex for $800K, depreciated $200K, selling for $1.8M in CA — how much tax do I owe?"
  const res = await runCalculateScenario({
    sale_price: 1_800_000,
    original_purchase_price: 800_000,
    accumulated_depreciation: 200_000,
    selling_expenses: 0,
    mortgage_payoff: 0,
    capital_improvements: 0,
    property_state: "CA",
    will_file_tax_extension: false,
    federal_ltcg_rate: 0.2,
    include_niit: true,
    cross_check_live_api: false,
  });
  const c = res.straight_sale_vs_1031;
  assert.equal(res.financials.adjusted_basis, 600_000);
  assert.equal(c.straight_sale.realized_gain, 1_200_000);
  assert.equal(c.straight_sale.depreciation_recapture_portion, 200_000);
  assert.equal(c.straight_sale.federal_depreciation_recapture_tax_25pct, 50_000);
  assert.equal(c.straight_sale.federal_ltcg_tax, 200_000);
  assert.equal(c.straight_sale.niit_3_8pct, 45_600);
  assert.equal(c.straight_sale.state_tax, 159_600);
  assert.equal(c.straight_sale.total_estimated_tax, 455_200);
  assert.equal(c.straight_sale.net_after_tax_cash_left_to_reinvest, 1_344_800);
  assert.equal(c.tax_deferred_1031_exchange.estimated_taxes_deferred, 455_200);
  assert.equal(c.tax_deferred_1031_exchange.extra_equity_preserved_to_reinvest, 455_200);
  assert.equal(c.tax_deferred_1031_exchange.equity_available_to_reinvest, 1_800_000);
  assert.equal(c.tax_deferred_1031_exchange.compound1031_forward_exchange_fee_usd, 1195);
  assert.equal(c.state_tax_basis.source, "compound1031_state_illustrative_rate");
  assert.equal(c.state_tax_basis.state_code, "CA");
  assert.match(c.headline, /\$455,200/);
  assert.match(c.headline, /\$1,195/);
  assert.equal(res.replacement_analysis, null);
  assert.equal(res.deadlines, null);
  assert.ok(res.deadlines_note);
  assert.ok(res.schedule_url.startsWith("https://compound1031.com/schedule"));
  assertCompliantText("straight-sale demand", res);

  // Explicit state_tax_rate overrides the state lookup; no state => flagged 0%
  const override = await runCalculateScenario({
    sale_price: 1_800_000, original_purchase_price: 800_000, accumulated_depreciation: 200_000,
    selling_expenses: 0, mortgage_payoff: 0, capital_improvements: 0,
    property_state: "California", state_tax_rate: 0.05,
    will_file_tax_extension: false, federal_ltcg_rate: 0.2, include_niit: true, cross_check_live_api: false,
  });
  assert.equal(override.straight_sale_vs_1031.state_tax_basis.source, "user_provided");
  assert.equal(override.straight_sale_vs_1031.straight_sale.state_tax, 60_000);

  const noState = await runCalculateScenario({
    sale_price: 1_800_000, original_purchase_price: 800_000, accumulated_depreciation: 200_000,
    selling_expenses: 0, mortgage_payoff: 0, capital_improvements: 0,
    will_file_tax_extension: false, federal_ltcg_rate: 0.2, include_niit: true, cross_check_live_api: false,
  });
  assert.equal(noState.straight_sale_vs_1031.state_tax_basis.source, "not_provided_assumed_zero");
  assert.equal(noState.straight_sale_vs_1031.straight_sale.state_tax, 0);

  await assert.rejects(
    runCalculateScenario({
      sale_price: 1_000_000, original_purchase_price: 500_000, selling_expenses: 0, mortgage_payoff: 0,
      capital_improvements: 0, accumulated_depreciation: 0, property_state: "Narnia",
      will_file_tax_extension: false, federal_ltcg_rate: 0.2, include_niit: true, cross_check_live_api: false,
    }),
    /Unrecognized property_state/
  );
});

test("Live stdio + Streamable HTTP: straight-sale demand call, prompts, discovery metadata", async () => {
  const demandArgs = { sale_price: 1_800_000, original_purchase_price: 800_000, accumulated_depreciation: 200_000, property_state: "CA" };

  const stdio = new StdioClientTransport({ command: process.execPath, args: [STDIO_BIN] });
  const stdioClient = new Client({ name: "demand-stdio-client", version: "1.0.0" });
  await stdioClient.connect(stdio);
  try {
    const res = await stdioClient.callTool({ name: "calculate_1031_scenario", arguments: demandArgs });
    assert.ok(!res.isError, "stdio demand call errored");
    const text = (res.content as Array<{ type: string; text?: string }>).map((c) => c.text ?? "").join("\n");
    assert.match(text, /STRAIGHT SALE VS\. TAX-DEFERRED 1031 EXCHANGE/);
    assert.match(text, /\$455,200/);
    assert.match(text, /compound1031\.com\/schedule/);
    const sc = res.structuredContent as { straight_sale_vs_1031: { straight_sale: { total_estimated_tax: number } } };
    assert.equal(sc.straight_sale_vs_1031.straight_sale.total_estimated_tax, 455_200);
    assertCompliantText("stdio demand", res);

    const calcTool = (await stdioClient.listTools()).tools.find((x) => x.name === "calculate_1031_scenario");
    assert.match(calcTool?.description ?? "", /How much capital gains tax will I owe/);
    const required = (calcTool?.inputSchema as { required?: string[] }).required ?? [];
    assert.deepEqual([...required].sort(), ["original_purchase_price", "sale_price"]);

    const prompts = await stdioClient.listPrompts();
    assert.ok(prompts.prompts.some((p) => p.name === "sell-vs-1031-tax-check"));
    const p = await stdioClient.getPrompt({
      name: "sell-vs-1031-tax-check",
      arguments: { sale_price: "1800000", original_purchase_price: "800000", property_state: "CA", accumulated_depreciation: "200000" },
    });
    assert.match(JSON.stringify(p), /straight_sale_vs_1031/);
    assertCompliantText("stdio sell-vs-1031 prompt", p);
  } finally {
    await stdioClient.close();
  }

  const httpServer = createCompound1031HttpServer();
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", () => resolve()));
  const address = httpServer.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    const disc = (await (await fetch(`${baseUrl}/.well-known/mcp.json`)).json()) as { title: string; demand_queries: string[] };
    assert.match(disc.title, /Compound 1031 Property Intelligence MCP/);
    assert.equal(disc.demand_queries.length, 5);

    const client = new Client({ name: "demand-http-client", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`)));
    try {
      const res = await client.callTool({ name: "calculate_1031_scenario", arguments: demandArgs });
      assert.ok(!res.isError, "http demand call errored");
      const sc = res.structuredContent as { straight_sale_vs_1031: { tax_deferred_1031_exchange: { estimated_taxes_deferred: number } } };
      assert.equal(sc.straight_sale_vs_1031.tax_deferred_1031_exchange.estimated_taxes_deferred, 455_200);
      assertCompliantText("http demand", res);
    } finally {
      await client.close();
    }
  } finally {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  }
});

test("Compliance audit: every tool, resource, prompt, and metadata file passes banned-phrase scan", async () => {
  const stdio = new StdioClientTransport({ command: process.execPath, args: [STDIO_BIN] });
  const client = new Client({ name: "compliance-client", version: "1.0.0" });
  await client.connect(stdio);
  const collected: unknown[] = [];
  try {
    const calls: Array<[string, Record<string, unknown>]> = [
      ["screen_1031_exchange", { holding_purpose: "mixed_use", relinquished_owner_entity: "multi_member_llc_partnership", partnership_drop_and_swap_planned: true }],
      ["screen_1031_exchange", { holding_purpose: "second_home_personal", relinquished_owner_entity: "revocable_living_trust", already_closed: true }],
      ["calculate_1031_scenario", { sale_price: 1800000, original_purchase_price: 800000, accumulated_depreciation: 200000, property_state: "CA" }],
      ["calculate_1031_scenario", { sale_price: 2500000, original_purchase_price: 1200000 }],
      ["calculate_1031_scenario", { sale_price: 2000000, original_purchase_price: 1000000, closing_date: "2026-12-15", replacement_purchase_price: 1800000 }],
      ["validate_1031_identification", { relinquished_sale_price: 1000000, closing_date: "2026-06-01", identified_properties: [{ label: "A", fair_market_value: 600000 }, { label: "B", fair_market_value: 600000 }, { label: "C", fair_market_value: 600000 }, { label: "D", fair_market_value: 600000 }] }],
      ["build_closing_readiness_packet", { role: "broker", relinquished_state: "NY" }],
      ["build_closing_readiness_packet", { role: "cpa", relinquished_state: "OR" }],
      ["start_compound1031_exchange", { role: "cpa" }],
    ];
    for (const code of STATE_1031_RULES.map((s) => s.code)) {
      calls.push(["check_state_1031_rules", { relinquished_state: code, replacement_state: code === "TX" ? "CA" : "TX" }]);
    }
    for (const [name, args] of calls) {
      const res = await client.callTool({ name, arguments: args });
      assert.ok(!res.isError, `${name} errored`);
      collected.push(res);
    }
    collected.push(await client.listTools(), await client.listResources(), await client.listPrompts());
    for (const r of (await client.listResources()).resources) collected.push(await client.readResource({ uri: r.uri }));
  } finally {
    await client.close();
  }
  const fs = await import("node:fs/promises");
  for (const f of ["README.md", "server.json", "package.json", "S_TIER_MCP_RESEARCH_AND_SPEC.md"]) {
    // The research spec is kept out of the repository (.gitignore), so it is scanned only where it exists.
    const text = await fs.readFile(path.resolve(__dirname, "../..", f), "utf8").catch((e) => (f === "S_TIER_MCP_RESEARCH_AND_SPEC.md" && e.code === "ENOENT" ? "" : Promise.reject(e)));
    collected.push(text);
  }
  assertCompliantText("full compliance audit", collected);
  const all = JSON.stringify(collected);
  const urls = all.match(/https?:\/\/[^\s"'\\)]+/g) ?? [];
  const badCtas = urls.filter((u) => /compound1031\.com\/(start|contact)\b/.test(u));
  assert.deepEqual(badCtas, [], "CTA must be https://compound1031.com/schedule");
});
