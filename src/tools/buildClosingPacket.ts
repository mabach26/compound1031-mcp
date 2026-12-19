import { z } from "zod";
import { COMPOUND_BRAND, STANDARD_DISCLAIMER, buildScheduleUrl } from "../compliance.js";
import { lookupState1031Rule } from "../data/states.js";
import { addUtcDays } from "./calculateScenario.js";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const buildClosingPacketInputSchema = z.object({
  role: z
    .enum(["seller", "broker", "title_escrow", "cpa"])
    .describe("Recipient role for the operational closing-readiness packet."),
  relinquished_state: z
    .string()
    .min(2)
    .optional()
    .describe("Optional US state or DC of the relinquished property to embed state-specific withholding forms and alerts."),
  closing_date: z
    .string()
    .regex(ISO_DATE_RE, "Use ISO format YYYY-MM-DD.")
    .optional()
    .describe("Optional target closing date (YYYY-MM-DD) to compute concrete pre-closing and post-closing milestone dates."),
  has_existing_mortgage: z
    .boolean()
    .default(true)
    .describe("True if an existing mortgage/lien will be paid off at relinquished closing."),
});

export type BuildClosingPacketInput = z.infer<typeof buildClosingPacketInputSchema>;

export const buildClosingPacketOutputSchema = z.object({
  role: z.enum(["seller", "broker", "title_escrow", "cpa"]),
  packet_title: z.string(),
  milestones: z.array(
    z.object({
      phase: z.string(),
      target_date: z.string().nullable(),
      action: z.string(),
    })
  ),
  required_documents: z.array(z.string()),
  psa_cooperation_clause_guidance: z.string(),
  assignment_and_notice_steps: z.array(z.string()),
  wire_and_settlement_checklist: z.array(z.string()),
  state_withholding_alert: z.string().nullable(),
  schedule_url: z.string(),
  disclaimer: z.string(),
});

export type BuildClosingPacketOutput = z.infer<typeof buildClosingPacketOutputSchema>;

const ROLE_DOCS: Record<BuildClosingPacketInput["role"], string[]> = {
  seller: [
    "Fully executed Purchase & Sale Agreement (PSA) and all addenda (showing exact legal vesting).",
    "Executed Qualified Intermediary (QI) Exchange Agreement signed BEFORE closing.",
    "Assignment of Purchase & Sale Agreement (Relinquished Property) + written Notice of Assignment signed by buyer.",
    "Current title commitment / preliminary title report confirming exact taxpayer vesting.",
    "Prior-year tax depreciation schedule and basis records (for CPA Form 8824 preparation).",
  ],
  broker: [
    "Executed PSA with 1031 cooperation clause allowing assignment to a Qualified Intermediary at no extra cost/liability to buyer.",
    "Title/escrow officer contact details and file number introduced to the QI at least 7–10 business days before closing.",
    "Preliminary settlement statement (ALTA / HUD-1) routed to QI for review before seller signs.",
    "Replacement property target pipeline started early to beat the strict 45-day identification window.",
  ],
  title_escrow: [
    "QI Exchange Agreement, Assignment of PSA, and Notice of Assignment (acknowledged by buyer prior to funding).",
    "Updated ALTA Settlement Statement reflecting net exchange proceeds payable directly to the Qualified Intermediary (zero cash disbursement to seller unless intentional taxable boot).",
    "QI wire instructions verified through out-of-band callback verification per title company wire-fraud protocol.",
    "State nonresident/real estate withholding exemption certificate or form (if applicable in relinquished state) finalized prior to deed recording.",
    "Confirm seller's deed conveys directly from seller to buyer (direct deeding) while exchange rights are assigned to the QI.",
  ],
  cpa: [
    "Historical purchase closing statement, capital improvement receipts, and accumulated depreciation schedule to verify adjusted basis.",
    "Entity & same-taxpayer review (confirm exact EIN/SSN vesting matches between relinquished and replacement properties).",
    "Check IRS tax-return due-date rule if closing occurs in Q4 (prepare Form 4868 / Form 7004 extension if Day 180 falls after the original filing date).",
    "State closing withholding exemption form review + interstate clawback tracking plan (e.g., CA FTB 3840, OR-24).",
    "IRS Form 8824 (Like-Kind Exchanges) workpapers for the tax year in which the relinquished property closes.",
  ],
};

export function runBuildClosingPacket(input: BuildClosingPacketInput): BuildClosingPacketOutput {
  const stateRule = input.relinquished_state ? lookupState1031Rule(input.relinquished_state) : undefined;
  if (input.relinquished_state && !stateRule) {
    throw new Error(
      `Unrecognized relinquished_state "${input.relinquished_state}". Pass a valid 2-letter US code (e.g., "CA", "CO", "TX") or full state name.`
    );
  }

  const cd = input.closing_date ?? null;
  const milestones = [
    {
      phase: "10–14 days before closing",
      target_date: cd ? addUtcDays(cd, -14) : null,
      action:
        "Engage Qualified Intermediary, verify same-taxpayer vesting on title commitment, and introduce QI to title/escrow and CPA.",
    },
    {
      phase: "5–7 days before closing",
      target_date: cd ? addUtcDays(cd, -7) : null,
      action:
        "Execute Exchange Agreement, Assignment of PSA, and deliver written Notice of Assignment to buyer; finalize any state withholding exemption forms.",
    },
    {
      phase: "1–2 days before closing",
      target_date: cd ? addUtcDays(cd, -2) : null,
      action:
        "Review draft ALTA settlement statement to verify only qualifying exchange expenses are deducted and net proceeds route directly to QI.",
    },
    {
      phase: "Day 0 — Relinquished closing",
      target_date: cd,
      action:
        "Close sale; escrow wires net exchange proceeds directly to QI (seller must NEVER receive or control proceeds).",
    },
    {
      phase: "Day 45 — Identification deadline",
      target_date: cd ? addUtcDays(cd, 45) : null,
      action:
        "Deliver signed, unambiguous written replacement property identification to QI on or before midnight (3-Property, 200%, or 95% Rule).",
    },
    {
      phase: "Day 180 — Completion deadline",
      target_date: cd ? addUtcDays(cd, 180) : null,
      action:
        "Close on identified replacement property(ies) — or by the tax return due date for the closing year if earlier unless a timely extension is filed.",
    },
  ];

  const wireChecklist = [
    "Net exchange proceeds must wire directly from closing/escrow to the Qualified Intermediary — never to the seller, broker, or an unapproved account.",
    "Verify wire instructions independently before initiating funds transfer to prevent wire fraud.",
    "Scrub the ALTA settlement statement for non-exchange items (prorated rents, security deposits, HOA arrears, lender fees unrelated to sale) that can create accidental taxable boot if paid out of exchange proceeds.",
    input.has_existing_mortgage
      ? "Confirm existing mortgage payoff is reflected cleanly on the ALTA; remind seller that equal or greater debt (or equivalent new cash) is required on the replacement acquisition to avoid mortgage boot."
      : "Confirm property is free and clear of debt; 100% of net sale proceeds should route to the QI for full tax deferral.",
    `Forward exchange fee context: ${COMPOUND_BRAND.forwardExchangeFeeDisplay} (${COMPOUND_BRAND.guarantee}) ${COMPOUND_BRAND.bankStatement}`,
  ];

  const stateAlert = stateRule
    ? stateRule.withholdingAtClosing !== "no"
      ? `${stateRule.name} (${stateRule.code}) closing withholding alert: ${stateRule.withholdingSummary} Key forms: ${stateRule.keyForms.join(", ") || "Confirm with title/CPA"}. Guide: ${stateRule.guideUrl}`
      : `${stateRule.name} (${stateRule.code}): ${stateRule.withholdingSummary} Transfer tax note: ${stateRule.transferTaxNote} Guide: ${stateRule.guideUrl}`
    : null;

  const roleLabels: Record<BuildClosingPacketInput["role"], string> = {
    seller: "Seller / Exchanger",
    broker: "Real Estate Broker / Agent",
    title_escrow: "Title & Escrow Closer",
    cpa: "CPA / Tax Advisor",
  };

  return {
    role: input.role,
    packet_title: `Compound 1031 Closing-Readiness Packet — ${roleLabels[input.role]}${stateRule ? ` (${stateRule.name})` : ""}`,
    milestones,
    required_documents: ROLE_DOCS[input.role],
    psa_cooperation_clause_guidance:
      "Ensure the Purchase & Sale Agreement permits assignment of seller's rights (but not obligations) to a Qualified Intermediary for an IRC §1031 tax-deferred exchange, with buyer agreeing to acknowledge written Notice of Assignment at no additional cost, delay, or liability to buyer. Have real estate counsel approve exact contract wording.",
    assignment_and_notice_steps: [
      "1. Seller and QI execute the Exchange Agreement and Assignment of Purchase & Sale Agreement prior to closing.",
      "2. Written Notice of Assignment is delivered to and acknowledged by the buyer prior to transfer of title.",
      "3. Title transfers via direct deeding from seller to buyer (avoiding double transfer taxes while preserving safe-harbor QI assignment under Treas. Reg. §1.1031(k)-1(g)(4)).",
      "4. Closing agent wires net exchange proceeds directly to QI upon closing.",
    ],
    wire_and_settlement_checklist: wireChecklist,
    state_withholding_alert: stateAlert,
    schedule_url: buildScheduleUrl({
      campaign: "build_closing_readiness_packet",
      role: input.role,
      state: stateRule?.code,
    }),
    disclaimer: STANDARD_DISCLAIMER,
  };
}
