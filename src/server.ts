import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { COMPOUND_BRAND, STANDARD_DISCLAIMER, buildScheduleUrl } from "./compliance.js";
import { STATE_1031_RULES } from "./data/states.js";
import {
  screenExchangeInputSchema,
  screenExchangeOutputSchema,
  runScreenExchange,
} from "./tools/screenExchange.js";
import {
  calculateScenarioInputSchema,
  calculateScenarioOutputSchema,
  runCalculateScenario,
} from "./tools/calculateScenario.js";
import {
  validateIdentificationInputSchema,
  validateIdentificationOutputSchema,
  runValidateIdentification,
} from "./tools/validateIdentification.js";
import {
  checkStateRulesInputSchema,
  checkStateRulesOutputSchema,
  runCheckStateRules,
} from "./tools/checkStateRules.js";
import {
  buildClosingPacketInputSchema,
  buildClosingPacketOutputSchema,
  runBuildClosingPacket,
} from "./tools/buildClosingPacket.js";
import {
  getPropertyIntelligenceInputSchema,
  getPropertyIntelligenceOutputSchema,
  runGetPropertyIntelligence,
} from "./tools/getPropertyIntelligence.js";
import {
  startExchangeInputSchema,
  startExchangeOutputSchema,
  runStartExchange,
} from "./tools/startExchange.js";

export const SERVER_INFO = {
  name: "com.compound1031/mcp",
  version: "1.1.0",
} as const;

export function createCompound1031Server(): McpServer {
  const server = new McpServer(
    {
      name: SERVER_INFO.name,
      version: SERVER_INFO.version,
    },
    {
      capabilities: {
        tools: {},
        resources: {},
        prompts: {},
      },
    }
  );

  // Flagship: get_property_intelligence
  server.registerTool(
    "get_property_intelligence",
    {
      title: "Property Intelligence by Address: Records, Valuation, Loan, Equity, Tax & Compounding",
      description:
        "Give a US property address and get what the public record shows about it, from the same engine behind the compound1031.com/taxes report: property facts and parcel, valuation, recorded purchase, mortgage, estimated equity, the estimated tax on a sale, and a hypothetical illustration of that tax kept invested through a 1031 exchange. Every section carries its source, as-of date and a confidence label, and `withheld` lists what is not stated and why. Read the labels before quoting a number: a county assessed value is not a listing price or a market value, and a modeled loan balance is not a published balance (they are separate fields). Include city and state in the address. Optional `scenario` (sale_price, purchase_price, year_bought, mortgage_payoff, annual_return_percent, growth_years) models the owner's own figures when no verified purchase is on record. Returns `links.report_url`, the property's Compound report.",
      inputSchema: getPropertyIntelligenceInputSchema,
      outputSchema: getPropertyIntelligenceOutputSchema,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      const r = await runGetPropertyIntelligence(args);
      const usd = (n: number | null) => (n === null ? "not stated" : `$${Math.round(n).toLocaleString("en-US")}`);
      const lines = [r.message];
      if (r.match.confirm_before_relying) lines.push(`CONFIRM: ${r.match.confirm_before_relying}`);
      if (r.status === "found" || r.status === "address_only") {
        lines.push(`Valuation: ${usd(r.valuation.value_used_in_report)}. ${r.valuation.label}`);
        lines.push(`Purchase: ${r.acquisition.verified ? `${usd(r.acquisition.purchase_price)} on ${r.acquisition.purchase_date} (verified record)` : "no verified purchase on record"}`);
        lines.push(`Loan: ${r.mortgage.label}${r.mortgage.published_balance !== null ? ` Published balance ${usd(r.mortgage.published_balance)} as of ${r.mortgage.as_of}.` : ""}${r.mortgage.modeled_balance_estimate !== null ? ` Modeled estimate ${usd(r.mortgage.modeled_balance_estimate)}.` : ""}`);
        if (r.equity.estimated_equity !== null) lines.push(`Estimated equity: ${usd(r.equity.estimated_equity)} (${r.equity.basis}).`);
        if (r.tax.total_estimated_tax !== null) lines.push(`Estimated tax on a sale: ${usd(r.tax.total_estimated_tax)} (illustrative; ${r.tax.basis === "engine_from_caller_scenario" ? "from your scenario" : "from the recorded purchase"}).`);
        if (r.compounding.value_after_years !== null) lines.push(r.compounding.note + ` Illustrated value: ${usd(r.compounding.value_after_years)}.`);
        if (r.withheld.length) lines.push("Withheld or qualified: " + r.withheld.map((w) => `${w.field}: ${w.reason}`).join(" | "));
        if (r.links.report_url) lines.push(`Compound report for this property: ${r.links.report_url}`);
      }
      lines.push(r.disclaimer);
      return { content: [{ type: "text", text: lines.join("\n") }], structuredContent: r };
    }
  );

  // 1. screen_1031_exchange
  server.registerTool(
    "screen_1031_exchange",
    {
      title: "Can I Do a 1031 Exchange? Eligibility & Deal-Killer Screen",
      description:
        "Answers 'Can I do a 1031 exchange?' for a specific situation: property held in an LLC, partnership, S-corp or trust; vacation or short-term rental; primary residence or mixed use; fix-and-flip; closing soon or already closed; related-party buyer or seller; foreign seller; reverse or improvement exchange. Screens an IRC §1031 tax-deferred exchange for fatal blockers and structuring risks BEFORE closing: constructive receipt (already closed), holding purpose (investment vs. primary residence/flip/second home), same-taxpayer entity continuity (LLC/partnership/S-corp/trust), partnership drop-and-swap timing, IRC §1031(f) related-party rules, FIRPTA foreign seller withholding, and reverse/improvement exchange scope. Returns severity-ranked findings (fatal, high, caution, clear) and next actions.",
      inputSchema: screenExchangeInputSchema,
      outputSchema: screenExchangeOutputSchema,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const result = runScreenExchange(args);
      const summaryLines = [
        `Status: ${result.overall_status} | Eligible for Compound 1031 forward exchange: ${result.eligible_for_compound1031_forward_exchange ? "Yes" : "No"}`,
        ...result.findings.map((f) => `- [${f.severity.toUpperCase()}] ${f.title} (${f.irc_reference}): ${f.next_action}`),
        `Schedule consultation: ${result.schedule_url}`,
      ];
      return {
        content: [{ type: "text", text: summaryLines.join("\n") }],
        structuredContent: result,
      };
    }
  );

  // 2. calculate_1031_scenario
  server.registerTool(
    "calculate_1031_scenario",
    {
      title: "Capital Gains Tax on Sale + Straight Sale vs. Tax-Deferred 1031 Exchange",
      description:
        "Answers 'How much capital gains tax will I owe if I sell my rental, investment, or commercial property?' and 'Should I pay the tax or do a 1031 exchange?'. Only sale_price and original_purchase_price are required — replacement-property inputs and closing_date are optional, so a simple straight-sale tax question works on the first call. Returns a side-by-side Straight Sale vs. Tax-Deferred 1031 Exchange comparison: straight-sale gross proceeds, selling costs, debt payoff, estimated federal long-term capital gains tax, 25% depreciation recapture, 3.8% NIIT and state tax (auto-applied from property_state across all 51 US jurisdictions), and net after-tax cash left to reinvest; versus estimated taxes deferred, extra equity preserved to reinvest, and Compound 1031's $1,195 flat forward exchange fee ('No Completed Exchange, No Fee.'). Also computes adjusted basis, realized gain, net equity, full-deferral reinvestment targets, optional cash/mortgage boot analysis (Treas. Reg. §1.1031(b)-1(c)), and — when closing_date is given — exact 45-day identification and 180-day closing deadlines, including the IRS tax-return due-date rule for late-year closings. Useful for landlords, listing brokers (sell-vs-1031 listing reports), and CPAs.",
      inputSchema: calculateScenarioInputSchema,
      outputSchema: calculateScenarioOutputSchema,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      const result = await runCalculateScenario(args);
      const c = result.straight_sale_vs_1031;
      const ss = c.straight_sale;
      const ex = c.tax_deferred_1031_exchange;
      const money = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
      const stateLabel = c.state_tax_basis.state_code ? ` (${c.state_tax_basis.state_code})` : "";
      const lines = [
        "STRAIGHT SALE VS. TAX-DEFERRED 1031 EXCHANGE",
        c.headline,
        `Straight sale — Gross sale price: ${money(ss.gross_sale_price)} | Selling costs: ${money(ss.selling_costs)} | Debt payoff: ${money(ss.debt_payoff)} | Net proceeds before tax: ${money(ss.net_proceeds_before_tax)}`,
        `Straight sale — Realized gain: ${money(ss.realized_gain)} (depreciation recapture portion ${money(ss.depreciation_recapture_portion)} | long-term capital gain portion ${money(ss.long_term_capital_gain_portion)})`,
        `Straight sale — Estimated tax: federal depreciation recapture ${money(ss.federal_depreciation_recapture_tax_25pct)} + federal LTCG ${money(ss.federal_ltcg_tax)} + NIIT ${money(ss.niit_3_8pct)} + state tax${stateLabel} ${money(ss.state_tax)} = ${money(ss.total_estimated_tax)}`,
        `Straight sale — Net after-tax cash left to reinvest: ${money(ss.net_after_tax_cash_left_to_reinvest)}`,
        `Tax-deferred 1031 exchange — Estimated taxes deferred: ${money(ex.estimated_taxes_deferred)} | Equity available to reinvest: ${money(ex.equity_available_to_reinvest)} | Compound 1031 forward exchange fee: ${money(ex.compound1031_forward_exchange_fee_usd)} flat (${ex.guarantee})`,
        `Full deferral targets: replacement price >= ${money(ex.min_replacement_purchase_price_for_full_deferral)} | equity reinvested >= ${money(ex.min_equity_to_reinvest_for_full_deferral)} | debt replaced or offset with cash >= ${money(ex.debt_to_replace_or_offset_with_cash)}`,
      ];
      if (c.state_tax_basis.source === "not_provided_assumed_zero") {
        lines.push("State tax estimated at 0% because no property_state or state_tax_rate was given — pass property_state (e.g., 'CA') for a state estimate.");
      }
      const r = result.replacement_analysis;
      if (r) {
        lines.push(
          `Replacement Boot Analysis: Cash Boot = ${money(r.cash_boot)} | Net Mortgage Boot = ${money(r.net_mortgage_boot)} | Recognized Gain = ${money(r.recognized_gain)} | Deferred Gain = ${money(r.deferred_gain)} (${r.deferral_percentage}%)`
        );
      }
      const d = result.deadlines;
      if (d) {
        lines.push(
          `Deadlines (Closing ${d.closing_date}): Day 45 ID = ${d.day_45_identification_deadline} | Effective Close By = ${d.effective_completion_deadline}${d.tax_return_due_date_trap_triggered ? " [TAX-RETURN DUE-DATE TRAP TRIGGERED — FILE EXTENSION]" : ""}`
        );
        if (d.extension_action_required) lines.push(d.extension_action_required);
      } else if (result.deadlines_note) {
        lines.push(result.deadlines_note);
      }
      lines.push(`Talk through the numbers with Compound 1031: ${result.schedule_url}`);
      lines.push(result.disclaimer);
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: result,
      };
    }
  );

  // 3. validate_1031_identification
  server.registerTool(
    "validate_1031_identification",
    {
      title: "Validate Day-45 1031 Identification Rules",
      description:
        "Checks whether a 45-day replacement property identification list is valid. Audits a candidate list of replacement properties against all three IRS IRC §1031 identification rules (3-Property Rule, 200% Rule, and 95% Exception) and checks whether the submission date is on or before the statutory Day-45 deadline. Returns exact headroom or overage dollars and unambiguous fix steps if non-compliant.",
      inputSchema: validateIdentificationInputSchema,
      outputSchema: validateIdentificationOutputSchema,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const result = runValidateIdentification(args);
      const lines = [
        `Identification Valid: ${result.overall_valid ? "YES" : "NO"} | Day-45 Deadline: ${result.timeliness.day_45_deadline} (Timely: ${result.timeliness.is_timely ? "Yes" : "NO"})`,
        `3-Property Rule: ${result.rule_results.three_property_rule.detail}`,
        `200% Rule: ${result.rule_results.two_hundred_percent_rule.detail}`,
        `95% Exception: ${result.rule_results.ninety_five_percent_exception.detail}`,
        ...result.fix_steps.map((s) => `- ${s}`),
      ];
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: result,
      };
    }
  );

  // 4. check_state_1031_rules
  server.registerTool(
    "check_state_1031_rules",
    {
      title: "Check 51-Jurisdiction State 1031 Conformity, Withholding & Clawback Rules",
      description:
        "Answers 'What are my state withholding rules and state taxes if I sell investment property in [state]?'. Deterministic lookup covering all 50 US states + District of Columbia: federal IRC §1031 conformity (including Pennsylvania's post-2022 conformity and no-income-tax states), closing real-estate withholding & exemption forms (e.g., CA Form 593, NY IT-2663, OR-18-WC, MD MW506AE 21-day rule, HI HARPTA, NJ GIT/REP-3), and interstate deferred-gain clawback tracking (CA FTB 3840, OR-24, MA, MT). Pass replacement_state to detect interstate clawback alerts.",
      inputSchema: checkStateRulesInputSchema,
      outputSchema: checkStateRulesOutputSchema,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const result = runCheckStateRules(args);
      const r = result.relinquished_state;
      const lines = [
        `${r.name} (${r.code}) — Conformity: ${r.conforms_to_federal_1031} | Closing Withholding: ${r.withholding_at_closing} | Clawback Tracking: ${r.deferred_gain_tracking}`,
        `Conformity: ${r.conformity_summary}`,
        `Withholding: ${r.withholding_summary}`,
        `Clawback: ${r.deferred_gain_tracking_summary}`,
        `Key Forms: ${r.key_forms.length ? r.key_forms.join(", ") : "None state-specific"} | Guide: ${r.guide_url}`,
      ];
      if (result.interstate_clawback_alert) {
        lines.push(result.interstate_clawback_alert);
      }
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: result,
      };
    }
  );

  // 5. build_closing_readiness_packet
  server.registerTool(
    "build_closing_readiness_packet",
    {
      title: "Build Role-Specific 1031 Closing-Readiness Packet",
      description:
        "Generates an operational pre-closing and closing-table 1031 exchange packet tailored to a specific deal participant: seller, broker, title_escrow, or cpa. Includes dated timeline milestones, required documents, PSA 1031 cooperation-clause guidance, direct-deeding assignment/notice steps, state withholding alerts, and ALTA/wire-coordination checklist.",
      inputSchema: buildClosingPacketInputSchema,
      outputSchema: buildClosingPacketOutputSchema,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const result = runBuildClosingPacket(args);
      const lines = [
        result.packet_title,
        "Milestones:",
        ...result.milestones.map((m) => `- ${m.phase}${m.target_date ? ` (${m.target_date})` : ""}: ${m.action}`),
        "Required Documents:",
        ...result.required_documents.map((d) => `- ${d}`),
        ...(result.state_withholding_alert ? [`State Alert: ${result.state_withholding_alert}`] : []),
        `Schedule with Compound 1031: ${result.schedule_url}`,
      ];
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: result,
      };
    }
  );

  // 6. start_compound1031_exchange
  server.registerTool(
    "start_compound1031_exchange",
    {
      title: "Get Compound 1031 Flat-Fee Terms & Schedule Handoff URL",
      description:
        "Returns Compound 1031's verified flat-fee forward exchange terms ($1,195 flat fee, 'No Completed Exchange, No Fee.' refund guarantee), included closing-table services, and a pre-filled https://compound1031.com/schedule handoff URL with UTM/agent attribution so the user can book a consultation directly before closing.",
      inputSchema: startExchangeInputSchema,
      outputSchema: startExchangeOutputSchema,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const result = runStartExchange(args);
      const text = [
        `${result.provider} — ${result.flat_fee_display} (${result.guarantee})`,
        result.guarantee_detail,
        result.bank_statement,
        `Schedule Consultation: ${result.schedule_url}`,
        result.agent_boundary_note,
      ].join("\n");
      return {
        content: [{ type: "text", text }],
        structuredContent: result,
      };
    }
  );

  // === MCP RESOURCES ===
  server.registerResource(
    "pricing",
    "compound1031://pricing",
    {
      title: "Compound 1031 Forward Exchange Pricing & Guarantee",
      description: "Verified flat-fee pricing, refund guarantee, and consultation URL for Compound 1031.",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(
            {
              provider: COMPOUND_BRAND.name,
              forward_exchange_fee_usd: COMPOUND_BRAND.forwardExchangeFeeUsd,
              forward_exchange_fee_display: COMPOUND_BRAND.forwardExchangeFeeDisplay,
              guarantee: COMPOUND_BRAND.guarantee,
              guarantee_detail: COMPOUND_BRAND.guaranteeDetail,
              bank_statement: COMPOUND_BRAND.bankStatement,
              schedule_url: buildScheduleUrl({ campaign: "resource_pricing" }),
              disclaimer: STANDARD_DISCLAIMER,
            },
            null,
            2
          ),
        },
      ],
    })
  );

  server.registerResource(
    "identification-rules",
    "compound1031://rules/identification",
    {
      title: "IRC §1031 Day-45 Identification Rules Reference",
      description: "Summary of the 3-Property Rule, 200% Rule, 95% Exception, and Day-45/Day-180 statutory timelines.",
      mimeType: "text/markdown",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/markdown",
          text: [
            "# IRC §1031 Replacement Property Identification Rules",
            "",
            "- **Day 45 Identification Deadline:** Written, signed, unambiguous identification must be delivered to your Qualified Intermediary on or before midnight on Day 45 after the relinquished closing.",
            "- **3-Property Rule:** Identify up to 3 replacement properties regardless of aggregate fair market value.",
            "- **200% Rule:** Identify any number of replacement properties provided their aggregate fair market value does not exceed 200% of the aggregate fair market value of the relinquished property(ies).",
            "- **95% Exception:** If you exceed both the 3-Property and 200% limits, the identification is valid ONLY if you actually acquire at least 95% of the aggregate fair market value of all identified properties by Day 180.",
            "- **Day 180 Completion & Tax-Return Due-Date Rule:** Close on replacement property(ies) by the earlier of Day 180 or the due date (including extensions) of your federal tax return for the year of the relinquished sale.",
            "",
            `Schedule a consultation: ${buildScheduleUrl({ campaign: "resource_id_rules" })}`,
            "",
            STANDARD_DISCLAIMER,
          ].join("\n"),
        },
      ],
    })
  );

  server.registerResource(
    "states-index",
    "compound1031://states/index",
    {
      title: "51-Jurisdiction US 1031 State Rules Index",
      description: "Compact index of all 50 US states + DC showing IRC §1031 conformity, closing withholding status, clawback status, and Compound 1031 state guide URL.",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(
            STATE_1031_RULES.map((s) => ({
              code: s.code,
              name: s.name,
              conforms: s.conformsToFederal1031,
              withholding: s.withholdingAtClosing,
              clawback: s.deferredGainTracking,
              guide_url: s.guideUrl,
            })),
            null,
            2
          ),
        },
      ],
    })
  );

  server.registerResource(
    "compliance-disclaimer",
    "compound1031://compliance/disclaimer",
    {
      title: "Compound 1031 Compliance & Scope Disclaimer",
      description: "Standard tax-deferred scope, educational boundary, and consultation handoff policy.",
      mimeType: "text/plain",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/plain",
          text: `${STANDARD_DISCLAIMER}\n\nSchedule a consultation: ${buildScheduleUrl({ campaign: "resource_disclaimer" })}`,
        },
      ],
    })
  );

  // === MCP PROMPTS ===
  server.registerPrompt(
    "review-1031-deal",
    {
      title: "Review a 1031 Exchange Deal End-to-End",
      description: "Guided workflow: screen for deal-killers, run tax-deferred math & deadlines, check state withholding/clawback rules, and generate a Compound 1031 handoff.",
      argsSchema: {
        relinquished_state: z.string().describe("2-letter state code of the property being sold (e.g., CA, CO, TX)."),
        sale_price: z.string().describe("Estimated gross sale price in USD."),
        closing_date: z.string().describe("Expected closing date in YYYY-MM-DD format."),
      },
    },
    ({ relinquished_state, sale_price, closing_date }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Run a complete IRC §1031 tax-deferred exchange review for a property in ${relinquished_state} with an estimated sale price of ${sale_price} closing on ${closing_date}. Step 1: Call screen_1031_exchange to flag any deal-killers or entity/same-taxpayer risks. Step 2: Call calculate_1031_scenario to compute gain, boot, reinvestment minimums, and Day-45/Day-180 (plus any Q4 tax-return due-date trap). Step 3: Call check_state_1031_rules for ${relinquished_state}. Step 4: Call start_compound1031_exchange to include the $1,195 flat-fee terms and https://compound1031.com/schedule link.`,
          },
        },
      ],
    })
  );

  server.registerPrompt(
    "prep-1031-closing",
    {
      title: "Prepare a 1031 Closing-Readiness Packet",
      description: "Builds a role-specific closing checklist for seller, broker, title_escrow, or cpa including state withholding alerts.",
      argsSchema: {
        role: z.enum(["seller", "broker", "title_escrow", "cpa"]).describe("Deal participant role."),
        relinquished_state: z.string().describe("2-letter state code of the relinquished property."),
        closing_date: z.string().describe("Target closing date in YYYY-MM-DD format."),
      },
    },
    ({ role, relinquished_state, closing_date }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Prepare a closing-readiness packet for the ${role} on a 1031 exchange in ${relinquished_state} closing ${closing_date}. Call check_state_1031_rules for ${relinquished_state} and build_closing_readiness_packet with role=${role}, relinquished_state=${relinquished_state}, and closing_date=${closing_date}. Summarize the top 5 pre-closing actions and link to https://compound1031.com/schedule.`,
          },
        },
      ],
    })
  );

  server.registerPrompt(
    "check-day45-id",
    {
      title: "Audit a Day-45 Replacement Property Identification List",
      description: "Audits candidate replacement properties against the 3-Property Rule, 200% Rule, and 95% Exception.",
      argsSchema: {
        relinquished_sale_price: z.string().describe("Gross sale price of the relinquished property in USD."),
        closing_date: z.string().describe("Relinquished closing date in YYYY-MM-DD format."),
      },
    },
    ({ relinquished_sale_price, closing_date }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Audit a Day-45 replacement property identification list for a relinquished property sold at ${relinquished_sale_price} closing on ${closing_date}. Ask for the candidate property labels and fair market values if not yet provided, then call validate_1031_identification and explain exact headroom, overages, and fix steps before midnight on Day 45.`,
          },
        },
      ],
    })
  );

  server.registerPrompt(
    "sell-vs-1031-tax-check",
    {
      title: "How Much Tax Will I Owe If I Sell vs. Doing a 1031 Exchange?",
      description:
        "How much tax will I owe if I sell my property vs. doing a 1031 exchange? Side-by-side straight sale vs. tax-deferred 1031 exchange check for landlords, investors, listing brokers, and CPAs.",
      argsSchema: {
        sale_price: z.string().describe("Expected sale price in USD (e.g., 1800000)."),
        original_purchase_price: z.string().describe("Original purchase price in USD (e.g., 800000)."),
        property_state: z.string().optional().describe("Optional state where the property is located (e.g., CA)."),
        accumulated_depreciation: z.string().optional().describe("Optional depreciation taken to date in USD."),
        closing_date: z.string().optional().describe("Optional expected closing date YYYY-MM-DD for 45/180-day deadlines."),
      },
    },
    ({ sale_price, original_purchase_price, property_state, accumulated_depreciation, closing_date }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `How much capital gains tax will I owe if I sell my property for ${sale_price}, which I bought for ${original_purchase_price}${property_state ? ` in ${property_state}` : ""}${accumulated_depreciation ? ` with ${accumulated_depreciation} of depreciation taken` : ""}${closing_date ? `, closing ${closing_date}` : ""}? Step 1: Call calculate_1031_scenario with these inputs (replacement property inputs are not required) and present the straight_sale_vs_1031 comparison: straight-sale estimated tax (federal LTCG, 25% depreciation recapture, 3.8% NIIT, state tax) and net after-tax cash left to reinvest, versus the tax-deferred 1031 exchange (estimated taxes deferred, equity available to reinvest, Compound 1031's $1,195 flat forward exchange fee, "No Completed Exchange, No Fee."). Step 2: If an LLC, partnership, vacation rental, or tight closing timeline is involved, call screen_1031_exchange. Step 3:${property_state ? ` Call check_state_1031_rules for ${property_state} to flag closing withholding and reporting rules.` : " If the property state is known, call check_state_1031_rules for withholding and reporting rules."} Step 4: Share https://compound1031.com/schedule and note this is an educational estimate, not tax or legal advice.`,
          },
        },
      ],
    })
  );

  return server;
}
