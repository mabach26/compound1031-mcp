import type { IncomingMessage, ServerResponse } from "node:http";
import { handleHealth, setCorsHeaders } from "../src/http.js";

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  setCorsHeaders(res);
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }
  handleHealth(req, res);
}
