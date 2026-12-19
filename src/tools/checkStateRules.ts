import { z } from "zod";
import { STANDARD_DISCLAIMER, buildScheduleUrl } from "../compliance.js";
import { lookupState1031Rule } from "../data/states.js";

export const checkStateRulesInputSchema = z.object({
  relinquished_state: z
    .string()
    .min(2)
    .describe("US state or DC where the relinquished property is located (2-letter code like 'CA' or full name like 'California')."),
  replacement_state: z
    .string()
    .min(2)
    .optional()
    .describe("Optional US state or DC where the replacement property is located to detect out-of-state clawback reporting rules (e.g., CA FTB 3840, OR-24)."),
});

export type CheckStateRulesInput = z.infer<typeof checkStateRulesInputSchema>;

const stateSummarySchema = z.object({
  code: z.string(),
  name: z.string(),
  guide_url: z.string(),
  conforms_to_federal_1031: z.enum(["full", "no_state_income_tax", "partial_or_special"]),
  conformity_summary: z.string(),
  withholding_at_closing: z.enum(["yes", "nonresident_only", "no"]),
  withholding_summary: z.string(),
  deferred_gain_tracking: z.enum(["yes_clawback", "none"]),
  deferred_gain_tracking_summary: z.string(),
  key_forms: z.array(z.string()),
  transfer_tax_note: z.string(),
});

export const checkStateRulesOutputSchema = z.object({
  relinquished_state: stateSummarySchema,
  replacement_state: stateSummarySchema.nullable(),
  interstate_clawback_alert: z.string().nullable(),
  cpa_review_note: z.string(),
  schedule_url: z.string(),
  disclaimer: z.string(),
});

export type CheckStateRulesOutput = z.infer<typeof checkStateRulesOutputSchema>;

export function runCheckStateRules(input: CheckStateRulesInput): CheckStateRulesOutput {
  const rel = lookupState1031Rule(input.relinquished_state);
  if (!rel) {
    throw new Error(
      `Unrecognized relinquished_state "${input.relinquished_state}". Pass a valid 2-letter US postal code (e.g., "CA", "TX", "DC") or full jurisdiction name (e.g., "California", "District of Columbia").`
    );
  }

  let rep = null;
  if (input.replacement_state) {
    rep = lookupState1031Rule(input.replacement_state);
    if (!rep) {
      throw new Error(
        `Unrecognized replacement_state "${input.replacement_state}". Pass a valid 2-letter US postal code (e.g., "CO", "FL", "NY") or full jurisdiction name.`
      );
    }
  }

  const isInterstate = rep !== null && rep.code !== rel.code;
  const interstateClawbackAlert =
    isInterstate && rel.deferredGainTracking === "yes_clawback"
      ? `INTERSTATE CLAWBACK ALERT (${rel.code} -> ${rep!.code}): ${rel.name} tracks deferred ${rel.code}-source gain when you acquire out-of-state replacement property in ${rep!.name}. ${rel.deferredGainTrackingSummary}`
      : isInterstate
        ? `Interstate exchange (${rel.code} -> ${rep!.code}): ${rel.name} does not impose a separate annual out-of-state clawback filing, though closing withholding rules in ${rel.name} and deed/transfer taxes in both states still apply.`
        : null;

  const mapRule = (r: typeof rel) => ({
    code: r.code,
    name: r.name,
    guide_url: r.guideUrl,
    conforms_to_federal_1031: r.conformsToFederal1031,
    conformity_summary: r.conformitySummary,
    withholding_at_closing: r.withholdingAtClosing,
    withholding_summary: r.withholdingSummary,
    deferred_gain_tracking: r.deferredGainTracking,
    deferred_gain_tracking_summary: r.deferredGainTrackingSummary,
    key_forms: r.keyForms,
    transfer_tax_note: r.transferTaxNote,
  });

  return {
    relinquished_state: mapRule(rel),
    replacement_state: rep ? mapRule(rep) : null,
    interstate_clawback_alert: interstateClawbackAlert,
    cpa_review_note: rel.cpaReviewNote,
    schedule_url: buildScheduleUrl({ campaign: "check_state_1031_rules", state: rel.code }),
    disclaimer: STANDARD_DISCLAIMER,
  };
}
