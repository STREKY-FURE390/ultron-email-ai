import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express, { type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import { approveAndExecuteAction, rejectPendingAction, runAssistantCommand } from './src/server/assistant.ts';
import {
  GoogleAuthExpiredError,
  getValidGoogleAccessToken,
  listGmailEmails,
  listGoogleCalendarEvents,
  verifyGoogleTokenInfo,
} from './src/server/googleWorkspace.ts';
import { listOutlookCalendarEvents, listOutlookEmails } from './src/server/microsoftGraph.ts';
import {
  MICROSOFT_CALLBACK_PATH,
  MICROSOFT_STATE_COOKIE,
  SESSION_COOKIE_NAME,
  consumeMicrosoftState,
  createMicrosoftAuthUrl,
  exchangeMicrosoftCode,
  getExpectedOrigin,
  getMicrosoftRedirectUri,
  getValidMicrosoftAccessToken,
  isAllowedRequestOrigin,
  isMicrosoftOAuthConfigured,
  renderOAuthCallbackHtml,
  revokeMicrosoftSession,
} from './src/server/microsoftOAuth.ts';
import {
  PROVIDER_CATALOG,
  getPublicProvidersState,
  isValidProviderId,
  testProviderConnection,
  transcribeAudioWithGemini,
} from './src/server/providers.ts';
import { parseSimulationMode, prepareSimulationContext } from './src/server/simulation.ts';
import { redactSecrets } from './src/server/redact.ts';
import {
  appendActivityLog,
  deleteGoogleSession,
  deleteProviderCredentials,
  getActivityLog,
  getDecryptedGoogleTokens,
  getDefaultProvider,
  getGoogleRecordForSession,
  getMicrosoftRecordForSession,
  isWizardCompleted,
  saveGoogleTokensForSession,
  saveProviderCredentials,
  setDefaultProvider,
  setWizardCompleted,
} from './src/server/vault.ts';
import type { AIProviderId, BootstrapResponse, MicrosoftServiceId } from './src/shared/types.ts';

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

const SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/',
  maxAge: 30 * 24 * 60 * 60 * 1000,
};

const STATE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: MICROSOFT_CALLBACK_PATH,
  maxAge: 10 * 60 * 1000,
};

function ensureSessionId(req: Request, res: Response): string {
  const existing = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  if (existing && /^[0-9a-f]{32,128}$/i.test(existing)) {
    return existing;
  }
  const created = crypto.randomBytes(32).toString('hex');
  res.cookie(SESSION_COOKIE_NAME, created, SESSION_COOKIE_OPTIONS);
  return created;
}

function checkSameOriginMutation(req: Request, res: Response): boolean {
  const origin = req.headers.origin;
  if (isAllowedRequestOrigin(origin)) {
    return true;
  }
  // Allow localhost fallback only when APP_URL is not set to a remote URL
  const expected = getExpectedOrigin();
  if (expected === 'http://localhost:3000' && origin === 'http://localhost:3000') {
    return true;
  }
  res.status(403).json({ error: 'Forbidden origin for cookie-authenticated mutation.' });
  return false;
}

async function buildGooglePublicStatus(
  sessionId: string | undefined,
): Promise<BootstrapResponse['googleStatus']> {
  let record = getGoogleRecordForSession(sessionId);
  if (!record) {
    return {
      connected: false,
      needsReconnect: false,
      email: null,
      displayName: null,
      scopes: [],
      expiresAt: null,
      lastVerifiedAt: null,
      lastError: null,
    };
  }

  if (!record.needsReconnect && record.expiresAt <= Date.now() + 15_000) {
    await getValidGoogleAccessToken(sessionId).catch(() => null);
    record = getGoogleRecordForSession(sessionId);
    if (!record) {
      return {
        connected: false,
        needsReconnect: false,
        email: null,
        displayName: null,
        scopes: [],
        expiresAt: null,
        lastVerifiedAt: null,
        lastError: null,
      };
    }
  }

  return {
    connected: !record.needsReconnect,
    needsReconnect: record.needsReconnect,
    email: record.email,
    displayName: record.displayName,
    scopes: record.scopes,
    expiresAt: new Date(record.expiresAt).toISOString(),
    lastVerifiedAt: record.lastVerifiedAt,
    lastError: record.lastError,
  };
}

async function resolveGoogleAccessTokenForRequest(
  req: Request,
  sessionId: string,
): Promise<string | undefined> {
  const headerTokenRaw =
    typeof req.headers['x-google-access-token'] === 'string'
      ? req.headers['x-google-access-token'].trim()
      : req.headers.authorization?.startsWith('Bearer ')
        ? req.headers.authorization.slice(7).trim()
        : '';

  if (headerTokenRaw) {
    const existing = getGoogleRecordForSession(sessionId);
    if (!existing || existing.needsReconnect || existing.expiresAt <= Date.now() + 30_000) {
      const info = await verifyGoogleTokenInfo(headerTokenRaw);
      if (info.valid) {
        saveGoogleTokensForSession(sessionId, {
          email: info.email || existing?.email || 'Google Account',
          displayName: existing?.displayName,
          scopes: info.scopes,
          accessToken: headerTokenRaw,
          expiresInSeconds: info.expiresIn || 3600,
        });
        return headerTokenRaw;
      }
      // Header token invalid/expired; fall through to check if vault holds a newer valid token
    } else {
      return headerTokenRaw;
    }
  }

  const valid = await getValidGoogleAccessToken(sessionId);
  return valid?.accessToken;
}

function buildMicrosoftPublicStatus(sessionId: string | undefined): BootstrapResponse['microsoftStatus'] {
  const record = getMicrosoftRecordForSession(sessionId);
  if (!record) {
    return {
      connected: false,
      needsReconnect: false,
      email: null,
      displayName: null,
      scopes: [],
      expiresAt: null,
      lastRefreshedAt: null,
      lastError: null,
    };
  }
  return {
    connected: !record.needsReconnect,
    needsReconnect: record.needsReconnect,
    email: record.email,
    displayName: record.displayName,
    scopes: record.scopes,
    expiresAt: new Date(record.expiresAt).toISOString(),
    lastRefreshedAt: record.lastRefreshedAt,
    lastError: record.lastError,
  };
}

app.get('/api/bootstrap', async (req, res) => {
  const sessionId = ensureSessionId(req, res);
  const payload: BootstrapResponse = {
    wizardCompleted: isWizardCompleted(),
    defaultProvider: getDefaultProvider(),
    providers: getPublicProvidersState(),
    googleStatus: await buildGooglePublicStatus(sessionId),
    microsoftConfigured: isMicrosoftOAuthConfigured(),
    microsoftRedirectUris: {
      activeCallbackUrl: getMicrosoftRedirectUri(),
    },
    microsoftStatus: buildMicrosoftPublicStatus(sessionId),
    activityLog: getActivityLog(),
  };
  res.json(payload);
});

app.post('/api/wizard/complete', (req, res) => {
  const sessionId = ensureSessionId(req, res);
  const completed = Boolean(req.body?.completed ?? true);
  setWizardCompleted(completed);
  appendActivityLog({
    category: 'assistant',
    action: completed ? 'wizard_completed' : 'wizard_reopened',
    target: 'OpenUltron Setup Wizard',
    status: 'success',
    detail: completed ? 'Completed initial assistant configuration.' : 'Reopened setup wizard.',
  });
  res.json({ wizardCompleted: isWizardCompleted(), sessionReady: Boolean(sessionId) });
});

app.post('/api/providers/:id/save', (req, res) => {
  const id = req.params.id;
  if (!isValidProviderId(id)) {
    res.status(400).json({ error: `Unknown AI provider: ${id}` });
    return;
  }

  const apiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey : undefined;
  const baseUrl = typeof req.body?.baseUrl === 'string' ? req.body.baseUrl : undefined;
  const selectedModel = typeof req.body?.selectedModel === 'string' ? req.body.selectedModel : undefined;

  saveProviderCredentials(id, { apiKey, baseUrl, selectedModel });
  appendActivityLog({
    category: 'ai_provider',
    action: 'save_credentials',
    target: PROVIDER_CATALOG[id].name,
    status: 'success',
    detail: `Saved encrypted configuration${selectedModel ? ` (model: ${selectedModel})` : ''}.`,
  });

  res.json({
    ok: true,
    providers: getPublicProvidersState(),
    activityLog: getActivityLog(),
  });
});

app.post('/api/providers/:id/test', async (req, res) => {
  const id = req.params.id;
  if (!isValidProviderId(id)) {
    res.status(400).json({ error: `Unknown AI provider: ${id}` });
    return;
  }

  const apiKey = typeof req.body?.apiKey === 'string' && req.body.apiKey.trim() ? req.body.apiKey.trim() : undefined;
  const baseUrl = typeof req.body?.baseUrl === 'string' && req.body.baseUrl.trim() ? req.body.baseUrl.trim() : undefined;
  const model = typeof req.body?.model === 'string' && req.body.model.trim() ? req.body.model.trim() : undefined;

  const result = await testProviderConnection(id, { apiKey, baseUrl, model, persistResult: true });
  res.status(result.ok ? 200 : 400).json({
    ...result,
    providers: getPublicProvidersState(),
    activityLog: getActivityLog(),
  });
});

app.post('/api/providers/:id/default', (req, res) => {
  const id = req.params.id;
  if (!isValidProviderId(id)) {
    res.status(400).json({ error: `Unknown AI provider: ${id}` });
    return;
  }
  setDefaultProvider(id);
  appendActivityLog({
    category: 'ai_provider',
    action: 'set_default_provider',
    target: PROVIDER_CATALOG[id].name,
    status: 'success',
    detail: `Set ${PROVIDER_CATALOG[id].name} as default OpenUltron brain.`,
  });
  res.json({
    ok: true,
    defaultProvider: getDefaultProvider(),
    providers: getPublicProvidersState(),
    activityLog: getActivityLog(),
  });
});

app.delete('/api/providers/:id', (req, res) => {
  const id = req.params.id;
  if (!isValidProviderId(id)) {
    res.status(400).json({ error: `Unknown AI provider: ${id}` });
    return;
  }
  deleteProviderCredentials(id);
  appendActivityLog({
    category: 'ai_provider',
    action: 'delete_credentials',
    target: PROVIDER_CATALOG[id].name,
    status: 'success',
    detail: `Deleted encrypted API credentials for ${PROVIDER_CATALOG[id].name}.`,
  });
  res.json({
    ok: true,
    providers: getPublicProvidersState(),
    activityLog: getActivityLog(),
  });
});

// Microsoft OAuth 2.0 PKCE routes
app.get('/api/oauth/microsoft/url', (req, res) => {
  const sessionId = ensureSessionId(req, res);
  const rawService = typeof req.query['service'] === 'string' ? req.query['service'] : 'microsoft_365';
  const service: MicrosoftServiceId =
    rawService === 'outlook_mail' || rawService === 'outlook_calendar' || rawService === 'microsoft_365'
      ? rawService
      : 'microsoft_365';
  const includeMailReadWrite = req.query['includeMailReadWrite'] === 'true';

  try {
    const { url, nonce, scopes } = createMicrosoftAuthUrl({
      sessionId,
      service,
      includeMailReadWrite,
    });
    res.cookie(MICROSOFT_STATE_COOKIE, nonce, STATE_COOKIE_OPTIONS);
    res.json({ url, scopes, redirectUri: getMicrosoftRedirectUri() });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Unable to initialize Microsoft OAuth.',
      redirectUri: getMicrosoftRedirectUri(),
    });
  }
});

app.get([MICROSOFT_CALLBACK_PATH, `${MICROSOFT_CALLBACK_PATH}/`], async (req, res) => {
  const error = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
  const errorDesc = typeof req.query['error_description'] === 'string' ? req.query['error_description'] : undefined;
  const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
  const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
  const cookieNonce = req.cookies?.[MICROSOFT_STATE_COOKIE] as string | undefined;

  res.clearCookie(MICROSOFT_STATE_COOKIE, STATE_COOKIE_OPTIONS);

  if (error) {
    const msg = errorDesc || error;
    appendActivityLog({
      category: 'oauth',
      action: 'microsoft_oauth_denied',
      target: 'Microsoft Identity',
      status: 'error',
      detail: msg,
    });
    res.status(400).type('html').send(renderOAuthCallbackHtml(false, msg));
    return;
  }

  const pending = consumeMicrosoftState(state, cookieNonce);
  if (!code || !pending) {
    appendActivityLog({
      category: 'security',
      action: 'oauth_state_mismatch',
      target: 'Microsoft OAuth Callback',
      status: 'blocked',
      detail: 'Blocked OAuth callback due to missing, expired, or invalid CSRF state/nonce.',
    });
    res.status(400).type('html').send(renderOAuthCallbackHtml(false, 'Invalid or expired OAuth state.'));
    return;
  }

  try {
    await exchangeMicrosoftCode({ code, pending });
    res.type('html').send(renderOAuthCallbackHtml(true));
  } catch (err) {
    const safeMsg = redactSecrets(err instanceof Error ? err.message : 'Token exchange failed');
    res.status(500).type('html').send(renderOAuthCallbackHtml(false, safeMsg));
  }
});

app.get('/api/oauth/microsoft/status', (req, res) => {
  const sessionId = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  res.json(buildMicrosoftPublicStatus(sessionId));
});

app.post('/api/oauth/microsoft/refresh', async (req, res) => {
  if (!checkSameOriginMutation(req, res)) return;
  const sessionId = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  try {
    await getValidMicrosoftAccessToken(sessionId);
    res.json({
      ok: true,
      microsoftStatus: buildMicrosoftPublicStatus(sessionId),
      activityLog: getActivityLog(),
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Refresh failed',
      microsoftStatus: buildMicrosoftPublicStatus(sessionId),
      activityLog: getActivityLog(),
    });
  }
});

app.post('/api/oauth/microsoft/disconnect', (req, res) => {
  if (!checkSameOriginMutation(req, res)) return;
  const sessionId = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  revokeMicrosoftSession(sessionId);
  res.json({
    ok: true,
    microsoftStatus: buildMicrosoftPublicStatus(sessionId),
    activityLog: getActivityLog(),
  });
});

// Google Workspace token verification, encrypted backend session persistence & activity auditing
app.post('/api/google/verify', async (req, res) => {
  const sessionId = ensureSessionId(req, res);
  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    res.status(401).json({ valid: false, error: 'Missing Google Bearer access token.' });
    return;
  }
  const info = await verifyGoogleTokenInfo(token);
  if (!info.valid) {
    appendActivityLog({
      category: 'oauth',
      action: 'google_token_verify',
      target: 'Google Workspace',
      status: 'error',
      detail: info.error || 'Token verification failed',
    });
    res.status(401).json(info);
    return;
  }

  const displayName =
    typeof req.body?.displayName === 'string' && req.body.displayName.trim()
      ? req.body.displayName.trim()
      : undefined;
  const fallbackEmail =
    typeof req.body?.email === 'string' && req.body.email.trim()
      ? req.body.email.trim()
      : 'Google Account';

  saveGoogleTokensForSession(sessionId, {
    email: info.email || fallbackEmail,
    displayName,
    scopes: info.scopes,
    accessToken: token,
    expiresInSeconds: info.expiresIn || 3600,
  });

  if (req.body?.logConnect) {
    appendActivityLog({
      category: 'oauth',
      action: 'google_connect',
      target: info.email || fallbackEmail,
      status: 'success',
      detail: `Verified & stored encrypted Google OAuth session (scopes: ${info.scopes.join(', ')})`,
    });
  }
  res.json({
    ...info,
    googleStatus: await buildGooglePublicStatus(sessionId),
    activityLog: getActivityLog(),
  });
});

app.post('/api/google/disconnect', async (req, res) => {
  const sessionId = ensureSessionId(req, res);
  const authHeader = req.headers.authorization;
  const headerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const storedTokens = getDecryptedGoogleTokens(sessionId);
  const token = headerToken || storedTokens?.accessToken || '';
  const email =
    (typeof req.body?.email === 'string' && req.body.email.trim()) ||
    storedTokens?.record.email ||
    'Google Account';

  let revokedUpstream = false;
  if (token) {
    try {
      const revokeResp = await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      });
      revokedUpstream = revokeResp.ok;
    } catch {
      revokedUpstream = false;
    }
  }
  deleteGoogleSession(sessionId);
  appendActivityLog({
    category: 'oauth',
    action: 'google_disconnect',
    target: email,
    status: 'success',
    detail: revokedUpstream
      ? 'Disconnected Google Workspace and revoked OAuth access token upstream.'
      : 'Disconnected Google Workspace session and cleared backend encrypted tokens.',
  });
  res.json({
    ok: true,
    revokedUpstream,
    googleStatus: await buildGooglePublicStatus(sessionId),
    activityLog: getActivityLog(),
  });
});

// Live Inbox & Calendar summary endpoints for HUD quick inspection
app.get('/api/workspace/emails', async (req, res) => {
  const sessionId = ensureSessionId(req, res);
  const googleToken = await resolveGoogleAccessTokenForRequest(req, sessionId);
  const query = typeof req.query['q'] === 'string' ? req.query['q'] : undefined;
  const unreadOnly = req.query['unreadOnly'] === 'true';

  const emails = [];
  const errors: string[] = [];

  if (googleToken) {
    try {
      emails.push(...(await listGmailEmails(googleToken, { limit: 6, query, unreadOnly }, sessionId)));
    } catch (err) {
      errors.push(`Gmail: ${err instanceof Error ? err.message : 'failed'}`);
    }
  }
  if (getMicrosoftRecordForSession(sessionId)) {
    try {
      emails.push(...(await listOutlookEmails(sessionId, { limit: 6, query, unreadOnly })));
    } catch (err) {
      errors.push(`Outlook: ${err instanceof Error ? err.message : 'failed'}`);
    }
  }

  emails.sort((a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime());
  res.json({
    emails: emails.slice(0, 12),
    errors,
    googleStatus: await buildGooglePublicStatus(sessionId),
  });
});

app.get('/api/workspace/events', async (req, res) => {
  const sessionId = ensureSessionId(req, res);
  const googleToken = await resolveGoogleAccessTokenForRequest(req, sessionId);
  const query = typeof req.query['q'] === 'string' ? req.query['q'] : undefined;

  const events = [];
  const errors: string[] = [];

  if (googleToken) {
    try {
      events.push(...(await listGoogleCalendarEvents(googleToken, { limit: 8, query }, sessionId)));
    } catch (err) {
      if (!(err instanceof GoogleAuthExpiredError)) {
        errors.push(`Google Calendar: ${err instanceof Error ? err.message : 'failed'}`);
      } else {
        errors.push(`Google Calendar: ${err.message}`);
      }
    }
  }
  if (getMicrosoftRecordForSession(sessionId)) {
    try {
      events.push(...(await listOutlookCalendarEvents(sessionId, { limit: 8, query })));
    } catch (err) {
      errors.push(`Outlook Calendar: ${err instanceof Error ? err.message : 'failed'}`);
    }
  }

  events.sort((a, b) => new Date(a.startIso).getTime() - new Date(b.startIso).getTime());
  res.json({
    events: events.slice(0, 12),
    errors,
    googleStatus: await buildGooglePublicStatus(sessionId),
  });
});

// Assistant command + approval gates
app.post('/api/assistant/command', async (req, res) => {
  const sessionId = ensureSessionId(req, res);
  const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  if (!message) {
    res.status(400).json({ error: 'Command message cannot be empty.' });
    return;
  }

  const history = Array.isArray(req.body?.history)
    ? req.body.history
        .filter(
          (item: unknown): item is { role: 'user' | 'assistant'; content: string } =>
            typeof item === 'object' &&
            item !== null &&
            ((item as { role?: unknown }).role === 'user' || (item as { role?: unknown }).role === 'assistant') &&
            typeof (item as { content?: unknown }).content === 'string',
        )
        .slice(-10)
    : [];

  const timezone = typeof req.body?.timezone === 'string' ? req.body.timezone : 'UTC';
  const googleAccessToken = await resolveGoogleAccessTokenForRequest(req, sessionId);
  const providerOverride =
    typeof req.body?.providerOverride === 'string' && isValidProviderId(req.body.providerOverride)
      ? req.body.providerOverride
      : undefined;
  const simulationMode = parseSimulationMode(req.body?.simulationMode);

  const simContext = await prepareSimulationContext(simulationMode);
  try {
    const result = await runAssistantCommand({
      sessionId,
      message,
      history,
      timezone,
      googleAccessToken,
      providerOverride: simContext.providerOverride ?? providerOverride,
      retryBaseDelayMs: simContext.retryBaseDelayMs,
      ollamaBaseUrlOverride: simContext.ollamaBaseUrlOverride,
      openRouterBaseUrlOverride: simContext.openRouterBaseUrlOverride,
      forceOpenRouterFallback: simContext.forceOpenRouterFallback,
      geminiTurnExecutor: simContext.geminiTurnExecutor,
    });
    res.json({ ...result, activityLog: getActivityLog() });
  } catch (err) {
    const errMsg = redactSecrets(err instanceof Error ? err.message : 'Assistant command failed');
    appendActivityLog({
      category: 'assistant',
      action: 'command_error',
      target: getDefaultProvider(),
      status: 'error',
      detail: errMsg,
    });
    res.status(500).json({ error: errMsg, activityLog: getActivityLog() });
  } finally {
    await simContext.cleanup();
  }
});

app.post('/api/assistant/command/stream', async (req, res) => {
  const sessionId = ensureSessionId(req, res);
  const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  if (!message) {
    res.status(400).json({ error: 'Command message cannot be empty.' });
    return;
  }

  const history = Array.isArray(req.body?.history)
    ? req.body.history
        .filter(
          (item: unknown): item is { role: 'user' | 'assistant'; content: string } =>
            typeof item === 'object' &&
            item !== null &&
            ((item as { role?: unknown }).role === 'user' || (item as { role?: unknown }).role === 'assistant') &&
            typeof (item as { content?: unknown }).content === 'string',
        )
        .slice(-10)
    : [];

  const timezone = typeof req.body?.timezone === 'string' ? req.body.timezone : 'UTC';
  const googleAccessToken = await resolveGoogleAccessTokenForRequest(req, sessionId);
  const providerOverride =
    typeof req.body?.providerOverride === 'string' && isValidProviderId(req.body.providerOverride)
      ? req.body.providerOverride
      : undefined;
  const simulationMode = parseSimulationMode(req.body?.simulationMode);

  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let closed = false;
  res.on('close', () => {
    if (!res.writableEnded) {
      closed = true;
    }
  });

  if (!res.writableEnded && !res.destroyed) {
    res.write(': connected\n\n');
  }

  const sendEvent = (event: string, data: unknown) => {
    if (closed || res.writableEnded || res.destroyed) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  const simContext = await prepareSimulationContext(simulationMode);
  try {
    const result = await runAssistantCommand({
      sessionId,
      message,
      history,
      timezone,
      googleAccessToken,
      providerOverride: simContext.providerOverride ?? providerOverride,
      retryBaseDelayMs: simContext.retryBaseDelayMs,
      ollamaBaseUrlOverride: simContext.ollamaBaseUrlOverride,
      openRouterBaseUrlOverride: simContext.openRouterBaseUrlOverride,
      forceOpenRouterFallback: simContext.forceOpenRouterFallback,
      geminiTurnExecutor: simContext.geminiTurnExecutor,
      callbacks: {
        onStatus: (statusPayload) => sendEvent('status', statusPayload),
        onToken: (tokenPayload) => sendEvent('token', tokenPayload),
      },
    });
    sendEvent('done', { ...result, activityLog: getActivityLog() });
  } catch (err) {
    const errMsg = redactSecrets(err instanceof Error ? err.message : 'Assistant command failed');
    appendActivityLog({
      category: 'assistant',
      action: 'command_error',
      target: getDefaultProvider(),
      status: 'error',
      detail: errMsg,
    });
    sendEvent('error', { error: errMsg, activityLog: getActivityLog() });
  } finally {
    await simContext.cleanup();
    if (!res.writableEnded && !res.destroyed) {
      res.end();
    }
  }
});

app.post('/api/assistant/actions/:id/approve', async (req, res) => {
  const sessionId = ensureSessionId(req, res);
  const googleAccessToken = await resolveGoogleAccessTokenForRequest(req, sessionId);
  const editedDetails =
    typeof req.body?.editedDetails === 'object' && req.body.editedDetails !== null
      ? (req.body.editedDetails as Record<string, unknown>)
      : undefined;

  try {
    const action = await approveAndExecuteAction({
      actionId: req.params.id,
      sessionId,
      googleAccessToken,
      editedDetails,
    });
    res.json({ action, activityLog: getActivityLog() });
  } catch (err) {
    res.status(400).json({
      error: redactSecrets(err instanceof Error ? err.message : 'Failed to execute action'),
      activityLog: getActivityLog(),
    });
  }
});

app.post('/api/assistant/actions/:id/reject', (req, res) => {
  const sessionId = ensureSessionId(req, res);
  try {
    const action = rejectPendingAction(req.params.id, sessionId);
    res.json({ action, activityLog: getActivityLog() });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to cancel pending action',
      activityLog: getActivityLog(),
    });
  }
});

app.post('/api/voice/transcribe', express.json({ limit: '8mb' }), async (req, res) => {
  ensureSessionId(req, res);
  const audioBase64 = typeof req.body?.audioBase64 === 'string' ? req.body.audioBase64.trim() : '';
  const mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType.trim() : 'audio/webm';
  const language = typeof req.body?.language === 'string' ? req.body.language.trim() : 'en-US';

  if (!audioBase64) {
    res.status(400).json({ error: 'Audio payload is required for transcription.' });
    return;
  }

  const started = Date.now();
  try {
    const transcript = await transcribeAudioWithGemini({ audioBase64, mimeType, language });
    const responseTimeMs = Date.now() - started;
    appendActivityLog({
      category: 'assistant',
      action: 'voice_transcribe',
      target: language === 'ta-IN' ? 'Tamil / English Speech' : 'English Speech',
      provider: 'Google Gemini (gemini-3.5-transcribe)',
      responseTimeMs,
      status: 'success',
      detail: `Transcribed voice command (${transcript.length} chars).`,
    });
    res.json({ ok: true, transcript, responseTimeMs });
  } catch (err) {
    const safeMsg = redactSecrets(err instanceof Error ? err.message : 'Voice transcription failed');
    appendActivityLog({
      category: 'assistant',
      action: 'voice_transcribe_error',
      target: 'gemini-3.5-transcribe',
      responseTimeMs: Date.now() - started,
      status: 'error',
      detail: safeMsg,
    });
    res.status(500).json({ error: safeMsg });
  }
});

app.get('/api/activity', (_req, res) => {
  res.json({ activityLog: getActivityLog() });
});

async function startServer() {
  const port = Number(process.env['PORT'] || 3000);
  if (process.env['NODE_ENV'] !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve('dist');
    app.use(express.static(distPath));
    app.get(/.*/, (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`OpenUltron server listening on http://0.0.0.0:${port}`);
  });
}

startServer();
