/**
 * Security helpers kept in one place so they can be read and tested together: headers, cookies, password rules,
 * login throttling, one-time messages and the audit trail. See Security.md for the threat notes behind each choice.
 */
import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";

/** True when running for real. Turns on Secure cookies, HSTS, and refuses demo data and demo logins. */
export const PROD = process.env.NODE_ENV === "production";
/** `__Host-` makes the browser accept the cookie only over HTTPS, for this exact host, with Path=/ (no subdomain tricks). */
export const COOKIE = PROD ? "__Host-sid" : "sid";
export const SESSION_MS = 8 * 3600 * 1000;

/** Allowed sources. Fonts and Chart.js come from CDNs; everything else is this server. */
const CSP = [
  "default-src 'self'",
  "script-src 'self' https://cdn.jsdelivr.net",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://api.fontshare.com",
  "font-src 'self' https://fonts.gstatic.com https://cdn.fontshare.com data:",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

export function securityHeaders(req: Request, res: Response, next: NextFunction) {
  res.setHeader("Content-Security-Policy", CSP);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  if (PROD) res.setHeader("Strict-Transport-Security", "max-age=15552000");
  // Company figures must not be kept by the browser or a shared proxy; static files may be.
  if (!req.path.startsWith("/static/")) res.setHeader("Cache-Control", "no-store");
  next();
}

/** Reads cookies without ever throwing on a malformed value (a bad `%` used to crash the request with a stack trace). */
export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("="); if (i < 1) continue;
    const k = part.slice(0, i).trim();
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore a malformed value */ }
  }
  return out;
}

/** Constant-time string comparison, so a token cannot be guessed one character at a time from response timing. */
export function safeEqual(a: unknown, b: unknown): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

// ---- passwords ----
export const MIN_PASSWORD = 10, MAX_PASSWORD_BYTES = 72;       // bcrypt reads only the first 72 bytes, so more would be silently ignored
export const BCRYPT_COST = 12;
const COMMON = new Set(["password", "password1", "passw0rd", "qwerty123", "welcome123", "admin12345", "letmein123", "123456789", "1234567890", "iloveyou12"]);

/** Returns a plain-English problem, or null when the password is acceptable. Length matters more than symbols. */
export function passwordProblem(pw: unknown, email = ""): string | null {
  if (typeof pw !== "string" || pw.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (Buffer.byteLength(pw) > MAX_PASSWORD_BYTES) return `Use at most ${MAX_PASSWORD_BYTES} characters.`;
  const low = pw.toLowerCase(), local = email.split("@")[0]?.toLowerCase() ?? "";
  if (COMMON.has(low) || /^(.)\1+$/.test(pw)) return "That password is too easy to guess. Try a few unrelated words.";
  if (local.length >= 4 && low.includes(local)) return "The password should not contain the email address.";
  return null;
}

// ---- login throttle (failures only), in memory and bounded ----
const fails = new Map<string, { n: number; reset: number }>();
const WINDOW_MS = 15 * 60e3;
export const LIMITS = { perIp: 20, perAccount: 8 };
export const throttle = {
  blocked(key: string, limit: number): boolean { const f = fails.get(key); return !!f && f.reset > Date.now() && f.n >= limit; },
  fail(key: string) {
    const now = Date.now(), f = fails.get(key);
    if (fails.size > 20000) fails.clear();                           // a flood of random keys must not grow memory without bound
    fails.set(key, f && f.reset > now ? { n: f.n + 1, reset: f.reset } : { n: 1, reset: now + WINDOW_MS });
  },
  clear(key: string) { fails.delete(key); },
  sweep() { const now = Date.now(); for (const [k, v] of fails) if (v.reset <= now) fails.delete(k); },
};

// ---- one-time messages, kept on the server so a link cannot carry text that looks like it came from us ----
const flashes = new Map<string, { msg?: string; err?: string; exp: number }>();
export function flash(res: Response, kind: "msg" | "err", text: string) {
  const k: string | undefined = res.locals.auth?.tokenHash; if (!k) return;
  flashes.set(k, { ...(flashes.get(k) ?? {}), [kind]: text.slice(0, 600), exp: Date.now() + 5 * 60e3 });
}
export function takeFlash(res: Response): { msg: string | null; err: string | null } {
  const k: string | undefined = res.locals.auth?.tokenHash, f = k ? flashes.get(k) : undefined;
  if (k) flashes.delete(k);
  return f && f.exp > Date.now() ? { msg: f.msg ?? null, err: f.err ?? null } : { msg: null, err: null };
}
export const sweepFlashes = () => { const now = Date.now(); for (const [k, v] of flashes) if (v.exp <= now) flashes.delete(k); };

// ---- audit trail: one JSON line per security-relevant event, to standard output (collected by the process manager) ----
export function audit(event: string, req: Request | null, fields: Record<string, unknown> = {}) {
  console.log("AUDIT " + JSON.stringify({ t: new Date().toISOString(), event, ip: req?.ip, ...fields }));
}
