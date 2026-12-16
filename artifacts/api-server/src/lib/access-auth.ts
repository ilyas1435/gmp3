import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { jsonState as db, settingsTable, upsertSettings } from "./state-store";

const COOKIE_NAME = "gmp3_access";
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 days
const sessions = new Map<string, number>(); // token -> expiresAt

type AuthConfig = {
  enabled: boolean;
  passwordHash: string | null;
};

function now() { return Date.now(); }

function cleanSessions() {
  const t = now();
  for (const [token, exp] of sessions) {
    if (exp <= t) sessions.delete(token);
  }
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

function verifyPassword(password: string, stored: string | null): boolean {
  if (!stored) return false;
  const [scheme, salt, derivedHex] = stored.split(":");
  if (scheme !== "scrypt" || !salt || !derivedHex) return false;
  const expected = Buffer.from(derivedHex, "hex");
  const actual = scryptSync(password, salt, expected.length);
  if (expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}

export async function getAccessAuthConfig(): Promise<AuthConfig> {
  const rows = await db.select().from(settingsTable);
  const values = Object.fromEntries(rows.map((row) => [row.key, row.value]));
  const enabled = values.accessPasswordEnabled === true;
  const passwordHash = typeof values.accessPasswordHash === "string" && values.accessPasswordHash ? values.accessPasswordHash : null;
  return { enabled: enabled && !!passwordHash, passwordHash };
}

export async function getAccessAuthStatus(): Promise<{ enabled: boolean; passwordSet: boolean }> {
  const cfg = await getAccessAuthConfig();
  const rows = await db.select().from(settingsTable);
  const values = Object.fromEntries(rows.map((row) => [row.key, row.value]));
  const passwordSet = typeof values.accessPasswordHash === "string" && values.accessPasswordHash.length > 0;
  return { enabled: cfg.enabled, passwordSet };
}

export async function setAccessPassword(password: string): Promise<void> {
  const hash = hashPassword(password);
  await upsertSettings([
    { key: "accessPasswordHash", value: hash },
    { key: "accessPasswordEnabled", value: true },
  ]);
}

export async function disableAccessPassword(): Promise<void> {
  await upsertSettings([
    { key: "accessPasswordEnabled", value: false },
    { key: "accessPasswordHash", value: "" },
  ]);
  sessions.clear();
}

export async function enableAccessPassword(): Promise<{ ok: boolean; error?: string }> {
  const rows = await db.select().from(settingsTable);
  const values = Object.fromEntries(rows.map((row) => [row.key, row.value]));
  const passwordSet = typeof values.accessPasswordHash === "string" && values.accessPasswordHash.length > 0;
  if (!passwordSet) return { ok: false, error: "Set a password first" };
  await upsertSettings([{ key: "accessPasswordEnabled", value: true }]);
  return { ok: true };
}

export function createAccessSession(res: Response): void {
  cleanSessions();
  const token = randomBytes(32).toString("hex");
  sessions.set(token, now() + SESSION_TTL_MS);
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: false, // app may run on plain HTTP (oracle public IP)
    path: "/",
    maxAge: SESSION_TTL_MS,
  });
}

export function clearAccessSession(req: Request, res: Response): void {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[COOKIE_NAME];
  if (token) sessions.delete(token);
  res.clearCookie(COOKIE_NAME, { path: "/" });
}

export function hasValidAccessSession(req: Request): boolean {
  cleanSessions();
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[COOKIE_NAME];
  if (!token) return false;
  const exp = sessions.get(token);
  if (!exp) return false;
  if (exp <= now()) { sessions.delete(token); return false; }
  // sliding refresh
  sessions.set(token, now() + SESSION_TTL_MS);
  return true;
}

export async function verifyAccessPassword(password: string): Promise<boolean> {
  const rows = await db.select().from(settingsTable);
  const values = Object.fromEntries(rows.map((row) => [row.key, row.value]));
  const hash = typeof values.accessPasswordHash === "string" ? values.accessPasswordHash : null;
  return verifyPassword(password, hash);
}

export function isAccessAuthExempt(path: string): boolean {
  // healthz is used by local startup checks; keep it accessible.
  if (path === "/healthz") return true;
  // security endpoints needed for login flow / status check
  if (path === "/security/status") return true;
  if (path === "/security/login") return true;
  if (path === "/security/logout") return true;
  return false;
}

export async function accessAuthMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const cfg = await getAccessAuthConfig();
    if (!cfg.enabled) { next(); return; }

    const urlPath = (req.path || req.url || "").split("?")[0];
    if (isAccessAuthExempt(urlPath)) { next(); return; }

    if (hasValidAccessSession(req)) { next(); return; }

    res.status(401).json({ error: "Authentication required", code: "AUTH_REQUIRED" });
  } catch (err) {
    // Fail closed when protection is intended? safer to fail closed.
    res.status(401).json({ error: "Authentication required", code: "AUTH_REQUIRED" });
  }
}
