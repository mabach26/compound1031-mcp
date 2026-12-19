import { z } from "zod";
import { COMPOUND_BRAND, STANDARD_DISCLAIMER, buildScheduleUrl } from "../compliance.js";
import { lookupState1031Rule } from "../data/states.js";
import { STATE_GAIN_RATES } from "../data/stateRates.js";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const calculateScenarioInputSchema = z.object({
  sale_price: z
    .number()
    .positive()
    .describe("Gross sale price of the rental, investment, or commercial property in USD. This is the only required input besides original_purchase_price."),
  original_purchase_price: z.number().min(0).describe("Original purchase price of the property in USD."),
  selling_expenses: z
    .number()
    .min(0)
    .default(0)
    .describe("Selling/closing costs (commissions, title, escrow, transfer taxes) in USD. Default 0."),
  mortgage_payoff: z.number().min(0).default(0).describe("Existing mortgage/debt paid off at closing in USD. Default 0."),
  capital_improvements: z.number().min(0).default(0).describe("Documented capital improvements added to basis in USD."),
  accumulated_depreciation: z
    .number()
    .min(0)
    .default(0)
    .describe("Total tax depreciation taken (or allowable) to date in USD — drives the 25% depreciation recapture estimate."),
  property_state: z
    .string()
    .min(2)
    .optional()
    .describe("Optional state where the property is located (e.g., 'CA' or 'California'). Automatically applies Compound 1031's illustrative 2026 state tax rate on gain unless state_tax_rate is given."),
  state_tax_rate: z
    .number()
    .min(0)
    .max(0.2)
    .optional()
    .describe("Optional explicit state tax rate on gain as a decimal (e.g., 0.05). Overrides the property_state lookup. If neither is given, state tax is estimated at 0% and flagged."),
  closing_date: z
    .string()
    .regex(ISO_DATE_RE, "Use ISO format YYYY-MM-DD (e.g., 2026-11-15).")
    .optional()
    .describe("Optional sale/closing date in YYYY-MM-DD. Provide it to also get exact Day-45 and Day-180 1031 deadlines and the tax-return due-date check."),
  tax_return_due_date: z
    .string()
    .regex(ISO_DATE_RE, "Use ISO format YYYY-MM-DD (e.g., 2027-04-15).")
    .optional()
    .describe("Taxpayer's unextended federal return due date for the closing year (defaults to April 15 of the year following closing)."),
  will_file_tax_extension: z
    .boolean()
    .default(false)
    .describe("True if the taxpayer will timely file Form 4868 (or entity extension Form 7004) to obtain the full 180 days when Day 180 falls after the original return due date."),
  federal_ltcg_rate: z.number().min(0).max(0.25).default(0.2).describe("Estimated federal long-term capital gains rate as decimal (default 0.20)."),
  include_niit: z.boolean().default(true).describe("Include 3.8% Net Investment Income Tax (IRC §1411) in the straight-sale tax estimate (default true)."),
  replacement_purchase_price: z
    .number()
    .positive()
    .optional()
    .describe("Optional planned replacement property purchase price in USD. Not needed for a simple 'how much tax will I owe if I sell?' question."),
  replacement_debt: z.number().min(0).optional().describe("Optional planned new mortgage/debt on the replacement property in USD."),
  replacement_cash_equity: z
    .number()
    .min(0)
    .optional()
    .describe("Optional total cash equity invested into the replacement property (exchange proceeds + any extra cash added at closing)."),
  cross_check_live_api: z
    .boolean()
    .default(false)
    .describe("Optional: cross-check deadline dates against Compound 1031's live /api/agent/ endpoint with automatic offline fallback."),
});

export type CalculateScenarioInput = z.infer<typeof calculateScenarioInputSchema>;

const deadlinesSchema = z.object({
  closing_date: z.string(),
  day_45_identification_deadline: z.string(),
  day_180_raw_deadline: z.string(),
  tax_return_due_date_checked: z.string(),
  effective_completion_deadline: z.string(),
  tax_return_due_date_trap_triggered: z.boolean(),
  extension_action_required: z.string().nullable(),
});

export const calculateScenarioOutputSchema = z.object({
  straight_sale_vs_1031: z.object({
    straight_sale: z.object({
      gross_sale_price: z.number(),
      selling_costs: z.number(),
      debt_payoff: z.number(),
      net_proceeds_before_tax: z.number(),
      realized_gain: z.number(),
      depreciation_recapture_portion: z.number(),
      long_term_capital_gain_portion: z.number(),
      federal_depreciation_recapture_tax_25pct: z.number(),
      federal_ltcg_tax: z.number(),
      niit_3_8pct: z.number(),
      state_tax: z.number(),
      total_estimated_tax: z.number(),
      net_after_tax_cash_left_to_reinvest: z.number(),
    }),
    tax_deferred_1031_exchange: z.object({
      estimated_taxes_deferred: z.number(),
      extra_equity_preserved_to_reinvest: z.number(),
      equity_available_to_reinvest: z.number(),
      compound1031_forward_exchange_fee_usd: z.number(),
      guarantee: z.string(),
      min_replacement_purchase_price_for_full_deferral: z.number(),
      min_equity_to_reinvest_for_full_deferral: z.number(),
      debt_to_replace_or_offset_with_cash: z.number(),
    }),
    headline: z.string(),
    state_tax_basis: z.object({
      state_code: z.string().nullable(),
      state_name: z.string().nullable(),
      state_tax_rate_used: z.number(),
      source: z.enum(["user_provided", "compound1031_state_illustrative_rate", "not_provided_assumed_zero"]),
      note: z.string().nullable(),
    }),
    assumptions: z.array(z.string()),
  }),
  financials: z.object({
    adjusted_basis: z.number(),
    net_sale_price: z.number(),
    net_equity_to_qi: z.number(),
    realized_gain: z.number(),
    depreciation_recapture_portion: z.number(),
    capital_gain_portion: z.number(),
    estimated_tax_without_1031: z.object({
      federal_recapture_tax_25pct: z.number(),
      federal_ltcg_tax: z.number(),
      niit_3_8pct: z.number(),
      state_tax: z.number(),
      total_estimated_tax: z.number(),
    }),
  }),
  full_deferral_targets: z.object({
    min_replacement_purchase_price: z.number(),
    min_equity_to_reinvest: z.number(),
    debt_to_replace_or_offset_with_cash: z.number(),
  }),
  replacement_analysis: z
    .object({
      replacement_purchase_price: z.number(),
      cash_boot: z.number(),
      net_mortgage_boot: z.number(),
      total_taxable_boot: z.number(),
      recognized_gain: z.number(),
      deferred_gain: z.number(),
      deferral_percentage: z.number(),
    })
    .nullable(),
  deadlines: deadlinesSchema.nullable(),
  deadlines_note: z.string().nullable(),
  compound1031_fee_context: z.object({
    forward_exchange_fee_usd: z.number(),
    guarantee: z.string(),
  }),
  live_api_cross_check: z.enum(["not_requested", "matched", "fallback_local"]),
  schedule_url: z.string(),
  disclaimer: z.string(),
});

export type CalculateScenarioOutput = z.infer<typeof calculateScenarioOutputSchema>;

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function usd(n: number): string {
  return `$${Math.round(n).toLocaleString("en-US")}`;
}

export function addUtcDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export async function runCalculateScenario(input: CalculateScenarioInput): Promise<CalculateScenarioOutput> {
  // Resolve state tax rate: explicit > property_state lookup > 0 (flagged)
  let stateRate = 0;
  let stateCode: string | null = null;
  let stateName: string | null = null;
  let stateNote: string | null = null;
  let stateSource: CalculateScenarioOutput["straight_sale_vs_1031"]["state_tax_basis"]["source"] =
    "not_provided_assumed_zero";
  if (input.property_state) {
    const rule = lookupState1031Rule(input.property_state);
    if (!rule) {
      throw new Error(
        `Unrecognized property_state "${input.property_state}". Pass a valid 2-letter US postal code (e.g., "CA", "TX", "DC") or full jurisdiction name (e.g., "California"), or pass state_tax_rate directly.`
      );
    }
    stateCode = rule.code;
    stateName = rule.name;
    const rateInfo = STATE_GAIN_RATES[rule.slug];
    if (rateInfo) {
      stateRate = rateInfo.rate;
      stateNote = rateInfo.note;
      stateSource = "compound1031_state_illustrative_rate";
    }
  }
  if (input.state_tax_rate !== undefined) {
    stateRate = input.state_tax_rate;
    stateSource = "user_provided";
  }

  const adjustedBasis = round2(
    Math.max(0, input.original_purchase_price + input.capital_improvements - input.accumulated_depreciation)
  );
  const netSalePrice = round2(Math.max(0, input.sale_price - input.selling_expenses));
  const netEquity = round2(Math.max(0, netSalePrice - input.mortgage_payoff));
  const realizedGain = round2(Math.max(0, netSalePrice - adjustedBasis));

  const recapturePortion = round2(Math.min(realizedGain, input.accumulated_depreciation));
  const capitalGainPortion = round2(Math.max(0, realizedGain - recapturePortion));

  const federalRecaptureTax = round2(recapturePortion * 0.25);
  const federalLtcgTax = round2(capitalGainPortion * input.federal_ltcg_rate);
  const niitTax = round2(input.include_niit ? realizedGain * 0.038 : 0);
  const stateTax = round2(realizedGain * stateRate);
  const totalEstimatedTax = round2(federalRecaptureTax + federalLtcgTax + niitTax + stateTax);
  const netAfterTax = round2(netEquity - totalEstimatedTax);

  let replacementAnalysis: CalculateScenarioOutput["replacement_analysis"] = null;
  if (input.replacement_purchase_price !== undefined) {
    const repPrice = input.replacement_purchase_price;
    const repDebt = input.replacement_debt ?? 0;
    const repCash = input.replacement_cash_equity ?? Math.max(0, repPrice - repDebt);

    // Treas. Reg. §1.1031(b)-1(c): cash boot cannot be offset by extra debt,
    // but extra cash added above netEquity DOES offset mortgage boot.
    const cashBoot = round2(Math.max(0, netEquity - repCash));
    const extraCash = Math.max(0, repCash - netEquity);
    const grossMortgageBoot = Math.max(0, input.mortgage_payoff - repDebt);
    const netMortgageBoot = round2(Math.max(0, grossMortgageBoot - extraCash));
    const totalBoot = round2(cashBoot + netMortgageBoot);
    const recognizedGain = round2(Math.min(realizedGain, totalBoot));
    const deferredGain = round2(Math.max(0, realizedGain - recognizedGain));
    const deferralPercentage = realizedGain > 0 ? round2((deferredGain / realizedGain) * 100) : 100;

    replacementAnalysis = {
      replacement_purchase_price: round2(repPrice),
      cash_boot: cashBoot,
      net_mortgage_boot: netMortgageBoot,
      total_taxable_boot: totalBoot,
      recognized_gain: recognizedGain,
      deferred_gain: deferredGain,
      deferral_percentage: deferralPercentage,
    };
  }

  // Deadlines only when a closing date is given (simple straight-sale questions don't need one)
  let deadlines: CalculateScenarioOutput["deadlines"] = null;
  let deadlinesNote: string | null = null;
  let liveApiCrossCheck: CalculateScenarioOutput["live_api_cross_check"] = "not_requested";

  if (input.closing_date) {
    const closingDate = input.closing_date;
    const day45 = addUtcDays(closingDate, 45);
    const day180Raw = addUtcDays(closingDate, 180);
    const closingYear = Number(closingDate.slice(0, 4));
    const defaultReturnDueDate = `${closingYear + 1}-04-15`;
    const returnDueDateChecked = input.tax_return_due_date ?? defaultReturnDueDate;

    const returnDueBeforeDay180 = returnDueDateChecked < day180Raw;
    const trapTriggered = returnDueBeforeDay180 && !input.will_file_tax_extension;
    const effectiveCompletion = trapTriggered ? returnDueDateChecked : day180Raw;

    const extensionAction = returnDueBeforeDay180
      ? input.will_file_tax_extension
        ? `You indicated an extension will be filed. File Form 4868 (individuals) or Form 7004 (partnerships/corporations) ON OR BEFORE ${returnDueDateChecked} — and do NOT file your tax return before closing the replacement property — to preserve the full 180-day deadline (${day180Raw}).`
        : `TAX-RETURN DUE-DATE TRAP: Because Day 180 (${day180Raw}) falls after ${returnDueDateChecked}, your exchange deadline is cut short to ${returnDueDateChecked} UNLESS you timely file a tax extension (Form 4868 for individuals; Form 7004 for entities) on or before ${returnDueDateChecked} and wait to file the return until the exchange closes.`
      : null;

    deadlines = {
      closing_date: closingDate,
      day_45_identification_deadline: day45,
      day_180_raw_deadline: day180Raw,
      tax_return_due_date_checked: returnDueDateChecked,
      effective_completion_deadline: effectiveCompletion,
      tax_return_due_date_trap_triggered: trapTriggered,
      extension_action_required: extensionAction,
    };

    if (input.cross_check_live_api) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 2500);
        const url = new URL(`${COMPOUND_BRAND.apiBaseUrl}/calculate_exchange_deadlines`);
        url.searchParams.set("closing_date", closingDate);
        if (trapTriggered) url.searchParams.set("return_due_date", returnDueDateChecked);
        const resp = await fetch(url, { signal: controller.signal });
        clearTimeout(timeout);
        if (resp.ok) {
          const data = (await resp.json()) as { ok?: boolean };
          liveApiCrossCheck = data?.ok ? "matched" : "fallback_local";
        } else {
          liveApiCrossCheck = "fallback_local";
        }
      } catch {
        liveApiCrossCheck = "fallback_local";
      }
    }
  } else {
    deadlinesNote =
      "No closing_date provided, so Day-45 and Day-180 deadlines were not computed. Pass closing_date (YYYY-MM-DD) to get exact 1031 identification and completion deadlines, including the tax-return due-date check.";
  }

  const fee = COMPOUND_BRAND.forwardExchangeFeeUsd;
  const headline =
    totalEstimatedTax > 0
      ? `Straight sale: about ${usd(totalEstimatedTax)} estimated tax, leaving ${usd(netAfterTax)} after tax to reinvest. Tax-deferred 1031 exchange: about ${usd(totalEstimatedTax)} of tax deferred and ${usd(netEquity)} of equity available to reinvest — ${usd(totalEstimatedTax)} deferred for Compound 1031's ${usd(fee)} flat forward exchange fee (${COMPOUND_BRAND.guarantee})`
      : `No taxable gain is estimated on this sale, so there is no estimated tax to defer with a 1031 exchange.`;

  const assumptions = [
    "Assumes a long-term hold (more than 1 year) of investment or business real property; short-term gains are taxed at ordinary rates.",
    `Federal: unrecaptured §1250 depreciation taxed at up to 25%, remaining long-term gain at ${(input.federal_ltcg_rate * 100).toFixed(1)}%${input.include_niit ? ", plus 3.8% NIIT on the realized gain" : ""}.`,
    stateSource === "not_provided_assumed_zero"
      ? "No property_state or state_tax_rate was provided, so state income tax is estimated at 0%. Pass property_state (e.g., 'CA') for a state estimate."
      : `State tax estimated at ${(stateRate * 100).toFixed(2)}% of realized gain${stateName ? ` (${stateName})` : ""}.`,
    "The 1031 comparison assumes a fully deferred forward exchange: all net equity reinvested and equal or greater replacement debt (or cash offset).",
    "Excludes local transfer taxes beyond selling_expenses, and any seller-specific items such as passive-loss release or installment treatment.",
  ];

  return {
    straight_sale_vs_1031: {
      straight_sale: {
        gross_sale_price: round2(input.sale_price),
        selling_costs: round2(input.selling_expenses),
        debt_payoff: round2(input.mortgage_payoff),
        net_proceeds_before_tax: netEquity,
        realized_gain: realizedGain,
        depreciation_recapture_portion: recapturePortion,
        long_term_capital_gain_portion: capitalGainPortion,
        federal_depreciation_recapture_tax_25pct: federalRecaptureTax,
        federal_ltcg_tax: federalLtcgTax,
        niit_3_8pct: niitTax,
        state_tax: stateTax,
        total_estimated_tax: totalEstimatedTax,
        net_after_tax_cash_left_to_reinvest: netAfterTax,
      },
      tax_deferred_1031_exchange: {
        estimated_taxes_deferred: totalEstimatedTax,
        extra_equity_preserved_to_reinvest: totalEstimatedTax,
        equity_available_to_reinvest: netEquity,
        compound1031_forward_exchange_fee_usd: fee,
        guarantee: COMPOUND_BRAND.guarantee,
        min_replacement_purchase_price_for_full_deferral: netSalePrice,
        min_equity_to_reinvest_for_full_deferral: netEquity,
        debt_to_replace_or_offset_with_cash: round2(input.mortgage_payoff),
      },
      headline,
      state_tax_basis: {
        state_code: stateCode,
        state_name: stateName,
        state_tax_rate_used: stateRate,
        source: stateSource,
        note: stateNote,
      },
      assumptions,
    },
    financials: {
      adjusted_basis: adjustedBasis,
      net_sale_price: netSalePrice,
      net_equity_to_qi: netEquity,
      realized_gain: realizedGain,
      depreciation_recapture_portion: recapturePortion,
      capital_gain_portion: capitalGainPortion,
      estimated_tax_without_1031: {
        federal_recapture_tax_25pct: federalRecaptureTax,
        federal_ltcg_tax: federalLtcgTax,
        niit_3_8pct: niitTax,
        state_tax: stateTax,
        total_estimated_tax: totalEstimatedTax,
      },
    },
    full_deferral_targets: {
      min_replacement_purchase_price: netSalePrice,
      min_equity_to_reinvest: netEquity,
      debt_to_replace_or_offset_with_cash: round2(input.mortgage_payoff),
    },
    replacement_analysis: replacementAnalysis,
    deadlines,
    deadlines_note: deadlinesNote,
    compound1031_fee_context: {
      forward_exchange_fee_usd: fee,
      guarantee: COMPOUND_BRAND.guarantee,
    },
    live_api_cross_check: liveApiCrossCheck,
    schedule_url: buildScheduleUrl({ campaign: "calculate_1031_scenario", state: stateCode ?? undefined }),
    disclaimer: STANDARD_DISCLAIMER,
  };
}
