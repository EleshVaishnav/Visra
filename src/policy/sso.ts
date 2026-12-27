/**
 * Visra v1.2.0 — OIDC Browser SSO (Authorization Code + S256 PKCE + HttpOnly Cookie) (src/policy/sso.ts).
 *
 * Security invariants:
 *   - Authorization & token endpoints must use https:// unless listed in VISRA_OIDC_ALLOWED_ORIGINS.
 *   - Ephemeral `state`, `nonce`, and PKCE `code_verifier` live in Postgres (`visra_sso_flows`) and are
 *     consumed atomically (`DELETE ... RETURNING`) so callbacks cannot be replayed.
 *   - Returned JWTs are verified by OidcJwtVerifier (RS256, exact iss/aud/exp, SSRF-guarded JWKS).
 *   - Session cookies are `HttpOnly; SameSite=Lax; Path=/` (plus `; Secure` when redirect URI is https://).
 *   - Cookie-authenticated mutating requests enforce same-origin / CSRF checks.
 */

import { createHash, randomBytes } from 'node:crypto';
import type http from 'node:http';
import { err, ok, type Result } from '../contract/index.js';

export const VISRA_SESSION_COOKIE = 'visra_session';
export const DEFAULT_SSO_FLOW_TTL_SECONDS = 600;
export const DEFAULT_SSO_COOKIE_TTL_SECONDS = 3600;

export interface OidcSsoConfig {
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly redirectUri: string;
  readonly scopes: string;
  readonly allowedOrigins: readonly string[];
  readonly cookieTtlSeconds: number;
  readonly cookieSecure: boolean;
}

export interface SsoSqlLike {
  query<R = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ readonly rows: readonly R[] }>;
}

export interface SsoFlowRecord {
  readonly state: string;
  readonly codeVerifier: string;
  readonly nonce: string;
  readonly returnTo: string;
}

function validateEndpointUrl(raw: string, label: string, allowedOrigins: readonly string[]): Result<URL> {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return err('INVALID_PARAMS', `Invalid ${label} "${raw}"`);
  }
  if (parsed.protocol !== 'https:' && !allowedOrigins.includes(parsed.origin)) {
    return err('FORBIDDEN', `${label} origin "${parsed.origin}" must use https:// or appear in VISRA_OIDC_ALLOWED_ORIGINS`);
  }
  return ok(parsed);
}

export function resolveOidcSsoConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): Result<OidcSsoConfig | undefined> {
  const authorizationEndpoint = (env['VISRA_OIDC_AUTHORIZATION_ENDPOINT'] ?? '').trim();
  if (!authorizationEndpoint) return ok(undefined);

  const tokenEndpoint = (env['VISRA_OIDC_TOKEN_ENDPOINT'] ?? '').trim();
  const clientId = (env['VISRA_OIDC_CLIENT_ID'] ?? '').trim();
  const redirectUri = (env['VISRA_OIDC_REDIRECT_URI'] ?? '').trim();
  if (!tokenEndpoint || !clientId || !redirectUri) {
    return err(
      'UNAUTHORIZED',
      'VISRA_OIDC_TOKEN_ENDPOINT, VISRA_OIDC_CLIENT_ID, and VISRA_OIDC_REDIRECT_URI are required when VISRA_OIDC_AUTHORIZATION_ENDPOINT is set',
    );
  }

  const allowedOrigins = (env['VISRA_OIDC_ALLOWED_ORIGINS'] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const authUrl = validateEndpointUrl(authorizationEndpoint, 'VISRA_OIDC_AUTHORIZATION_ENDPOINT', allowedOrigins);
  if (!authUrl.ok) return authUrl;
  const tokUrl = validateEndpointUrl(tokenEndpoint, 'VISRA_OIDC_TOKEN_ENDPOINT', allowedOrigins);
  if (!tokUrl.ok) return tokUrl;

  let redirUrl: URL;
  try {
    redirUrl = new URL(redirectUri);
  } catch {
    return err('INVALID_PARAMS', `Invalid VISRA_OIDC_REDIRECT_URI "${redirectUri}"`);
  }
  if (redirUrl.protocol !== 'https:' && redirUrl.protocol !== 'http:') {
    return err('INVALID_PARAMS', 'VISRA_OIDC_REDIRECT_URI must use http:// or https://');
  }

  const rawTtl = (env['VISRA_OIDC_COOKIE_TTL_SECONDS'] ?? String(DEFAULT_SSO_COOKIE_TTL_SECONDS)).trim();
  const cookieTtlSeconds = Number(rawTtl);
  if (!Number.isInteger(cookieTtlSeconds) || cookieTtlSeconds < 60 || cookieTtlSeconds > 86_400) {
    return err('INVALID_PARAMS', 'VISRA_OIDC_COOKIE_TTL_SECONDS must be an integer between 60 and 86400');
  }

  const clientSecret = (env['VISRA_OIDC_CLIENT_SECRET'] ?? '').trim() || undefined;
  const scopes = (env['VISRA_OIDC_SCOPES'] ?? 'openid profile email').trim() || 'openid';
  const cookieSecureEnv = (env['VISRA_OIDC_COOKIE_SECURE'] ?? '').trim().toLowerCase();
  const cookieSecure = cookieSecureEnv === 'true' ? true : cookieSecureEnv === 'false' ? false : redirUrl.protocol === 'https:';

  return ok({
    authorizationEndpoint: authUrl.value.toString(),
    tokenEndpoint: tokUrl.value.toString(),
    clientId,
    ...(clientSecret ? { clientSecret } : {}),
    redirectUri: redirUrl.toString(),
    scopes,
    allowedOrigins,
    cookieTtlSeconds,
    cookieSecure,
  });
}

export function createPkcePair(): {
  readonly state: string;
  readonly nonce: string;
  readonly codeVerifier: string;
  readonly codeChallenge: string;
} {
  const state = randomBytes(24).toString('base64url');
  const nonce = randomBytes(24).toString('base64url');
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
  return { state, nonce, codeVerifier, codeChallenge };
}

export function sanitizeReturnTo(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return '/ui';
  const trimmed = raw.trim();
  // Only allow safe local relative paths (block open redirects like //evil.com or http://...).
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return '/ui';
  }
  return trimmed;
}

export function buildAuthorizationRedirectUrl(args: {
  readonly config: OidcSsoConfig;
  readonly state: string;
  readonly nonce: string;
  readonly codeChallenge: string;
}): string {
  const url = new URL(args.config.authorizationEndpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', args.config.clientId);
  url.searchParams.set('redirect_uri', args.config.redirectUri);
  url.searchParams.set('scope', args.config.scopes);
  url.searchParams.set('state', args.state);
  url.searchParams.set('nonce', args.nonce);
  url.searchParams.set('code_challenge', args.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

export async function exchangeAuthorizationCode(args: {
  readonly config: OidcSsoConfig;
  readonly code: string;
  readonly codeVerifier: string;
  readonly timeoutMs?: number;
}): Promise<Result<{ readonly accessToken?: string; readonly idToken?: string }>> {
  const urlCheck = validateEndpointUrl(
    args.config.tokenEndpoint,
    'VISRA_OIDC_TOKEN_ENDPOINT',
    args.config.allowedOrigins,
  );
  if (!urlCheck.ok) return urlCheck;

  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code: args.code,
    redirect_uri: args.config.redirectUri,
    client_id: args.config.clientId,
    code_verifier: args.codeVerifier,
  });
  if (args.config.clientSecret) {
    form.set('client_secret', args.config.clientSecret);
  }

  try {
    const res = await fetch(urlCheck.value.toString(), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form,
      redirect: 'error',
      signal: AbortSignal.timeout(args.timeoutMs ?? 8000),
    });
    if (!res.ok) {
      return err('UNAUTHORIZED', `OIDC token exchange failed with HTTP ${res.status}`);
    }
    const payload = (await res.json()) as { access_token?: unknown; id_token?: unknown };
    const accessToken = typeof payload.access_token === 'string' ? payload.access_token : undefined;
    const idToken = typeof payload.id_token === 'string' ? payload.id_token : undefined;
    if (!accessToken && !idToken) {
      return err('UNAUTHORIZED', 'OIDC token response contained neither access_token nor id_token');
    }
    return ok({
      ...(accessToken ? { accessToken } : {}),
      ...(idToken ? { idToken } : {}),
    });
  } catch (e) {
    return err('UNAUTHORIZED', e instanceof Error ? e.message : 'OIDC token exchange failed');
  }
}

export function decodeJwtNonce(rawJwt: string | undefined): string | undefined {
  if (!rawJwt) return undefined;
  const parts = rawJwt.split('.');
  if (parts.length !== 3 || !parts[1]) return undefined;
  try {
    const parsed = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { nonce?: unknown };
    return typeof parsed.nonce === 'string' ? parsed.nonce : undefined;
  } catch {
    return undefined;
  }
}

export function parseCookieValue(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    if (k === name) {
      const val = part.slice(eq + 1).trim();
      return val ? decodeURIComponent(val) : undefined;
    }
  }
  return undefined;
}

export function formatSessionCookie(args: {
  readonly token: string;
  readonly maxAgeSeconds: number;
  readonly secure: boolean;
}): string {
  const attrs = [
    `${VISRA_SESSION_COOKIE}=${encodeURIComponent(args.token)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${Math.max(0, Math.floor(args.maxAgeSeconds))}`,
  ];
  if (args.secure) attrs.push('Secure');
  return attrs.join('; ');
}

export function formatClearSessionCookie(secure: boolean): string {
  return formatSessionCookie({ token: '', maxAgeSeconds: 0, secure });
}

/**
 * CSRF guard for cookie-authenticated mutating requests (POST/PUT/PATCH/DELETE).
 * Bearer-header requests are exempt because browsers never attach Authorization automatically.
 */
export function isCookieCsrfSafe(req: http.IncomingMessage, method: string): boolean {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  const fetchSite = typeof req.headers['sec-fetch-site'] === 'string'
    ? req.headers['sec-fetch-site'].toLowerCase()
    : '';
  if (fetchSite === 'cross-site') return false;

  const origin = typeof req.headers['origin'] === 'string' ? req.headers['origin'].trim() : '';
  const host = typeof req.headers['host'] === 'string' ? req.headers['host'].trim() : '';
  if (origin) {
    try {
      const originUrl = new URL(origin);
      return Boolean(host) && originUrl.host.toLowerCase() === host.toLowerCase();
    } catch {
      return false;
    }
  }
  if (fetchSite === 'same-origin') return true;
  return req.headers['x-visra-csrf'] === '1';
}

export class PgSsoFlowStore {
  private readonly writePool: SsoSqlLike;

  constructor(writePool: SsoSqlLike) {
    this.writePool = writePool;
  }

  public async saveFlow(args: {
    readonly state: string;
    readonly codeVerifier: string;
    readonly nonce: string;
    readonly returnTo: string;
    readonly ttlSeconds?: number;
  }): Promise<void> {
    const ttl = Math.max(60, Math.min(1800, args.ttlSeconds ?? DEFAULT_SSO_FLOW_TTL_SECONDS));
    // Opportunistically prune expired rows.
    await this.writePool.query('DELETE FROM "visra_sso_flows" WHERE "expires_at" <= NOW()');
    await this.writePool.query(
      `INSERT INTO "visra_sso_flows" ("state", "code_verifier", "nonce", "return_to", "expires_at")
       VALUES ($1, $2, $3, $4, NOW() + make_interval(secs => $5))`,
      [args.state, args.codeVerifier, args.nonce, sanitizeReturnTo(args.returnTo), ttl],
    );
  }

  public async consumeFlow(state: string): Promise<SsoFlowRecord | undefined> {
    if (!state.trim()) return undefined;
    const res = await this.writePool.query<{
      state: string;
      code_verifier: string;
      nonce: string;
      return_to: string;
    }>(
      `DELETE FROM "visra_sso_flows"
       WHERE "state" = $1 AND "expires_at" > NOW()
       RETURNING "state", "code_verifier", "nonce", "return_to"`,
      [state.trim()],
    );
    const row = res.rows[0];
    if (!row) return undefined;
    return {
      state: row.state,
      codeVerifier: row.code_verifier,
      nonce: row.nonce,
      returnTo: sanitizeReturnTo(row.return_to),
    };
  }
}
