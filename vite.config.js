import { defineConfig } from "vite";

// The Worker that looks up exchange rates (worker/fx.js) also answers /api/fx
// during local development, so no Cloudflare account is needed to try the tool.
const fxApi = {
  name: "fx-api",
  configureServer: (server) => addFX(server),
  configurePreviewServer: (server) => addFX(server),
};

function addFX(server) {
  // Node has no shared cache like Cloudflare's: keep replies in memory.
  const kept = new Map();
  globalThis.caches ??= {
    default: {
      match: async (req) => kept.get(req.url)?.clone(),
      put: async (req, res) => void kept.set(req.url, res),
    },
  };
  server.middlewares.use("/api/fx", async (req, res) => {
    const { handleFX } = await import("./worker/fx.js");
    const reply = await handleFX(new Request(new URL(req.originalUrl, "http://localhost"), { method: req.method }));
    res.statusCode = reply.status;
    reply.headers.forEach((value, name) => res.setHeader(name, value));
    res.end(await reply.text());
  });
}

export default defineConfig({ plugins: [fxApi] });
