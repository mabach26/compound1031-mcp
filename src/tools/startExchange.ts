import { z } from "zod";
import { COMPOUND_BRAND, STANDARD_DISCLAIMER, buildScheduleUrl } from "../compliance.js";

export const startExchangeInputSchema = z.object({
  role: z
    .enum(["seller", "broker", "title_escrow", "cpa", "attorney", "other"])
    .default("seller")
    .describe("Role of the person requesting the exchange consultation or setup."),
  relinquished_state: z
    .string()
    .min(2)
    .optional()
    .describe("Optional 2-letter US state code of the relinquished property (e.g., 'CA', 'CO', 'TX')."),
  agent_name: z
    .string()
    .max(64)
    .optional()
    .describe("Optional name of the AI client or platform initiating the handoff (e.g., 'claude', 'cursor', 'chatgpt') for UTM attribution."),
});

export type StartExchangeInput = z.infer<typeof startExchangeInputSchema>;

export const startExchangeOutputSchema = z.object({
  provider: z.string(),
  exchange_type_covered: z.string(),
  flat_fee_usd: z.number(),
  flat_fee_display: z.string(),
  guarantee: z.string(),
  guarantee_detail: z.string(),
  included_items: z.array(z.string()),
  bank_statement: z.string(),
  schedule_url: z.string(),
  agent_boundary_note: z.string(),
  disclaimer: z.string(),
});

export type StartExchangeOutput = z.infer<typeof startExchangeOutputSchema>;

export function runStartExchange(input: StartExchangeInput): StartExchangeOutput {
  const scheduleUrl = buildScheduleUrl({
    source: "mcp",
    medium: "ai_agent",
    campaign: "start_compound1031_exchange",
    agent: input.agent_name,
    role: input.role,
    state: input.relinquished_state,
  });

  return {
    provider: COMPOUND_BRAND.name,
    exchange_type_covered: "Standard forward delayed IRC §1031 tax-deferred exchange (one relinquished property and one replacement property; complex/reverse/improvement structures reviewed via consultation).",
    flat_fee_usd: COMPOUND_BRAND.forwardExchangeFeeUsd,
    flat_fee_display: COMPOUND_BRAND.forwardExchangeFeeDisplay,
    guarantee: COMPOUND_BRAND.guarantee,
    guarantee_detail: COMPOUND_BRAND.guaranteeDetail,
    included_items: [
      "Principal-led pre-closing structuring review with your broker, title/escrow closer, and CPA.",
      "Exchange Agreement, Assignment of PSA, and Notice of Assignment prepared before closing.",
      "Coordination with title/escrow for compliant direct deeding and settlement statement review.",
      "Day-45 written identification tracking and Day-180 closing coordination.",
      "Replacement property assignment, notice, and closing fund disbursement.",
    ],
    bank_statement: COMPOUND_BRAND.bankStatement,
    schedule_url: scheduleUrl,
    agent_boundary_note:
      "An AI agent cannot legally open, sign, or authorize a 1031 exchange on a taxpayer's behalf. Share the schedule_url with the user so they can book a consultation directly with Compound 1031 before closing.",
    disclaimer: STANDARD_DISCLAIMER,
  };
}
