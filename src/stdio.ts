#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createCompound1031Server } from "./server.js";

async function main(): Promise<void> {
  const server = createCompound1031Server();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("Compound 1031 MCP stdio server fatal error:", err);
  process.exit(1);
});
