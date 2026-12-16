import express, { type Express } from "express";
import cors from "cors";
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

// Lightweight root handler for health checks / proxy keepalives so the workflow
// doesn't return 404 on `/` and get marked unhealthy.
app.get("/", (_req, res) => {
  res.status(200).json({ ok: true });
});

export default app;
