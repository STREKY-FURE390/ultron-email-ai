import http from 'node:http';
import type { AIProviderId, SimulationMode } from '../shared/types.ts';
import type { InvokeProviderTurnParams, UnifiedLLMResponse } from './providers.ts';
import { listInstalledOllamaModels } from './providers.ts';
import { getDecryptedProviderApiKey } from './vault.ts';

export function parseSimulationMode(value: unknown): SimulationMode {
  if (
    value === 'gemini_503_fallback' ||
    value === 'gemini_503_openrouter' ||
    value === 'gemini_503_double_fail'
  ) {
    return value;
  }
  return 'none';
}

export function createSimulated503Executor(): (
  params: InvokeProviderTurnParams,
) => Promise<UnifiedLLMResponse> {
  return async () => {
    throw new Error(
      JSON.stringify({
        error: {
          code: 503,
          message: 'This model is currently experiencing high demand.',
          status: 'UNAVAILABLE',
        },
      }),
    );
  };
}

async function startLocalSimulationOpenRouterServer(): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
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
        const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
        const userMessages = messages.filter((m) => m.role === 'user' && typeof m.content === 'string');
        const latestPrompt = (userMessages[userMessages.length - 1]?.content || '').trim();
        const priorTurns = messages.filter((m) => m.role === 'user' || m.role === 'assistant').length - 1;
        const modelName = parsed.model || 'openrouter/auto';

        const chunks = [
          `[OpenRouter · ${modelName}] `,
          `Google Gemini hit HTTP 503 after 2 retries, so OpenUltron seamlessly failed over to OpenRouter streaming. `,
          `Processed ("${latestPrompt.slice(0, 75)}") `,
          priorTurns > 0
            ? `with ${priorTurns} preserved conversation message(s).`
            : 'with full session continuity.',
        ];

        if (parsed.stream) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
          let idx = 0;
          const sendNext = () => {
            if (idx < chunks.length) {
              res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: chunks[idx] } }] })}\n\n`);
              idx += 1;
              setTimeout(sendNext, 55);
            } else {
              res.write('data: [DONE]\n\n');
              res.end();
            }
          };
          sendNext();
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              choices: [{ message: { role: 'assistant', content: chunks.join('') } }],
            }),
          );
        }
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
    throw new Error('Failed to start local simulation OpenRouter server');
  }
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function startLocalSimulationOllamaServer(): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/api/tags') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          models: [{ name: 'qwen3.5:9b' }, { name: 'qwen3:4b' }],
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
        const parsed = JSON.parse(body || '{}') as {
          model?: string;
          stream?: boolean;
          messages?: Array<{ role?: string; content?: string }>;
        };
        const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
        const userMessages = messages.filter((m) => m.role === 'user' && typeof m.content === 'string');
        const latestPrompt = (userMessages[userMessages.length - 1]?.content || '').trim();
        const priorTurns = messages.filter((m) => m.role === 'user' || m.role === 'assistant').length - 1;
        const modelName = parsed.model || 'qwen3.5:9b';

        const chunks = [
          `[Local Ollama · ${modelName}] `,
          `Gemini returned HTTP 503 high demand, so OpenUltron switched cleanly to local inference. `,
          `Processed your prompt ("${latestPrompt.slice(0, 80)}") `,
          priorTurns > 0
            ? `with ${priorTurns} preserved conversation message(s) in context.`
            : 'without interrupting the HUD session.',
        ];

        if (parsed.stream) {
          res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
          let idx = 0;
          const sendNext = () => {
            if (idx < chunks.length) {
              res.write(
                `${JSON.stringify({
                  model: modelName,
                  message: { role: 'assistant', content: chunks[idx] },
                  done: false,
                })}\n`,
              );
              idx += 1;
              setTimeout(sendNext, 65);
            } else {
              res.write(
                `${JSON.stringify({
                  model: modelName,
                  message: { role: 'assistant', content: '' },
                  done: true,
                })}\n`,
              );
              res.end();
            }
          };
          sendNext();
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              model: modelName,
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

  await new Promise<void>((resolve, reject) => {
    server.once('listening', () => resolve());
    server.once('error', (err) => reject(err));
    server.listen(0, '127.0.0.1');
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to start local simulation Ollama server');
  }

  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export interface SimulationExecutionContext {
  providerOverride?: AIProviderId;
  retryBaseDelayMs?: number;
  ollamaBaseUrlOverride?: string;
  openRouterBaseUrlOverride?: string;
  forceOpenRouterFallback?: boolean;
  geminiTurnExecutor?: (params: InvokeProviderTurnParams) => Promise<UnifiedLLMResponse>;
  cleanup: () => Promise<void>;
}

export async function prepareSimulationContext(
  mode: SimulationMode,
): Promise<SimulationExecutionContext> {
  if (mode === 'none') {
    return { cleanup: async () => undefined };
  }

  const geminiTurnExecutor = createSimulated503Executor();

  if (mode === 'gemini_503_openrouter') {
    if (getDecryptedProviderApiKey('openrouter')) {
      return {
        providerOverride: 'gemini',
        retryBaseDelayMs: 250,
        forceOpenRouterFallback: true,
        geminiTurnExecutor,
        cleanup: async () => undefined,
      };
    }
    const localOrSim = await startLocalSimulationOpenRouterServer();
    return {
      providerOverride: 'gemini',
      retryBaseDelayMs: 250,
      openRouterBaseUrlOverride: localOrSim.baseUrl,
      forceOpenRouterFallback: true,
      geminiTurnExecutor,
      cleanup: localOrSim.close,
    };
  }

  if (mode === 'gemini_503_double_fail') {
    return {
      providerOverride: 'gemini',
      retryBaseDelayMs: 250,
      ollamaBaseUrlOverride: 'http://127.0.0.1:59997',
      geminiTurnExecutor,
      cleanup: async () => undefined,
    };
  }

  // Prefer a real local Ollama daemon if one is already running with models installed;
  // otherwise launch a request-scoped local HTTP Ollama endpoint without touching vault settings.
  try {
    const existing = await listInstalledOllamaModels();
    if (existing.models.length > 0) {
      return {
        providerOverride: 'gemini',
        retryBaseDelayMs: 250,
        ollamaBaseUrlOverride: existing.baseUrl,
        geminiTurnExecutor,
        cleanup: async () => undefined,
      };
    }
  } catch {
    // No reachable Ollama daemon on configured host; use ephemeral local simulation responder.
  }

  const localSim = await startLocalSimulationOllamaServer();
  return {
    providerOverride: 'gemini',
    retryBaseDelayMs: 250,
    ollamaBaseUrlOverride: localSim.baseUrl,
    geminiTurnExecutor,
    cleanup: localSim.close,
  };
}
