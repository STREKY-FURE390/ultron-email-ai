import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const tempVaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openultron-gworkspace-test-'));
process.env['OPENULTRON_VAULT_DIR'] = tempVaultDir;

const {
  deleteGoogleSession,
  getActivityLog,
  getDecryptedGoogleTokens,
  getGoogleRecordForSession,
  saveGoogleTokensForSession,
  saveProviderCredentials,
} = await import('../src/server/vault.ts');
const {
  GoogleAuthExpiredError,
  getGmailEmailById,
  getValidGoogleAccessToken,
  listGmailEmails,
  listGoogleCalendarEvents,
} = await import('../src/server/googleWorkspace.ts');
const { approveAndExecuteAction, runAssistantCommand } = await import('../src/server/assistant.ts');
const { resolveEffectiveGoogleSession } = await import('../src/lib/googleAuth.ts');

async function startMockGoogleWorkspaceServer() {
  const calls: Array<{ method: string; url: string; auth?: string; body?: string }> = [];
  let force401 = false;
  let tokenInfoValid = true;
  let sentCount = 0;

  const unreadMsg = {
    id: 'msg_unread_101',
    threadId: 'thread_101',
    labelIds: ['INBOX', 'UNREAD'],
    snippet: 'Please review the Q4 engineering roadmap before 5 PM.',
    internalDate: String(Date.now() - 15 * 60_000),
    payload: {
      headers: [
        { name: 'From', value: 'Alex Rivera <alex@example.com>' },
        { name: 'To', value: 'kabishs0609@gmail.com' },
        { name: 'Subject', value: 'Q4 Engineering Roadmap Review' },
      ],
      parts: [
        {
          mimeType: 'text/plain',
          body: {
            data: Buffer.from('Hi Kabish,\n\nPlease review the Q4 engineering roadmap before 5 PM today.\n\nThanks,\nAlex').toString('base64url'),
          },
        },
      ],
    },
  };

  const server = http.createServer((req, res) => {
    const reqUrl = req.url || '/';
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      calls.push({
        method: req.method || 'GET',
        url: reqUrl,
        auth: req.headers.authorization,
        body: body || undefined,
      });

      if (reqUrl.startsWith('/tokeninfo')) {
        if (!tokenInfoValid) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'invalid_token', error_description: 'Token expired' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            email: 'kabishs0609@gmail.com',
            scope:
              'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/calendar.events',
            expires_in: 3500,
          }),
        );
        return;
      }

      if (force401) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 401, message: 'Invalid Credentials', status: 'UNAUTHENTICATED' } }));
        return;
      }

      if (reqUrl.startsWith('/gmail/messages/send') && req.method === 'POST') {
        sentCount += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: `sent_msg_${sentCount}` }));
        return;
      }

      if (reqUrl.startsWith('/gmail/messages/msg_unread_101')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(unreadMsg));
        return;
      }

      if (reqUrl.startsWith('/gmail/messages')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ messages: [{ id: unreadMsg.id }] }));
        return;
      }

      if (reqUrl.startsWith('/calendar/events')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            items: [
              {
                id: 'evt_roadmap_1',
                summary: 'Architecture Sync',
                location: 'Meet',
                start: { dateTime: '2026-12-11T10:00:00Z' },
                end: { dateTime: '2026-12-11T10:45:00Z' },
                status: 'confirmed',
              },
            ],
          }),
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('listening', () => resolve());
    server.once('error', (err) => reject(err));
    server.listen(0, '127.0.0.1');
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind test server');
  const origin = `http://127.0.0.1:${addr.port}`;

  return {
    origin,
    calls,
    getSentCount: () => sentCount,
    setForce401: (val: boolean) => {
      force401 = val;
    },
    setTokenInfoValid: (val: boolean) => {
      tokenInfoValid = val;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('Google Workspace Backend OAuth, Gmail & Calendar Agent Tools', () => {
  after(() => {
    fs.rmSync(tempVaultDir, { recursive: true, force: true });
  });

  it('encrypts Google OAuth tokens in backend vault and derives reload-safe effective session state', () => {
    const rawAccessToken = 'ya29.test_encrypted_google_token_987654321';
    saveGoogleTokensForSession('sess_google_1', {
      email: 'kabishs0609@gmail.com',
      displayName: 'Kabish',
      scopes: [
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/gmail.send',
      ],
      accessToken: rawAccessToken,
      expiresInSeconds: 3600,
    });

    // Incremental scope addition merges with existing scopes for the same account
    saveGoogleTokensForSession('sess_google_1', {
      email: 'kabishs0609@gmail.com',
      scopes: ['https://www.googleapis.com/auth/calendar.events'],
      accessToken: rawAccessToken,
      expiresInSeconds: 3600,
    });

    const vaultText = fs.readFileSync(path.join(tempVaultDir, 'vault.json'), 'utf8');
    assert.equal(vaultText.includes(rawAccessToken), false, 'Google OAuth token must be encrypted on disk');

    const decrypted = getDecryptedGoogleTokens('sess_google_1');
    assert.ok(decrypted);
    assert.equal(decrypted.accessToken, rawAccessToken);
    assert.ok(decrypted.record.scopes.includes('https://www.googleapis.com/auth/gmail.readonly'));
    assert.ok(decrypted.record.scopes.includes('https://www.googleapis.com/auth/calendar.events'));

    // Across page reload (client accessToken = null), backend verified status keeps session connected
    const effective = resolveEffectiveGoogleSession(
      {
        connected: false,
        email: 'kabishs0609@gmail.com',
        displayName: 'Kabish',
        accessToken: null,
        grantedScopes: [],
        needsReconnect: false,
        lastError: null,
      },
      {
        connected: true,
        needsReconnect: false,
        email: 'kabishs0609@gmail.com',
        displayName: 'Kabish',
        scopes: decrypted.record.scopes,
        expiresAt: new Date(decrypted.record.expiresAt).toISOString(),
        lastVerifiedAt: decrypted.record.lastVerifiedAt,
        lastError: null,
      },
    );
    assert.equal(effective.connected, true);
    assert.equal(effective.needsReconnect, false);
    assert.equal(effective.email, 'kabishs0609@gmail.com');

    assert.equal(deleteGoogleSession('sess_google_1'), true);
    assert.equal(getDecryptedGoogleTokens('sess_google_1'), null);
  });

  it('invokes Gmail unread, read_email, Calendar search, and approval-gated send using backend vault token automatically', async () => {
    const mockGoogle = await startMockGoogleWorkspaceServer();
    process.env['OPENULTRON_GMAIL_BASE'] = `${mockGoogle.origin}/gmail`;
    process.env['OPENULTRON_CALENDAR_BASE'] = `${mockGoogle.origin}/calendar`;
    process.env['OPENULTRON_GOOGLE_TOKENINFO_URL'] = `${mockGoogle.origin}/tokeninfo`;

    saveProviderCredentials('gemini', { apiKey: 'AIzaTestKeyForWorkspace000', selectedModel: 'gemini-3.5-flash-lite' });
    const sessionId = 'sess_google_tools_1';
    saveGoogleTokensForSession(sessionId, {
      email: 'kabishs0609@gmail.com',
      displayName: 'Kabish',
      scopes: [
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/gmail.send',
        'https://www.googleapis.com/auth/gmail.modify',
        'https://www.googleapis.com/auth/calendar.events',
      ],
      accessToken: 'ya29.valid_session_vault_token',
      expiresInSeconds: 3600,
    });

    try {
      // 1. Direct service checks for unread filtering, full read, and calendar query
      const unreadEmails = await listGmailEmails('ya29.valid_session_vault_token', { unreadOnly: true, limit: 5 }, sessionId);
      assert.equal(unreadEmails.length, 1);
      assert.equal(unreadEmails[0]?.isUnread, true);
      assert.ok(mockGoogle.calls.some((c) => c.url.includes('labelIds=UNREAD') && c.url.includes('is%3Aunread')));

      const fullMsg = await getGmailEmailById('ya29.valid_session_vault_token', 'msg_unread_101', sessionId);
      assert.match(fullMsg.bodyText || '', /Q4 engineering roadmap/);

      const searchedEvents = await listGoogleCalendarEvents(
        'ya29.valid_session_vault_token',
        { query: 'Architecture Sync', limit: 5 },
        sessionId,
      );
      assert.equal(searchedEvents.length, 1);
      assert.ok(mockGoogle.calls.some((c) => c.url.includes('q=Architecture%20Sync')));

      // 2. Agent tool routing WITHOUT passing params.googleAccessToken (resolves automatically from vault!)
      let turnStep = 0;
      const agentResult = await runAssistantCommand({
        sessionId,
        message: 'Check my unread emails, read the latest one, check my calendar tomorrow, and draft a reply.',
        history: [],
        timezone: 'America/Los_Angeles',
        // Notice: googleAccessToken is intentionally omitted to verify backend vault lookup!
        geminiTurnExecutor: async () => {
          turnStep += 1;
          if (turnStep === 1) {
            return {
              text: '',
              toolCalls: [
                { id: 'c1', name: 'list_emails', args: { provider: 'gmail', unreadOnly: true, limit: 5 } },
                { id: 'c2', name: 'read_email', args: { provider: 'gmail', messageId: 'msg_unread_101' } },
                { id: 'c3', name: 'list_calendar_events', args: { provider: 'google', query: 'Architecture', limit: 5 } },
                {
                  id: 'c4',
                  name: 'draft_email_reply',
                  args: {
                    provider: 'gmail',
                    to: ['alex@example.com'],
                    subject: 'Re: Q4 Engineering Roadmap Review',
                    body: 'Will review before 5 PM today.',
                    replyToMessageId: 'thread_101',
                  },
                },
              ],
            };
          }
          return {
            text: 'You have 1 unread email from Alex Rivera about the Q4 Engineering Roadmap Review, and Architecture Sync on your calendar. A draft reply is ready for your approval.',
            toolCalls: [],
          };
        },
      });

      assert.ok(agentResult.toolTrace.includes('list_emails'));
      assert.ok(agentResult.toolTrace.includes('read_email'));
      assert.ok(agentResult.toolTrace.includes('list_calendar_events'));
      assert.ok(agentResult.toolTrace.includes('draft_email_reply'));
      assert.ok(agentResult.emails.length >= 1);
      assert.equal(agentResult.events.length, 1);
      assert.equal(agentResult.pendingActions.length, 1);
      assert.equal(mockGoogle.getSentCount(), 0, 'Must NEVER send email before explicit user approval');

      // 3. Explicit user approval executes sendGmailEmail using backend vault token automatically
      const executed = await approveAndExecuteAction({
        actionId: agentResult.pendingActions[0]!.id,
        sessionId,
      });
      assert.equal(executed.status, 'executed');
      assert.equal(mockGoogle.getSentCount(), 1);

      // 4. 401 expiry detection updates vault needsReconnect honestly
      mockGoogle.setForce401(true);
      await assert.rejects(
        () => listGmailEmails('ya29.valid_session_vault_token', { unreadOnly: true }, sessionId),
        GoogleAuthExpiredError,
      );
      const expiredRec = getGoogleRecordForSession(sessionId);
      assert.ok(expiredRec);
      assert.equal(expiredRec.needsReconnect, true);
      assert.equal(await getValidGoogleAccessToken(sessionId), null);
      assert.ok(getActivityLog().length > 0);
    } finally {
      delete process.env['OPENULTRON_GMAIL_BASE'];
      delete process.env['OPENULTRON_CALENDAR_BASE'];
      delete process.env['OPENULTRON_GOOGLE_TOKENINFO_URL'];
      await mockGoogle.close();
    }
  });
});
