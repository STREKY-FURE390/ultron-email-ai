import type { CalendarEventItem, EmailMessageSummary } from '../shared/types.ts';
import {
  getDecryptedGoogleTokens,
  markGoogleSessionError,
  saveGoogleTokensForSession,
  updateGoogleTokenVerification,
  type StoredGoogleTokenRecord,
} from './vault.ts';

function getGmailBase(): string {
  return process.env['OPENULTRON_GMAIL_BASE']?.replace(/\/+$/, '') || 'https://gmail.googleapis.com/gmail/v1/users/me';
}

function getCalendarBase(): string {
  return (
    process.env['OPENULTRON_CALENDAR_BASE']?.replace(/\/+$/, '') ||
    'https://www.googleapis.com/calendar/v3/calendars/primary'
  );
}

function getTokenInfoUrl(): string {
  return process.env['OPENULTRON_GOOGLE_TOKENINFO_URL']?.trim() || 'https://www.googleapis.com/oauth2/v3/tokeninfo';
}

export class GoogleAuthExpiredError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 401) {
    super(message);
    this.name = 'GoogleAuthExpiredError';
    this.statusCode = statusCode;
  }
}

async function googleFetch<T>(
  accessToken: string,
  url: string,
  init: RequestInit = {},
  sessionId?: string,
): Promise<T> {
  const resp = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });

  if (resp.status === 204) {
    return {} as T;
  }

  const data = (await resp.json().catch(() => ({}))) as T & {
    error?: { code?: number; message?: string; status?: string };
  };

  if (!resp.ok) {
    const msg = data.error?.message || `Google API returned HTTP ${resp.status}`;
    if (resp.status === 401) {
      if (sessionId) {
        markGoogleSessionError(
          sessionId,
          'Google OAuth access token expired or was revoked. Reconnect Google in Connected Accounts.',
          true,
        );
      }
      throw new GoogleAuthExpiredError(
        `Google OAuth access token expired (${msg}). Please click Reconnect in Connected Accounts.`,
        401,
      );
    }
    const err = new Error(msg) as Error & { status?: number };
    err.status = resp.status;
    throw err;
  }
  return data;
}

export async function verifyGoogleTokenInfo(accessToken: string): Promise<{
  valid: boolean;
  email: string | null;
  scopes: string[];
  expiresIn: number;
  error?: string;
}> {
  try {
    const resp = await fetch(`${getTokenInfoUrl()}?access_token=${encodeURIComponent(accessToken)}`);
    const data = (await resp.json().catch(() => ({}))) as {
      email?: string;
      scope?: string;
      expires_in?: string | number;
      error_description?: string;
      error?: string;
    };
    if (!resp.ok || data.error) {
      return {
        valid: false,
        email: null,
        scopes: [],
        expiresIn: 0,
        error: data.error_description || data.error || 'Google access token is invalid or expired.',
      };
    }
    return {
      valid: true,
      email: data.email || null,
      scopes: (data.scope || '').split(/\s+/).filter(Boolean),
      expiresIn: Number(data.expires_in || 0),
    };
  } catch (err) {
    return {
      valid: false,
      email: null,
      scopes: [],
      expiresIn: 0,
      error: err instanceof Error ? err.message : 'Unable to verify Google token',
    };
  }
}

export async function getValidGoogleAccessToken(sessionId: string | undefined): Promise<{
  accessToken: string;
  record: StoredGoogleTokenRecord;
} | null> {
  if (!sessionId) return null;
  const decrypted = getDecryptedGoogleTokens(sessionId);
  if (!decrypted) return null;

  const { accessToken, refreshToken, record } = decrypted;
  if (record.needsReconnect) {
    return null;
  }

  // Still valid with safety buffer
  if (record.expiresAt > Date.now() + 30_000) {
    return { accessToken, record };
  }

  // Optional refresh token flow when server client credentials + refresh token exist
  const clientId = process.env['GOOGLE_CLIENT_ID']?.trim();
  const clientSecret = process.env['GOOGLE_CLIENT_SECRET']?.trim();
  if (refreshToken && clientId) {
    try {
      const body = new URLSearchParams({
        client_id: clientId,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        ...(clientSecret ? { client_secret: clientSecret } : {}),
      });
      const resp = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        access_token?: string;
        expires_in?: number;
        scope?: string;
        error?: string;
        error_description?: string;
      };
      if (resp.ok && data.access_token) {
        const updated = saveGoogleTokensForSession(sessionId, {
          email: record.email,
          displayName: record.displayName,
          scopes: data.scope ? data.scope.split(/\s+/).filter(Boolean) : record.scopes,
          accessToken: data.access_token,
          expiresInSeconds: Number(data.expires_in || 3600),
        });
        return { accessToken: data.access_token, record: updated };
      }
    } catch {
      // Fall through to tokeninfo verification check
    }
  }

  // Verify whether current token is actually still accepted by Google
  const info = await verifyGoogleTokenInfo(accessToken);
  if (info.valid && info.expiresIn > 0) {
    updateGoogleTokenVerification(sessionId, {
      email: info.email,
      scopes: info.scopes,
      expiresInSeconds: info.expiresIn,
    });
    const refreshedDecrypted = getDecryptedGoogleTokens(sessionId);
    if (refreshedDecrypted) {
      return { accessToken: refreshedDecrypted.accessToken, record: refreshedDecrypted.record };
    }
  }

  markGoogleSessionError(
    sessionId,
    info.error || 'Google OAuth access token expired after 1 hour. Reconnect Google in Connected Accounts.',
    true,
  );
  return null;
}

interface GmailMessagePayload {
  mimeType?: string;
  body?: { data?: string };
  headers?: Array<{ name?: string; value?: string }>;
  parts?: GmailMessagePayload[];
}

interface GmailMessageResource {
  id: string;
  threadId?: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: GmailMessagePayload;
}

function decodeBase64Url(data: string): string {
  const normalized = data.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(normalized, 'base64').toString('utf8');
}

function stripHtmlTags(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function findPartBodyByMime(payload: GmailMessagePayload | undefined, targetMime: string): string {
  if (!payload) return '';
  if (payload.mimeType === targetMime && payload.body?.data) {
    return decodeBase64Url(payload.body.data);
  }
  if (payload.parts) {
    for (const part of payload.parts) {
      const found = findPartBodyByMime(part, targetMime);
      if (found) return found;
    }
  }
  return '';
}

function extractPlainTextFromPayload(payload?: GmailMessagePayload): string {
  if (!payload) return '';
  const plain = findPartBodyByMime(payload, 'text/plain');
  if (plain.trim()) return plain.trim();

  const html = findPartBodyByMime(payload, 'text/html');
  if (html.trim()) return stripHtmlTags(html);

  if (payload.body?.data) {
    return stripHtmlTags(decodeBase64Url(payload.body.data));
  }
  return '';
}

function getHeader(headers: Array<{ name?: string; value?: string }> | undefined, target: string): string {
  const lower = target.toLowerCase();
  return headers?.find((h) => h.name?.toLowerCase() === lower)?.value || '';
}

function mapGmailMessage(msg: GmailMessageResource, maxBodyChars = 4000): EmailMessageSummary {
  const headers = msg.payload?.headers;
  const from = getHeader(headers, 'From') || 'Unknown sender';
  const toRaw = getHeader(headers, 'To');
  const subject = getHeader(headers, 'Subject') || '(No Subject)';
  const dateHeader = getHeader(headers, 'Date');
  const receivedAt = msg.internalDate
    ? new Date(Number(msg.internalDate)).toISOString()
    : dateHeader
      ? new Date(dateHeader).toISOString()
      : new Date().toISOString();
  const bodyText = extractPlainTextFromPayload(msg.payload) || msg.snippet || '';

  return {
    id: msg.id,
    threadId: msg.threadId,
    provider: 'gmail',
    from,
    to: toRaw ? toRaw.split(',').map((s) => s.trim()).filter(Boolean) : [],
    subject,
    snippet: msg.snippet || bodyText.slice(0, 180),
    bodyText: bodyText.slice(0, maxBodyChars),
    receivedAt,
    isUnread: Boolean(msg.labelIds?.includes('UNREAD')),
  };
}

export async function listGmailEmails(
  accessToken: string,
  opts: { limit?: number; query?: string; unreadOnly?: boolean } = {},
  sessionId?: string,
): Promise<EmailMessageSummary[]> {
  const limit = Math.min(Math.max(opts.limit ?? 8, 1), 20);
  const queryParts: string[] = [];
  if (opts.unreadOnly && !(opts.query || '').toLowerCase().includes('is:unread')) {
    queryParts.push('is:unread');
  }
  if (opts.query?.trim()) {
    queryParts.push(opts.query.trim());
  }
  const combinedQuery = queryParts.join(' ').trim();
  const queryParam = combinedQuery ? `&q=${encodeURIComponent(combinedQuery)}` : '';
  const labelParam = opts.unreadOnly ? '&labelIds=UNREAD' : '';
  const gmailBase = getGmailBase();

  const listData = await googleFetch<{ messages?: Array<{ id: string }> }>(
    accessToken,
    `${gmailBase}/messages?maxResults=${limit}${labelParam}${queryParam}`,
    {},
    sessionId,
  );

  const ids = (listData.messages ?? []).map((m) => m.id);
  if (ids.length === 0) return [];

  const details = await Promise.all(
    ids.map((id) =>
      googleFetch<GmailMessageResource>(
        accessToken,
        `${gmailBase}/messages/${encodeURIComponent(id)}?format=full`,
        {},
        sessionId,
      ),
    ),
  );

  return details.map((msg) => mapGmailMessage(msg, 4000));
}

export async function getGmailEmailById(
  accessToken: string,
  messageId: string,
  sessionId?: string,
): Promise<EmailMessageSummary> {
  const gmailBase = getGmailBase();
  const msg = await googleFetch<GmailMessageResource>(
    accessToken,
    `${gmailBase}/messages/${encodeURIComponent(messageId)}?format=full`,
    {},
    sessionId,
  );
  return mapGmailMessage(msg, 8000);
}

function buildRfc2822RawEmail(params: { to: string[]; subject: string; body: string }): string {
  const lines = [
    `To: ${params.to.join(', ')}`,
    `Subject: ${params.subject.replace(/[\r\n]+/g, ' ')}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    '',
    params.body,
  ];
  return Buffer.from(lines.join('\r\n'), 'utf8').toString('base64url');
}

export async function createGmailDraft(
  accessToken: string,
  draft: { to: string[]; subject: string; body: string; threadId?: string },
  sessionId?: string,
): Promise<{ id: string }> {
  const raw = buildRfc2822RawEmail(draft);
  const res = await googleFetch<{ id: string }>(
    accessToken,
    `${getGmailBase()}/drafts`,
    {
      method: 'POST',
      body: JSON.stringify({
        message: {
          raw,
          ...(draft.threadId ? { threadId: draft.threadId } : {}),
        },
      }),
    },
    sessionId,
  );
  return { id: res.id };
}

export async function sendGmailEmail(
  accessToken: string,
  payload: { to: string[]; subject: string; body: string; threadId?: string },
  sessionId?: string,
): Promise<{ id: string }> {
  const raw = buildRfc2822RawEmail(payload);
  const res = await googleFetch<{ id: string }>(
    accessToken,
    `${getGmailBase()}/messages/send`,
    {
      method: 'POST',
      body: JSON.stringify({
        raw,
        ...(payload.threadId ? { threadId: payload.threadId } : {}),
      }),
    },
    sessionId,
  );
  return { id: res.id };
}

interface GoogleCalendarEventResource {
  id: string;
  summary?: string;
  description?: string;
  location?: string;
  status?: string;
  htmlLink?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  attendees?: Array<{ email?: string }>;
}

function mapGoogleCalendarEvent(ev: GoogleCalendarEventResource): CalendarEventItem {
  return {
    id: ev.id,
    provider: 'google',
    title: ev.summary || '(Untitled Event)',
    startIso: ev.start?.dateTime || ev.start?.date || '',
    endIso: ev.end?.dateTime || ev.end?.date || '',
    location: ev.location,
    description: ev.description,
    attendees: (ev.attendees ?? []).map((a) => a.email).filter((x): x is string => Boolean(x)),
    status: ev.status || 'confirmed',
    htmlLink: ev.htmlLink,
  };
}

export async function listGoogleCalendarEvents(
  accessToken: string,
  opts: { startIso?: string; endIso?: string; query?: string; limit?: number } = {},
  sessionId?: string,
): Promise<CalendarEventItem[]> {
  const hasQuery = Boolean(opts.query?.trim());
  const timeMin =
    opts.startIso ||
    new Date(Date.now() - (hasQuery ? 30 * 24 : 2) * 3600_000).toISOString();
  const timeMax =
    opts.endIso ||
    new Date(Date.now() + (hasQuery ? 90 : 7) * 24 * 3600_000).toISOString();
  const maxResults = Math.min(Math.max(opts.limit ?? 15, 1), 30);
  const queryParam = hasQuery ? `&q=${encodeURIComponent(opts.query!.trim())}` : '';

  const url = `${getCalendarBase()}/events?singleEvents=true&orderBy=startTime&timeMin=${encodeURIComponent(timeMin)}&timeMax=${encodeURIComponent(timeMax)}&maxResults=${maxResults}${queryParam}`;
  const data = await googleFetch<{ items?: GoogleCalendarEventResource[] }>(
    accessToken,
    url,
    {},
    sessionId,
  );
  return (data.items ?? []).map(mapGoogleCalendarEvent);
}

export async function createGoogleCalendarEvent(
  accessToken: string,
  event: {
    title: string;
    startIso: string;
    endIso: string;
    timezone?: string;
    location?: string;
    description?: string;
    attendees?: string[];
  },
  sessionId?: string,
): Promise<CalendarEventItem> {
  const tz = event.timezone || 'UTC';
  const created = await googleFetch<GoogleCalendarEventResource>(
    accessToken,
    `${getCalendarBase()}/events`,
    {
      method: 'POST',
      body: JSON.stringify({
        summary: event.title,
        location: event.location,
        description: event.description,
        start: { dateTime: event.startIso, timeZone: tz },
        end: { dateTime: event.endIso, timeZone: tz },
        attendees: (event.attendees ?? []).map((email) => ({ email })),
      }),
    },
    sessionId,
  );
  return mapGoogleCalendarEvent(created);
}

export async function updateGoogleCalendarEvent(
  accessToken: string,
  eventId: string,
  updates: {
    title?: string;
    startIso?: string;
    endIso?: string;
    timezone?: string;
    location?: string;
    description?: string;
  },
  sessionId?: string,
): Promise<CalendarEventItem> {
  const tz = updates.timezone || 'UTC';
  const body: Record<string, unknown> = {};
  if (updates.title) body['summary'] = updates.title;
  if (updates.location !== undefined) body['location'] = updates.location;
  if (updates.description !== undefined) body['description'] = updates.description;
  if (updates.startIso) body['start'] = { dateTime: updates.startIso, timeZone: tz };
  if (updates.endIso) body['end'] = { dateTime: updates.endIso, timeZone: tz };

  const updated = await googleFetch<GoogleCalendarEventResource>(
    accessToken,
    `${getCalendarBase()}/events/${encodeURIComponent(eventId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(body),
    },
    sessionId,
  );
  return mapGoogleCalendarEvent(updated);
}

export async function cancelGoogleCalendarEvent(
  accessToken: string,
  eventId: string,
  sessionId?: string,
): Promise<void> {
  await googleFetch(
    accessToken,
    `${getCalendarBase()}/events/${encodeURIComponent(eventId)}`,
    {
      method: 'DELETE',
    },
    sessionId,
  );
}
