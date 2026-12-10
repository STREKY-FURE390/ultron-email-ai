import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AIProviderId, ActivityLogEntry, ProviderConnectionStatus } from '../shared/types.ts';
import { maskSecretHint, redactSecrets } from './redact.ts';

export interface EncryptedPayload {
  iv: string;
  tag: string;
  ciphertext: string;
}

export interface StoredAIProviderRecord {
  encryptedApiKey?: EncryptedPayload;
  keyHint?: string | null;
  baseUrl?: string;
  selectedModel: string;
  discoveredModels: string[];
  status: ProviderConnectionStatus;
  lastTestedAt: string | null;
  lastError: string | null;
}

export interface StoredMicrosoftTokenRecord {
  email: string;
  displayName: string;
  scopes: string[];
  encryptedAccessToken: EncryptedPayload;
  encryptedRefreshToken?: EncryptedPayload;
  expiresAt: number;
  connectedAt: string;
  lastRefreshedAt: string | null;
  lastError: string | null;
  needsReconnect: boolean;
}

export interface StoredGoogleTokenRecord {
  email: string;
  displayName: string;
  scopes: string[];
  encryptedAccessToken: EncryptedPayload;
  encryptedRefreshToken?: EncryptedPayload;
  expiresAt: number;
  connectedAt: string;
  lastVerifiedAt: string;
  lastRefreshedAt: string | null;
  lastError: string | null;
  needsReconnect: boolean;
}

interface VaultData {
  version: number;
  wizardCompleted: boolean;
  defaultProvider: AIProviderId;
  aiProviders: Record<AIProviderId, StoredAIProviderRecord>;
  oauthSessions: Record<
    string,
    {
      microsoft?: StoredMicrosoftTokenRecord;
      google?: StoredGoogleTokenRecord;
    }
  >;
  activityLog: ActivityLogEntry[];
}

const DEFAULT_PROVIDER_MODELS: Record<AIProviderId, string> = {
  gemini: 'gemini-4-hydrogen',
  openai: 'gpt-4o-mini',
  ollama: 'qwen3.5:2b',
  openrouter: 'nvidia/nemotron-3-nano-30b-a3b:free',
  nvidia: 'nvidia/llama-3.3-nemotron-super-49b-v1.5',
};

const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';
const MAX_ACTIVITY_ENTRIES = 200;

function resolveVaultDir(): string {
  return process.env['OPENULTRON_VAULT_DIR']
    ? path.resolve(process.env['OPENULTRON_VAULT_DIR'])
    : path.resolve(process.cwd(), '.openultron-vault');
}

function getMasterKey(vaultDir: string): Buffer {
  const envSecret = process.env['VAULT_MASTER_KEY']?.trim();
  if (envSecret && envSecret.length >= 16) {
    return crypto.scryptSync(envSecret, 'openultron-vault-salt-v1', 32);
  }

  fs.mkdirSync(vaultDir, { recursive: true, mode: 0o700 });
  const keyFile = path.join(vaultDir, '.vault.key');
  if (fs.existsSync(keyFile)) {
    const rawHex = fs.readFileSync(keyFile, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(rawHex)) {
      return Buffer.from(rawHex, 'hex');
    }
  }

  const generated = crypto.randomBytes(32);
  fs.writeFileSync(keyFile, generated.toString('hex'), { mode: 0o600 });
  return generated;
}

export function encryptSecret(plaintext: string, vaultDir = resolveVaultDir()): EncryptedPayload {
  const key = getMasterKey(vaultDir);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
  };
}

export function decryptSecret(payload: EncryptedPayload, vaultDir = resolveVaultDir()): string {
  const key = getMasterKey(vaultDir);
  const iv = Buffer.from(payload.iv, 'base64');
  const tag = Buffer.from(payload.tag, 'base64');
  const ciphertext = Buffer.from(payload.ciphertext, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

function createInitialVault(): VaultData {
  return {
    version: 1,
    wizardCompleted: false,
    defaultProvider: 'gemini',
    aiProviders: {
      gemini: {
        selectedModel: DEFAULT_PROVIDER_MODELS.gemini,
        discoveredModels: [],
        status: 'not_configured',
        lastTestedAt: null,
        lastError: null,
      },
      openai: {
        selectedModel: DEFAULT_PROVIDER_MODELS.openai,
        discoveredModels: [],
        status: 'not_configured',
        lastTestedAt: null,
        lastError: null,
      },
      ollama: {
        baseUrl: DEFAULT_OLLAMA_URL,
        selectedModel: DEFAULT_PROVIDER_MODELS.ollama,
        discoveredModels: [],
        status: 'not_configured',
        lastTestedAt: null,
        lastError: null,
      },
      openrouter: {
        selectedModel: DEFAULT_PROVIDER_MODELS.openrouter,
        discoveredModels: [],
        status: 'not_configured',
        lastTestedAt: null,
        lastError: null,
      },
      nvidia: {
        selectedModel: DEFAULT_PROVIDER_MODELS.nvidia,
        discoveredModels: [],
        status: 'not_configured',
        lastTestedAt: null,
        lastError: null,
      },
    },
    oauthSessions: {},
    activityLog: [],
  };
}

function getVaultFilePath(vaultDir = resolveVaultDir()): string {
  return path.join(vaultDir, 'vault.json');
}

function readVault(vaultDir = resolveVaultDir()): VaultData {
  fs.mkdirSync(vaultDir, { recursive: true, mode: 0o700 });
  const filePath = getVaultFilePath(vaultDir);
  if (!fs.existsSync(filePath)) {
    const initial = createInitialVault();
    writeVault(initial, vaultDir);
    return initial;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<VaultData>;
    const initial = createInitialVault();
    return {
      ...initial,
      ...parsed,
      aiProviders: {
        ...initial.aiProviders,
        ...(parsed.aiProviders ?? {}),
      },
      oauthSessions: parsed.oauthSessions ?? {},
      activityLog: Array.isArray(parsed.activityLog) ? parsed.activityLog : [],
    };
  } catch {
    const initial = createInitialVault();
    writeVault(initial, vaultDir);
    return initial;
  }
}

function writeVault(data: VaultData, vaultDir = resolveVaultDir()): void {
  fs.mkdirSync(vaultDir, { recursive: true, mode: 0o700 });
  const filePath = getVaultFilePath(vaultDir);
  const tmpPath = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

export function getVaultSnapshot(): VaultData {
  return readVault();
}

export function isWizardCompleted(): boolean {
  return readVault().wizardCompleted;
}

export function setWizardCompleted(completed: boolean): void {
  const vault = readVault();
  vault.wizardCompleted = completed;
  writeVault(vault);
}

export function getDefaultProvider(): AIProviderId {
  return readVault().defaultProvider;
}

export function setDefaultProvider(providerId: AIProviderId): void {
  const vault = readVault();
  vault.defaultProvider = providerId;
  writeVault(vault);
}

export function getProviderRecord(providerId: AIProviderId): StoredAIProviderRecord {
  return readVault().aiProviders[providerId];
}

export function getDecryptedProviderApiKey(providerId: AIProviderId): string | null {
  const record = getProviderRecord(providerId);
  if (record.encryptedApiKey) {
    try {
      return decryptSecret(record.encryptedApiKey);
    } catch {
      return null;
    }
  }
  if (providerId === 'gemini') {
    const envKey = process.env['GEMINI_API_KEY']?.trim();
    if (envKey && envKey !== 'MY_GEMINI_API_KEY') {
      return envKey;
    }
  }
  if (providerId === 'openrouter') {
    const envKey = (process.env['OPENROUTER'] || process.env['OPENROUTER_API_KEY'])?.trim();
    if (envKey && envKey !== 'MY_OPENROUTER_API_KEY') {
      return envKey;
    }
  }
  return null;
}

export function hasCustomProviderApiKey(providerId: AIProviderId): boolean {
  return Boolean(getProviderRecord(providerId).encryptedApiKey);
}

export function saveProviderCredentials(
  providerId: AIProviderId,
  opts: {
    apiKey?: string;
    baseUrl?: string;
    selectedModel?: string;
  },
): StoredAIProviderRecord {
  const vault = readVault();
  const current = vault.aiProviders[providerId];
  const next: StoredAIProviderRecord = { ...current };

  if (typeof opts.apiKey === 'string' && opts.apiKey.trim().length > 0) {
    const trimmed = opts.apiKey.trim();
    next.encryptedApiKey = encryptSecret(trimmed);
    next.keyHint = maskSecretHint(trimmed);
  }
  if (typeof opts.baseUrl === 'string' && opts.baseUrl.trim().length > 0) {
    next.baseUrl = opts.baseUrl.trim().replace(/\/+$/, '');
  }
  if (typeof opts.selectedModel === 'string' && opts.selectedModel.trim().length > 0) {
    next.selectedModel = opts.selectedModel.trim();
  }

  vault.aiProviders[providerId] = next;
  writeVault(vault);
  return next;
}

export function updateProviderTestResult(
  providerId: AIProviderId,
  result: {
    status: ProviderConnectionStatus;
    lastError: string | null;
    discoveredModels?: string[];
    selectedModel?: string;
  },
): StoredAIProviderRecord {
  const vault = readVault();
  const current = vault.aiProviders[providerId];
  const next: StoredAIProviderRecord = {
    ...current,
    status: result.status,
    lastTestedAt: new Date().toISOString(),
    lastError: result.lastError ? redactSecrets(result.lastError) : null,
    discoveredModels:
      result.discoveredModels && result.discoveredModels.length > 0
        ? result.discoveredModels
        : current.discoveredModels,
    selectedModel: result.selectedModel || current.selectedModel,
  };
  vault.aiProviders[providerId] = next;
  writeVault(vault);
  return next;
}

export function deleteProviderCredentials(providerId: AIProviderId): StoredAIProviderRecord {
  const vault = readVault();
  const reset: StoredAIProviderRecord = {
    baseUrl: providerId === 'ollama' ? DEFAULT_OLLAMA_URL : undefined,
    selectedModel: DEFAULT_PROVIDER_MODELS[providerId],
    discoveredModels: [],
    status: 'not_configured',
    lastTestedAt: null,
    lastError: null,
  };
  vault.aiProviders[providerId] = reset;
  writeVault(vault);
  return reset;
}

export function saveMicrosoftTokensForSession(
  sessionId: string,
  data: {
    email: string;
    displayName: string;
    scopes: string[];
    accessToken: string;
    refreshToken?: string;
    expiresInSeconds: number;
    existingRefreshToken?: EncryptedPayload;
  },
): void {
  const vault = readVault();
  const session = (vault.oauthSessions[sessionId] ??= {});
  const previous = session.microsoft;
  const encryptedAccessToken = encryptSecret(data.accessToken);
  const encryptedRefreshToken = data.refreshToken
    ? encryptSecret(data.refreshToken)
    : data.existingRefreshToken ?? previous?.encryptedRefreshToken;

  session.microsoft = {
    email: data.email,
    displayName: data.displayName,
    scopes: data.scopes,
    encryptedAccessToken,
    encryptedRefreshToken,
    expiresAt: Date.now() + Math.max(60, data.expiresInSeconds) * 1000,
    connectedAt: previous?.connectedAt ?? new Date().toISOString(),
    lastRefreshedAt: previous ? new Date().toISOString() : null,
    lastError: null,
    needsReconnect: false,
  };
  writeVault(vault);
}

export function getMicrosoftRecordForSession(sessionId: string | undefined): StoredMicrosoftTokenRecord | null {
  if (!sessionId) return null;
  const vault = readVault();
  return vault.oauthSessions[sessionId]?.microsoft ?? null;
}

export function getDecryptedMicrosoftTokens(sessionId: string | undefined): {
  accessToken: string;
  refreshToken: string | null;
  record: StoredMicrosoftTokenRecord;
} | null {
  const record = getMicrosoftRecordForSession(sessionId);
  if (!record) return null;
  try {
    const accessToken = decryptSecret(record.encryptedAccessToken);
    const refreshToken = record.encryptedRefreshToken
      ? decryptSecret(record.encryptedRefreshToken)
      : null;
    return { accessToken, refreshToken, record };
  } catch {
    return null;
  }
}

export function markMicrosoftSessionError(sessionId: string, errorMessage: string, needsReconnect = true): void {
  const vault = readVault();
  const record = vault.oauthSessions[sessionId]?.microsoft;
  if (!record) return;
  record.lastError = redactSecrets(errorMessage);
  record.needsReconnect = needsReconnect;
  writeVault(vault);
}

export function deleteMicrosoftSession(sessionId: string | undefined): boolean {
  if (!sessionId) return false;
  const vault = readVault();
  if (!vault.oauthSessions[sessionId]?.microsoft) return false;
  delete vault.oauthSessions[sessionId].microsoft;
  if (Object.keys(vault.oauthSessions[sessionId]).length === 0) {
    delete vault.oauthSessions[sessionId];
  }
  writeVault(vault);
  return true;
}

export function saveGoogleTokensForSession(
  sessionId: string,
  data: {
    email: string;
    displayName?: string | null;
    scopes: string[];
    accessToken: string;
    refreshToken?: string;
    expiresInSeconds: number;
    existingRefreshToken?: EncryptedPayload;
  },
): StoredGoogleTokenRecord {
  const vault = readVault();
  const session = (vault.oauthSessions[sessionId] ??= {});
  const previous = session.google;
  const encryptedAccessToken = encryptSecret(data.accessToken);
  const encryptedRefreshToken = data.refreshToken
    ? encryptSecret(data.refreshToken)
    : data.existingRefreshToken ?? previous?.encryptedRefreshToken;

  const nowIso = new Date().toISOString();
  const mergedScopes = Array.from(
    new Set([
      ...(previous?.email === data.email ? previous.scopes : []),
      ...data.scopes,
    ]),
  );

  const nextRecord: StoredGoogleTokenRecord = {
    email: data.email,
    displayName: data.displayName || previous?.displayName || data.email,
    scopes: mergedScopes,
    encryptedAccessToken,
    encryptedRefreshToken,
    expiresAt: Date.now() + Math.max(60, data.expiresInSeconds) * 1000,
    connectedAt: previous?.connectedAt ?? nowIso,
    lastVerifiedAt: nowIso,
    lastRefreshedAt: previous ? nowIso : null,
    lastError: null,
    needsReconnect: false,
  };
  session.google = nextRecord;
  writeVault(vault);
  return nextRecord;
}

export function getGoogleRecordForSession(sessionId: string | undefined): StoredGoogleTokenRecord | null {
  if (!sessionId) return null;
  const vault = readVault();
  return vault.oauthSessions[sessionId]?.google ?? null;
}

export function getDecryptedGoogleTokens(sessionId: string | undefined): {
  accessToken: string;
  refreshToken: string | null;
  record: StoredGoogleTokenRecord;
} | null {
  const record = getGoogleRecordForSession(sessionId);
  if (!record) return null;
  try {
    const accessToken = decryptSecret(record.encryptedAccessToken);
    const refreshToken = record.encryptedRefreshToken
      ? decryptSecret(record.encryptedRefreshToken)
      : null;
    return { accessToken, refreshToken, record };
  } catch {
    return null;
  }
}

export function updateGoogleTokenVerification(
  sessionId: string,
  data: { email?: string | null; scopes?: string[]; expiresInSeconds?: number },
): void {
  const vault = readVault();
  const record = vault.oauthSessions[sessionId]?.google;
  if (!record) return;
  if (data.email) record.email = data.email;
  if (data.scopes && data.scopes.length > 0) {
    record.scopes = Array.from(new Set([...record.scopes, ...data.scopes]));
  }
  if (typeof data.expiresInSeconds === 'number' && data.expiresInSeconds > 0) {
    record.expiresAt = Date.now() + data.expiresInSeconds * 1000;
  }
  record.lastVerifiedAt = new Date().toISOString();
  record.lastError = null;
  record.needsReconnect = false;
  writeVault(vault);
}

export function markGoogleSessionError(
  sessionId: string | undefined,
  errorMessage: string,
  needsReconnect = true,
): void {
  if (!sessionId) return;
  const vault = readVault();
  const record = vault.oauthSessions[sessionId]?.google;
  if (!record) return;
  record.lastError = redactSecrets(errorMessage);
  record.needsReconnect = needsReconnect;
  writeVault(vault);
}

export function deleteGoogleSession(sessionId: string | undefined): boolean {
  if (!sessionId) return false;
  const vault = readVault();
  if (!vault.oauthSessions[sessionId]?.google) return false;
  delete vault.oauthSessions[sessionId].google;
  if (Object.keys(vault.oauthSessions[sessionId]).length === 0) {
    delete vault.oauthSessions[sessionId];
  }
  writeVault(vault);
  return true;
}

export function appendActivityLog(entry: Omit<ActivityLogEntry, 'id' | 'timestamp'>): ActivityLogEntry {
  const vault = readVault();
  const fullEntry: ActivityLogEntry = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    category: entry.category,
    action: redactSecrets(entry.action),
    target: redactSecrets(entry.target),
    status: entry.status,
    detail: redactSecrets(entry.detail),
    ...(entry.provider ? { provider: redactSecrets(entry.provider) } : {}),
    ...(entry.errorType ? { errorType: entry.errorType } : {}),
    ...(typeof entry.retryAttempt === 'number' ? { retryAttempt: entry.retryAttempt } : {}),
    ...(typeof entry.responseTimeMs === 'number' ? { responseTimeMs: entry.responseTimeMs } : {}),
  };
  vault.activityLog = [fullEntry, ...vault.activityLog].slice(0, MAX_ACTIVITY_ENTRIES);
  writeVault(vault);
  return fullEntry;
}

export function getActivityLog(): ActivityLogEntry[] {
  return readVault().activityLog;
}
