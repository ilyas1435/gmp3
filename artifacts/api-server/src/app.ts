import express, { type Express } from "express";
import cors from "cors";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { pinoHttp } from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";
import { accessAuthMiddleware } from "./lib/access-auth";

const app: Express = express();
const logHttpRequests = process.env.GMP3_LOG_REQUESTS === "1";

app.use(
  pinoHttp({
    logger,
    customLogLevel: (_req, res, error) => {
      if (!logHttpRequests && !error && res.statusCode < 400) return "silent";
      if (error || res.statusCode >= 500) return "error";
      if (res.statusCode >= 400) return "warn";
      return "info";
    },
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
// The web UI is served same-origin (Vite proxies /api in development). Only
// reply with CORS headers for explicitly configured cross-origin clients.
const allowedOrigins = new Set(
  (process.env.GMP3_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
);
app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.has(origin)) {
      callback(null, true);
      return;
    }
    callback(null, false);
  },
}));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Optional site password protection (configured in Settings > Security).
app.use("/api", accessAuthMiddleware);

app.use("/api", router);

// In production the API serves the pre-built web UI from the same origin, so
// there is no Vite dev server and `/api` calls need no proxy. In development
// the UI is served by Vite and this directory does not exist.
const webDistDir = resolve(
  process.env.GMP3_WEB_DIST ?? join(process.cwd(), "..", "yt-mp3", "dist", "public"),
);
const webIndex = join(webDistDir, "index.html");
const hasWebBuild = existsSync(webIndex);

if (hasWebBuild) {
  app.use(express.static(webDistDir, {
    index: false,
    maxAge: "1h",
    setHeaders(res, filePath) {
      // Hashed JS/CSS can be cached, but the HTML shell must always revalidate
      // so a deploy that changes __APP_VERSION__ is picked up on reload.
      if (filePath.endsWith(".html")) {
        res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      }
    },
  }));
  // SPA fallback: send index.html for client-side routes, but never for /api.
  app.use((req, res, next) => {
    if (req.method !== "GET" || req.path.startsWith("/api")) {
      next();
      return;
    }
    res.sendFile(webIndex, {
      headers: { "Cache-Control": "no-store, no-cache, must-revalidate" },
    });
  });
}

// Lightweight root handler for health checks / proxy keepalives when the web
// build is not present (development), so `/` does not 404.
if (!hasWebBuild) {
  app.get("/", (_req, res) => {
    res.status(200).json({ ok: true });
  });
}

export default app;
