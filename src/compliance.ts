export const COMPOUND_BRAND = {
  name: "Compound 1031",
  website: "https://compound1031.com",
  scheduleUrl: "https://compound1031.com/schedule",
  apiBaseUrl: "https://compound1031.com/api/agent",
  forwardExchangeFeeUsd: 1195,
  forwardExchangeFeeDisplay: "$1,195 flat fee",
  guarantee: "No Completed Exchange, No Fee.",
  guaranteeDetail:
    "If your forward 1031 exchange does not complete, Compound 1031 refunds the exchange fee.",
  bankStatement: "Held at an FDIC member bank.",
} as const;

export const STANDARD_DISCLAIMER =
  "Educational and workflow estimate only — not legal, tax, or investment advice. IRC §1031 exchanges are tax-deferred (not tax-exempt) and depend on transaction-specific facts. Confirm tax basis, entity structure, state withholding exemptions, and filing requirements with your CPA or real estate tax attorney before closing.";

export function buildScheduleUrl(params?: {
  source?: string;
  medium?: string;
  campaign?: string;
  agent?: string;
  role?: string;
  state?: string;
}): string {
  const url = new URL(COMPOUND_BRAND.scheduleUrl);
  url.searchParams.set("utm_source", params?.source ?? "mcp");
  url.searchParams.set("utm_medium", params?.medium ?? "ai_agent");
  url.searchParams.set("utm_campaign", params?.campaign ?? "compound1031_mcp");
  if (params?.agent) url.searchParams.set("agent", params.agent);
  if (params?.role) url.searchParams.set("role", params.role);
  if (params?.state) url.searchParams.set("state", params.state.toUpperCase());
  return url.toString();
}
