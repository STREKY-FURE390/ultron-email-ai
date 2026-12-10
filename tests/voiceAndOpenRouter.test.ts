import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const tempVaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openultron-voice-or-vault-'));
process.env['OPENULTRON_VAULT_DIR'] = tempVaultDir;

const { classifyProviderError, getPublicProvidersState } = await import('../src/server/providers.ts');
const { runAssistantCommand } = await import('../src/server/assistant.ts');
const { getActivityLog, getDecryptedProviderApiKey, saveProviderCredentials } = await import(
  '../src/server/vault.ts'
);
const {
  extractWakeWordCommand,
  matchLocalVoiceShortcut,
  sanitizeSpeechText,
  splitIntoSpeechChunks,
} = await import('../src/lib/voiceEngine.ts');

async function startOpenRouterMockServer() {
  const capturedBodies: Array<Record<string, unknown>> = [];

  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/chat/completions') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}') as {
          model?: string;
          stream?: boolean;
          messages?: Array<{ role?: string; content?: string }>;
        };
        capturedBodies.push(parsed as unknown as Record<string, unknown>);

        const hasUiControlIntent = (parsed.messages ?? []).some(
          (m) => m.role === 'user' && (m.content ?? '').toLowerCase().includes('open ai providers'),
        );
        const alreadySawToolOutput = (parsed.messages ?? []).some((m) => m.role === 'tool');

        if (parsed.stream) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
          if (hasUiControlIntent && !alreadySawToolOutput) {
            res.write(
              `data: ${JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: 'call_nav_1',
                          type: 'function',
                          function: {
                            name: 'control_app_ui',
                            arguments: '{"action":"navigate_tab","tab":"providers"}',
                          },
                        },
                      ],
                    },
                  },
                ],
              })}\n\n`,
            );
            res.write('data: [DONE]\n\n');
            res.end();
            return;
          }

          const chunks = ['OpenRouter ', 'streaming ', 'failover ', 'succeeded.'];
          for (const delta of chunks) {
            res.write(
              `data: ${JSON.stringify({
                choices: [{ delta: { content: delta } }],
              })}\n\n`,
            );
          }
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: 'OpenRouter non-stream response.',
                },
              },
            ],
          }),
        );
      });
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('listening', () => resolve());
    server.once('error', (err) => reject(err));
    server.listen(0, '127.0.0.1');
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to start mock OpenRouter server');
  }

  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    capturedBodies,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('Dual AI Failover (Gemini -> OpenRouter) & Voice Engine', () => {
  after(() => {
    fs.rmSync(tempVaultDir, { recursive: true, force: true });
  });

  it('classifies network failures (fetch failed, ECONNRESET, ECONNREFUSED) as retryable', () => {
    const netErr = new Error('fetch failed', {
      cause: { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 127.0.0.1:443' },
    });
    const classified = classifyProviderError(netErr);
    assert.equal(classified.retryable, true);
    assert.equal(classified.errorType, 'NETWORK_ERROR');
  });

  it('reads OPENROUTER secret from environment without exposing secret text in public state', () => {
    const prevOr = process.env['OPENROUTER'];
    process.env['OPENROUTER'] = 'sk-or-v1-env-secret-test-99999999';
    try {
      assert.equal(getDecryptedProviderApiKey('openrouter'), 'sk-or-v1-env-secret-test-99999999');
      const orState = getPublicProvidersState().find((p) => p.id === 'openrouter');
      assert.ok(orState);
      assert.equal(orState.hasKey, true);
      assert.equal(orState.usesEnvFallback, true);
      assert.equal(orState.keyHint, 'Environment secret active');
      assert.equal(JSON.stringify(orState).includes('sk-or-v1-env-secret-test'), false);
    } finally {
      if (prevOr === undefined) {
        delete process.env['OPENROUTER'];
      } else {
        process.env['OPENROUTER'] = prevOr;
      }
    }
  });

  it('fails over from Gemini (after max 2 retries) to OpenRouter SSE streaming with preserved history and UI control tools', async () => {
    const prevOr = process.env['OPENROUTER'];
    process.env['OPENROUTER'] = 'sk-or-v1-mock-openrouter-secret-12345';
    saveProviderCredentials('gemini', { apiKey: 'AIzaTestGeminiMockKey123456', selectedModel: 'gemini-4-hydrogen' });

    const orServer = await startOpenRouterMockServer();
    let geminiCalls = 0;
    const statuses: string[] = [];
    const tokens: string[] = [];

    try {
      const result = await runAssistantCommand({
        sessionId: 'sess_gemini_to_openrouter',
        message: 'Open AI providers settings please.',
        history: [
          { role: 'user', content: 'Remember ticket #441.' },
          { role: 'assistant', content: 'Noted ticket #441.' },
        ],
        timezone: 'UTC',
        providerOverride: 'gemini',
        maxRetries: 2,
        retryBaseDelayMs: 25,
        openRouterBaseUrlOverride: orServer.baseUrl,
        geminiTurnExecutor: async () => {
          geminiCalls += 1;
          throw new Error('fetch failed ECONNRESET');
        },
        callbacks: {
          onStatus: (s) => statuses.push(s.message),
          onToken: (t) => tokens.push(t.delta),
        },
      });

      assert.equal(geminiCalls, 3, 'Initial Gemini attempt + 2 retries');
      assert.equal(result.fallbackTriggered, true);
      assert.equal(result.providerUsed, 'openrouter');
      assert.equal(result.reply, 'OpenRouter streaming failover succeeded.');
      assert.equal(tokens.join(''), 'OpenRouter streaming failover succeeded.');
      assert.ok(statuses.includes('Gemini is temporarily busy. Retrying...'));
      assert.ok(statuses.includes('Gemini is unavailable. Switching to OpenRouter...'));
      assert.ok(statuses.includes('Ultron is ready.'));
      assert.ok(result.toolTrace.includes('control_app_ui'));
      assert.deepEqual(result.uiActions, [{ type: 'navigate', tab: 'providers' }]);

      const sentMessages = orServer.capturedBodies[0]?.['messages'] as Array<{
        role: string;
        content: string;
      }>;
      assert.ok(sentMessages.some((m) => m.role === 'user' && m.content.includes('#441')));
      assert.ok(sentMessages.some((m) => m.role === 'assistant' && m.content.includes('Noted ticket #441')));

      const logsText = JSON.stringify(getActivityLog());
      assert.equal(logsText.includes('sk-or-v1-mock-openrouter-secret'), false);
    } finally {
      await orServer.close();
      if (prevOr === undefined) {
        delete process.env['OPENROUTER'];
      } else {
        process.env['OPENROUTER'] = prevOr;
      }
    }
  });

  it('extracts Hey Ultron wake word commands, local shortcuts, and sanitizes Tamil/English speech output', () => {
    assert.deepEqual(extractWakeWordCommand('Hey Ultron, check my emails'), {
      matched: true,
      command: 'check my emails',
    });
    assert.deepEqual(extractWakeWordCommand('Hey Ultron'), {
      matched: true,
      command: '',
    });
    assert.deepEqual(extractWakeWordCommand('check my calendar'), {
      matched: false,
      command: 'check my calendar',
    });

    assert.deepEqual(matchLocalVoiceShortcut('Stop speaking!'), { type: 'stop_speaking' });
    assert.deepEqual(matchLocalVoiceShortcut('Repeat last response'), { type: 'repeat_last_response' });
    assert.deepEqual(matchLocalVoiceShortcut('Mute mic'), { type: 'mute_mic' });

    const spoken = sanitizeSpeechText('**வணக்கம்!** Check https://example.com `status`');
    assert.equal(spoken.includes('https://'), false);
    assert.equal(spoken.includes('**'), false);
    assert.ok(spoken.includes('வணக்கம்!'));

    const chunks = splitIntoSpeechChunks('First sentence here. Second sentence follows cleanly.', 25);
    assert.ok(chunks.length >= 2);
  });
});
