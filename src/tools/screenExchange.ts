import { z } from "zod";
import { STANDARD_DISCLAIMER, buildScheduleUrl } from "../compliance.js";

export const screenExchangeInputSchema = z.object({
  holding_purpose: z
    .enum(["investment_or_business", "primary_residence", "mixed_use", "fix_and_flip_or_dealer", "second_home_personal"])
    .describe("Primary use of the relinquished property being sold."),
  already_closed: z
    .boolean()
    .default(false)
    .describe("True if the relinquished property sale has already closed and proceeds were disbursed or made available to the seller."),
  relinquished_owner_entity: z
    .enum(["individual", "single_member_llc_disregarded", "multi_member_llc_partnership", "s_corp", "c_corp", "revocable_living_trust", "irrevocable_trust", "tenancy_in_common"])
    .describe("Taxpayer entity currently holding title to the relinquished property."),
  replacement_owner_entity: z
    .enum(["same_as_relinquished", "individual", "single_member_llc_disregarded", "multi_member_llc_partnership", "s_corp", "c_corp", "revocable_living_trust", "irrevocable_trust", "tenancy_in_common"])
    .default("same_as_relinquished")
    .describe("Intended taxpayer entity that will take title to the replacement property."),
  partnership_drop_and_swap_planned: z
    .boolean()
    .default(false)
    .describe("True if partners/members in a multi-member LLC or partnership plan to split up, cash out some partners, or distribute TIC deeds around closing."),
  involves_related_party: z
    .boolean()
    .default(false)
    .describe("True if buying replacement property from or selling relinquished property to a related party under IRC §267(b) or §707(b) (e.g., family member or controlled entity)."),
  is_foreign_seller_firpta: z
    .boolean()
    .default(false)
    .describe("True if the seller is a foreign person subject to FIRPTA (IRC §1445) withholding."),
  exchange_structure: z
    .enum(["forward", "reverse", "improvement_build_to_suit"])
    .default("forward")
    .describe("Desired exchange structure: standard forward (sell first, buy second), reverse (buy first), or improvement/build-to-suit."),
  months_held: z
    .number()
    .min(0)
    .optional()
    .describe("Approximate number of months the relinquished property has been held for investment or business use."),
  property_location_us: z
    .boolean()
    .default(true)
    .describe("True if both relinquished and replacement properties are U.S. real property (foreign property is not like-kind to U.S. property)."),
});

export type ScreenExchangeInput = z.infer<typeof screenExchangeInputSchema>;

export interface ScreeningFinding {
  code: string;
  severity: "fatal" | "high" | "caution" | "clear";
  title: string;
  explanation: string;
  next_action: string;
  irc_reference: string;
}

export const screenExchangeOutputSchema = z.object({
  overall_status: z.enum(["fatal_blocker", "high_risk_needs_structuring", "proceed_with_caution", "clear_to_proceed"]),
  eligible_for_compound1031_forward_exchange: z.boolean(),
  findings: z.array(
    z.object({
      code: z.string(),
      severity: z.enum(["fatal", "high", "caution", "clear"]),
      title: z.string(),
      explanation: z.string(),
      next_action: z.string(),
      irc_reference: z.string(),
    })
  ),
  recommended_next_steps: z.array(z.string()),
  schedule_url: z.string(),
  disclaimer: z.string(),
});

export type ScreenExchangeOutput = z.infer<typeof screenExchangeOutputSchema>;

function isSameTaxpayerMatch(
  rel: ScreenExchangeInput["relinquished_owner_entity"],
  rep: ScreenExchangeInput["replacement_owner_entity"]
): "match" | "disregarded_ok" | "mismatch" {
  if (rep === "same_as_relinquished" || rel === rep) return "match";
  const individualGroup = new Set(["individual", "single_member_llc_disregarded", "revocable_living_trust"]);
  if (individualGroup.has(rel) && individualGroup.has(rep)) return "disregarded_ok";
  return "mismatch";
}

export function runScreenExchange(input: ScreenExchangeInput): ScreenExchangeOutput {
  const findings: ScreeningFinding[] = [];

  // 1. Already closed / constructive receipt
  if (input.already_closed) {
    findings.push({
      code: "CONSTRUCTIVE_RECEIPT_ALREADY_CLOSED",
      severity: "fatal",
      title: "Sale already closed — constructive receipt bars a 1031 exchange",
      explanation:
        "Once a relinquished property sale closes and proceeds are disbursed or made available to the seller without a Qualified Intermediary (QI) in place prior to closing, constructive receipt occurs and a 1031 exchange cannot be retroactively created.",
      next_action:
        "Do not attempt to fund an exchange post-closing. Consult your CPA on tax-year planning or other statutory deferral options.",
      irc_reference: "Treas. Reg. §1.1031(k)-1(f) & (g)",
    });
  }

  // 2. US vs Foreign real property
  if (!input.property_location_us) {
    findings.push({
      code: "FOREIGN_REAL_PROPERTY_NOT_LIKE_KIND",
      severity: "fatal",
      title: "U.S. and foreign real property are not like-kind",
      explanation:
        "Real property located in the United States and real property located outside the United States are not like-kind under IRC §1031(h).",
      next_action:
        "Confirm both relinquished and replacement properties are located within the United States (or U.S. territories treated as U.S. under specific rules) with a tax attorney.",
      irc_reference: "IRC §1031(h)",
    });
  }

  // 3. Holding purpose
  if (input.holding_purpose === "primary_residence") {
    findings.push({
      code: "PRIMARY_RESIDENCE_NOT_1031",
      severity: "fatal",
      title: "Primary residence does not qualify for IRC §1031",
      explanation:
        "IRC §1031 applies only to real property held for productive use in a trade or business or for investment — not a personal primary residence.",
      next_action:
        "Review IRC §121 (primary residence exclusion) with your CPA. If the property has a genuine business/rental portion, re-screen as mixed_use.",
      irc_reference: "IRC §1031(a)(1); IRC §121",
    });
  } else if (input.holding_purpose === "fix_and_flip_or_dealer") {
    findings.push({
      code: "DEALER_PROPERTY_EXCLUDED",
      severity: "fatal",
      title: "Fix-and-flip / dealer inventory is excluded from IRC §1031",
      explanation:
        "Property held primarily for sale (inventory/dealer property, short-term flips) is explicitly excluded from tax-deferred exchange treatment.",
      next_action:
        "Have a real estate tax attorney evaluate whether facts and holding history genuinely support investment intent rather than dealer status.",
      irc_reference: "IRC §1031(a)(2)",
    });
  } else if (input.holding_purpose === "mixed_use") {
    findings.push({
      code: "MIXED_USE_ALLOCATION_REQUIRED",
      severity: "caution",
      title: "Mixed-use property requires basis and gain allocation",
      explanation:
        "Only the investment or business-use portion qualifies for IRC §1031 tax deferral; the personal-use portion may separately qualify under IRC §121 (see Rev. Proc. 2005-14).",
      next_action:
        "Have your CPA calculate the exact investment vs. personal allocation before closing so escrow wires only the qualifying investment portion to the QI.",
      irc_reference: "Rev. Proc. 2005-14; IRC §1031 & §121",
    });
  } else if (input.holding_purpose === "second_home_personal") {
    findings.push({
      code: "SECOND_HOME_SAFE_HARBOR_CHECK",
      severity: "high",
      title: "Second home must satisfy investment-intent safe harbor",
      explanation:
        "Vacation or second homes used primarily for personal enjoyment do not automatically qualify. Rev. Proc. 2008-16 provides a safe harbor requiring 24 months of ownership, fair-market rentals of at least 14 days per 12-month period, and limited personal use (greater of 14 days or 10% of rented days).",
      next_action:
        "Document rental history and personal-use days with your CPA against Rev. Proc. 2008-16 before relying on 1031 deferral.",
      irc_reference: "Rev. Proc. 2008-16",
    });
  }

  // 4. Short holding period caution
  if (input.months_held !== undefined && input.months_held < 12 && input.holding_purpose === "investment_or_business") {
    findings.push({
      code: "SHORT_HOLDING_PERIOD_SCRUTINY",
      severity: "caution",
      title: "Holding period under 12 months increases IRS intent scrutiny",
      explanation:
        "IRC §1031 has no statutory minimum holding period, but holding for less than 12–24 months can draw IRS scrutiny over whether the property was held for investment rather than resale.",
      next_action:
        "Document clear investment intent (leases, operating statements, unsolicited offer or changed circumstances) with your CPA.",
      irc_reference: "IRC §1031(a)(1)",
    });
  }

  // 5. Same-taxpayer & entity continuity
  const entityMatch = isSameTaxpayerMatch(input.relinquished_owner_entity, input.replacement_owner_entity);
  if (entityMatch === "mismatch") {
    findings.push({
      code: "SAME_TAXPAYER_ENTITY_MISMATCH",
      severity: "high",
      title: "Same-taxpayer requirement risk between relinquished and replacement entities",
      explanation: `The taxpayer selling (${input.relinquished_owner_entity}) and the taxpayer buying (${input.replacement_owner_entity}) appear to be different tax reporting entities. Under IRC §1031, the same taxpayer that sells the relinquished property must acquire the replacement property.`,
      next_action:
        "Align title vesting before closing (e.g., use a single-member disregarded LLC owned by the exact same taxpayer) and confirm with your real estate tax attorney.",
      irc_reference: "IRC §1031(a)(1)",
    });
  } else if (entityMatch === "disregarded_ok") {
    findings.push({
      code: "DISREGARDED_ENTITY_TITLE_NOTE",
      severity: "caution",
      title: "Disregarded entity / revocable trust title shift — verify tax classification",
      explanation:
        "Switching between an individual, a single-member LLC disregarded for federal tax purposes, and a revocable grantor trust generally preserves the same taxpayer, provided the entity has not elected corporate/partnership treatment and lender/state rules align.",
      next_action:
        "Confirm single-member disregarded status (no Form 8832/2553 corporate election; watch community-property state rules for spousal LLCs) with your CPA before closing.",
      irc_reference: "Treas. Reg. §301.7701-3; Rev. Rul. 2004-86",
    });
  }

  // 6. Partnership drop-and-swap
  if (input.partnership_drop_and_swap_planned || input.relinquished_owner_entity === "multi_member_llc_partnership") {
    findings.push({
      code: input.partnership_drop_and_swap_planned ? "PARTNERSHIP_DROP_AND_SWAP_HIGH_RISK" : "MULTI_MEMBER_LLC_PARTNERSHIP_CHECK",
      severity: input.partnership_drop_and_swap_planned ? "high" : "caution",
      title: input.partnership_drop_and_swap_planned
        ? "Partnership drop-and-swap requires early tax counsel before PSA signing"
        : "Multi-member LLC / partnership must exchange at the entity level unless restructured early",
      explanation:
        "Partnership interests themselves are excluded from IRC §1031. If partners want to go separate ways (some cashing out, some exchanging), a last-minute 'drop-and-swap' into Tenancy-in-Common (TIC) deeds right before closing draws heightened IRS and state (especially California FTB) scrutiny.",
      next_action:
        "Engage a real estate tax attorney well ahead of signing the PSA to evaluate entity-level exchange, partnership-installment-note redemption, or properly seasoned TIC restructuring.",
      irc_reference: "IRC §1031(a)(2)(D); Rev. Proc. 2002-22",
    });
  }

  // 7. Related party
  if (input.involves_related_party) {
    findings.push({
      code: "RELATED_PARTY_IRC_1031F",
      severity: "high",
      title: "Related-party transaction triggers IRC §1031(f) two-year holding & basis-shifting rules",
      explanation:
        "Exchanging with a related party (IRC §267(b) or §707(b)) is subject to strict anti-abuse rules. Buying replacement property from a related party via a QI generally disqualifies deferral unless the related party is also completing a 1031 exchange (Rev. Rul. 2002-83). Selling to a related party requires both parties to hold for 2 years.",
      next_action:
        "Have tax counsel review the exact relationship and structure under IRC §1031(f) and Form 8824 Part II before opening escrow.",
      irc_reference: "IRC §1031(f); Rev. Rul. 2002-83",
    });
  }

  // 8. FIRPTA
  if (input.is_foreign_seller_firpta) {
    findings.push({
      code: "FIRPTA_WITHHOLDING_COORDINATION",
      severity: "high",
      title: "Foreign seller triggers FIRPTA (15%) withholding unless exemption/certificate is obtained",
      explanation:
        "Under IRC §1445, buyers must generally withhold 15% of the amount realized from a foreign seller. In a delayed 1031 exchange, a standard notice of nonrecognition does NOT eliminate FIRPTA withholding unless the exchange is simultaneous or an IRS Form 8288-B withholding certificate is timely filed.",
      next_action:
        "Engage a FIRPTA-experienced tax attorney immediately to prepare Form 8288-B and coordinate escrow holdback before closing.",
      irc_reference: "IRC §1445; Treas. Reg. §1.1445-2(d)(2)",
    });
  }

  // 9. Reverse / Improvement structure
  const isForward = input.exchange_structure === "forward";
  if (!isForward) {
    findings.push({
      code: "COMPLEX_EXCHANGE_STRUCTURE_SCOPE",
      severity: "high",
      title: `${input.exchange_structure === "reverse" ? "Reverse" : "Improvement / build-to-suit"} exchange requires Exchange Accommodation Titleholder (EAT) structuring`,
      explanation:
        "Reverse and improvement exchanges require an Exchange Accommodation Titleholder (EAT) under Rev. Proc. 2000-37 and carry higher legal, lender, and title complexity. Compound 1031's standard $1,195 flat-fee website workflow covers forward delayed exchanges.",
      next_action:
        "Schedule a consultation at https://compound1031.com/schedule before signing the acquisition contract or closing either leg so we can advise on structure and options.",
      irc_reference: "Rev. Proc. 2000-37",
    });
  }

  if (findings.length === 0) {
    findings.push({
      code: "NO_BLOCKERS_DETECTED",
      severity: "clear",
      title: "No statutory deal-killers detected on initial screen",
      explanation:
        "Based on the inputs provided, this appears to be a standard forward IRC §1031 tax-deferred exchange candidate.",
      next_action:
        "Run calculate_1031_scenario for exact reinvestment targets and deadlines, check_state_1031_rules for closing withholding, and set up the QI before closing.",
      irc_reference: "IRC §1031(a)",
    });
  }

  const hasFatal = findings.some((f) => f.severity === "fatal");
  const hasHigh = findings.some((f) => f.severity === "high");
  const hasCaution = findings.some((f) => f.severity === "caution");

  const overall_status: ScreenExchangeOutput["overall_status"] = hasFatal
    ? "fatal_blocker"
    : hasHigh
      ? "high_risk_needs_structuring"
      : hasCaution
        ? "proceed_with_caution"
        : "clear_to_proceed";

  const eligible_for_compound1031_forward_exchange = !hasFatal && isForward;

  const recommended_next_steps = hasFatal
    ? [
        "Resolve or confirm the fatal blocker(s) with a qualified real estate tax attorney or CPA before taking exchange steps.",
      ]
    : [
        "Ensure the Qualified Intermediary (QI) is engaged and exchange documents are signed BEFORE the relinquished property closes.",
        "Run calculate_1031_scenario to verify net equity, debt replacement, boot exposure, and Day-45 / Day-180 deadlines.",
        "Run check_state_1031_rules for the relinquished property state to flag closing withholding forms early.",
        `Book a principal-led exchange review at ${buildScheduleUrl({ campaign: "screen_1031_exchange" })}.`,
      ];

  return {
    overall_status,
    eligible_for_compound1031_forward_exchange,
    findings,
    recommended_next_steps,
    schedule_url: buildScheduleUrl({ campaign: "screen_1031_exchange" }),
    disclaimer: STANDARD_DISCLAIMER,
  };
}
