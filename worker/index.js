// Serves the built page and the exchange-rate lookup on Cloudflare Workers.
import { handleFX } from "./fx.js";

const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname === "/api/fx") return handleFX(request);
    const res = await env.ASSETS.fetch(request);
    const headers = new Headers(res.headers);
    const contentType = headers.get("content-type") || "";
    if (contentType.includes("text/html")) {
      headers.set("Content-Security-Policy", CSP_HEADER);
      headers.set("X-Frame-Options", "DENY");
    }
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
    headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  },
};
