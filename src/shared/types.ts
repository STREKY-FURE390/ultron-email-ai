export type AIProviderId = 'gemini' | 'openai' | 'ollama' | 'openrouter' | 'nvidia';

export type ProviderConnectionStatus = 'connected' | 'error' | 'not_configured';

export type SimulationMode =
  | 'none'
  | 'gemini_503_fallback'
  | 'gemini_503_openrouter'
  | 'gemini_503_double_fail';

export type SpeechLanguage = 'en-US' | 'ta-IN';

export type UIControlAction =
  | { type: 'navigate'; tab: 'hud' | 'providers' | 'accounts' | 'activity' }
  | { type: 'open_wizard' }
  | { type: 'switch_provider'; providerId: AIProviderId }
  | { type: 'stop_speaking' }
  | { type: 'repeat_last_response' };

export interface VoiceSettings {
  ttsEnabled: boolean;
  continuousMode: boolean;
  wakeWordEnabled: boolean;
  language: SpeechLanguage;
  speechRate: number;
  speechVolume: number;
}

export interface AIProviderPublicState {
  id: AIProviderId;
  name: string;
  subtitle: string;
  requiresApiKey: boolean;
  hasKey: boolean;
  usesEnvFallback: boolean;
  keyHint: string | null;
  baseUrl: string;
  selectedModel: string;
  presetModels: string[];
  discoveredModels: string[];
  status: ProviderConnectionStatus;
  isDefault: boolean;
  lastTestedAt: string | null;
  lastError: string | null;
  billingNote?: string;
}

export type GoogleServiceId = 'gmail' | 'google_calendar';
export type MicrosoftServiceId = 'outlook_mail' | 'outlook_calendar' | 'microsoft_365';
export type AccountServiceId = GoogleServiceId | MicrosoftServiceId;

export type AccountConnectionStatus = 'connected' | 'not_connected' | 'needs_reconnect' | 'error';

export interface AccountServiceStatus {
  id: AccountServiceId;
  provider: 'google' | 'microsoft';
  name: string;
  description: string;
  status: AccountConnectionStatus;
  email: string | null;
  displayName: string | null;
  grantedScopes: string[];
  requiredScopes: string[];
  optionalScopes: string[];
  lastSyncedAt: string | null;
  lastError: string | null;
  requiresConfiguration?: boolean;
  configurationHint?: string;
}

export interface EmailMessageSummary {
  id: string;
  threadId?: string;
  provider: 'gmail' | 'outlook';
  from: string;
  to: string[];
  subject: string;
  snippet: string;
  bodyText?: string;
  receivedAt: string;
  isUnread: boolean;
}

export interface CalendarEventItem {
  id: string;
  provider: 'google' | 'outlook';
  title: string;
  startIso: string;
  endIso: string;
  location?: string;
  description?: string;
  attendees?: string[];
  status?: string;
  htmlLink?: string;
}

export type PendingActionType =
  | 'send_email'
  | 'create_calendar_event'
  | 'update_calendar_event'
  | 'cancel_calendar_event';

export interface PendingActionPayload {
  id: string;
  type: PendingActionType;
  provider: 'gmail' | 'outlook' | 'google_calendar' | 'outlook_calendar';
  summary: string;
  details: Record<string, unknown>;
  createdAt: string;
  status: 'pending' | 'approved' | 'rejected' | 'executed' | 'failed';
  executionResult?: string;
}

export interface ActivityLogEntry {
  id: string;
  timestamp: string;
  category: 'ai_provider' | 'oauth' | 'email' | 'calendar' | 'security' | 'assistant';
  action: string;
  target: string;
  status: 'success' | 'blocked' | 'error' | 'pending';
  detail: string;
  provider?: string;
  errorType?: string;
  retryAttempt?: number;
  responseTimeMs?: number;
}

export interface AssistantChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  providerUsed?: string;
  modelUsed?: string;
  fallbackTriggered?: boolean;
  statusNotes?: string[];
  emails?: EmailMessageSummary[];
  events?: CalendarEventItem[];
  draftPreview?: {
    provider: 'gmail' | 'outlook';
    to: string[];
    subject: string;
    body: string;
    replyToMessageId?: string;
    savedDraftId?: string;
  };
  pendingActions?: PendingActionPayload[];
  toolTrace?: string[];
  uiActions?: UIControlAction[];
}

export interface BootstrapResponse {
  wizardCompleted: boolean;
  defaultProvider: AIProviderId;
  providers: AIProviderPublicState[];
  googleStatus: {
    connected: boolean;
    needsReconnect: boolean;
    email: string | null;
    displayName: string | null;
    scopes: string[];
    expiresAt: string | null;
    lastVerifiedAt: string | null;
    lastError: string | null;
  };
  microsoftConfigured: boolean;
  microsoftRedirectUris: {
    activeCallbackUrl: string;
  };
  microsoftStatus: {
    connected: boolean;
    needsReconnect: boolean;
    email: string | null;
    displayName: string | null;
    scopes: string[];
    expiresAt: string | null;
    lastRefreshedAt: string | null;
    lastError: string | null;
  };
  activityLog: ActivityLogEntry[];
}
