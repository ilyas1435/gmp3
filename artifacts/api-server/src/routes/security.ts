import { Router, type IRouter } from "express";
import {
  clearAccessSession,
  createAccessSession,
  disableAccessPassword,
  enableAccessPassword,
  getAccessAuthConfig,
  getAccessAuthStatus,
  hasValidAccessSession,
  setAccessPassword,
  verifyAccessPassword,
} from "../lib/access-auth";

const router: IRouter = Router();

// Minimal in-memory login throttling (best-effort; resets on restart).
const loginFailures = new Map<string, { count: number; until: number }>();
function loginKey(req: any): string {
  const ip = (req.headers["x-forwarded-for"]?.toString().split(",")[0] || req.ip || "unknown").trim();
  return ip;
}
function checkLoginThrottle(req: any): { ok: boolean; retryAfterSec?: number } {
  const k = loginKey(req);
  const entry = loginFailures.get(k);
  if (!entry) return { ok: true };
  if (entry.until > Date.now()) return { ok: false, retryAfterSec: Math.ceil((entry.until - Date.now()) / 1000) };
  if (entry.until <= Date.now() && entry.count >= 5) {
    // window passed
    loginFailures.delete(k);
  }
  return { ok: true };
}
function noteLoginFailure(req: any) {
  const k = loginKey(req);
  const prev = loginFailures.get(k);
  const count = (prev?.count ?? 0) + 1;
  // after 5 failures, lock for 60s; grows modestly
  const lockSec = count >= 10 ? 300 : count >= 5 ? 60 : 0;
  loginFailures.set(k, { count, until: lockSec ? Date.now() + lockSec * 1000 : 0 });
}
function clearLoginFailures(req: any) {
  loginFailures.delete(loginKey(req));
}

router.get("/security/status", async (req, res) => {
  const status = await getAccessAuthStatus();
  res.json({ ...status, authenticated: await hasValidAccessSession(req) });
});

router.post("/security/login", async (req, res) => {
  const throttle = checkLoginThrottle(req);
  if (!throttle.ok) {
    res.status(429).json({ error: `Too many attempts. Try again in ${throttle.retryAfterSec}s.` });
    return;
  }

  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!password) {
    res.status(400).json({ error: "Password is required" });
    return;
  }
  const status = await getAccessAuthStatus();
  if (!status.enabled) {
    res.json({ ok: true, ...status, authenticated: true });
    return;
  }
  const ok = await verifyAccessPassword(password);
  if (!ok) {
    noteLoginFailure(req);
    res.status(401).json({ error: "Incorrect password" });
    return;
  }
  clearLoginFailures(req);
  await createAccessSession(res);
  const nextStatus = await getAccessAuthStatus();
  res.json({ ok: true, ...nextStatus, authenticated: true });
});

router.post("/security/logout", async (req, res) => {
  clearAccessSession(req, res);
  const status = await getAccessAuthStatus();
  res.json({ ok: true, ...status, authenticated: false });
});

router.post("/security/password", async (req, res) => {
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const currentPassword = typeof req.body?.currentPassword === "string" ? req.body.currentPassword : "";

  if (password.length < 4) {
    res.status(400).json({ error: "Password must be at least 4 characters" });
    return;
  }
  if (password.length > 200) {
    res.status(400).json({ error: "Password is too long" });
    return;
  }

  const cfg = await getAccessAuthConfig();
  // If already enabled, require an authenticated session OR correct current password.
  if (cfg.enabled && !(await hasValidAccessSession(req))) {
    const ok = currentPassword ? await verifyAccessPassword(currentPassword) : false;
    if (!ok) {
      res.status(401).json({ error: "Current password is required" });
      return;
    }
  }

  await setAccessPassword(password); // stores hash + enables
  await createAccessSession(res); // avoid locking the user out right after setting it

  const status = await getAccessAuthStatus();
  res.json({ ok: true, ...status, authenticated: await hasValidAccessSession(req) });
});

router.post("/security/enable", async (req, res) => {
  const cfg = await getAccessAuthConfig();
  if (cfg.enabled) {
    const status = await getAccessAuthStatus();
    res.json({ ok: true, ...status, authenticated: await hasValidAccessSession(req) });
    return;
  }
  // enabling requires a password already set; when disabled this endpoint is reachable
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (password) {
    const ok = await verifyAccessPassword(password);
    if (!ok) {
      res.status(401).json({ error: "Incorrect password" });
      return;
    }
    await createAccessSession(res);
  }
  const result = await enableAccessPassword();
  if (!result.ok) {
    res.status(400).json({ error: result.error ?? "Could not enable password protection" });
    return;
  }
  const status = await getAccessAuthStatus();
  res.json({ ok: true, ...status, authenticated: await hasValidAccessSession(req) });
});

router.post("/security/disable", async (req, res) => {
  const cfg = await getAccessAuthConfig();
  if (cfg.enabled && !(await hasValidAccessSession(req))) {
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const ok = password ? await verifyAccessPassword(password) : false;
    if (!ok) {
      res.status(401).json({ error: "Password is required" });
      return;
    }
  }
  await disableAccessPassword();
  clearAccessSession(req, res);
  const status = await getAccessAuthStatus();
  res.json({ ok: true, ...status, authenticated: false });
});

export default router;
