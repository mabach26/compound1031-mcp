import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createCompound1031HttpServer, resetHttpLimits, HTTP_MAX_PER_MINUTE } from "../src/http.js";
import {
  runGetPropertyIntelligence,
  resetPropertyIntelligenceLimits,
  futureValue,
  reportUrl,
  LOOKUP_URL,
  MAX_LOOKUPS_PER_MINUTE,
  type FetchLike,
} from "../src/tools/getPropertyIntelligence.js";

// Made-up records in the engine's response shape. No real property, lender or figure.
const PUBLISHED = {
  match: "geocoded", address: "100 EXAMPLE ST, SAMPLETON, CO, 80000", state: "CO", county: "Sample County", city: "SAMPLETON", zip: "80000",
  sale_price: 10_000_000, sale_price_source: "assessor_estimate", assessed_total_value: 10_000_000, assessed_land_value: 2_000_000, assessed_improvement_value: 8_000_000,
  prior_sale_verified: true, prior_sale_price: 6_000_000, prior_sale_date: "2015-06-01", hold_years: 11.6, depreciation: 1_900_000, summary_url: "/summary?s=10000000&st=CO",
  tax_bill: { federalLtcg: 400_000, depreciationRecapture: 475_000, niit: 152_000, stateTax: 176_000, total: 1_203_000, planningRateNote: "Planning rate note." },
  open_mortgage_balance: 4_000_000, outstanding_principal: 4_000_000, estimated_equity: 6_000_000, lender: "EXAMPLE LENDER", mortgage_basis: "published", provenance: "Example agency loan file", as_of_date: "2026-11-30",
  recorded_original_amount: 5_000_000, recorded_original_date: "2015-06-01", apn: "000111222", parcel_source: "Example county parcel record", parcel_fetched_at: "2027-01-01T00:00:00Z", lookup_at: "2027-01-01",
  asset_type: "commercial_multifamily", property_class: "commercial", property_facts: { propertyType: "APARTMENTS", units: 40, sqft: 30000, yearBuilt: 1990 }, active_listing: { isListed: false },
};
const MODELED = { ...PUBLISHED, mortgage_basis: "recorded_amortized", provenance: "County recorder", open_mortgage_balance: 3_500_000, outstanding_principal: null, estimated_equity: 6_500_000 };
const PARTIAL = { ...PUBLISHED, prior_sale_verified: false, prior_sale_nominal: true, reported_prior_price: 5000, reported_prior_date: "1985-03-05", prior_sale_price: undefined, tax_bill: undefined, summary_url: undefined, hold_years: undefined, depreciation: undefined,
  mortgage_basis: "recorded_unstated", open_mortgage_balance: null, outstanding_principal: null, estimated_equity: null, known_missing_debt: "The loan may cover more than this property. No balance is given." };
const ADDRESS_ONLY = { match: "geocoded", address: "123 Main Street, Smalltown, NE 69000", state: "NE", county: "Sample County", city: "Smalltown", zip: "69000", lookup_at: "2027-01-01", mortgage_basis: "none", mortgage_status: "No public loan record was found.", active_listing: { isListed: false } };
const LISTED = { ...PUBLISHED, sale_price: 12_500_000, sale_price_source: "active_listing", active_listing: { isListed: true, askingPrice: 12_500_000, listingUrl: "https://broker.example/listing/1", source: "broker.example" } };
const SCENARIO = { match: "warehouse_no_basis", tax_bill: { federalLtcg: 100_000, depreciationRecapture: 50_000, niit: 20_000, stateTax: 30_000, total: 200_000 }, summary_url: "/summary?s=1", illustrative: true };

function fake(responses: Array<unknown | "timeout" | 429 | 500>) {
  const calls: Array<Record<string, unknown>> = [];
  const f: FetchLike = async (url, init) => {
    assert.equal(url, LOOKUP_URL);
    assert.equal(init.method, "POST"); // the address travels in the body, never in a URL
    calls.push(JSON.parse(init.body));
    const r = responses[Math.min(calls.length - 1, responses.length - 1)];
    if (r === "timeout") throw new Error("aborted");
    if (r === 429 || r === 500) return { ok: false, status: r, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => r };
  };
  return { f, calls };
}
const run = (address: string, responses: Array<unknown | "timeout" | 429 | 500>, scenario?: Record<string, number>) => {
  resetPropertyIntelligenceLimits();
  const { f, calls } = fake(responses);
  return runGetPropertyIntelligence({ address, scenario }, { fetchImpl: f }).then((out) => ({ out, calls }));
};

test("published balance: figures pass through unchanged, each with source, date and confidence", async () => {
  const { out } = await run("100 Example St, Sampleton, CO", [PUBLISHED]);
  assert.equal(out.status, "found");
  assert.equal(out.valuation.value_used_in_report, 10_000_000);
  assert.equal(out.valuation.basis, "county_assessed_value");
  assert.match(out.valuation.label, /not a listing price/);
  assert.equal(out.valuation.active_listing.asking_price, null);
  assert.equal(out.mortgage.basis, "published_balance");
  assert.equal(out.mortgage.published_balance, 4_000_000);
  assert.equal(out.mortgage.modeled_balance_estimate, null);
  assert.equal(out.mortgage.as_of, "2026-11-30");
  assert.equal(out.mortgage.confidence, "high");
  assert.equal(out.acquisition.purchase_price, 6_000_000);
  assert.equal(out.tax.total_estimated_tax, 1_203_000);
  assert.equal(out.tax.basis, "engine_from_verified_purchase");
  assert.equal(out.equity.estimated_equity, 6_000_000);
  assert.equal(out.compounding.value_after_years, futureValue(1_203_000, 7, 20));
  assert.equal(out.compounding.hypothetical, true);
  assert.equal(out.links.report_url, reportUrl(PUBLISHED.address));
  assert.ok(out.links.sale_summary_url?.startsWith("https://compound1031.com/summary?"));
  for (const s of [out.property, out.valuation, out.acquisition, out.mortgage, out.tax]) assert.ok(s.source && s.as_of && s.confidence !== "none");
});

test("a modeled balance is never presented as a published one", async () => {
  const { out } = await run("100 Example St, Sampleton, CO", [MODELED]);
  assert.equal(out.mortgage.basis, "modeled_from_recorded_loan");
  assert.equal(out.mortgage.published_balance, null);
  assert.equal(out.mortgage.modeled_balance_estimate, 3_500_000);
  assert.match(out.mortgage.label, /MODELED ESTIMATE, not a published balance/);
  assert.equal(out.mortgage.confidence, "low");
  assert.equal(out.equity.confidence, "low");
  assert.match(out.equity.basis, /modeled loan balance/);
  assert.ok(out.withheld.some((w) => w.field === "mortgage.published_balance"));
});

test("an asking price appears only for an active listing, and an assessed value is never one", async () => {
  const listed = (await run("100 Example St, Sampleton, CO", [LISTED])).out;
  assert.equal(listed.valuation.basis, "active_listing_asking_price");
  assert.equal(listed.valuation.active_listing.asking_price, 12_500_000);
  assert.equal(listed.valuation.assessed_total_value, 10_000_000); // kept apart from the asking price
  const assessed = (await run("100 Example St, Sampleton, CO", [PUBLISHED])).out;
  assert.equal(assessed.valuation.active_listing.is_listed, false);
  assert.equal(assessed.valuation.active_listing.asking_price, null);
});

test("partial record: what the engine withholds stays withheld, with the reason", async () => {
  const { out } = await run("100 Example St, Sampleton, CO", [PARTIAL]);
  assert.equal(out.status, "found");
  assert.equal(out.acquisition.verified, false);
  assert.equal(out.acquisition.purchase_price, null); // the nominal transfer is not a purchase price
  assert.equal(out.tax.total_estimated_tax, null);
  assert.equal(out.compounding.value_after_years, null);
  assert.equal(out.mortgage.basis, "recorded_loan_no_balance");
  assert.equal(out.mortgage.published_balance, null);
  assert.equal(out.mortgage.modeled_balance_estimate, null);
  assert.equal(out.equity.estimated_equity, null);
  const fields = out.withheld.map((w) => w.field);
  for (const f of ["acquisition", "mortgage.balance", "equity", "tax"]) assert.ok(fields.includes(f), f);
  assert.match(out.withheld.find((w) => w.field === "acquisition")!.reason, /nominal amount/);
});

test("a sale that may cover several properties is never given as this property's purchase price", async () => {
  const wide = { ...PUBLISHED, prior_may_cover_more: true, prior_sale_price: 1_038_000, prior_sale_date: "2026-12-31", tax_bill: undefined, summary_url: undefined };
  const { out } = await run("100 Example St, Sampleton, CO", [wide]);
  assert.equal(out.acquisition.verified, false);
  assert.equal(out.acquisition.scope, "may_cover_several_properties");
  assert.equal(out.acquisition.purchase_price, null);
  assert.equal(out.acquisition.recorded_transaction_amount, 1_038_000);
  assert.equal(out.tax.total_estimated_tax, null);
  assert.match(out.withheld.find((w) => w.field === "acquisition")!.reason, /may cover several properties/);
});

test("freshness: a last-verified answer and a lost source are both said out loud", async () => {
  const last = (await run("100 Example St, Sampleton, CO", [{ ...PUBLISHED, refresh_status: "last_verified", last_verified_at: "2026-12-30T10:00:00Z", sources_unavailable: ["county.example"] }])).out;
  assert.equal(last.engine.refresh_status, "last_verified");
  assert.equal(last.valuation.value_used_in_report, 10_000_000);
  assert.ok(last.withheld.some((w) => w.field === "freshness" && /2026-12-30/.test(w.reason)));
  const lost = (await run("100 Example St, Sampleton, CO", [{ ...PARTIAL, refresh_status: "source_unavailable", sources_unavailable: ["county.example"] }])).out;
  assert.ok(lost.withheld.some((w) => w.field === "freshness"));
});

test("ambiguous address: the match is flagged for confirmation, not asserted", async () => {
  const { out } = await run("123 Main St", [ADDRESS_ONLY]);
  assert.equal(out.status, "address_only");
  assert.equal(out.match.address_incomplete, true);
  assert.match(out.match.confirm_before_relying ?? "", /confirm this is the intended property/);
  assert.equal(out.valuation.value_used_in_report, null);
  assert.equal(out.mortgage.basis, "no_public_record");
  const full = (await run("123 Main St, Smalltown, NE", [ADDRESS_ONLY])).out;
  assert.equal(full.match.address_incomplete, false);
});

test("no match returns nothing estimated", async () => {
  const { out } = await run("99999 Nowhere Rd, Noplace, ZZ", [{ match: "none", address: "", state: "" }]);
  assert.equal(out.status, "not_found");
  assert.equal(out.links.report_url, null);
  assert.equal(out.tax.total_estimated_tax, null);
});

test("scenario: the engine computes it, and it is marked as the caller's scenario", async () => {
  const { out, calls } = await run("100 Example St, Sampleton, CO", [PARTIAL, SCENARIO], { purchase_price: 2_000_000, year_bought: 2010, annual_return_percent: 5, growth_years: 10 });
  assert.equal(calls.length, 2);
  assert.deepEqual({ sale_price: calls[1].sale_price, purchase: calls[1].purchase, year_bought: calls[1].year_bought, state: calls[1].state }, { sale_price: 10_000_000, purchase: 2_000_000, year_bought: 2010, state: "CO" });
  assert.equal(out.tax.basis, "engine_from_caller_scenario");
  assert.equal(out.tax.total_estimated_tax, 200_000);
  assert.equal(out.tax.confidence, "low");
  assert.equal(out.acquisition.verified, false); // a scenario never becomes a record
  assert.equal(out.compounding.value_after_years, futureValue(200_000, 5, 10));
});

test("timeouts, upstream limits and errors say so and estimate nothing", async () => {
  for (const [resp, status] of [["timeout", "unavailable"], [429, "rate_limited"], [500, "unavailable"]] as const) {
    const { out } = await run("100 Example St, Sampleton, CO", [resp]);
    assert.equal(out.status, status);
    assert.equal(out.valuation.value_used_in_report, null);
    assert.equal(out.mortgage.published_balance, null);
  }
});

test("local rate limit and cache", async () => {
  resetPropertyIntelligenceLimits();
  const { f, calls } = fake([PUBLISHED]);
  let t = 1_000_000;
  const now = () => t;
  for (let i = 0; i < MAX_LOOKUPS_PER_MINUTE; i++) assert.equal((await runGetPropertyIntelligence({ address: `${100 + i} Example St, Sampleton, CO` }, { fetchImpl: f, now })).status, "found");
  assert.equal((await runGetPropertyIntelligence({ address: "999 Example St, Sampleton, CO" }, { fetchImpl: f, now })).status, "rate_limited");
  const before = calls.length;
  const again = await runGetPropertyIntelligence({ address: "100 Example St, Sampleton, CO" }, { fetchImpl: f, now });
  assert.equal(again.engine.cached, true); // a repeat inside ten minutes does not call the engine
  assert.equal(calls.length, before);
  t += 61_000;
  assert.equal((await runGetPropertyIntelligence({ address: "999 Example St, Sampleton, CO" }, { fetchImpl: f, now })).status, "found");
});

test("over MCP: the tool is listed first, refuses a contact as an address, and the HTTP endpoint limits callers", async () => {
  resetHttpLimits();
  const httpServer = createCompound1031HttpServer();
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const port = (httpServer.address() as { port: number }).port;
  try {
    const client = new Client({ name: "pi-test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
    const tools = await client.listTools();
    assert.equal(tools.tools[0].name, "get_property_intelligence");
    for (const name of ["screen_1031_exchange", "calculate_1031_scenario", "validate_1031_identification", "check_state_1031_rules", "build_closing_readiness_packet", "start_compound1031_exchange"]) assert.ok(tools.tools.some((t) => t.name === name), name);
    const bad = await client.callTool({ name: "get_property_intelligence", arguments: { address: "someone@example.com" } }).catch((e) => ({ isError: true, e }));
    assert.equal((bad as { isError?: boolean }).isError, true);
    await client.close();
    resetHttpLimits();
    let limited = 0;
    for (let i = 0; i < HTTP_MAX_PER_MINUTE + 5; i++) {
      const res = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: i, method: "ping" }) });
      if (res.status === 429) limited += 1;
      await res.arrayBuffer();
    }
    assert.equal(limited, 5);
  } finally {
    resetHttpLimits();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  }
});

// Regression against the live website. Opt in with LIVE_REGRESSION=1: it calls the production engine and the production report pages.
const LIVE = process.env.LIVE_REGRESSION === "1";
const ADDRESSES = ["1255 Galapago St, Denver, CO", "750 S Utica St, Denver, CO", "22 E Mound St, Columbus, OH", "902 8th Ave N, Jacksonville Beach, FL", "123 Main St", "7201 N Oracle Road, Tucson, AZ", "zzzz not an address 99999"];
test("live: MCP figures equal the website engine's, and the report link opens", { skip: !LIVE, timeout: 180_000 }, async () => {
  resetPropertyIntelligenceLimits();
  for (const address of ADDRESSES) {
    // One engine call per address: the tool is given the very response it is compared with, because the engine's answer can differ between calls.
    let raw: Record<string, any> = {};
    const recording: FetchLike = async (url, init) => {
      const res = await fetch(url, { method: init.method, headers: { ...init.headers, "User-Agent": "compound1031-mcp-regression" }, body: init.body, signal: init.signal });
      raw = (await res.json()) as Record<string, any>;
      return { ok: res.ok, status: res.status, json: async () => raw };
    };
    const out = await runGetPropertyIntelligence({ address }, { fetchImpl: recording });
    const n = (v: unknown) => (typeof v === "number" ? v : null);
    if (raw.match === "none") { assert.equal(out.status, "not_found"); continue; }
    if (!raw.parcel_source) assert.ok(out.withheld.some((w) => w.field === "property"), "a record without a parcel source says so");
    assert.equal(out.match.matched_address, raw.address);
    assert.equal(out.valuation.value_used_in_report, n(raw.sale_price));
    assert.equal(out.valuation.assessed_total_value, n(raw.assessed_total_value));
    assert.equal(out.acquisition.purchase_price, raw.prior_sale_verified && !raw.prior_may_cover_more ? n(raw.prior_sale_price) : null);
    assert.equal(out.tax.total_estimated_tax, raw.prior_sale_verified ? n(raw.tax_bill?.total) : null);
    assert.equal(out.equity.estimated_equity, n(raw.estimated_equity));
    const bal = n(raw.outstanding_principal) ?? n(raw.open_mortgage_balance);
    assert.equal(out.mortgage.published_balance, raw.mortgage_basis === "published" ? bal : null);
    assert.equal(out.mortgage.modeled_balance_estimate, raw.mortgage_basis === "recorded_amortized" ? bal : null);
    if (raw.sale_price_source === "assessor_estimate") assert.equal(out.valuation.basis, "county_assessed_value");
    assert.equal(out.valuation.active_listing.asking_price, raw.active_listing?.isListed ? n(raw.active_listing.askingPrice) : null);
    const page = await fetch(out.links.report_url!, { headers: { "User-Agent": "compound1031-mcp-regression" } });
    assert.equal(page.status, 200);
    await page.arrayBuffer();
    await new Promise((r) => setTimeout(r, 2500));
  }
});
