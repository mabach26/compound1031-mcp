# Compound 1031 Property Intelligence MCP

**Powered by Compound 1031** — npm package `compound1031-mcp`

Give it a US property address and it returns what the public record shows: property facts, valuation, recorded purchase, mortgage,
estimated equity, the estimated tax on a sale, and a link to the property's Compound report. It also answers the questions property
owners, brokers, and CPAs ask about selling and exchanging:

1. **"What does the record show about this property, and what would the tax be on a sale?"** — `get_property_intelligence`.
2. **"How much capital gains tax will I owe if I sell my rental / investment / commercial property?"** — federal long-term capital gains, 25% depreciation recapture, 3.8% NIIT, and state tax.
3. **"Should I pay the tax or do a 1031 exchange?"** — side-by-side **Straight Sale vs. Tax-Deferred 1031 Exchange** comparison.
4. **"Can I do a 1031 exchange with my LLC / partnership / vacation rental / a closing next week?"** — eligibility and deal-killer screening.
5. **"What are my exact 45-day and 180-day deadlines and state withholding rules?"** — exact dates and all 51 US jurisdictions.

Dual transport (**`stdio`** + stateless **Streamable HTTP**).

---

## Flagship: `get_property_intelligence`

```json
{ "name": "get_property_intelligence", "arguments": { "address": "100 Example St, Denver, CO" } }
```

With the owner's own figures, when no verified purchase is on record:

```json
{ "name": "get_property_intelligence",
  "arguments": { "address": "100 Example St, Denver, CO",
                 "scenario": { "purchase_price": 1800000, "year_bought": 2009, "annual_return_percent": 6, "growth_years": 15 } } }
```

It is a typed view of the production engine behind `compound1031.com/taxes` (`POST /api/taxhit/lookup`). This package holds no data
pipeline and no tax math of its own: every record and every tax figure is the engine's.

**Sections returned**, each with `source`, `as_of` and `confidence` (`high` / `medium` / `low` / `none`; labels, not percentages):

| Section | What it holds |
|---|---|
| `match` | the matched address; `address_incomplete` and `confirm_before_relying` when the input had no city or state |
| `property` | asset type, units, size, year built, zoning, parcel number |
| `valuation` | the value the report uses and exactly what it is (`basis`), assessed values, and any active listing |
| `acquisition` | purchase price and date, only when a deed or assessor sale verifies them |
| `mortgage` | `published_balance` **or** `modeled_balance_estimate` (never both), recorded amount, lender, maturity |
| `equity` | estimated equity and what it was computed from |
| `tax` | the engine's estimate, from the verified purchase or from your `scenario` |
| `compounding` | a hypothetical: the estimated tax kept invested at an assumed return |
| `withheld` | every figure not given, and why |
| `links` | `report_url` (the property's Compound report), `sale_summary_url`, `schedule_url` |

**What the labels guarantee**

- A county assessed value is reported as `basis: "county_assessed_value"` and is never called a listing price, an appraisal or a market value. An asking price appears only under `valuation.active_listing`, and only when a listing is active.
- A balance modeled from a recorded loan is returned as `modeled_balance_estimate`, labelled "MODELED ESTIMATE, not a published balance". `published_balance` is filled only when a named source published one, with its date.
- A recorded sale that may cover several properties is reported under `acquisition.recorded_transaction_amount` with `scope: "may_cover_several_properties"`; it is never returned as this property's `purchase_price`, and no tax is computed from it.
- `engine.refresh_status` says whether the answer is current, the last verified answer (a record source did not respond), or missing a source.
- A purchase price is returned only when verified. A nominal recorded transfer is not a purchase price; the reason is in `withheld`.
- A figure from your `scenario` is marked `engine_from_caller_scenario` and never becomes a record.
- If the engine times out or limits the caller, `status` says so and nothing is estimated in its place.
- The engine can answer with fewer sources on one lookup than another (a county source may not respond). `withheld` says when no parcel record came back; such answers are reused for one minute only.

**Limits and privacy**

- Lookups: 20 a minute per server process, 14-second timeout, identical lookups reused for 10 minutes. HTTP endpoint: 60 requests a minute per caller. The engine applies its own limit as well.
- The address is sent to the engine in a request body, never in a URL, and is not written or logged by this server. The caller key for the HTTP limit is a one-way hash kept in memory for a minute.
- `report_url` carries the matched address and campaign tags only, the same form as the report's own Share link.
- No owner names or contact details are requested or returned. An input that looks like an email address is refused.

**Tests**

`npm test` runs the unit suite on made-up records. `LIVE_REGRESSION=1 npm test` also calls the production engine for real addresses
(complete, partial, ambiguous and unmatched records) and checks that every figure the tool returns equals the engine's, and that the
report link opens.

---

## Tools (7)

1. **`get_property_intelligence`** — Property records, valuation, recorded purchase, mortgage, equity, estimated sale tax and the report link, by address. See above.
2. **`calculate_1031_scenario`** — Capital gains tax on sale + straight sale vs. tax-deferred 1031 exchange. Only `sale_price` and `original_purchase_price` are required; pass `property_state` (e.g., `"CA"`) to auto-apply the state's illustrative tax rate. Optional `closing_date` adds exact Day-45 / Day-180 deadlines and the Q4 tax-return due-date check (Form 4868 / 7004). Optional replacement inputs add cash and mortgage boot analysis.
3. **`screen_1031_exchange`** — "Can I do a 1031 exchange?" Flags fatal deal-killers and structuring risks before closing (already-closed constructive receipt, holding purpose, same-taxpayer LLC/partnership/trust mismatch, drop-and-swap timing, IRC §1031(f) related-party rules, FIRPTA, reverse/improvement triggers).
4. **`validate_1031_identification`** — Audits replacement property lists against the IRS **3-Property Rule**, **200% Rule**, and **95% Exception** plus Day-45 timeliness.
5. **`check_state_1031_rules`** — All 51 US jurisdictions: federal IRC §1031 conformity, closing withholding and exemption forms (CA Form 593, NY IT-2663, OR-18-WC, MD MW506AE, HI HARPTA, NJ GIT/REP-3, etc.), and interstate deferred-gain tracking (CA FTB 3840, OR-24, MA, MT).
6. **`build_closing_readiness_packet`** — Role-specific packet for `seller`, `broker`, `title_escrow`, or `cpa`.
7. **`start_compound1031_exchange`** — Compound 1031 **$1,195 flat fee** forward exchange terms (*"No Completed Exchange, No Fee."*) and a pre-filled `https://compound1031.com/schedule` link.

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
