import { GoogleGenAI, Type, type Content, type FunctionDeclaration } from '@google/genai';
import type { AIProviderId, AIProviderPublicState } from '../shared/types.ts';
import { redactSecrets } from './redact.ts';
import {
  appendActivityLog,
  getDecryptedProviderApiKey,
  getDefaultProvider,
  getProviderRecord,
  hasCustomProviderApiKey,
  updateProviderTestResult,
} from './vault.ts';

interface ProviderDescriptor {
  id: AIProviderId;
  name: string;
  subtitle: string;
  requiresApiKey: boolean;
  defaultBaseUrl: string;
  presetModels: string[];
  billingNote?: string;
}

export const PROVIDER_CATALOG: Record<AIProviderId, ProviderDescriptor> = {
  gemini: {
    id: 'gemini',
    name: 'Google Gemini',
    subtitle: 'Gemini 4 & 3.x models via Google AI SDK',
    requiresApiKey: true,
    defaultBaseUrl: 'https://generativelanguage.googleapis.com',
    presetModels: [
      'gemini-4-hydrogen',
      'gemini-3.5-flash-lite',
      'gemini-3-flash-preview',
      'gemini-3.1-pro-preview',
      'gemini-4-neon',
      'gemini-4-proton',
    ],
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    subtitle: 'GPT-4o, GPT-4.1 & reasoning models via OpenAI Platform API',
    requiresApiKey: true,
    defaultBaseUrl: 'https://api.openai.com/v1',
    presetModels: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'gpt-4.1', 'o4-mini'],
    billingNote:
      'Separate from ChatGPT Plus/Pro: OpenAI API keys require billing on platform.openai.com and are billed separately from a standard ChatGPT subscription.',
  },
  ollama: {
    id: 'ollama',
    name: 'Ollama (Local)',
    subtitle: 'Private local inference on your machine or LAN host',
    requiresApiKey: false,
    defaultBaseUrl: 'http://127.0.0.1:11434',
    presetModels: ['qwen3.5:9b', 'qwen3:4b', 'qwen3.5:2b', 'llama3.2', 'gemma3:4b', 'mistral'],
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter',
    subtitle: 'Multi-model gateway with free & frontier endpoints',
    requiresApiKey: true,
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    presetModels: [
      'nvidia/nemotron-3-nano-30b-a3b:free',
      'meta-llama/llama-3.3-70b-instruct:free',
      'google/gemini-2.5-flash',
      'anthropic/claude-3.7-sonnet',
      'openai/gpt-4o-mini',
    ],
  },
  nvidia: {
    id: 'nvidia',
    name: 'NVIDIA NIM',
    subtitle: 'High-speed Nemotron & open-weight NIM endpoints',
    requiresApiKey: true,
    defaultBaseUrl: 'https://integrate.api.nvidia.com/v1',
    presetModels: [
      'nvidia/llama-3.3-nemotron-super-49b-v1.5',
      'nvidia/llama-3.1-nemotron-70b-instruct',
      'meta/llama-3.3-70b-instruct',
      'qwen/qwen2.5-72b-instruct',
    ],
  },
};

export function isValidProviderId(value: string): value is AIProviderId {
  return value in PROVIDER_CATALOG;
}

export function getPublicProvidersState(): AIProviderPublicState[] {
  const defaultProvider = getDefaultProvider();
  return (Object.keys(PROVIDER_CATALOG) as AIProviderId[]).map((id) => {
    const desc = PROVIDER_CATALOG[id];
    const record = getProviderRecord(id);
    const customKey = hasCustomProviderApiKey(id);
    const effectiveKey = getDecryptedProviderApiKey(id);
    const usesEnvFallback = (id === 'gemini' || id === 'openrouter') && !customKey && Boolean(effectiveKey);
    return {
      id,
      name: desc.name,
      subtitle: desc.subtitle,
      requiresApiKey: desc.requiresApiKey,
      hasKey: Boolean(effectiveKey),
      usesEnvFallback,
      keyHint: customKey
        ? record.keyHint ?? '••••'
        : usesEnvFallback
          ? 'Environment secret active'
          : null,
      baseUrl: record.baseUrl || desc.defaultBaseUrl,
      selectedModel: record.selectedModel,
      presetModels: desc.presetModels,
      discoveredModels: record.discoveredModels ?? [],
      status: record.status,
      isDefault: defaultProvider === id,
      lastTestedAt: record.lastTestedAt,
      lastError: record.lastError,
      billingNote: desc.billingNote,
    };
  });
}

function validateHttpUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Base URL must use http:// or https://');
  }
  return parsed.toString().replace(/\/+$/, '');
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 10000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export interface ClassifiedProviderError {
  retryable: boolean;
  errorType: string;
  httpStatus?: number;
  message: string;
}

export function classifyProviderError(err: unknown): ClassifiedProviderError {
  const errObj = typeof err === 'object' && err !== null ? (err as Record<string, unknown>) : {};
  const causeObj =
    typeof errObj['cause'] === 'object' && errObj['cause'] !== null
      ? (errObj['cause'] as Record<string, unknown>)
      : {};
  const causeCode = typeof causeObj['code'] === 'string' ? causeObj['code'] : '';
  const causeMsg = typeof causeObj['message'] === 'string' ? causeObj['message'] : '';
  const rawMessage = [
    err instanceof Error ? err.message : String(err || 'Unknown provider error'),
    causeCode,
    causeMsg,
  ]
    .filter(Boolean)
    .join(' ');
  const safeMessage = redactSecrets(rawMessage);

  let statusCode: number | undefined =
    typeof errObj['status'] === 'number'
      ? errObj['status']
      : typeof errObj['code'] === 'number'
        ? errObj['code']
        : undefined;

  if (!statusCode) {
    try {
      const parsed = JSON.parse(err instanceof Error ? err.message : rawMessage) as {
        error?: { code?: number; status?: string; message?: string };
      };
      if (typeof parsed.error?.code === 'number') {
        statusCode = parsed.error.code;
      }
    } catch {
      const codeMatch = rawMessage.match(/\b(503|429|500|502|504)\b/);
      if (codeMatch) {
        statusCode = Number(codeMatch[1]);
      }
    }
  }

  const lower = rawMessage.toLowerCase();
  const errName = err instanceof Error ? err.name.toLowerCase() : '';

  if (statusCode === 503 || lower.includes('unavailable') || lower.includes('high demand')) {
    return {
      retryable: true,
      errorType: 'HTTP_503_UNAVAILABLE',
      httpStatus: 503,
      message: safeMessage,
    };
  }
  if (statusCode === 429 || lower.includes('resource_exhausted') || lower.includes('rate limit') || lower.includes('too many requests')) {
    return {
      retryable: true,
      errorType: 'HTTP_429_RATE_LIMIT',
      httpStatus: 429,
      message: safeMessage,
    };
  }
  if (statusCode === 500 || statusCode === 502 || statusCode === 504 || lower.includes('"internal"') || lower.includes('internal server error')) {
    return {
      retryable: true,
      errorType: `HTTP_${statusCode || 500}_SERVER_ERROR`,
      httpStatus: statusCode || 500,
      message: safeMessage,
    };
  }
  if (
    errName === 'aborterror' ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('etimedout') ||
    lower.includes('aborted')
  ) {
    return {
      retryable: true,
      errorType: 'TIMEOUT',
      message: safeMessage,
    };
  }
  if (
    lower.includes('fetch failed') ||
    lower.includes('econnreset') ||
    lower.includes('econnrefused') ||
    lower.includes('enotfound') ||
    lower.includes('ehostunreach') ||
    lower.includes('enetunreach') ||
    lower.includes('socket hang up') ||
    lower.includes('epipe') ||
    lower.includes('network')
  ) {
    return {
      retryable: true,
      errorType: 'NETWORK_ERROR',
      message: safeMessage,
    };
  }

  return {
    retryable: false,
    errorType: statusCode ? `HTTP_${statusCode}` : 'PROVIDER_ERROR',
    httpStatus: statusCode,
    message: safeMessage,
  };
}

export async function listInstalledOllamaModels(baseUrlOverride?: string): Promise<{
  baseUrl: string;
  models: string[];
}> {
  const record = getProviderRecord('ollama');
  const baseUrl = validateHttpUrl(baseUrlOverride?.trim() || record.baseUrl || PROVIDER_CATALOG.ollama.defaultBaseUrl);
  const resp = await fetchWithTimeout(`${baseUrl}/api/tags`, { method: 'GET' }, 5000);
  const data = (await resp.json().catch(() => ({}))) as {
    models?: Array<{ name?: string }>;
    error?: string;
  };
  if (!resp.ok) {
    throw new Error(data.error || `Ollama returned HTTP ${resp.status}`);
  }
  const models = (data.models ?? [])
    .map((m) => m.name?.trim())
    .filter((name): name is string => Boolean(name));
  return { baseUrl, models };
}

export async function resolveOllamaFallbackModel(baseUrlOverride?: string): Promise<{
  baseUrl: string;
  model: string;
  installedModels: string[];
}> {
  const { baseUrl, models } = await listInstalledOllamaModels(baseUrlOverride);
  if (models.length === 0) {
    throw new Error(
      `Ollama is running at ${baseUrl}, but no local models are installed. Run "ollama pull qwen3.5:9b" or "ollama pull qwen3:4b".`,
    );
  }

  const pickExactOrLatest = (target: string): string | undefined =>
    models.find((m) => m === target) ?? models.find((m) => m.toLowerCase() === target.toLowerCase());

  const preferred9b = pickExactOrLatest('qwen3.5:9b');
  if (preferred9b) {
    return { baseUrl, model: preferred9b, installedModels: models };
  }

  const preferred4b = pickExactOrLatest('qwen3:4b');
  if (preferred4b) {
    return { baseUrl, model: preferred4b, installedModels: models };
  }

  const configuredModel = getProviderRecord('ollama').selectedModel;
  const configuredMatch = configuredModel ? pickExactOrLatest(configuredModel) : undefined;
  if (configuredMatch) {
    return { baseUrl, model: configuredMatch, installedModels: models };
  }

  return { baseUrl, model: models[0], installedModels: models };
}

export function getGeminiBackupModels(excludedModel: string): string[] {
  const discovered = getProviderRecord('gemini').discoveredModels ?? [];
  const preferredOrder = [
    'gemini-3.5-flash-lite',
    'gemini-3-flash-preview',
    'gemini-3.1-flash-lite',
    'gemini-flash-lite-latest',
    'gemini-3.1-pro-preview',
    'gemini-pro-latest',
    'gemini-flash-latest',
    'gemini-4-neon',
  ];
  const isTextChatModel = (name: string) => {
    const lower = name.toLowerCase();
    return (
      !lower.includes('2.5-') &&
      !lower.includes('tts') &&
      !lower.includes('image') &&
      !lower.includes('embedding') &&
      !lower.includes('transcribe') &&
      !lower.includes('live') &&
      !lower.includes('lyria') &&
      !lower.includes('genie') &&
      !lower.includes('decision') &&
      !lower.includes('customtools')
    );
  };

  const candidates = [...preferredOrder, ...discovered].filter(
    (model) => model && model !== excludedModel && isTextChatModel(model),
  );
  return Array.from(new Set(candidates)).slice(0, 6);
}

export interface ProviderTestResult {
  ok: boolean;
  providerId: AIProviderId;
  status: 'connected' | 'error';
  message: string;
  latencyMs: number;
  discoveredModels: string[];
}

export async function testProviderConnection(
  providerId: AIProviderId,
  override?: { apiKey?: string; baseUrl?: string; model?: string; persistResult?: boolean },
): Promise<ProviderTestResult> {
  const started = Date.now();
  const record = getProviderRecord(providerId);
  const persist = override?.persistResult !== false;
  const apiKey = override?.apiKey?.trim() || getDecryptedProviderApiKey(providerId);
  const baseUrl = override?.baseUrl?.trim() || record.baseUrl || PROVIDER_CATALOG[providerId].defaultBaseUrl;

  try {
    let discoveredModels: string[] = [];
    let message = '';

    if (providerId === 'gemini') {
      if (!apiKey) {
        throw new Error('No Google Gemini API key configured. Enter your API key or set GEMINI_API_KEY.');
      }
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });
      const pager = await ai.models.list({ config: { pageSize: 20 } });
      const names: string[] = [];
      for await (const model of pager) {
        if (model.name) {
          names.push(model.name.replace(/^models\//, ''));
        }
        if (names.length >= 20) break;
      }
      discoveredModels = names.filter((m) => m.includes('gemini'));
      message = `Verified Gemini API (${discoveredModels.length || 'available'} models accessible).`;
    } else if (providerId === 'openai') {
      if (!apiKey) {
        throw new Error('No OpenAI API key configured. Paste an API key from platform.openai.com.');
      }
      const resp = await fetchWithTimeout('https://api.openai.com/v1/models', {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      const data = (await resp.json().catch(() => ({}))) as {
        data?: Array<{ id: string }>;
        error?: { message?: string };
      };
      if (!resp.ok) {
        throw new Error(data.error?.message || `OpenAI returned HTTP ${resp.status}`);
      }
      discoveredModels = (data.data ?? [])
        .map((m) => m.id)
        .filter((id) => /^(gpt-|o1|o3|o4)/.test(id))
        .slice(0, 25);
      message = `Verified OpenAI API (${discoveredModels.length} chat/reasoning models found).`;
    } else if (providerId === 'ollama') {
      const { baseUrl: safeUrl, models } = await listInstalledOllamaModels(baseUrl);
      discoveredModels = models;
      message =
        discoveredModels.length > 0
          ? `Connected to Ollama at ${safeUrl} (${discoveredModels.length} local models installed).`
          : `Connected to Ollama at ${safeUrl}, but no local models are pulled yet (run "ollama pull qwen3.5:9b").`;
    } else if (providerId === 'openrouter') {
      if (!apiKey) {
        throw new Error('No OpenRouter API key configured.');
      }
      const keyResp = await fetchWithTimeout('https://openrouter.ai/api/v1/auth/key', {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      if (!keyResp.ok) {
        const errBody = (await keyResp.json().catch(() => ({}))) as { error?: { message?: string } };
        throw new Error(errBody.error?.message || `OpenRouter auth check failed (HTTP ${keyResp.status})`);
      }
      const modelsResp = await fetchWithTimeout('https://openrouter.ai/api/v1/models', {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      const modelsData = (await modelsResp.json().catch(() => ({}))) as { data?: Array<{ id: string }> };
      discoveredModels = (modelsData.data ?? [])
        .map((m) => m.id)
        .filter(
          (id) =>
            id.includes(':free') ||
            id.startsWith('nvidia/') ||
            id.startsWith('openai/') ||
            id.startsWith('google/') ||
            id.startsWith('anthropic/'),
        )
        .slice(0, 30);
      message = `Verified OpenRouter API key (${discoveredModels.length} models listed).`;
    } else if (providerId === 'nvidia') {
      if (!apiKey) {
        throw new Error('No NVIDIA NIM API key configured.');
      }
      const resp = await fetchWithTimeout('https://integrate.api.nvidia.com/v1/models', {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      const data = (await resp.json().catch(() => ({}))) as {
        data?: Array<{ id: string }>;
        detail?: string;
        error?: { message?: string };
      };
      if (!resp.ok) {
        throw new Error(data.error?.message || data.detail || `NVIDIA NIM returned HTTP ${resp.status}`);
      }
      discoveredModels = (data.data ?? [])
        .map((m) => m.id)
        .filter((id) => id.includes('nemotron') || id.includes('llama') || id.includes('qwen') || id.includes('mistral'))
        .slice(0, 30);
      message = `Verified NVIDIA NIM API (${discoveredModels.length} endpoints accessible).`;
    }

    const latencyMs = Date.now() - started;
    if (persist) {
      updateProviderTestResult(providerId, {
        status: 'connected',
        lastError: null,
        discoveredModels,
        selectedModel:
          override?.model ||
          (providerId === 'ollama' && discoveredModels.length > 0 && !discoveredModels.includes(record.selectedModel)
            ? discoveredModels[0]
            : undefined),
      });
      appendActivityLog({
        category: 'ai_provider',
        action: 'test_connection',
        target: PROVIDER_CATALOG[providerId].name,
        provider: PROVIDER_CATALOG[providerId].name,
        responseTimeMs: latencyMs,
        status: 'success',
        detail: `${message} (${latencyMs}ms)`,
      });
    }

    return {
      ok: true,
      providerId,
      status: 'connected',
      message,
      latencyMs,
      discoveredModels,
    };
  } catch (err) {
    const latencyMs = Date.now() - started;
    const classified = classifyProviderError(err);
    const safeMsg = classified.errorType === 'TIMEOUT'
      ? 'Connection timed out while contacting provider'
      : classified.message;
    if (persist) {
      updateProviderTestResult(providerId, {
        status: 'error',
        lastError: safeMsg,
      });
      appendActivityLog({
        category: 'ai_provider',
        action: 'test_connection',
        target: PROVIDER_CATALOG[providerId].name,
        provider: PROVIDER_CATALOG[providerId].name,
        errorType: classified.errorType,
        responseTimeMs: latencyMs,
        status: 'error',
        detail: safeMsg,
      });
    }
    return {
      ok: false,
      providerId,
      status: 'error',
      message: safeMsg,
      latencyMs,
      discoveredModels: [],
    };
  }
}

export interface AssistantToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, { type: string; description: string; enum?: string[]; items?: { type: string } }>;
    required?: string[];
  };
}

export interface ToolCallInvocation {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface UnifiedLLMResponse {
  text: string;
  toolCalls: ToolCallInvocation[];
  rawGeminiContent?: Content;
  rawAssistantMessage?: Record<string, unknown>;
}

export interface InvokeProviderTurnParams {
  providerId: AIProviderId;
  model: string;
  systemInstruction: string;
  messages: Array<
    | { role: 'user' | 'assistant'; content: string }
    | { role: 'assistant_raw'; raw: Record<string, unknown> }
    | { role: 'tool'; content: string; toolCallId?: string; toolName?: string }
  >;
  geminiContents?: Content[];
  tools: AssistantToolDefinition[];
  onToken?: (delta: string) => void;
  timeoutMs?: number;
  baseUrlOverride?: string;
}

export async function invokeProviderTurn(params: InvokeProviderTurnParams): Promise<UnifiedLLMResponse> {
  const {
    providerId,
    model,
    systemInstruction,
    messages,
    geminiContents,
    tools,
    onToken,
    timeoutMs = 45000,
    baseUrlOverride,
  } = params;
  const apiKey = getDecryptedProviderApiKey(providerId);
  const record = getProviderRecord(providerId);

  if (providerId === 'gemini') {
    if (!apiKey) {
      throw new Error('Google Gemini API key is not configured. Open AI Providers settings to add your key.');
    }
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: { 'User-Agent': 'aistudio-build' },
        timeout: timeoutMs,
      },
    });

    const functionDeclarations: FunctionDeclaration[] = tools.map((t) => ({
      name: t.name,
      description: t.description,
      parameters: {
        type: Type.OBJECT,
        properties: Object.fromEntries(
          Object.entries(t.parameters.properties).map(([key, prop]) => [
            key,
            {
              type:
                prop.type === 'number'
                  ? Type.NUMBER
                  : prop.type === 'boolean'
                    ? Type.BOOLEAN
                    : prop.type === 'array'
                      ? Type.ARRAY
                      : Type.STRING,
              description: prop.description,
              ...(prop.enum ? { enum: prop.enum } : {}),
              ...(prop.items ? { items: { type: Type.STRING } } : {}),
            },
          ]),
        ),
        required: t.parameters.required,
      },
    }));

    const contents: Content[] =
      geminiContents ??
      messages
        .filter((m): m is { role: 'user' | 'assistant'; content: string } => m.role === 'user' || m.role === 'assistant')
        .map((m) => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: m.content }],
        }));

    if (onToken) {
      const stream = await ai.models.generateContentStream({
        model,
        contents,
        config: {
          systemInstruction,
          tools: functionDeclarations.length > 0 ? [{ functionDeclarations }] : undefined,
        },
      });

      let fullText = '';
      const collectedCalls: ToolCallInvocation[] = [];
      let lastCandidateContent: Content | undefined;
      const accumulatedParts: NonNullable<Content['parts']> = [];

      for await (const chunk of stream) {
        const delta = chunk.text ?? '';
        if (delta) {
          fullText += delta;
          onToken(delta);
        }
        if (chunk.functionCalls && chunk.functionCalls.length > 0) {
          for (const fc of chunk.functionCalls) {
            collectedCalls.push({
              id: fc.id || `call_${Date.now()}_${collectedCalls.length}`,
              name: fc.name || 'unknown',
              args: (fc.args as Record<string, unknown>) ?? {},
            });
          }
        }
        const candContent = chunk.candidates?.[0]?.content;
        if (candContent?.parts) {
          lastCandidateContent = candContent;
          for (const p of candContent.parts) {
            if (p.functionCall || p.thoughtSignature) {
              accumulatedParts.push(p);
            }
          }
        }
      }

      if (fullText && accumulatedParts.every((p) => !p.text)) {
        accumulatedParts.unshift({ text: fullText });
      }

      return {
        text: fullText,
        toolCalls: collectedCalls,
        rawGeminiContent:
          accumulatedParts.length > 0
            ? { role: 'model', parts: accumulatedParts }
            : lastCandidateContent,
      };
    }

    const response = await ai.models.generateContent({
      model,
      contents,
      config: {
        systemInstruction,
        tools: functionDeclarations.length > 0 ? [{ functionDeclarations }] : undefined,
      },
    });

    const calls: ToolCallInvocation[] = (response.functionCalls ?? []).map((fc, idx) => ({
      id: fc.id || `call_${Date.now()}_${idx}`,
      name: fc.name || 'unknown',
      args: (fc.args as Record<string, unknown>) ?? {},
    }));

    return {
      text: response.text ?? '',
      toolCalls: calls,
      rawGeminiContent: response.candidates?.[0]?.content,
    };
  }

  const isLoopbackOverride = Boolean(
    baseUrlOverride && /^http:\/\/127\.0\.0\.1:\d+/.test(baseUrlOverride),
  );
  const effectiveApiKey = apiKey || (isLoopbackOverride ? 'local-simulation-token' : null);

  if (providerId !== 'ollama' && !effectiveApiKey) {
    throw new Error(`${PROVIDER_CATALOG[providerId].name} API key is not configured.`);
  }

  const openAITools = tools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));

  const formattedMessages = [
    { role: 'system', content: systemInstruction },
    ...messages.map((m) => {
      if (m.role === 'assistant_raw') {
        return m.raw;
      }
      if (m.role === 'tool') {
        return {
          role: 'tool',
          tool_call_id: m.toolCallId || 'tool_0',
          name: m.toolName || 'tool',
          content: m.content,
        };
      }
      return { role: m.role, content: m.content };
    }),
  ];

  if (providerId === 'ollama') {
    const baseUrl = validateHttpUrl(baseUrlOverride?.trim() || record.baseUrl || PROVIDER_CATALOG.ollama.defaultBaseUrl);

    const callOllama = async (useTools: boolean): Promise<UnifiedLLMResponse> => {
      const useStream = Boolean(onToken);
      const resp = await fetchWithTimeout(
        `${baseUrl}/api/chat`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            messages: formattedMessages,
            tools: useTools && openAITools.length > 0 ? openAITools : undefined,
            stream: useStream,
          }),
        },
        timeoutMs,
      );

      if (!resp.ok) {
        const errBody = (await resp.json().catch(() => ({}))) as { error?: string };
        const errText = errBody.error || `Ollama chat failed (HTTP ${resp.status})`;
        if (useTools && resp.status === 400 && errText.toLowerCase().includes('tool')) {
          return callOllama(false);
        }
        throw new Error(errText);
      }

      if (useStream && resp.body) {
        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let fullText = '';
        const toolCallsRaw: Array<{ function?: { name?: string; arguments?: Record<string, unknown> } }> = [];

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            try {
              const parsed = JSON.parse(trimmed) as {
                message?: {
                  content?: string;
                  tool_calls?: Array<{ function?: { name?: string; arguments?: Record<string, unknown> } }>;
                };
                error?: string;
              };
              if (parsed.error) throw new Error(parsed.error);
              const delta = parsed.message?.content ?? '';
              if (delta) {
                fullText += delta;
                onToken?.(delta);
              }
              if (parsed.message?.tool_calls) {
                toolCallsRaw.push(...parsed.message.tool_calls);
              }
            } catch (parseErr) {
              if (parseErr instanceof Error && !parseErr.message.includes('JSON')) {
                throw parseErr;
              }
            }
          }
        }
        if (buffer.trim()) {
          try {
            const parsed = JSON.parse(buffer.trim()) as {
              message?: {
                content?: string;
                tool_calls?: Array<{ function?: { name?: string; arguments?: Record<string, unknown> } }>;
              };
            };
            const delta = parsed.message?.content ?? '';
            if (delta) {
              fullText += delta;
              onToken?.(delta);
            }
            if (parsed.message?.tool_calls) {
              toolCallsRaw.push(...parsed.message.tool_calls);
            }
          } catch {
            // ignore trailing non-JSON fragment
          }
        }

        const calls: ToolCallInvocation[] = toolCallsRaw.map((tc, idx) => ({
          id: `ollama_${Date.now()}_${idx}`,
          name: tc.function?.name || 'unknown',
          args: tc.function?.arguments ?? {},
        }));

        return {
          text: fullText,
          toolCalls: calls,
          rawAssistantMessage: {
            role: 'assistant',
            content: fullText,
            ...(toolCallsRaw.length > 0 ? { tool_calls: toolCallsRaw } : {}),
          },
        };
      }

      const data = (await resp.json().catch(() => ({}))) as {
        message?: {
          role?: string;
          content?: string;
          tool_calls?: Array<{ function?: { name?: string; arguments?: Record<string, unknown> } }>;
        };
        error?: string;
      };
      const calls: ToolCallInvocation[] = (data.message?.tool_calls ?? []).map((tc, idx) => ({
        id: `ollama_${Date.now()}_${idx}`,
        name: tc.function?.name || 'unknown',
        args: tc.function?.arguments ?? {},
      }));
      if (onToken && data.message?.content) {
        onToken(data.message.content);
      }
      return {
        text: data.message?.content ?? '',
        toolCalls: calls,
        rawAssistantMessage: data.message as unknown as Record<string, unknown>,
      };
    };

    return callOllama(true);
  }

  const baseRoot = baseUrlOverride?.trim()
    ? validateHttpUrl(baseUrlOverride.trim())
    : providerId === 'openai'
      ? 'https://api.openai.com/v1'
      : providerId === 'openrouter'
        ? 'https://openrouter.ai/api/v1'
        : 'https://integrate.api.nvidia.com/v1';

  const endpoint = baseRoot.endsWith('/chat/completions') ? baseRoot : `${baseRoot}/chat/completions`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${effectiveApiKey}`,
  };
  if (providerId === 'openrouter') {
    headers['X-Title'] = 'OpenUltron';
    if (process.env['APP_URL']) {
      headers['HTTP-Referer'] = process.env['APP_URL'];
    }
  }

  const callOpenAICompatible = async (useTools: boolean): Promise<UnifiedLLMResponse> => {
    const useStream = Boolean(onToken);
    const resp = await fetchWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          messages: formattedMessages,
          tools: useTools && openAITools.length > 0 ? openAITools : undefined,
          tool_choice: useTools && openAITools.length > 0 ? 'auto' : undefined,
          stream: useStream,
        }),
      },
      timeoutMs,
    );

    if (!resp.ok) {
      const errBody = (await resp.json().catch(() => ({}))) as {
        error?: { message?: string };
        detail?: string;
      };
      const errMsg =
        errBody.error?.message ||
        errBody.detail ||
        `${PROVIDER_CATALOG[providerId].name} returned HTTP ${resp.status}`;
      const lower = errMsg.toLowerCase();
      if (
        useTools &&
        (resp.status === 400 || resp.status === 404) &&
        (lower.includes('tool') || lower.includes('function') || lower.includes('support'))
      ) {
        return callOpenAICompatible(false);
      }
      const err = new Error(errMsg) as Error & { status?: number };
      err.status = resp.status;
      throw err;
    }

    const contentType = resp.headers.get('content-type') || '';
    if (useStream && resp.body && contentType.includes('text/event-stream')) {
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let fullText = '';
      const toolCallsByIndex = new Map<
        number,
        { id: string; type: 'function'; function: { name: string; arguments: string } }
      >();

      const processLine = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line || line.startsWith(':') || !line.startsWith('data:')) return;
        const payloadText = line.slice(5).trim();
        if (!payloadText || payloadText === '[DONE]') return;

        let parsed: {
          choices?: Array<{
            delta?: {
              content?: string | null;
              tool_calls?: Array<{
                index?: number;
                id?: string;
                type?: string;
                function?: { name?: string; arguments?: string };
              }>;
            };
          }>;
          error?: { message?: string; code?: number };
        };
        try {
          parsed = JSON.parse(payloadText);
        } catch {
          return;
        }

        if (parsed.error?.message) {
          const streamErr = new Error(parsed.error.message) as Error & { status?: number };
          if (typeof parsed.error.code === 'number') {
            streamErr.status = parsed.error.code;
          }
          throw streamErr;
        }

        const deltaObj = parsed.choices?.[0]?.delta;
        if (!deltaObj) return;

        if (typeof deltaObj.content === 'string' && deltaObj.content.length > 0) {
          fullText += deltaObj.content;
          onToken?.(deltaObj.content);
        }

        if (Array.isArray(deltaObj.tool_calls)) {
          for (const tcDelta of deltaObj.tool_calls) {
            const idx = typeof tcDelta.index === 'number' ? tcDelta.index : 0;
            const existing = toolCallsByIndex.get(idx) ?? {
              id: tcDelta.id || `call_${Date.now()}_${idx}`,
              type: 'function' as const,
              function: { name: '', arguments: '' },
            };
            if (tcDelta.id) existing.id = tcDelta.id;
            if (tcDelta.function?.name) existing.function.name += tcDelta.function.name;
            if (tcDelta.function?.arguments) existing.function.arguments += tcDelta.function.arguments;
            toolCallsByIndex.set(idx, existing);
          }
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          processLine(line);
        }
      }
      if (buffer.trim()) {
        processLine(buffer);
      }

      const orderedToolCalls = Array.from(toolCallsByIndex.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([, tc]) => tc);

      const calls: ToolCallInvocation[] = orderedToolCalls.map((tc, idx) => {
        let parsedArgs: Record<string, unknown> = {};
        if (tc.function.arguments) {
          try {
            parsedArgs = JSON.parse(tc.function.arguments) as Record<string, unknown>;
          } catch {
            parsedArgs = {};
          }
        }
        return {
          id: tc.id || `call_${Date.now()}_${idx}`,
          name: tc.function.name || 'unknown',
          args: parsedArgs,
        };
      });

      return {
        text: fullText,
        toolCalls: calls,
        rawAssistantMessage: {
          role: 'assistant',
          content: fullText || null,
          ...(orderedToolCalls.length > 0 ? { tool_calls: orderedToolCalls } : {}),
        },
      };
    }

    const data = (await resp.json().catch(() => ({}))) as {
      choices?: Array<{
        message?: {
          role?: string;
          content?: string | null;
          tool_calls?: Array<{
            id?: string;
            type?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
      error?: { message?: string };
      detail?: string;
    };

    const msg = data.choices?.[0]?.message;
    const calls: ToolCallInvocation[] = (msg?.tool_calls ?? []).map((tc, idx) => {
      let parsedArgs: Record<string, unknown> = {};
      if (tc.function?.arguments) {
        try {
          parsedArgs = JSON.parse(tc.function.arguments) as Record<string, unknown>;
        } catch {
          parsedArgs = {};
        }
      }
      return {
        id: tc.id || `call_${Date.now()}_${idx}`,
        name: tc.function?.name || 'unknown',
        args: parsedArgs,
      };
    });

    if (onToken && msg?.content) {
      onToken(msg.content);
    }

    return {
      text: msg?.content ?? '',
      toolCalls: calls,
      rawAssistantMessage: msg as unknown as Record<string, unknown>,
    };
  };

  return callOpenAICompatible(true);
}

export async function transcribeAudioWithGemini(params: {
  audioBase64: string;
  mimeType: string;
  language?: string;
}): Promise<string> {
  const apiKey = getDecryptedProviderApiKey('gemini');
  if (!apiKey) {
    throw new Error('Gemini API key is required for server-side voice transcription.');
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: { 'User-Agent': 'aistudio-build' },
      timeout: 30000,
    },
  });

  const langHint =
    params.language === 'ta-IN'
      ? 'Transcribe the spoken audio accurately. The speaker may speak Tamil (தமிழ்) or English. Return only the verbatim transcript without commentary.'
      : 'Transcribe the spoken audio accurately in English (or the spoken language). Return only the verbatim transcript without commentary.';

  const response = await ai.models.generateContent({
    model: 'gemini-3.5-transcribe',
    contents: {
      parts: [
        {
          inlineData: {
            mimeType: params.mimeType || 'audio/webm',
            data: params.audioBase64,
          },
        },
        { text: langHint },
      ],
    },
  });

  return (response.text ?? '').trim();
}
