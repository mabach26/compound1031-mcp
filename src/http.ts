import http, { IncomingMessage, ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createCompound1031Server, SERVER_INFO } from "./server.js";
import { COMPOUND_BRAND } from "./compliance.js";

type BodyRequest = IncomingMessage & { body?: unknown };

export function setCorsHeaders(res: ServerResponse): void {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version");
  res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id");
}

function readJsonBody(req: BodyRequest): Promise<unknown> {
  // Serverless platforms (e.g. Vercel) may pre-parse the JSON body onto req.body.
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === "string") {
      return Promise.resolve(req.body.length === 0 ? undefined : JSON.parse(req.body));
    }
    if (Buffer.isBuffer(req.body)) {
      const text = req.body.toString("utf8");
      return Promise.resolve(text.length === 0 ? undefined : JSON.parse(text));
    }
    return Promise.resolve(req.body);
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      if (chunks.length === 0) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

export function handleHealth(_req: IncomingMessage, res: ServerResponse): void {
  setCorsHeaders(res);
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(
    JSON.stringify({
      ok: true,
      server: SERVER_INFO.name,
      version: SERVER_INFO.version,
      transport: "streamable-http",
      mode: "stateless",
    })
  );
}

export function handleDiscovery(_req: IncomingMessage, res: ServerResponse): void {
  setCorsHeaders(res);
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(
    JSON.stringify({
      name: SERVER_INFO.name,
      title: "Compound 1031 Property Intelligence MCP: property records by address, capital gains tax and 1031 exchange tools",
      description:
        "Estimate capital gains tax and depreciation recapture on selling a rental or investment property, compare a straight sale vs. a tax-deferred 1031 exchange, screen LLC/partnership/vacation-rental eligibility, and get 45/180-day deadlines plus state withholding rules for all 51 US jurisdictions.",
      demand_queries: [
        "What does the public record show about this property address: value, loan, equity and the tax on a sale?",
        "How much capital gains tax will I owe if I sell my rental property?",
        "Should I pay the tax or do a 1031 exchange?",
        "Can I do a 1031 exchange with my LLC, partnership, or vacation rental?",
        "What are my 45-day and 180-day deadlines and state withholding rules?",
      ],
      version: SERVER_INFO.version,
      website: COMPOUND_BRAND.website,
      schedule_url: COMPOUND_BRAND.scheduleUrl,
      endpoint: "/mcp",
      transport: "streamable-http",
      authentication: "none",
      tools: [
        "get_property_intelligence",
        "screen_1031_exchange",
        "calculate_1031_scenario",
        "validate_1031_identification",
        "check_state_1031_rules",
        "build_closing_readiness_packet",
        "start_compound1031_exchange",
      ],
    })
  );
}

// Per-caller limit on the HTTP endpoint. Held in memory for a minute and keyed by a one-way hash, so no caller address is stored or logged.
// On a serverless host each instance keeps its own count, so this is a floor; the property engine enforces its own limit as well.
export const HTTP_MAX_PER_MINUTE = 60;
const httpBuckets = new Map<string, number[]>();
export function resetHttpLimits(): void {
  httpBuckets.clear();
}
function callerKey(req: IncomingMessage): string {
  const fwd = req.headers["x-forwarded-for"];
  const ip = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(",")[0]?.trim() || req.socket?.remoteAddress || "unknown";
  return createHash("sha256").update(ip).digest("hex").slice(0, 16);
}
function httpLimited(req: IncomingMessage, now = Date.now()): boolean {
  const key = callerKey(req);
  const recent = (httpBuckets.get(key) ?? []).filter((t) => now - t < 60_000);
  const over = recent.length >= HTTP_MAX_PER_MINUTE;
  if (!over) recent.push(now);
  httpBuckets.set(key, recent);
  if (httpBuckets.size > 5_000) for (const [k, v] of httpBuckets) if (!v.some((t) => now - t < 60_000)) httpBuckets.delete(k);
  return over;
}

export async function handleMcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
  setCorsHeaders(res);
  if (req.method === "POST" && httpLimited(req)) {
    res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "60" });
    res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Rate limit reached. Try again in 60 seconds." }, id: null }));
    return;
  }
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }
  if (req.method !== "POST") {
    res.writeHead(405, { "Content-Type": "application/json", Allow: "POST, OPTIONS" });
    res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message: "Method not allowed. Send stateless Streamable HTTP JSON-RPC requests via POST /mcp.",
        },
        id: null,
      })
    );
    return;
  }

  let parsedBody: unknown;
  try {
    parsedBody = await readJsonBody(req);
  } catch {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        error: { code: -32700, message: "Invalid JSON request body." },
        id: null,
      })
    );
    return;
  }

  // Stateless per-request server + transport (Cloudflare/MCP v2 pattern)
  const server = createCompound1031Server();
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });

  res.on("close", () => {
    void transport.close();
    void server.close();
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, parsedBody);
  } catch (err) {
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          error: {
            code: -32603,
            message: err instanceof Error ? err.message : "Internal MCP server error",
          },
          id: null,
        })
      );
    }
  }
}

export async function handleCompound1031HttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  setCorsHeaders(res);

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

  if (req.method === "GET" && (url.pathname === "/health" || url.pathname === "/")) {
    handleHealth(req, res);
    return;
  }

  if (req.method === "GET" && url.pathname === "/.well-known/mcp.json") {
    handleDiscovery(req, res);
    return;
  }

  if (url.pathname === "/mcp") {
    await handleMcp(req, res);
    return;
  }

  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "Not found. Use POST /mcp, GET /health, or GET /.well-known/mcp.json." }));
}

export function createCompound1031HttpServer(): http.Server {
  return http.createServer((req, res) => {
    void handleCompound1031HttpRequest(req, res);
  });
}

// Run directly if executed as entry point
const isMain = process.argv[1] && new URL(`file://${process.argv[1]}`).href === import.meta.url;
if (isMain) {
  const port = Number(process.env.PORT ?? 3103);
  const host = process.env.HOST ?? "127.0.0.1";
  const httpServer = createCompound1031HttpServer();
  httpServer.listen(port, host, () => {
    console.log(`Compound 1031 MCP Streamable HTTP server listening on http://${host}:${port}/mcp`);
  });
}
