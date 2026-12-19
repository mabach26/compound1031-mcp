import { z } from "zod";
import { STANDARD_DISCLAIMER, buildScheduleUrl } from "../compliance.js";
import { addUtcDays } from "./calculateScenario.js";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const validateIdentificationInputSchema = z.object({
  relinquished_sale_price: z
    .number()
    .positive()
    .describe("Aggregate fair market value (gross sale price) of the relinquished property(ies) in USD."),
  closing_date: z
    .string()
    .regex(ISO_DATE_RE, "Use ISO format YYYY-MM-DD.")
    .describe("Relinquished property closing date in YYYY-MM-DD format."),
  identification_submission_date: z
    .string()
    .regex(ISO_DATE_RE, "Use ISO format YYYY-MM-DD.")
    .optional()
    .describe("Date the written identification is delivered to the QI (defaults to checking against Day 45)."),
  identified_properties: z
    .array(
      z.object({
        label: z.string().min(1).describe("Street address or unambiguous property label."),
        fair_market_value: z.number().positive().describe("Estimated fair market value (purchase price) in USD."),
        planned_to_acquire: z
          .boolean()
          .default(true)
          .describe("True if the exchanger intends to actually acquire this property (used to check the 95% Exception)."),
      })
    )
    .min(1, "Provide at least one identified replacement property.")
    .describe("Candidate replacement properties to validate against IRS identification rules."),
});

export type ValidateIdentificationInput = z.infer<typeof validateIdentificationInputSchema>;

export const validateIdentificationOutputSchema = z.object({
  overall_valid: z.boolean(),
  timeliness: z.object({
    day_45_deadline: z.string(),
    submission_date: z.string().nullable(),
    is_timely: z.boolean(),
    days_remaining_or_overdue: z.number().nullable(),
  }),
  property_count: z.number(),
  total_identified_fmv: z.number(),
  two_hundred_percent_cap: z.number(),
  rule_results: z.object({
    three_property_rule: z.object({
      passed: z.boolean(),
      detail: z.string(),
    }),
    two_hundred_percent_rule: z.object({
      passed: z.boolean(),
      headroom_or_overage_usd: z.number(),
      detail: z.string(),
    }),
    ninety_five_percent_exception: z.object({
      potentially_applicable: z.boolean(),
      planned_acquisition_fmv: z.number(),
      planned_acquisition_pct_of_identified: z.number(),
      detail: z.string(),
    }),
  }),
  fix_steps: z.array(z.string()),
  schedule_url: z.string(),
  disclaimer: z.string(),
});

export type ValidateIdentificationOutput = z.infer<typeof validateIdentificationOutputSchema>;

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function diffUtcDays(startIso: string, endIso: string): number {
  const [y1, m1, d1] = startIso.split("-").map(Number);
  const [y2, m2, d2] = endIso.split("-").map(Number);
  const t1 = Date.UTC(y1, m1 - 1, d1);
  const t2 = Date.UTC(y2, m2 - 1, d2);
  return Math.round((t2 - t1) / 86_400_000);
}

export function runValidateIdentification(input: ValidateIdentificationInput): ValidateIdentificationOutput {
  const day45 = addUtcDays(input.closing_date, 45);
  const subDate = input.identification_submission_date ?? null;
  const daysRemaining = subDate ? diffUtcDays(subDate, day45) : null;
  const isTimely = daysRemaining === null ? true : daysRemaining >= 0;

  const count = input.identified_properties.length;
  const totalFmv = round2(input.identified_properties.reduce((sum, p) => sum + p.fair_market_value, 0));
  const cap200 = round2(input.relinquished_sale_price * 2);
  const headroomOrOverage = round2(cap200 - totalFmv);

  const threePropPassed = count <= 3;
  const twoHundredPassed = totalFmv <= cap200;

  const plannedFmv = round2(
    input.identified_properties.filter((p) => p.planned_to_acquire).reduce((sum, p) => sum + p.fair_market_value, 0)
  );
  const plannedPct = totalFmv > 0 ? round2((plannedFmv / totalFmv) * 100) : 0;
  const ninetyFivePotentiallyApplicable = !threePropPassed && !twoHundredPassed && plannedPct >= 95;

  const ruleSatisfied = threePropPassed || twoHundredPassed || ninetyFivePotentiallyApplicable;
  const overallValid = isTimely && ruleSatisfied;

  const fixSteps: string[] = [];
  if (!isTimely && subDate) {
    fixSteps.push(
      `Submission date (${subDate}) is ${Math.abs(daysRemaining ?? 0)} day(s) AFTER the statutory Day-45 deadline (${day45}). IRS Day-45 deadlines are strictly enforced (no weekend/holiday extensions unless an IRS disaster postponement applies). Consult your CPA immediately.`
    );
  }
  if (!threePropPassed && !twoHundredPassed) {
    const overage = round2(totalFmv - cap200);
    fixSteps.push(
      `List fails both the 3-Property Rule (${count} properties > 3) and the 200% Rule (total FMV $${totalFmv.toLocaleString("en-US")} exceeds the 200% cap of $${cap200.toLocaleString("en-US")} by $${overage.toLocaleString("en-US")}).`
    );
    fixSteps.push(
      `Option A (Cleanest): Trim the written identification list to at most 3 properties on or before ${day45} — under the 3-Property Rule, aggregate value is unlimited.`
    );
    fixSteps.push(
      `Option B: Remove at least $${overage.toLocaleString("en-US")} of candidate FMV so the total identified FMV is at or below $${cap200.toLocaleString("en-US")} (200% Rule).`
    );
    if (ninetyFivePotentiallyApplicable) {
      fixSteps.push(
        `Option C (High Execution Risk): You plan to acquire ${plannedPct}% of the total identified FMV. Under the 95% Exception, if you actually close on at least 95% of the aggregate FMV of ALL identified properties by Day 180, the identification is valid — but losing a single deal can blow the entire exchange.`
      );
    } else {
      fixSteps.push(
        `Note on 95% Exception: Planned acquisitions cover only ${plannedPct}% of total identified FMV (must be >= 95% actually acquired by Day 180), so the 95% Exception will NOT save this list.`
      );
    }
  } else if (overallValid) {
    fixSteps.push(
      `Deliver the signed, unambiguous written identification (full street address or legal description) to your Qualified Intermediary on or before midnight on ${day45}.`
    );
  }

  return {
    overall_valid: overallValid,
    timeliness: {
      day_45_deadline: day45,
      submission_date: subDate,
      is_timely: isTimely,
      days_remaining_or_overdue: daysRemaining,
    },
    property_count: count,
    total_identified_fmv: totalFmv,
    two_hundred_percent_cap: cap200,
    rule_results: {
      three_property_rule: {
        passed: threePropPassed,
        detail: threePropPassed
          ? `PASS — ${count} property(ies) identified (limit is 3 without regard to fair market value).`
          : `FAIL — ${count} properties identified (exceeds the 3-property limit).`,
      },
      two_hundred_percent_rule: {
        passed: twoHundredPassed,
        headroom_or_overage_usd: headroomOrOverage,
        detail: twoHundredPassed
          ? `PASS — Total identified FMV ($${totalFmv.toLocaleString("en-US")}) is within the 200% cap ($${cap200.toLocaleString("en-US")}) with $${headroomOrOverage.toLocaleString("en-US")} headroom.`
          : `FAIL — Total identified FMV ($${totalFmv.toLocaleString("en-US")}) exceeds the 200% cap ($${cap200.toLocaleString("en-US")}) by $${Math.abs(headroomOrOverage).toLocaleString("en-US")}.`,
      },
      ninety_five_percent_exception: {
        potentially_applicable: ninetyFivePotentiallyApplicable,
        planned_acquisition_fmv: plannedFmv,
        planned_acquisition_pct_of_identified: plannedPct,
        detail: ninetyFivePotentiallyApplicable
          ? `POTENTIALLY APPLICABLE (HIGH RISK) — Planned acquisitions represent ${plannedPct}% of total identified FMV (>= 95%), but you must actually close on >= 95% by Day 180 or the entire identification fails.`
          : `NOT SATISFIED — Planned acquisitions represent ${plannedPct}% of total identified FMV (below 95% threshold).`,
      },
    },
    fix_steps: fixSteps,
    schedule_url: buildScheduleUrl({ campaign: "validate_1031_identification" }),
    disclaimer: STANDARD_DISCLAIMER,
  };
}
