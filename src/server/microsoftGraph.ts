import type { CalendarEventItem, EmailMessageSummary } from '../shared/types.ts';
import { getValidMicrosoftAccessToken } from './microsoftOAuth.ts';
import { markMicrosoftSessionError } from './vault.ts';

const GRAPH_BASE = 'https://graph.microsoft.com/v1.0';

async function graphFetch<T>(
  sessionId: string | undefined,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const { accessToken } = await getValidMicrosoftAccessToken(sessionId);
  const resp = await fetch(`${GRAPH_BASE}${path}`, {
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
    error?: { code?: string; message?: string };
  };

  if (!resp.ok) {
    if (resp.status === 401 && sessionId) {
      markMicrosoftSessionError(sessionId, data.error?.message || 'Unauthorized (401)', true);
    }
    throw new Error(data.error?.message || `Microsoft Graph error (HTTP ${resp.status})`);
  }
  return data;
}

interface GraphMessage {
  id: string;
  conversationId?: string;
  subject?: string;
  bodyPreview?: string;
  body?: { contentType?: string; content?: string };
  from?: { emailAddress?: { name?: string; address?: string } };
  toRecipients?: Array<{ emailAddress?: { name?: string; address?: string } }>;
  receivedDateTime?: string;
  isRead?: boolean;
}

function stripHtml(input: string): string {
  return input
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function mapGraphMessage(msg: GraphMessage): EmailMessageSummary {
  const fromName = msg.from?.emailAddress?.name;
  const fromAddr = msg.from?.emailAddress?.address || 'unknown';
  const from = fromName ? `${fromName} <${fromAddr}>` : fromAddr;
  const to = (msg.toRecipients ?? [])
    .map((r) => r.emailAddress?.address)
    .filter((x): x is string => Boolean(x));

  const rawBody = msg.body?.content || msg.bodyPreview || '';
  const bodyText = msg.body?.contentType === 'html' ? stripHtml(rawBody) : rawBody;

  return {
    id: msg.id,
    threadId: msg.conversationId,
    provider: 'outlook',
    from,
    to,
    subject: msg.subject || '(No Subject)',
    snippet: msg.bodyPreview || bodyText.slice(0, 180),
    bodyText: bodyText.slice(0, 4000),
    receivedAt: msg.receivedDateTime || new Date().toISOString(),
    isUnread: msg.isRead === false,
  };
}

export async function listOutlookEmails(
  sessionId: string | undefined,
  opts: { limit?: number; query?: string; unreadOnly?: boolean } = {},
): Promise<EmailMessageSummary[]> {
  const limit = Math.min(Math.max(opts.limit ?? 10, 1), 25);
  const select = 'id,conversationId,subject,bodyPreview,body,from,toRecipients,receivedDateTime,isRead';
  let path = `/me/messages?$top=${limit}&$select=${select}&$orderby=receivedDateTime desc`;
  if (opts.query && opts.query.trim()) {
    const cleanQ = opts.query.replace(/"/g, '').trim();
    path = `/me/messages?$top=${limit}&$select=${select}&$search="${encodeURIComponent(cleanQ)}"`;
  } else if (opts.unreadOnly) {
    path = `/me/messages?$top=${limit}&$select=${select}&$filter=isRead eq false&$orderby=receivedDateTime desc`;
  }

  const data = await graphFetch<{ value?: GraphMessage[] }>(sessionId, path, {
    headers: opts.query ? { ConsistencyLevel: 'eventual' } : undefined,
  });
  const mapped = (data.value ?? []).map(mapGraphMessage);
  return opts.unreadOnly ? mapped.filter((m) => m.isUnread) : mapped;
}

export async function getOutlookEmailById(
  sessionId: string | undefined,
  messageId: string,
): Promise<EmailMessageSummary> {
  const select = 'id,conversationId,subject,bodyPreview,body,from,toRecipients,receivedDateTime,isRead';
  const msg = await graphFetch<GraphMessage>(
    sessionId,
    `/me/messages/${encodeURIComponent(messageId)}?$select=${select}`,
  );
  return mapGraphMessage(msg);
}

export async function createOutlookDraft(
  sessionId: string | undefined,
  draft: { to: string[]; subject: string; body: string },
): Promise<{ id: string }> {
  const created = await graphFetch<{ id: string }>(sessionId, '/me/messages', {
    method: 'POST',
    body: JSON.stringify({
      subject: draft.subject,
      body: { contentType: 'Text', content: draft.body },
      toRecipients: draft.to.map((address) => ({ emailAddress: { address } })),
    }),
  });
  return { id: created.id };
}

export async function sendOutlookEmail(
  sessionId: string | undefined,
  payload: { to: string[]; subject: string; body: string; replyToMessageId?: string },
): Promise<void> {
  if (payload.replyToMessageId) {
    await graphFetch(sessionId, `/me/messages/${encodeURIComponent(payload.replyToMessageId)}/reply`, {
      method: 'POST',
      body: JSON.stringify({
        comment: payload.body,
      }),
    });
    return;
  }

  await graphFetch(sessionId, '/me/sendMail', {
    method: 'POST',
    body: JSON.stringify({
      message: {
        subject: payload.subject,
        body: { contentType: 'Text', content: payload.body },
        toRecipients: payload.to.map((address) => ({ emailAddress: { address } })),
      },
      saveToSentItems: true,
    }),
  });
}

interface GraphEvent {
  id: string;
  subject?: string;
  start?: { dateTime?: string; timeZone?: string };
  end?: { dateTime?: string; timeZone?: string };
  location?: { displayName?: string };
  bodyPreview?: string;
  attendees?: Array<{ emailAddress?: { address?: string } }>;
  isCancelled?: boolean;
  webLink?: string;
}

function mapGraphEvent(ev: GraphEvent): CalendarEventItem {
  return {
    id: ev.id,
    provider: 'outlook',
    title: ev.subject || '(Untitled Event)',
    startIso: ev.start?.dateTime || '',
    endIso: ev.end?.dateTime || '',
    location: ev.location?.displayName || undefined,
    description: ev.bodyPreview || undefined,
    attendees: (ev.attendees ?? []).map((a) => a.emailAddress?.address).filter((x): x is string => Boolean(x)),
    status: ev.isCancelled ? 'cancelled' : 'confirmed',
    htmlLink: ev.webLink,
  };
}

export async function listOutlookCalendarEvents(
  sessionId: string | undefined,
  opts: { startIso?: string; endIso?: string; query?: string; limit?: number } = {},
): Promise<CalendarEventItem[]> {
  const hasQuery = Boolean(opts.query?.trim());
  const start = opts.startIso || new Date(Date.now() - (hasQuery ? 30 * 24 : 2) * 3600_000).toISOString();
  const end = opts.endIso || new Date(Date.now() + (hasQuery ? 90 : 7) * 24 * 3600_000).toISOString();
  const limit = Math.min(Math.max(opts.limit ?? 15, 1), 30);

  const path = `/me/calendarView?startDateTime=${encodeURIComponent(start)}&endDateTime=${encodeURIComponent(end)}&$top=${limit}&$orderby=start/dateTime`;
  const data = await graphFetch<{ value?: GraphEvent[] }>(sessionId, path, {
    headers: { Prefer: 'outlook.timezone="UTC"' },
  });
  const mapped = (data.value ?? []).map(mapGraphEvent);
  if (!hasQuery) return mapped;
  const qLower = opts.query!.trim().toLowerCase();
  return mapped.filter(
    (ev) =>
      ev.title.toLowerCase().includes(qLower) ||
      (ev.description || '').toLowerCase().includes(qLower) ||
      (ev.location || '').toLowerCase().includes(qLower),
  );
}

export async function createOutlookCalendarEvent(
  sessionId: string | undefined,
  event: {
    title: string;
    startIso: string;
    endIso: string;
    timezone?: string;
    location?: string;
    description?: string;
    attendees?: string[];
  },
): Promise<CalendarEventItem> {
  const tz = event.timezone || 'UTC';
  const created = await graphFetch<GraphEvent>(sessionId, '/me/events', {
    method: 'POST',
    body: JSON.stringify({
      subject: event.title,
      body: event.description ? { contentType: 'Text', content: event.description } : undefined,
      start: { dateTime: event.startIso, timeZone: tz },
      end: { dateTime: event.endIso, timeZone: tz },
      location: event.location ? { displayName: event.location } : undefined,
      attendees: (event.attendees ?? []).map((address) => ({
        emailAddress: { address },
        type: 'required',
      })),
    }),
  });
  return mapGraphEvent(created);
}

export async function updateOutlookCalendarEvent(
  sessionId: string | undefined,
  eventId: string,
  updates: {
    title?: string;
    startIso?: string;
    endIso?: string;
    timezone?: string;
    location?: string;
    description?: string;
  },
): Promise<CalendarEventItem> {
  const tz = updates.timezone || 'UTC';
  const patch: Record<string, unknown> = {};
  if (updates.title) patch['subject'] = updates.title;
  if (updates.startIso) patch['start'] = { dateTime: updates.startIso, timeZone: tz };
  if (updates.endIso) patch['end'] = { dateTime: updates.endIso, timeZone: tz };
  if (updates.location !== undefined) patch['location'] = { displayName: updates.location };
  if (updates.description !== undefined) patch['body'] = { contentType: 'Text', content: updates.description };

  const updated = await graphFetch<GraphEvent>(sessionId, `/me/events/${encodeURIComponent(eventId)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  return mapGraphEvent(updated);
}

export async function cancelOutlookCalendarEvent(
  sessionId: string | undefined,
  eventId: string,
  comment?: string,
): Promise<void> {
  try {
    await graphFetch(sessionId, `/me/events/${encodeURIComponent(eventId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ comment: comment || 'Cancelled via OpenUltron' }),
    });
  } catch {
    await graphFetch(sessionId, `/me/events/${encodeURIComponent(eventId)}`, {
      method: 'DELETE',
    });
  }
}
