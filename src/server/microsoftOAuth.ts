import crypto from 'node:crypto';
import type { MicrosoftServiceId } from '../shared/types.ts';
import {
  appendActivityLog,
  deleteMicrosoftSession,
  getDecryptedMicrosoftTokens,
  getMicrosoftRecordForSession,
  markMicrosoftSessionError,
  saveMicrosoftTokensForSession,
} from './vault.ts';

const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 1000;

export const MICROSOFT_STATE_COOKIE = 'oauth_state_nonce';
export const SESSION_COOKIE_NAME = 'openultron_sid';
export const MICROSOFT_CALLBACK_PATH = '/auth/microsoft/callback';

interface PendingMicrosoftState {
  nonceHash: string;
  codeVerifier: string;
  sessionId: string;
  requestedScopes: string[];
  requestedService: MicrosoftServiceId;
  expiresAt: number;
}

const globalStore = globalThis as typeof globalThis & {
  __openultronMsPendingStates?: Map<string, PendingMicrosoftState>;
};

const pendingStates = (globalStore.__openultronMsPendingStates ??= new Map<string, PendingMicrosoftState>());

export function getAppUrl(): string {
  const raw = process.env['APP_URL']?.trim();
  if (!raw || raw === 'MY_APP_URL') {
    return 'http://localhost:3000';
  }
  return raw.replace(/\/+$/, '');
}

export function getExpectedOrigin(): string {
  return new URL(getAppUrl()).origin;
}

export function isAllowedRequestOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return false;
  try {
    return originHeader === getExpectedOrigin();
  } catch {
    return false;
  }
}

export function getMicrosoftRedirectUri(): string {
  return `${getAppUrl()}${MICROSOFT_CALLBACK_PATH}`;
}

export function isMicrosoftOAuthConfigured(): boolean {
  const clientId = process.env['MICROSOFT_CLIENT_ID']?.trim();
  return Boolean(clientId);
}

function getMicrosoftTenant(): string {
  return process.env['MICROSOFT_TENANT_ID']?.trim() || 'common';
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function createPkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
  return { codeVerifier, codeChallenge };
}

export function getScopesForMicrosoftService(
  service: MicrosoftServiceId,
  includeMailReadWrite = false,
  existingScopes: string[] = [],
): string[] {
  const base = ['User.Read', 'offline_access'];
  const requested = new Set<string>([...base, ...existingScopes]);

  if (service === 'outlook_mail') {
    requested.add('Mail.Read');
    requested.add('Mail.Send');
    if (includeMailReadWrite) requested.add('Mail.ReadWrite');
  } else if (service === 'outlook_calendar') {
    requested.add('Calendars.ReadWrite');
  } else if (service === 'microsoft_365') {
    requested.add('Mail.Read');
    requested.add('Mail.Send');
    requested.add('Calendars.ReadWrite');
    if (includeMailReadWrite) requested.add('Mail.ReadWrite');
  }

  return Array.from(requested);
}

export function createMicrosoftAuthUrl(params: {
  sessionId: string;
  service: MicrosoftServiceId;
  includeMailReadWrite?: boolean;
  loginHint?: string;
}): { url: string; state: string; nonce: string; scopes: string[] } {
  const clientId = process.env['MICROSOFT_CLIENT_ID']?.trim();
  if (!clientId) {
    throw new Error('MICROSOFT_CLIENT_ID is not configured in environment secrets.');
  }

  const now = Date.now();
  for (const [k, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(k);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldest = pendingStates.keys().next().value;
    if (!oldest) break;
    pendingStates.delete(oldest);
  }

  const existingRecord = getMicrosoftRecordForSession(params.sessionId);
  const scopes = getScopesForMicrosoftService(
    params.service,
    Boolean(params.includeMailReadWrite),
    existingRecord?.scopes ?? [],
  );

  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  const { codeVerifier, codeChallenge } = createPkcePair();

  pendingStates.set(state, {
    nonceHash: sha256Hex(nonce),
    codeVerifier,
    sessionId: params.sessionId,
    requestedScopes: scopes,
    requestedService: params.service,
    expiresAt: now + STATE_TTL_MS,
  });

  const tenant = getMicrosoftTenant();
  const authorizeParams = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: getMicrosoftRedirectUri(),
    response_mode: 'query',
    scope: scopes.join(' '),
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    prompt: existingRecord ? 'consent' : 'select_account',
  });
  if (params.loginHint) {
    authorizeParams.set('login_hint', params.loginHint);
  }

  const url = `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/authorize?${authorizeParams.toString()}`;
  return { url, state, nonce, scopes };
}

export function consumeMicrosoftState(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): PendingMicrosoftState | null {
  if (!incomingState || !cookieNonce) return null;
  const entry = pendingStates.get(incomingState);
  if (!entry) return null;
  pendingStates.delete(incomingState);
  if (entry.expiresAt <= Date.now()) return null;

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  if (expectedBuf.length !== actualBuf.length) return null;
  if (!crypto.timingSafeEqual(expectedBuf, actualBuf)) return null;
  return entry;
}

export async function exchangeMicrosoftCode(params: {
  code: string;
  pending: PendingMicrosoftState;
}): Promise<{ email: string; displayName: string; scopes: string[] }> {
  const clientId = process.env['MICROSOFT_CLIENT_ID']?.trim();
  const clientSecret = process.env['MICROSOFT_CLIENT_SECRET']?.trim();
  if (!clientId) {
    throw new Error('MICROSOFT_CLIENT_ID is not configured.');
  }

  const tenant = getMicrosoftTenant();
  const tokenUrl = `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`;

  const body = new URLSearchParams({
    client_id: clientId,
    grant_type: 'authorization_code',
    code: params.code,
    redirect_uri: getMicrosoftRedirectUri(),
    code_verifier: params.pending.codeVerifier,
    scope: params.pending.requestedScopes.join(' '),
  });
  if (clientSecret) {
    body.set('client_secret', clientSecret);
  }

  const tokenResp = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body,
  });

  const tokenData = (await tokenResp.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
    error?: string;
    error_description?: string;
  };

  if (!tokenResp.ok || !tokenData.access_token) {
    const errMsg = tokenData.error_description || tokenData.error || `Microsoft token exchange failed (${tokenResp.status})`;
    appendActivityLog({
      category: 'oauth',
      action: 'microsoft_connect',
      target: params.pending.requestedService,
      status: 'error',
      detail: errMsg,
    });
    throw new Error(errMsg);
  }

  const meResp = await fetch('https://graph.microsoft.com/v1.0/me?$select=displayName,mail,userPrincipalName', {
    headers: { Authorization: `Bearer ${tokenData.access_token}` },
  });
  const meData = (await meResp.json().catch(() => ({}))) as {
    displayName?: string;
    mail?: string;
    userPrincipalName?: string;
  };
  if (!meResp.ok) {
    throw new Error('Microsoft authentication succeeded, but failed to fetch Microsoft Graph profile (/me).');
  }

  const email = meData.mail || meData.userPrincipalName || 'Connected Microsoft Account';
  const displayName = meData.displayName || email;
  const grantedScopes = (tokenData.scope || params.pending.requestedScopes.join(' '))
    .split(/\s+/)
    .filter(Boolean);

  saveMicrosoftTokensForSession(params.pending.sessionId, {
    email,
    displayName,
    scopes: grantedScopes,
    accessToken: tokenData.access_token,
    refreshToken: tokenData.refresh_token,
    expiresInSeconds: tokenData.expires_in ?? 3600,
  });

  appendActivityLog({
    category: 'oauth',
    action: 'microsoft_connect',
    target: email,
    status: 'success',
    detail: `Connected ${params.pending.requestedService} with scopes: ${grantedScopes.join(', ')}`,
  });

  return { email, displayName, scopes: grantedScopes };
}

export async function getValidMicrosoftAccessToken(sessionId: string | undefined): Promise<{
  accessToken: string;
  email: string;
  scopes: string[];
}> {
  if (!sessionId) {
    throw new Error('No active session. Connect your Microsoft account first.');
  }
  const decrypted = getDecryptedMicrosoftTokens(sessionId);
  if (!decrypted) {
    throw new Error('Microsoft account is not connected.');
  }

  const { accessToken, refreshToken, record } = decrypted;
  const expiresSoon = Date.now() >= record.expiresAt - 120_000;
  if (!expiresSoon && !record.needsReconnect) {
    return { accessToken, email: record.email, scopes: record.scopes };
  }

  if (!refreshToken) {
    markMicrosoftSessionError(sessionId, 'Microsoft access token expired and no refresh token is available. Reconnect required.');
    throw new Error('Microsoft session expired. Please reconnect your Microsoft account.');
  }

  const clientId = process.env['MICROSOFT_CLIENT_ID']?.trim();
  const clientSecret = process.env['MICROSOFT_CLIENT_SECRET']?.trim();
  if (!clientId) {
    throw new Error('MICROSOFT_CLIENT_ID is not configured.');
  }

  const tenant = getMicrosoftTenant();
  const tokenUrl = `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`;
  const body = new URLSearchParams({
    client_id: clientId,
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    scope: record.scopes.join(' '),
  });
  if (clientSecret) {
    body.set('client_secret', clientSecret);
  }

  const resp = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body,
  });
  const data = (await resp.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
    error?: string;
    error_description?: string;
  };

  if (!resp.ok || !data.access_token) {
    const errMsg = data.error_description || data.error || 'Token refresh failed';
    markMicrosoftSessionError(sessionId, errMsg, true);
    appendActivityLog({
      category: 'oauth',
      action: 'microsoft_token_refresh',
      target: record.email,
      status: 'error',
      detail: errMsg,
    });
    throw new Error(`Microsoft token refresh failed: ${errMsg}. Please reconnect your account.`);
  }

  const nextScopes = (data.scope || record.scopes.join(' ')).split(/\s+/).filter(Boolean);
  saveMicrosoftTokensForSession(sessionId, {
    email: record.email,
    displayName: record.displayName,
    scopes: nextScopes,
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresInSeconds: data.expires_in ?? 3600,
    existingRefreshToken: record.encryptedRefreshToken,
  });

  appendActivityLog({
    category: 'oauth',
    action: 'microsoft_token_refresh',
    target: record.email,
    status: 'success',
    detail: 'Refreshed Microsoft Graph OAuth access token via PKCE/refresh_token flow.',
  });

  return { accessToken: data.access_token, email: record.email, scopes: nextScopes };
}

export function revokeMicrosoftSession(sessionId: string | undefined): boolean {
  const existing = getMicrosoftRecordForSession(sessionId);
  const removed = deleteMicrosoftSession(sessionId);
  if (removed) {
    appendActivityLog({
      category: 'oauth',
      action: 'microsoft_disconnect',
      target: existing?.email || 'Microsoft Account',
      status: 'success',
      detail: 'Disconnected Microsoft account and purged encrypted OAuth access/refresh tokens.',
    });
  }
  return removed;
}

export function renderOAuthCallbackHtml(success: boolean, errorMessage?: string): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS', provider: 'microsoft' }
    : { type: 'OAUTH_AUTH_ERROR', provider: 'microsoft', error: errorMessage || 'Authentication failed' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'Microsoft authentication succeeded. Closing window...'
    : `Microsoft authentication failed: ${errorMessage || 'Unknown error'}. You may close this window.`;

  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>OpenUltron Microsoft OAuth</title></head>
  <body style="background:#09090b;color:#f4f4f5;font-family:system-ui,sans-serif;padding:24px;">
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText.replace(/</g, '&lt;')}</p>
  </body>
</html>`;
}
