import { z } from "zod";
import { COMPOUND_BRAND, STANDARD_DISCLAIMER, buildScheduleUrl } from "../compliance.js";

/**
 * get_property_intelligence
 *
 * A thin, typed view of Compound 1031's production property engine (POST /api/taxhit/lookup), the same engine behind the
 * compound1031.com/taxes report. This file holds no data pipeline and no tax math: every record and every tax figure is the
 * engine's. What it adds is labelling, so a figure can never be mistaken for something stronger than it is:
 *   - a county assessed value is never called a listing price or a market value;
 *   - a balance modeled from a recorded loan is never called a published balance;
 *   - anything the engine declined to state is listed under `withheld` with the reason.
 */

export const LOOKUP_URL = `${COMPOUND_BRAND.website}/api/taxhit/lookup`;
export const LOOKUP_TIMEOUT_MS = 14_000; // the engine allows itself 15 s
export const MAX_LOOKUPS_PER_MINUTE = 20; // per server process; the engine also limits per caller
export const CACHE_MS = 10 * 60_000;
const DEFAULT_RETURN_PERCENT = 7; // the report's own defaults
const DEFAULT_GROWTH_YEARS = 20;

const CONTACT = /@|%40/;

export const getPropertyIntelligenceInputSchema = {
  address: z
    .string()
    .trim()
    .min(5)
    .max(200)
    .refine((v) => !CONTACT.test(v), "address must be a street address, not a contact")
    .describe("US property street address. Include city and state (or ZIP) so the right property is matched, e.g. '1255 Galapago St, Denver, CO'."),
  scenario: z
    .object({
      sale_price: z.number().positive().max(1_000_000_000).optional().describe("Sale price to model. Defaults to the engine's valuation for the property."),
      purchase_price: z.number().positive().max(1_000_000_000).optional().describe("What the owner paid. Needed (with year_bought) when no verified purchase is on record."),
      year_bought: z.number().int().min(1900).max(2100).optional().describe("Year of purchase."),
      mortgage_payoff: z.number().min(0).max(1_000_000_000).optional().describe("Loan payoff the owner knows. Overrides any modeled balance in the scenario."),
      annual_return_percent: z.number().min(0).max(12).optional().describe(`Hypothetical annual return for the compounding illustration (default ${DEFAULT_RETURN_PERCENT}).`),
      growth_years: z.number().int().min(1).max(30).optional().describe(`Years for the compounding illustration (default ${DEFAULT_GROWTH_YEARS}).`),
    })
    .optional()
    .describe("Optional assumptions. Figures computed from these are marked as the caller's scenario, not as records."),
};

const sourced = { source: z.string().nullable(), as_of: z.string().nullable(), confidence: z.enum(["high", "medium", "low", "none"]) };
const money = z.number().nullable();

export const getPropertyIntelligenceOutputSchema = {
  status: z.enum(["found", "address_only", "not_found", "rate_limited", "unavailable"]),
  message: z.string(),
  match: z.object({
    input_address: z.string(),
    matched_address: z.string().nullable(),
    city: z.string().nullable(),
    state: z.string().nullable(),
    county: z.string().nullable(),
    zip: z.string().nullable(),
    address_incomplete: z.boolean(),
    confirm_before_relying: z.string().nullable(),
  }),
  property: z.object({
    asset_type: z.string().nullable(),
    property_class: z.string().nullable(),
    recorded_type: z.string().nullable(),
    units: z.number().nullable(),
    building_sqft: z.number().nullable(),
    lot_sqft: z.number().nullable(),
    year_built: z.number().nullable(),
    zoning: z.string().nullable(),
    parcel_number: z.string().nullable(),
    ...sourced,
  }),
  valuation: z.object({
    value_used_in_report: money,
    basis: z.enum(["county_assessed_value", "active_listing_asking_price", "asking_price_on_file", "caller_scenario", "none"]),
    label: z.string(),
    assessed_total_value: money,
    assessed_land_value: money,
    assessed_improvement_value: money,
    active_listing: z.object({ is_listed: z.boolean(), asking_price: money, listing_url: z.string().nullable(), source: z.string().nullable() }),
    ...sourced,
  }),
  acquisition: z.object({
    verified: z.boolean(),
    scope: z.enum(["this_property", "may_cover_several_properties", "not_established"]),
    recorded_transaction_amount: money,
    recorded_transaction_date: z.string().nullable(),
    purchase_price: money,
    purchase_date: z.string().nullable(),
    hold_years: z.number().nullable(),
    illustrative_depreciation: money,
    ...sourced,
  }),
  mortgage: z.object({
    basis: z.enum(["published_balance", "modeled_from_recorded_loan", "recorded_loan_no_balance", "released", "no_public_record"]),
    label: z.string(),
    published_balance: money,
    modeled_balance_estimate: money,
    recorded_original_amount: money,
    recorded_date: z.string().nullable(),
    lender: z.string().nullable(),
    maturity_date: z.string().nullable(),
    interest_rate: z.number().nullable(),
    caveat: z.string().nullable(),
    ...sourced,
  }),
  equity: z.object({ estimated_equity: money, basis: z.string(), ...sourced }),
  tax: z.object({
    basis: z.enum(["engine_from_verified_purchase", "engine_from_caller_scenario", "none"]),
    illustrative: z.boolean(),
    federal_long_term_gain: money,
    depreciation_recapture: money,
    net_investment_income_tax: money,
    state_tax: money,
    total_estimated_tax: money,
    state_rate_note: z.string().nullable(),
    ...sourced,
  }),
  compounding: z.object({
    hypothetical: z.literal(true),
    tax_kept_invested_if_fully_deferred: money,
    annual_return_percent: z.number(),
    years: z.number(),
    value_after_years: money,
    growth: money,
    note: z.string(),
  }),
  withheld: z.array(z.object({ field: z.string(), reason: z.string() })),
  links: z.object({ report_url: z.string().nullable(), sale_summary_url: z.string().nullable(), schedule_url: z.string() }),
  engine: z.object({
    endpoint: z.string(),
    looked_up_on: z.string().nullable(),
    cached: z.boolean(),
    refresh_status: z.enum(["current", "last_verified", "source_unavailable"]),
    last_verified_at: z.string().nullable(),
    sources_unavailable: z.array(z.string()),
  }),
  disclaimer: z.string(),
};

export type PropertyIntelligence = z.infer<z.ZodObject<typeof getPropertyIntelligenceOutputSchema>>;
type Raw = Record<string, any>;
type Scenario = NonNullable<z.infer<z.ZodObject<typeof getPropertyIntelligenceInputSchema>>["scenario"]>;
export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

// ---- limits and cache (per process; addresses are held in memory only, never written or logged) ------------------------------------

const calls: number[] = [];
const cache = new Map<string, { at: number; data: Raw }>();
export function resetPropertyIntelligenceLimits(): void {
  calls.length = 0;
  cache.clear();
}
function overLimit(now: number): boolean {
  while (calls.length && now - calls[0] > 60_000) calls.shift();
  if (calls.length >= MAX_LOOKUPS_PER_MINUTE) return true;
  calls.push(now);
  return false;
}

class EngineError extends Error {
  constructor(public kind: "rate_limited" | "unavailable") {
    super(kind);
  }
}

async function engine(body: Record<string, unknown>, fetchImpl: FetchLike, now: number): Promise<{ data: Raw; cached: boolean }> {
  const key = JSON.stringify(body).toLowerCase();
  const hit = cache.get(key);
  // A record with no parcel source may be the engine answering without one of its sources; it is reused for a minute only.
  if (hit && now - hit.at < (hit.data.parcel_source || hit.data.tax_bill ? CACHE_MS : 60_000)) return { data: hit.data, cached: true };
  if (overLimit(now)) throw new EngineError("rate_limited");
  let res;
  try {
    res = await fetchImpl(LOOKUP_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "compound1031-mcp" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
  } catch {
    throw new EngineError("unavailable");
  }
  if (res.status === 429) throw new EngineError("rate_limited");
  if (!res.ok) throw new EngineError("unavailable");
  const data = (await res.json()) as Raw;
  if (typeof data !== "object" || data === null) throw new EngineError("unavailable");
  if (cache.size > 500) cache.clear();
  cache.set(key, { at: now, data });
  return { data, cached: false };
}

// ---- labelling ------------------------------------------------------------------------------------------------------------------

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const HAS_PLACE = /,\s*[A-Za-z .'-]+,?\s+[A-Z]{2}\b|\b\d{5}(?:-\d{4})?\b|,\s*[A-Z]{2}\s*$/i;

export function reportUrl(address: string): string {
  // Same form as the report's own Share link: the address and campaign tags only.
  const q = new URLSearchParams();
  q.set("address", address.trim().slice(0, 200));
  q.set("utm_source", "mcp");
  q.set("utm_medium", "ai_agent");
  q.set("utm_campaign", "property_intelligence");
  return `${COMPOUND_BRAND.website}/taxes?${q.toString()}`;
}

/** The report's own growth arithmetic (principal × (1 + r)^years, whole dollars). An illustration of an assumption, never a forecast. */
export function futureValue(principal: number, annualReturnPercent: number, years: number): number {
  const d = Math.max(0, Math.round(principal));
  const r = annualReturnPercent / 100;
  const n = Math.max(0, years);
  if (n === 0 || r === 0) return d;
  return Math.round(d * (1 + r) ** n);
}

const PRIOR_REASON: Record<string, string> = {
  loan_after_purchase_is_several_times_the_price: "A loan recorded after the purchase is several times the recorded price, so that price is not treated as what the owner paid.",
  sale_predates_building: "The recorded sale predates the current building, so it does not describe this property as it stands.",
};

function empty(input: string, status: PropertyIntelligence["status"], message: string): PropertyIntelligence {
  const none = { source: null, as_of: null, confidence: "none" as const };
  return {
    status,
    message,
    match: { input_address: input, matched_address: null, city: null, state: null, county: null, zip: null, address_incomplete: !HAS_PLACE.test(input), confirm_before_relying: null },
    property: { asset_type: null, property_class: null, recorded_type: null, units: null, building_sqft: null, lot_sqft: null, year_built: null, zoning: null, parcel_number: null, ...none },
    valuation: { value_used_in_report: null, basis: "none", label: "No valuation is available.", assessed_total_value: null, assessed_land_value: null, assessed_improvement_value: null, active_listing: { is_listed: false, asking_price: null, listing_url: null, source: null }, ...none },
    acquisition: { verified: false, scope: "not_established", recorded_transaction_amount: null, recorded_transaction_date: null, purchase_price: null, purchase_date: null, hold_years: null, illustrative_depreciation: null, ...none },
    mortgage: { basis: "no_public_record", label: "No loan information.", published_balance: null, modeled_balance_estimate: null, recorded_original_amount: null, recorded_date: null, lender: null, maturity_date: null, interest_rate: null, caveat: null, ...none },
    equity: { estimated_equity: null, basis: "not computed", ...none },
    tax: { basis: "none", illustrative: true, federal_long_term_gain: null, depreciation_recapture: null, net_investment_income_tax: null, state_tax: null, total_estimated_tax: null, state_rate_note: null, ...none },
    compounding: { hypothetical: true, tax_kept_invested_if_fully_deferred: null, annual_return_percent: DEFAULT_RETURN_PERCENT, years: DEFAULT_GROWTH_YEARS, value_after_years: null, growth: null, note: "No tax estimate, so nothing to illustrate." },
    withheld: [],
    links: { report_url: null, sale_summary_url: null, schedule_url: buildScheduleUrl({ campaign: "property_intelligence" }) },
    engine: { endpoint: LOOKUP_URL, looked_up_on: null, cached: false, refresh_status: "current", last_verified_at: null, sources_unavailable: [] },
    disclaimer: STANDARD_DISCLAIMER,
  };
}

export function shapePropertyIntelligence(input: string, r: Raw, scenario: Scenario | undefined, scen: Raw | null, cached: boolean): PropertyIntelligence {
  if (r.match === "none" || !str(r.address)) {
    const out = empty(input, "not_found", "No property was matched to that address. Add the city and state, or check the street number.");
    out.withheld.push({ field: "everything", reason: "The address did not match a property." });
    return out;
  }
  const out = empty(input, "found", "");
  const W = out.withheld;
  const f = (r.property_facts ?? {}) as Raw;
  const incomplete = !HAS_PLACE.test(input);
  out.match = {
    input_address: input,
    matched_address: str(r.address),
    city: str(r.city),
    state: str(r.state),
    county: str(r.county),
    zip: str(r.zip),
    address_incomplete: incomplete,
    confirm_before_relying: incomplete ? `The address had no city or state, so it was matched to ${str(r.address)}. Many streets share this name: confirm this is the intended property.` : null,
  };
  const rs = str(r.refresh_status);
  out.engine = {
    endpoint: LOOKUP_URL,
    looked_up_on: str(r.lookup_at),
    cached,
    refresh_status: rs === "last_verified" || rs === "source_unavailable" ? rs : "current",
    last_verified_at: str(r.last_verified_at),
    sources_unavailable: Array.isArray(r.sources_unavailable) ? r.sources_unavailable.filter((x: unknown) => typeof x === "string") : [],
  };
  if (out.engine.refresh_status === "last_verified") W.push({ field: "freshness", reason: `A record source did not answer on this lookup, so this is the last verified answer${out.engine.last_verified_at ? `, retrieved ${out.engine.last_verified_at.slice(0, 10)}` : ""}.` });
  if (out.engine.refresh_status === "source_unavailable") W.push({ field: "freshness", reason: "A record source did not answer on this lookup and no earlier verified answer exists. Fields may be missing; try again later." });
  out.links.report_url = reportUrl(str(r.address) ?? input);

  // Property
  const parcelSource = str(r.parcel_source);
  out.property = {
    asset_type: str(r.asset_type),
    property_class: str(r.property_class),
    recorded_type: str(f.propertyType),
    units: num(f.units),
    building_sqft: num(f.sqft),
    lot_sqft: num(f.lotSize),
    year_built: num(f.yearBuilt),
    zoning: str(f.zoning),
    parcel_number: str(r.apn),
    source: parcelSource,
    as_of: str(r.parcel_as_of) ?? (str(r.parcel_fetched_at)?.slice(0, 10) ?? null),
    confidence: parcelSource ? "high" : "none",
  };
  if (!parcelSource) W.push({ field: "property", reason: "The engine returned no county parcel record on this lookup. Either none is connected for this address, or the county source did not answer; a later lookup may return more." });

  // Valuation: say exactly what the number is.
  const listing = (r.active_listing ?? {}) as Raw;
  const sps = str(r.sale_price_source);
  const value = num(r.sale_price);
  const vb = value === null ? "none" : sps === "active_listing" ? "active_listing_asking_price" : sps === "warehouse_asking" ? "asking_price_on_file" : sps === "user_override" ? "caller_scenario" : "county_assessed_value";
  const vlabel: Record<string, string> = {
    county_assessed_value: "County assessed value. It is an assessor's figure for tax purposes: not a listing price, an appraisal or a market value.",
    active_listing_asking_price: "Asking price from an active listing. An asking price is not a sale price.",
    asking_price_on_file: "Asking price on file from a listing. It may no longer be current, and an asking price is not a sale price.",
    caller_scenario: "A price supplied by the caller.",
    none: "No valuation is available for this property.",
  };
  out.valuation = {
    value_used_in_report: value,
    basis: vb,
    label: vlabel[vb],
    assessed_total_value: num(r.assessed_total_value),
    assessed_land_value: num(r.assessed_land_value),
    assessed_improvement_value: num(r.assessed_improvement_value),
    active_listing: { is_listed: listing.isListed === true, asking_price: listing.isListed === true ? num(listing.askingPrice) : null, listing_url: listing.isListed === true ? str(listing.listingUrl) : null, source: listing.isListed === true ? str(listing.source) : null },
    source: vb === "county_assessed_value" ? parcelSource : vb === "none" ? null : str(listing.source) ?? "listing",
    as_of: vb === "asking_price_on_file" ? str(r.asking_file_date) : str(r.parcel_as_of) ?? str(r.lookup_at),
    confidence: vb === "none" ? "none" : vb === "county_assessed_value" ? "medium" : "medium",
  };
  if (value === null) W.push({ field: "valuation", reason: "No assessed value or listing price is on record for this property." });
  if (listing.isListed !== true) W.push({ field: "valuation.active_listing", reason: "No active listing was found. That does not mean the property is not for sale." });

  // Acquisition: only a verified deed or assessor sale counts as what the owner paid.
  // A recorded sale the engine flags as possibly covering several properties is a real transaction, but not this property's price.
  const recordedSale = r.prior_sale_verified === true;
  const wide = r.prior_may_cover_more === true;
  const verified = recordedSale && !wide;
  out.acquisition = {
    verified,
    scope: verified ? "this_property" : recordedSale && wide ? "may_cover_several_properties" : "not_established",
    recorded_transaction_amount: recordedSale && wide ? num(r.prior_sale_price) : null,
    recorded_transaction_date: recordedSale && wide ? str(r.prior_sale_date) : null,
    purchase_price: verified ? num(r.prior_sale_price) : null,
    purchase_date: verified ? str(r.prior_sale_date) : null,
    hold_years: verified ? num(r.hold_years) : null,
    illustrative_depreciation: verified ? num(r.depreciation) : null,
    source: verified ? parcelSource ?? "recorded sale" : null,
    as_of: verified ? str(r.prior_sale_date) : null,
    confidence: verified ? "high" : "none",
  };
  if (!verified) {
    const why = recordedSale && wide
      ? "A transaction is on record, but it may cover several properties, so its amount is not given as this property's purchase price."
      : r.prior_sale_nominal === true
      ? `The recorded transfer${num(r.reported_prior_price) !== null ? ` (${Math.round(r.reported_prior_price).toLocaleString("en-US")} dollars${str(r.reported_prior_date) ? ` on ${r.reported_prior_date}` : ""})` : ""} is a nominal amount, not a purchase price.`
      : PRIOR_REASON[str(r.prior_withheld_reason) ?? ""] ?? "No verified deed or assessor sale is on record.";
    W.push({ field: "acquisition", reason: `${why} Supply scenario.purchase_price and scenario.year_bought to model the tax.` });
  } else {
    W.push({ field: "acquisition.illustrative_depreciation", reason: "Depreciation is the engine's straight-line illustration from the purchase price, not the owner's actual depreciation. The owner's tax records govern." });
  }

  // Mortgage: a published balance and a modeled one are different things and get different fields.
  const mb = str(r.mortgage_basis) ?? "none";
  const basis = mb === "published" ? "published_balance" : mb === "recorded_amortized" ? "modeled_from_recorded_loan" : mb === "recorded_unstated" ? "recorded_loan_no_balance" : mb === "released" ? "released" : "no_public_record";
  const bal = num(r.outstanding_principal) ?? num(r.open_mortgage_balance);
  const mlabel: Record<string, string> = {
    published_balance: "Unpaid balance published by the source named here, as of the date shown. The actual payoff may differ.",
    modeled_from_recorded_loan: "MODELED ESTIMATE, not a published balance: a recorded loan amount amortized forward on assumed terms. The lender's payoff statement governs.",
    recorded_loan_no_balance: "A loan is on record, but no balance is stated for this property.",
    released: "The recorded loan appears to have been released.",
    no_public_record: "No public loan record was found. That does not mean there is no loan.",
  };
  out.mortgage = {
    basis,
    label: mlabel[basis],
    published_balance: basis === "published_balance" ? bal : null,
    modeled_balance_estimate: basis === "modeled_from_recorded_loan" ? bal : null,
    recorded_original_amount: num(r.recorded_original_amount) ?? num(r.original_principal),
    recorded_date: str(r.recorded_original_date),
    lender: str(r.lender),
    maturity_date: str(r.maturity_date) ?? str(r.mortgage_maturity),
    interest_rate: num(r.interest_rate) ?? num(r.mortgage_note_rate),
    caveat: str(r.known_missing_debt) ?? (r.mortgage_scope_unconfirmed === true ? "The loan may cover more than this property." : null),
    source: str(r.provenance) ?? str(r.mortgage_source),
    as_of: str(r.as_of_date) ?? str(r.mortgage_as_of),
    confidence: basis === "published_balance" ? "high" : basis === "modeled_from_recorded_loan" ? "low" : basis === "no_public_record" ? "none" : "medium",
  };
  if (basis === "recorded_loan_no_balance") W.push({ field: "mortgage.balance", reason: str(r.known_missing_debt) ?? "The record states a loan but not a balance for this property." });
  if (basis === "no_public_record") W.push({ field: "mortgage", reason: str(r.mortgage_status) ?? mlabel.no_public_record });
  if (basis === "modeled_from_recorded_loan") W.push({ field: "mortgage.published_balance", reason: "Nobody has published a balance for this loan. Only a modeled estimate is available." });

  // Equity
  const eq = num(r.estimated_equity);
  out.equity = {
    estimated_equity: eq,
    basis: eq === null ? "not computed" : `${vb === "county_assessed_value" ? "county assessed value" : "asking price"} minus the ${basis === "published_balance" ? "published" : "modeled"} loan balance; other liens and selling costs are not included`,
    source: eq === null ? null : "Compound 1031 property engine",
    as_of: eq === null ? null : out.mortgage.as_of,
    confidence: eq === null ? "none" : basis === "published_balance" ? "medium" : "low",
  };
  if (eq === null) W.push({ field: "equity", reason: "Equity needs both a valuation and a loan balance; at least one is missing." });

  // Tax: the engine's figures, untouched. From a verified purchase, or from the caller's scenario.
  const bill = (verified ? r.tax_bill : null) as Raw | null;
  const sbill = (scen?.tax_bill ?? null) as Raw | null;
  const use = sbill ?? bill;
  if (use) {
    out.tax = {
      basis: sbill ? "engine_from_caller_scenario" : "engine_from_verified_purchase",
      illustrative: true,
      federal_long_term_gain: num(use.federalLtcg),
      depreciation_recapture: num(use.depreciationRecapture),
      net_investment_income_tax: num(use.niit),
      state_tax: num(use.stateTax),
      total_estimated_tax: num(use.total),
      state_rate_note: str(use.planningRateNote),
      source: "Compound 1031 tax engine (the same one behind the report)",
      as_of: str(r.lookup_at),
      confidence: sbill ? "low" : "medium",
    };
    const summary = str(sbill ? scen?.summary_url : r.summary_url);
    out.links.sale_summary_url = summary ? `${COMPOUND_BRAND.website}${summary}` : null;
    W.push({ field: "tax", reason: sbill ? "Computed by the engine from the caller's scenario figures and planning rates. It is an illustration, not a tax return figure." : "Computed by the engine from the recorded purchase, an illustrative depreciation figure and planning rates, at the valuation shown. It is an illustration, not a tax return figure." });
  } else {
    W.push({ field: "tax", reason: scenario?.purchase_price && scenario?.year_bought ? "The engine could not compute a scenario from the figures supplied." : "No tax figure is given without a verified purchase price. Supply scenario.purchase_price and scenario.year_bought." });
  }

  // Compounding: arithmetic on an assumption, labelled as such.
  const pct = scenario?.annual_return_percent ?? DEFAULT_RETURN_PERCENT;
  const yrs = scenario?.growth_years ?? DEFAULT_GROWTH_YEARS;
  const principal = out.tax.total_estimated_tax;
  const fv = principal === null ? null : futureValue(principal, pct, yrs);
  out.compounding = {
    hypothetical: true,
    tax_kept_invested_if_fully_deferred: principal === null ? null : Math.max(0, Math.round(principal)),
    annual_return_percent: pct,
    years: yrs,
    value_after_years: fv,
    growth: fv === null || principal === null ? null : fv - Math.max(0, Math.round(principal)),
    note: principal === null ? "No tax estimate, so nothing to illustrate." : `Hypothetical: the estimated tax, if deferred in full through a 1031 exchange and kept invested at an assumed ${pct}% a year for ${yrs} years. The return is an assumption, not a forecast; deferred tax is postponed, not forgiven.`,
  };

  const hasRecord = Boolean(parcelSource) || value !== null || basis !== "no_public_record";
  out.status = hasRecord ? "found" : "address_only";
  out.message = hasRecord
    ? `Property intelligence for ${out.match.matched_address}. ${W.length} item(s) withheld or qualified; read the labels before quoting a figure.`
    : `The address matched ${out.match.matched_address}, but no parcel, valuation or loan record is connected for it yet. The report link still opens for the owner's own figures.`;
  return out;
}

export async function runGetPropertyIntelligence(
  args: { address: string; scenario?: Scenario },
  deps: { fetchImpl?: FetchLike; now?: () => number } = {}
): Promise<PropertyIntelligence> {
  const fetchImpl = deps.fetchImpl ?? (fetch as unknown as FetchLike);
  const now = (deps.now ?? Date.now)();
  const address = args.address.trim();
  try {
    const { data, cached } = await engine({ address }, fetchImpl, now);
    let scen: Raw | null = null;
    const s = args.scenario;
    const state = str(data.state);
    if (data.match !== "none" && s?.purchase_price && s?.year_bought && state) {
      const sale = s.sale_price ?? num(data.sale_price);
      if (sale) {
        const payoff = s.mortgage_payoff ?? num(data.outstanding_principal) ?? num(data.open_mortgage_balance);
        scen = (await engine({ address, sale_price: sale, purchase: s.purchase_price, year_bought: s.year_bought, state, asset_type: str(data.asset_type) ?? "", ...(payoff != null ? { open_mortgage_balance: payoff } : {}) }, fetchImpl, now)).data;
        if (scen && (scen as Raw).ok === false) scen = null;
      }
    }
    return shapePropertyIntelligence(address, data, s, scen, cached);
  } catch (err) {
    const kind = err instanceof EngineError ? err.kind : "unavailable";
    return empty(address, kind, kind === "rate_limited" ? "Too many property lookups in the last minute. Wait 60 seconds and try again." : "The property engine did not answer in time. Try again shortly; nothing was estimated in its place.");
  }
}
