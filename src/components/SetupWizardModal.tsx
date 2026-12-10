import { useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  Info,
  Loader2,
  PlugZap,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  GOOGLE_CALENDAR_SCOPE,
  GOOGLE_GMAIL_BASE_SCOPES,
  type GoogleSessionSnapshot,
} from '../lib/googleAuth';
import type { AIProviderId, AIProviderPublicState, BootstrapResponse } from '../shared/types';
import { GoogleMark, MicrosoftMark, ProviderLogo } from './ProviderLogos';
import { UltronOrb } from './UltronOrb';

interface SetupWizardModalProps {
  bootstrap: BootstrapResponse;
  googleSession: GoogleSessionSnapshot;
  onConnectGoogle: (scopes: string[]) => Promise<void>;
  onRefreshBootstrap: () => Promise<void>;
  onFinish: () => Promise<void>;
}

export function SetupWizardModal({
  bootstrap,
  googleSession,
  onConnectGoogle,
  onRefreshBootstrap,
  onFinish,
}: SetupWizardModalProps) {
  const [step, setStep] = useState<number>(1);
  const [selectedProviderId, setSelectedProviderId] = useState<AIProviderId>(
    bootstrap.defaultProvider || 'gemini',
  );
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [ollamaUrl, setOllamaUrl] = useState(
    bootstrap.providers.find((p) => p.id === 'ollama')?.baseUrl || 'http://127.0.0.1:11434',
  );
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [connectingOAuth, setConnectingOAuth] = useState<string | null>(null);
  const [oauthNotice, setOauthNotice] = useState<string | null>(null);

  const selectedProvider: AIProviderPublicState | undefined = bootstrap.providers.find(
    (p) => p.id === selectedProviderId,
  );

  const runConnectionTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      await fetch(`/api/providers/${selectedProviderId}/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apiKey: apiKeyInput.trim() || undefined,
          baseUrl: selectedProviderId === 'ollama' ? ollamaUrl.trim() : undefined,
        }),
      });
      await fetch(`/api/providers/${selectedProviderId}/default`, { method: 'POST' });

      const resp = await fetch(`/api/providers/${selectedProviderId}/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apiKey: apiKeyInput.trim() || undefined,
          baseUrl: selectedProviderId === 'ollama' ? ollamaUrl.trim() : undefined,
        }),
      });
      const data = (await resp.json()) as { ok: boolean; message: string; latencyMs?: number };
      setTestResult({
        ok: Boolean(data.ok),
        message: data.latencyMs ? `${data.message} (${data.latencyMs}ms)` : data.message,
      });
      await onRefreshBootstrap();
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : 'Test failed',
      });
    } finally {
      setTesting(false);
    }
  };

  const connectGoogleFromWizard = async (scopes: string[], label: string) => {
    setConnectingOAuth(label);
    setOauthNotice(null);
    try {
      await onConnectGoogle(scopes);
      setOauthNotice(`${label} connected.`);
    } catch (err) {
      setOauthNotice(err instanceof Error ? err.message : `Failed to connect ${label}`);
    } finally {
      setConnectingOAuth(null);
    }
  };

  const connectMicrosoftFromWizard = async (service: 'outlook_mail' | 'outlook_calendar') => {
    setConnectingOAuth(service);
    setOauthNotice(null);
    try {
      const resp = await fetch(`/api/oauth/microsoft/url?service=${service}`, {
        credentials: 'include',
      });
      const data = (await resp.json()) as { url?: string; error?: string };
      if (!resp.ok || !data.url) {
        throw new Error(data.error || 'Microsoft OAuth is not configured yet.');
      }
      const popup = window.open(data.url, 'openultron_wizard_ms', 'width=620,height=720');
      if (!popup) throw new Error('Allow popups to complete Microsoft sign-in.');
      const timer = window.setInterval(async () => {
        if (!popup.closed) return;
        window.clearInterval(timer);
        setConnectingOAuth(null);
        await onRefreshBootstrap();
      }, 500);
    } catch (err) {
      setConnectingOAuth(null);
      setOauthNotice(err instanceof Error ? err.message : 'Microsoft sign-in failed');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-labelledby="wizard-title"
    >
      <div className="w-full max-w-2xl rounded-2xl border border-zinc-700 bg-[#111115] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-zinc-800 bg-zinc-950/75 px-6 py-4">
          <div className="flex items-center gap-3">
            <UltronOrb mode="idle" size="sm" />
            <div>
              <p className="font-mono text-[11px] uppercase tracking-widest text-red-400">
                First-Time Setup · Step {step} of 6
              </p>
              <h2 id="wizard-title" className="font-display text-lg font-semibold text-zinc-50">
                Initialize OpenUltron Integrations
              </h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onFinish}
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-400 hover:text-zinc-100"
          >
            <X className="h-3.5 w-3.5" /> Skip Setup
          </button>
        </div>

        <div className="h-1 w-full bg-zinc-900">
          <div
            className="h-full bg-red-600 transition-all duration-300"
            style={{ width: `${(step / 6) * 100}%` }}
          />
        </div>

        <div className="p-6 space-y-5">
          {step === 1 && (
            <div className="space-y-4">
              <div>
                <h3 className="font-display text-base font-semibold text-zinc-100">
                  1. Select Preferred AI Provider
                </h3>
                <p className="text-xs text-zinc-400 mt-1">
                  Choose the primary model engine for OpenUltron. You can add backup engines or switch anytime.
                </p>
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {bootstrap.providers.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setSelectedProviderId(p.id)}
                    className={`flex items-center gap-3 rounded-xl border p-3.5 text-left transition-colors ${
                      selectedProviderId === p.id
                        ? 'border-red-500/60 bg-red-950/20'
                        : 'border-zinc-800 bg-zinc-950/70 hover:border-zinc-700'
                    }`}
                  >
                    <ProviderLogo id={p.id} className="h-6 w-6 shrink-0" />
                    <div className="min-w-0">
                      <p className="font-display text-sm font-semibold text-zinc-100">{p.name}</p>
                      <p className="text-[11px] text-zinc-400 truncate">{p.subtitle}</p>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {step === 2 && selectedProvider && (
            <div className="space-y-4">
              <div>
                <h3 className="font-display text-base font-semibold text-zinc-100">
                  2. Configure {selectedProvider.name}
                </h3>
                <p className="text-xs text-zinc-400 mt-1">
                  {selectedProvider.requiresApiKey
                    ? 'Paste your personal API key. It will be encrypted on the backend using AES-256-GCM.'
                    : 'Point OpenUltron to your local Ollama runtime.'}
                </p>
              </div>

              {selectedProvider.billingNote && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-xs text-amber-200">
                  <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                  <span>{selectedProvider.billingNote}</span>
                </div>
              )}

              {selectedProvider.requiresApiKey ? (
                <div className="space-y-2.5">
                  {selectedProvider.usesEnvFallback && (
                    <div className="flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-200">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                      <span>
                        Environment secret for {selectedProvider.name} is already configured and active — no need to paste it again.
                      </span>
                    </div>
                  )}
                  <label className="block text-xs font-medium text-zinc-300">API Key</label>
                  <div className="relative flex items-center">
                    <input
                      type={showKey ? 'text' : 'password'}
                      value={apiKeyInput}
                      onChange={(e) => setApiKeyInput(e.target.value)}
                      placeholder={
                        selectedProvider.hasKey
                          ? `Already configured (${selectedProvider.keyHint}) — leave blank to keep`
                          : `Paste ${selectedProvider.name} API key`
                      }
                      className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2.5 pr-10 font-mono text-xs text-zinc-100 focus:border-red-500/60 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowKey(!showKey)}
                      className="absolute right-3 text-zinc-400 hover:text-zinc-200"
                    >
                      {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  <label className="block text-xs font-medium text-zinc-300">Ollama Base URL</label>
                  <input
                    type="url"
                    value={ollamaUrl}
                    onChange={(e) => setOllamaUrl(e.target.value)}
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2.5 font-mono text-xs text-zinc-100 focus:border-red-500/60 focus:outline-none"
                  />
                </div>
              )}
            </div>
          )}

          {step === 3 && selectedProvider && (
            <div className="space-y-4">
              <div>
                <h3 className="font-display text-base font-semibold text-zinc-100">
                  3. Test {selectedProvider.name} Connection
                </h3>
                <p className="text-xs text-zinc-400 mt-1">
                  Run a real verification check against {selectedProvider.name} and set it as your default AI engine.
                </p>
              </div>

              <button
                type="button"
                disabled={testing}
                onClick={runConnectionTest}
                className="inline-flex items-center gap-2 rounded-lg bg-red-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
              >
                {testing ? <Loader2 className="h-4 w-4 animate-spin" /> : <PlugZap className="h-4 w-4" />}
                {testing ? 'Testing Connection...' : `Test ${selectedProvider.name} & Set Default`}
              </button>

              {testResult && (
                <div
                  className={`rounded-xl border p-3.5 text-xs ${
                    testResult.ok
                      ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                      : 'border-red-500/35 bg-red-500/10 text-red-200'
                  }`}
                >
                  {testResult.message}
                </div>
              )}
            </div>
          )}

          {step === 4 && (
            <div className="space-y-4">
              <div>
                <h3 className="font-display text-base font-semibold text-zinc-100">
                  4. Connect Email (Optional)
                </h3>
                <p className="text-xs text-zinc-400 mt-1">
                  Connect Gmail or Outlook Mail so Ultron can read, summarize, and draft email replies. You can skip this step and connect later.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  disabled={Boolean(connectingOAuth)}
                  onClick={() => connectGoogleFromWizard(GOOGLE_GMAIL_BASE_SCOPES, 'Gmail')}
                  className="flex items-center justify-between rounded-xl border border-zinc-800 bg-zinc-950 p-4 hover:border-zinc-700"
                >
                  <div className="flex items-center gap-3">
                    <GoogleMark className="h-5 w-5" />
                    <div className="text-left">
                      <p className="text-sm font-semibold text-zinc-100">Connect Gmail</p>
                      <p className="text-[11px] text-zinc-400">
                        {googleSession.connected ? googleSession.email : 'gmail.readonly · gmail.send'}
                      </p>
                    </div>
                  </div>
                  {googleSession.connected && <CheckCircle2 className="h-4 w-4 text-emerald-400" />}
                </button>

                <button
                  type="button"
                  disabled={Boolean(connectingOAuth) || !bootstrap.microsoftConfigured}
                  onClick={() => connectMicrosoftFromWizard('outlook_mail')}
                  className="flex items-center justify-between rounded-xl border border-zinc-800 bg-zinc-950 p-4 hover:border-zinc-700 disabled:opacity-50"
                >
                  <div className="flex items-center gap-3">
                    <MicrosoftMark className="h-5 w-5" />
                    <div className="text-left">
                      <p className="text-sm font-semibold text-zinc-100">Connect Outlook Mail</p>
                      <p className="text-[11px] text-zinc-400">
                        {bootstrap.microsoftStatus.connected
                          ? bootstrap.microsoftStatus.email
                          : bootstrap.microsoftConfigured
                            ? 'Mail.Read · Mail.Send'
                            : 'Needs MICROSOFT_CLIENT_ID'}
                      </p>
                    </div>
                  </div>
                  {bootstrap.microsoftStatus.connected && (
                    <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                  )}
                </button>
              </div>

              {oauthNotice && <p className="text-xs text-zinc-300">{oauthNotice}</p>}
            </div>
          )}

          {step === 5 && (
            <div className="space-y-4">
              <div>
                <h3 className="font-display text-base font-semibold text-zinc-100">
                  5. Connect Calendar (Optional)
                </h3>
                <p className="text-xs text-zinc-400 mt-1">
                  Connect Google Calendar or Outlook Calendar to read upcoming meetings and stage new events with confirmation.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  disabled={Boolean(connectingOAuth)}
                  onClick={() => connectGoogleFromWizard([GOOGLE_CALENDAR_SCOPE], 'Google Calendar')}
                  className="flex items-center justify-between rounded-xl border border-zinc-800 bg-zinc-950 p-4 hover:border-zinc-700"
                >
                  <div className="flex items-center gap-3">
                    <GoogleMark className="h-5 w-5" />
                    <div className="text-left">
                      <p className="text-sm font-semibold text-zinc-100">Google Calendar</p>
                      <p className="text-[11px] text-zinc-400">calendar.events</p>
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  disabled={Boolean(connectingOAuth) || !bootstrap.microsoftConfigured}
                  onClick={() => connectMicrosoftFromWizard('outlook_calendar')}
                  className="flex items-center justify-between rounded-xl border border-zinc-800 bg-zinc-950 p-4 hover:border-zinc-700 disabled:opacity-50"
                >
                  <div className="flex items-center gap-3">
                    <MicrosoftMark className="h-5 w-5" />
                    <div className="text-left">
                      <p className="text-sm font-semibold text-zinc-100">Outlook Calendar</p>
                      <p className="text-[11px] text-zinc-400">
                        {bootstrap.microsoftConfigured ? 'Calendars.ReadWrite' : 'Needs MICROSOFT_CLIENT_ID'}
                      </p>
                    </div>
                  </div>
                </button>
              </div>
              {oauthNotice && <p className="text-xs text-zinc-300">{oauthNotice}</p>}
            </div>
          )}

          {step === 6 && (
            <div className="space-y-4">
              <div className="flex items-center gap-3">
                <ShieldCheck className="h-6 w-6 text-emerald-400" />
                <div>
                  <h3 className="font-display text-base font-semibold text-zinc-100">
                    6. Ready to Launch OpenUltron HUD
                  </h3>
                  <p className="text-xs text-zinc-400">
                    All credentials are encrypted on the server and destructive actions remain approval-gated.
                  </p>
                </div>
              </div>

              <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 text-xs space-y-2">
                <div className="flex justify-between">
                  <span className="text-zinc-400">Default AI Provider</span>
                  <span className="font-mono text-zinc-100">
                    {bootstrap.providers.find((p) => p.id === bootstrap.defaultProvider)?.name}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-zinc-400">Google Workspace</span>
                  <span className="font-mono text-zinc-100">
                    {googleSession.connected ? googleSession.email : 'Skipped (configure anytime)'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-zinc-400">Microsoft 365</span>
                  <span className="font-mono text-zinc-100">
                    {bootstrap.microsoftStatus.connected
                      ? bootstrap.microsoftStatus.email
                      : 'Skipped (configure anytime)'}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-zinc-800 bg-zinc-950/60 px-6 py-4">
          <button
            type="button"
            disabled={step === 1}
            onClick={() => setStep((s) => Math.max(1, s - 1))}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back
          </button>

          <div className="flex items-center gap-2">
            {step < 6 ? (
              <button
                type="button"
                onClick={() => setStep((s) => Math.min(6, s + 1))}
                className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-500"
              >
                {step >= 4 ? 'Continue / Skip' : 'Next'} <ArrowRight className="h-3.5 w-3.5" />
              </button>
            ) : (
              <button
                type="button"
                onClick={onFinish}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
              >
                Open OpenUltron HUD <ArrowRight className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
