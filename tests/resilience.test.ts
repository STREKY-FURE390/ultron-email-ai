import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const tempVaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openultron-resilience-vault-'));
process.env['OPENULTRON_VAULT_DIR'] = tempVaultDir;

const { classifyProviderError, getGeminiBackupModels, resolveOllamaFallbackModel } = await import(
  '../src/server/providers.ts'
);
const { runAssistantCommand } = await import('../src/server/assistant.ts');
const { parseSimulationMode, prepareSimulationContext } = await import('../src/server/simulation.ts');
const {
  getActivityLog,
  getDecryptedProviderApiKey,
  getDefaultProvider,
  getProviderRecord,
  saveProviderCredentials,
  setDefaultProvider,
  updateProviderTestResult,
} = await import('../src/server/vault.ts');

async function startLocalOllamaTestServer(options: {
  models: string[];
  replyChunks?: string[];
  failChat?: boolean;
}) {
  const capturedChatBodies: Array<Record<string, unknown>> = [];

  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/api/tags') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          models: options.models.map((name) => ({ name })),
        }),
      );
      return;
    }

    if (req.method === 'POST' && req.url === '/api/chat') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}') as Record<string, unknown>;
        capturedChatBodies.push(parsed);

        if (options.failChat) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Local Ollama engine failed' }));
          return;
        }

        const chunks = options.replyChunks ?? ['Hello ', 'from ', 'local ', 'Ollama.'];
        if (parsed['stream']) {
          res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
          chunks.forEach((delta, idx) => {
            res.write(
              `${JSON.stringify({
                model: parsed['model'],
                message: { role: 'assistant', content: delta },
                done: false,
              })}\n`,
            );
            if (idx === chunks.length - 1) {
              res.write(
                `${JSON.stringify({
                  model: parsed['model'],
                  message: { role: 'assistant', content: '' },
                  done: true,
                })}\n`,
              );
            }
          });
          res.end();
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              model: parsed['model'],
              message: { role: 'assistant', content: chunks.join('') },
              done: true,
            }),
          );
        }
      });
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind ephemeral Ollama test server');
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    capturedChatBodies,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('Gemini Retry, Exponential Backoff & Ollama Fallback Resilience', () => {
  after(() => {
    fs.rmSync(tempVaultDir, { recursive: true, force: true });
  });

  it('classifies HTTP 503, 429, 500, and timeout errors as retryable', () => {
    const err503 = classifyProviderError(
      new Error(
        JSON.stringify({
          error: {
            code: 503,
            message: 'This model is currently experiencing high demand.',
            status: 'UNAVAILABLE',
          },
        }),
      ),
    );
    assert.equal(err503.retryable, true);
    assert.equal(err503.errorType, 'HTTP_503_UNAVAILABLE');
    assert.equal(err503.httpStatus, 503);

    const err429 = classifyProviderError(new Error('429 RESOURCE_EXHAUSTED: Quota exceeded'));
    assert.equal(err429.retryable, true);
    assert.equal(err429.errorType, 'HTTP_429_RATE_LIMIT');

    const err500 = classifyProviderError(new Error('500 Internal Server Error'));
    assert.equal(err500.retryable, true);
    assert.equal(err500.errorType, 'HTTP_500_SERVER_ERROR');

    const abortErr = new Error('The operation was aborted due to timeout');
    abortErr.name = 'AbortError';
    const errTimeout = classifyProviderError(abortErr);
    assert.equal(errTimeout.retryable, true);
    assert.equal(errTimeout.errorType, 'TIMEOUT');

    const err401 = classifyProviderError(new Error('401 Unauthorized invalid api key'));
    assert.equal(err401.retryable, false);
  });

  it('dynamically inspects installed Ollama models: prefers qwen3.5:9b, falls back to qwen3:4b, and errors if none installed', async () => {
    const srvBoth = await startLocalOllamaTestServer({ models: ['llama3.2', 'qwen3:4b', 'qwen3.5:9b'] });
    try {
      const picked = await resolveOllamaFallbackModel(srvBoth.baseUrl);
      assert.equal(picked.model, 'qwen3.5:9b');
    } finally {
      await srvBoth.close();
    }

    const srv4b = await startLocalOllamaTestServer({ models: ['llama3.2', 'qwen3:4b'] });
    try {
      const picked = await resolveOllamaFallbackModel(srv4b.baseUrl);
      assert.equal(picked.model, 'qwen3:4b');
    } finally {
      await srv4b.close();
    }

    const srvEmpty = await startLocalOllamaTestServer({ models: [] });
    try {
      await assert.rejects(() => resolveOllamaFallbackModel(srvEmpty.baseUrl), /no local models/i);
    } finally {
      await srvEmpty.close();
    }
  });

  it('retries Gemini max 2 times with exponential backoff on 503, falls back to Ollama streaming, preserves history, and logs without leaking secrets', async () => {
    const fakeGeminiSecret = 'AIzaTestSecretNeverLog99999999';
    saveProviderCredentials('gemini', { apiKey: fakeGeminiSecret, selectedModel: 'gemini-2.5-flash' });

    const ollamaSrv = await startLocalOllamaTestServer({
      models: ['qwen3:4b', 'qwen3.5:9b'],
      replyChunks: ['Local ', 'Ollama ', 'online ', 'alpha-7.'],
    });

    const geminiAttemptTimestamps: number[] = [];
    const statuses: string[] = [];
    const tokens: string[] = [];

    try {
      const result = await runAssistantCommand({
        sessionId: 'sess_resilience_503',
        message: 'Confirm my previous code and respond locally.',
        history: [
          { role: 'user', content: 'Remember code alpha-7.' },
          { role: 'assistant', content: 'Stored alpha-7.' },
        ],
        timezone: 'UTC',
        providerOverride: 'gemini',
        maxRetries: 2,
        retryBaseDelayMs: 60,
        ollamaBaseUrlOverride: ollamaSrv.baseUrl,
        geminiTurnExecutor: async () => {
          geminiAttemptTimestamps.push(Date.now());
          throw new Error(
            JSON.stringify({
              error: {
                code: 503,
                message: `This model is currently experiencing high demand (key=${fakeGeminiSecret}).`,
                status: 'UNAVAILABLE',
              },
            }),
          );
        },
        callbacks: {
          onStatus: (s) => statuses.push(s.message),
          onToken: (t) => tokens.push(t.delta),
        },
      });

      assert.equal(geminiAttemptTimestamps.length, 3, 'Initial attempt + max 2 retries = 3 Gemini calls');
      const delay1 = geminiAttemptTimestamps[1] - geminiAttemptTimestamps[0];
      const delay2 = geminiAttemptTimestamps[2] - geminiAttemptTimestamps[1];
      assert.ok(delay1 >= 45, `Expected first backoff >= 45ms, got ${delay1}ms`);
      assert.ok(delay2 >= 95, `Expected second exponential backoff >= 95ms, got ${delay2}ms`);

      assert.equal(result.fallbackTriggered, true);
      assert.equal(result.providerUsed, 'ollama');
      assert.equal(result.modelUsed, 'qwen3.5:9b');
      assert.equal(tokens.join(''), 'Local Ollama online alpha-7.');
      assert.equal(result.reply, 'Local Ollama online alpha-7.');

      assert.ok(statuses.includes('Gemini is temporarily busy. Retrying...'));
      assert.ok(statuses.includes('Switching to local AI...'));
      assert.ok(statuses.includes('Ultron is ready.'));

      assert.equal(ollamaSrv.capturedChatBodies.length, 1);
      const sentMessages = ollamaSrv.capturedChatBodies[0]?.['messages'] as Array<{ role: string; content: string }>;
      assert.ok(sentMessages.some((m) => m.role === 'user' && m.content.includes('alpha-7')));
      assert.ok(sentMessages.some((m) => m.role === 'assistant' && m.content.includes('Stored alpha-7')));

      const logs = getActivityLog();
      const serializedLogs = JSON.stringify(logs);
      assert.equal(serializedLogs.includes(fakeGeminiSecret), false, 'API key must NEVER be logged');
      const retryLogs = logs.filter((l) => l.action === 'provider_retry' || l.action === 'provider_error');
      assert.ok(retryLogs.some((l) => l.provider === 'Google Gemini' && l.errorType === 'HTTP_503_UNAVAILABLE'));
      assert.ok(retryLogs.some((l) => typeof l.responseTimeMs === 'number' && l.retryAttempt === 0));
    } finally {
      await ollamaSrv.close();
    }
  });

  it('succeeds via Gemini when retry #1 recovers, without triggering Ollama fallback', async () => {
    let attempts = 0;
    const tokens: string[] = [];

    const result = await runAssistantCommand({
      sessionId: 'sess_resilience_recover',
      message: 'Ping?',
      history: [],
      timezone: 'UTC',
      providerOverride: 'gemini',
      maxRetries: 2,
      retryBaseDelayMs: 25,
      geminiTurnExecutor: async (turnParams) => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error('503 UNAVAILABLE: temporary spike');
        }
        turnParams.onToken?.('Gemini ');
        turnParams.onToken?.('recovered.');
        return { text: 'Gemini recovered.', toolCalls: [] };
      },
      callbacks: {
        onToken: (t) => tokens.push(t.delta),
      },
    });

    assert.equal(attempts, 2);
    assert.equal(result.fallbackTriggered, false);
    assert.equal(result.providerUsed, 'gemini');
    assert.equal(tokens.join(''), 'Gemini recovered.');
    assert.equal(result.reply, 'Gemini recovered.');
  });

  it('throws a clear combined error without hanging when both Gemini and Ollama fail', async () => {
    await assert.rejects(
      () =>
        runAssistantCommand({
          sessionId: 'sess_both_fail',
          message: 'Test double failure',
          history: [],
          timezone: 'UTC',
          providerOverride: 'gemini',
          maxRetries: 2,
          retryBaseDelayMs: 10,
          ollamaBaseUrlOverride: 'http://127.0.0.1:59998',
          geminiTurnExecutor: async () => {
            throw new Error('503 UNAVAILABLE: This model is currently experiencing high demand.');
          },
        }),
      /Gemini is unavailable.*2 retries.*local Ollama fallback failed/i,
    );
  });

  it('streams normal response from real Gemini API when GEMINI_API_KEY is available', async () => {
    const envKey = process.env['GEMINI_API_KEY']?.trim();
    if (!envKey || envKey === 'MY_GEMINI_API_KEY') {
      return;
    }

    saveProviderCredentials('gemini', { apiKey: envKey, selectedModel: 'gemini-2.5-flash' });
    const streamed: string[] = [];
    const statuses: string[] = [];

    const result = await runAssistantCommand({
      sessionId: 'sess_real_gemini',
      message: 'Reply with the single word: ONLINE',
      history: [],
      timezone: 'UTC',
      providerOverride: 'gemini',
      callbacks: {
        onStatus: (s) => statuses.push(s.message),
        onToken: (t) => streamed.push(t.delta),
      },
    });

    assert.equal(result.providerUsed, 'gemini');
    assert.equal(result.fallbackTriggered, false);
    assert.ok(result.reply.trim().length > 0);
    assert.ok(streamed.join('').trim().length > 0);
    assert.ok(statuses.includes('Ultron is ready.'));
  });

  it('streams status, token, done, and error events over HTTP SSE without hanging', async () => {
    const express = (await import('express')).default;
    const ollamaSrv = await startLocalOllamaTestServer({
      models: ['qwen3:4b'],
      replyChunks: ['Fallback ', 'stream ', 'complete.'],
    });

    const testApp = express();
    testApp.use(express.json());
    testApp.post('/api/assistant/command/stream', async (req, res) => {
      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.flushHeaders?.();

      const sendEvent = (event: string, data: unknown) => {
        if (!res.writableEnded) {
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        }
      };

      try {
        const result = await runAssistantCommand({
          sessionId: 'sess_sse_test',
          message: String(req.body?.message || ''),
          history: [],
          timezone: 'UTC',
          providerOverride: 'gemini',
          maxRetries: 2,
          retryBaseDelayMs: 15,
          ollamaBaseUrlOverride: Boolean(req.body?.forceOllamaFail)
            ? 'http://127.0.0.1:59997'
            : ollamaSrv.baseUrl,
          geminiTurnExecutor: async () => {
            throw new Error('503 UNAVAILABLE: This model is currently experiencing high demand.');
          },
          callbacks: {
            onStatus: (s) => sendEvent('status', s),
            onToken: (t) => sendEvent('token', t),
          },
        });
        sendEvent('done', result);
      } catch (err) {
        sendEvent('error', { error: err instanceof Error ? err.message : 'failed' });
      } finally {
        if (!res.writableEnded) res.end();
      }
    });

    const httpServer = testApp.listen(0, '127.0.0.1');
    try {
      await new Promise<void>((resolve, reject) => {
        httpServer.once('listening', () => resolve());
        httpServer.once('error', (err) => reject(err));
      });
      const addr = httpServer.address();
      if (!addr || typeof addr === 'string') throw new Error('Failed to bind test SSE server');
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      const okResp = await fetch(`${baseUrl}/api/assistant/command/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Hello via SSE' }),
      });
      assert.equal(okResp.status, 200);
      const sseBody = await okResp.text();
      assert.match(sseBody, /event: status/);
      assert.match(sseBody, /Gemini is temporarily busy\. Retrying\.\.\./);
      assert.match(sseBody, /Switching to local AI\.\.\./);
      assert.match(sseBody, /Ultron is ready\./);
      assert.match(sseBody, /event: token/);
      assert.match(sseBody, /event: done/);
      assert.match(sseBody, /"modelUsed":"qwen3:4b"/);
      assert.match(sseBody, /"reply":"Fallback stream complete\."/);

      const failResp = await fetch(`${baseUrl}/api/assistant/command/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Fail both', forceOllamaFail: true }),
      });
      assert.equal(failResp.status, 200);
      const failBody = await failResp.text();
      assert.match(failBody, /event: error/);
      assert.match(failBody, /local Ollama fallback failed/);
    } finally {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await ollamaSrv.close();
    }
  });

  it('runs prepareSimulationContext for fallback and double-fail without modifying saved Gemini keys or default provider', async () => {
    const savedKey = 'AIzaPreservedUserSecretKey12345';
    saveProviderCredentials('gemini', { apiKey: savedKey, selectedModel: 'gemini-4-hydrogen' });
    setDefaultProvider('gemini');

    assert.equal(parseSimulationMode('gemini_503_fallback'), 'gemini_503_fallback');
    assert.equal(parseSimulationMode('gemini_503_double_fail'), 'gemini_503_double_fail');
    assert.equal(parseSimulationMode('unexpected_value'), 'none');

    const fallbackSim = await prepareSimulationContext('gemini_503_fallback');
    const statusesFallback: string[] = [];
    const tokensFallback: string[] = [];
    try {
      const res = await runAssistantCommand({
        sessionId: 'sess_sim_ctx_fallback',
        message: 'Verify local fallback continuity',
        history: [{ role: 'user', content: 'Previous turn' }, { role: 'assistant', content: 'Acknowledged.' }],
        timezone: 'UTC',
        providerOverride: fallbackSim.providerOverride,
        retryBaseDelayMs: fallbackSim.retryBaseDelayMs,
        ollamaBaseUrlOverride: fallbackSim.ollamaBaseUrlOverride,
        geminiTurnExecutor: fallbackSim.geminiTurnExecutor,
        callbacks: {
          onStatus: (s) => statusesFallback.push(s.message),
          onToken: (t) => tokensFallback.push(t.delta),
        },
      });

      assert.equal(res.fallbackTriggered, true);
      assert.equal(res.providerUsed, 'ollama');
      assert.equal(res.modelUsed, 'qwen3.5:9b');
      assert.ok(tokensFallback.join('').includes('OpenUltron switched cleanly to local inference'));
      assert.ok(statusesFallback.includes('Gemini is temporarily busy. Retrying...'));
      assert.ok(statusesFallback.includes('Switching to local AI...'));
      assert.ok(statusesFallback.includes('Ultron is ready.'));
    } finally {
      await fallbackSim.cleanup();
    }

    const doubleFailSim = await prepareSimulationContext('gemini_503_double_fail');
    try {
      await assert.rejects(
        () =>
          runAssistantCommand({
            sessionId: 'sess_sim_ctx_double_fail',
            message: 'Verify double failure',
            history: [],
            timezone: 'UTC',
            providerOverride: doubleFailSim.providerOverride,
            retryBaseDelayMs: doubleFailSim.retryBaseDelayMs,
            ollamaBaseUrlOverride: doubleFailSim.ollamaBaseUrlOverride,
            geminiTurnExecutor: doubleFailSim.geminiTurnExecutor,
          }),
        /Gemini is unavailable.*2 retries.*local Ollama fallback failed/i,
      );
    } finally {
      await doubleFailSim.cleanup();
    }

    assert.equal(getDefaultProvider(), 'gemini');
    assert.equal(getProviderRecord('gemini').selectedModel, 'gemini-4-hydrogen');
    assert.equal(getDecryptedProviderApiKey('gemini'), savedKey);
  });

  it('selects healthy backup Gemini text models while excluding tts, image, embedding, and customtools variants', () => {
    saveProviderCredentials('gemini', {
      selectedModel: 'gemini-4-hydrogen',
    });
    updateProviderTestResult('gemini', {
      status: 'connected',
      lastError: null,
      discoveredModels: [
        'gemini-2.5-flash-preview-tts',
        'gemini-2.5-flash-image',
        'gemini-3.1-pro-preview-customtools',
        'gemini-3.5-flash-lite',
        'gemini-3.1-flash-lite',
      ],
    });
    const backups = getGeminiBackupModels('gemini-4-hydrogen');
    assert.equal(backups[0], 'gemini-3.5-flash-lite');
    assert.ok(!backups.includes('gemini-4-hydrogen'));
    assert.ok(!backups.some((m) => m.includes('tts') || m.includes('image') || m.includes('customtools')));
  });
});
