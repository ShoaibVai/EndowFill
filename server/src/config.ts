/**
 * config.ts — Environment configuration for the EndowFill server.
 *
 * When OPENCODE_GO_API_KEY is set, /api/ai/* routes use OpenCode Go
 * (default model: "deepseek-v4.1-flash" — DeepSeek V4.1 Flash 1214).
 * When unset, the server falls back to local PaddleOCR ONNX inference.
 *
 * Environment variables (place in server/.env — gitignored):
 *
 *   OPENCODE_GO_API_KEY   OpenCode Console API key (oc_sk_...)
 *   OPENCODE_GO_MODEL     Model id (default "deepseek-v4.1-flash")
 *   OPENCODE_GO_BASE_URL  OpenAI-compatible base URL
 *                         (default "https://opencode.ai/inference/go/openai/v1")
 *   OPENCODE_GO_SESSION_ID Optional stable session id for x-opencode-session
 *   SUPABASE_JWT_SECRET   Supabase project JWT secret (project settings → API).
 *                         When set, /api/ai/* requires a valid Supabase access
 *                         token (the SPA sends it via Authorization: Bearer).
 *   PORT                  Listen port (Render injects this; default 8787)
 *   HOST                  Bind address (default 0.0.0.0 for containers)
 *   CORS_ORIGIN           Allowed browser origin(s), comma-separated
 *   OCR_MODEL_PRESET      Fallback PaddleOCR ONNX preset (default "v6-small")
 *   OCR_MIN_CONFIDENCE    Drop fallback recognitions below this score (default 0.4)
 *   STATIC_DIR            Directory with the built SPA (default ../dist)
 *   RATE_LIMIT_MAX        Max /api/ai/* requests per window per IP (default 10)
 *   RATE_LIMIT_WINDOW_MS  Rate-limit window in ms (default 60_000)
 */

import 'dotenv/config';
import crypto from 'node:crypto';

function optional(name: string, fallback: string): string {
  const value = process.env[name];
  return value && value.trim() !== '' ? value.trim() : fallback;
}

export const config = {
  // ── OpenCode Go (DeepSeek V4.1 Flash 1214) ───────────────────────────────
  /** OpenCode Console API key (server-side only — never exposed to the browser). */
  openCodeGoApiKey: optional('OPENCODE_GO_API_KEY', ''),
  /** Vision/text model served through OpenCode Go. */
  openCodeGoModel: optional('OPENCODE_GO_MODEL', 'deepseek-v4.1-flash'),
  /** OpenAI-compatible base URL (no trailing slash). */
  openCodeGoBaseUrl: optional(
    'OPENCODE_GO_BASE_URL',
    'https://opencode.ai/inference/go/openai/v1'
  ).replace(/\/+$/, ''),
  /** Stable session id required by OpenCode Go (`x-opencode-session`). */
  openCodeGoSessionId: optional('OPENCODE_GO_SESSION_ID', `ses_${crypto.randomUUID()}`),

  /** HTTP listen settings. Render sets PORT; HOST must be 0.0.0.0 in containers. */
  port: Number(optional('PORT', '8787')),
  host: optional('HOST', '0.0.0.0'),
  /** CORS allowed origin(s) — comma-separated. Never "*" in production. */
  corsOrigin: optional('CORS_ORIGIN', 'http://localhost:5173'),
  /** Supabase JWT secret — when set, /api/ai/* requires a valid Bearer token. */
  supabaseJwtSecret: optional('SUPABASE_JWT_SECRET', ''),
  /** Rate limit for /api/ai/* (per IP per window). */
  rateLimitMax: Number(optional('RATE_LIMIT_MAX', '10')),
  rateLimitWindowMs: Number(optional('RATE_LIMIT_WINDOW_MS', '60000')),

  // ── Fallback local OCR engine ─────────────────────────────────────────────
  /** PaddleOCR ONNX preset: v6-tiny | v6-small | v6-medium | v5-en-mobile | … */
  ocrModelPreset: optional('OCR_MODEL_PRESET', 'v6-small'),
  /** Image-processing backend: "canvas-native" (lighter) or "opencv". */
  ocrEngine: optional('OCR_ENGINE', 'canvas-native'),
  /** Drop recognitions below this confidence (0 disables). */
  ocrMinConfidence: Number(optional('OCR_MIN_CONFIDENCE', '0.4')),
  /** Directory containing the built frontend (served at /). */
  staticDir: optional('STATIC_DIR', '../dist'),
} as const;

/** Milliseconds before an upstream model call is aborted (vision calls are slow). */
export const MODEL_TIMEOUT_MS = 180_000;

/** Total request-body cap — mirrors the frontend's 25 MiB per-file guard. */
export const BODY_LIMIT_BYTES = 25 * 1024 * 1024;

/** Longest side (px) allowed for local pixel analysis — keeps free-tier RAM bounded. */
export const MAX_ANALYSIS_SIDE_PX = 1600;
