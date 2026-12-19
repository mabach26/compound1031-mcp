# Real Estate Capital Gains Tax, Depreciation Recapture & 1031 Exchange MCP

[![mcptry](https://mcptry.com/badge/io.github.mabach26/compound1031-mcp)](https://mcptry.com/servers/io.github.mabach26/compound1031-mcp)

**Powered by Compound 1031** — npm package `compound1031-mcp`

Answers the questions property owners, brokers, and CPAs actually ask Google, Claude, ChatGPT, and Cursor:

1. **"How much capital gains tax will I owe if I sell my rental / investment / commercial property?"** — federal long-term capital gains, 25% depreciation recapture, 3.8% NIIT, and state tax.
2. **"Should I pay the tax or do a 1031 exchange?"** — side-by-side **Straight Sale vs. Tax-Deferred 1031 Exchange** comparison of net equity and buying power (the same comparison listing brokers use with tax-locked landlords).
3. **"Can I do a 1031 exchange with my LLC / partnership / vacation rental / a closing next week?"** — eligibility and deal-killer screening.
4. **"What are my exact 45-day and 180-day deadlines and state withholding rules?"** — exact dates, the tax-return due-date rule, and all 51 US jurisdictions.

Deterministic local math, dual transport (**`stdio`** + stateless **Streamable HTTP**).

---

## Tools (6)

1. **`calculate_1031_scenario`** — Capital gains tax on sale + straight sale vs. tax-deferred 1031 exchange. Only `sale_price` and `original_purchase_price` are required; pass `property_state` (e.g., `"CA"`) to auto-apply the state's illustrative tax rate. Optional `closing_date` adds exact Day-45 / Day-180 deadlines and the Q4 tax-return due-date check (Form 4868 / 7004). Optional replacement inputs add cash and mortgage boot analysis.
2. **`screen_1031_exchange`** — "Can I do a 1031 exchange?" Flags fatal deal-killers and structuring risks before closing (already-closed constructive receipt, holding purpose, same-taxpayer LLC/partnership/trust mismatch, drop-and-swap timing, IRC §1031(f) related-party rules, FIRPTA, reverse/improvement triggers).
3. **`validate_1031_identification`** — Audits replacement property lists against the IRS **3-Property Rule**, **200% Rule**, and **95% Exception** plus Day-45 timeliness.
4. **`check_state_1031_rules`** — All 51 US jurisdictions: federal IRC §1031 conformity, closing withholding and exemption forms (CA Form 593, NY IT-2663, OR-18-WC, MD MW506AE, HI HARPTA, NJ GIT/REP-3, etc.), and interstate deferred-gain tracking (CA FTB 3840, OR-24, MA, MT).
5. **`build_closing_readiness_packet`** — Role-specific packet for `seller`, `broker`, `title_escrow`, or `cpa`.
6. **`start_compound1031_exchange`** — Compound 1031 **$1,195 flat fee** forward exchange terms (*"No Completed Exchange, No Fee."*) and a pre-filled `https://compound1031.com/schedule` link.

## Resources (4) & Prompts (4)
- **Resources:** `compound1031://pricing`, `compound1031://rules/identification`, `compound1031://states/index`, `compound1031://compliance/disclaimer`
- **Prompts:** `sell-vs-1031-tax-check` ("How much tax will I owe if I sell my property vs. doing a 1031 exchange?"), `review-1031-deal`, `prep-1031-closing`, `check-day45-id`

---

## Example: straight-sale tax question

```json
{
  "name": "calculate_1031_scenario",
  "arguments": { "sale_price": 1800000, "original_purchase_price": 800000, "accumulated_depreciation": 200000, "property_state": "CA" }
}
```

Returns the straight-sale estimated tax ($455,200 in this example: $50,000 depreciation recapture + $200,000 federal LTCG + $45,600 NIIT + $159,600 California), net after-tax cash left to reinvest ($1,344,800), and the tax-deferred 1031 side ($455,200 deferred, $1,800,000 equity available to reinvest, $1,195 flat fee).

---

## Quick Install & Connection Snippets

### Claude Desktop (`claude_desktop_config.json`)
```json
{
  "mcpServers": {
    "compound1031": {
      "command": "npx",
      "args": ["-y", "compound1031-mcp"]
    }
  }
}
```

### Cursor (`.cursor/mcp.json`)
```json
{
  "mcpServers": {
    "compound1031": {
      "command": "npx",
      "args": ["-y", "compound1031-mcp"]
    }
  }
}
```

### Claude Code (CLI)
```bash
claude mcp add compound1031 -- npx -y compound1031-mcp
```

### Remote Streamable HTTP (ChatGPT / Claude / Custom Agents)
Once deployed at `https://mcp.compound1031.com/mcp`:
- **Endpoint:** `https://mcp.compound1031.com/mcp` (stateless Streamable HTTP, authless read-only tools)
- **Discovery:** `https://mcp.compound1031.com/.well-known/mcp.json`
- **Health Check:** `https://mcp.compound1031.com/health`

---

## Local Development & Testing
```bash
npm install
npm run build
npm test
```

Run local Streamable HTTP server:
```bash
PORT=3103 npm run start:http
```

---

## Disclaimer
Educational and workflow estimates only — not legal, tax, or investment advice. IRC §1031 exchanges are tax-deferred. Confirm transaction-specific facts with your CPA or real estate tax attorney. Schedule a consultation at https://compound1031.com/schedule.
