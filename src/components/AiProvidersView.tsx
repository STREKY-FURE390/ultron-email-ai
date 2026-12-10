import { useState } from 'react';
import {
  Check,
  Eye,
  EyeOff,
  Info,
  Loader2,
  PlugZap,
  Save,
  ShieldCheck,
  Star,
  Trash2,
} from 'lucide-react';
import type { AIProviderId, AIProviderPublicState } from '../shared/types';
import { ProviderLogo } from './ProviderLogos';

interface AiProvidersViewProps {
  providers: AIProviderPublicState[];
  onRefreshBootstrap: () => Promise<void>;
}

interface ProviderDraftInput {
  apiKey: string;
  baseUrl: string;
  selectedModel: string;
  showKey: boolean;
}

export function AiProvidersView({ providers, onRefreshBootstrap }: AiProvidersViewProps) {
  const [drafts, setDrafts] = useState<Record<string, ProviderDraftInput>>({});
  const [busyMap, setBusyMap] = useState<Record<string, string | null>>({});
  const [feedbackMap, setFeedbackMap] = useState<
    Record<string, { ok: boolean; message: string } | null>
  >({});

  const getDraft = (provider: AIProviderPublicState): ProviderDraftInput => {
    return (
      drafts[provider.id] ?? {
        apiKey: '',
        baseUrl: provider.baseUrl,
        selectedModel: provider.selectedModel,
        showKey: false,
      }
    );
  };

  const updateDraft = (provider: AIProviderPublicState, patch: Partial<ProviderDraftInput>) => {
    const current = getDraft(provider);
    setDrafts((prev) => ({
      ...prev,
      [provider.id]: { ...current, ...patch },
    }));
  };

  const setBusy = (id: AIProviderId, action: string | null) => {
    setBusyMap((prev) => ({ ...prev, [id]: action }));
  };

  const handleSave = async (provider: AIProviderPublicState) => {
    const draft = getDraft(provider);
    setBusy(provider.id, 'save');
    setFeedbackMap((prev) => ({ ...prev, [provider.id]: null }));
    try {
      const resp = await fetch(`/api/providers/${provider.id}/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apiKey: draft.apiKey.trim() || undefined,
          baseUrl: !provider.requiresApiKey ? draft.baseUrl.trim() : undefined,
          selectedModel: draft.selectedModel,
        }),
      });
      const data = (await resp.json()) as { ok?: boolean; error?: string };
      if (!resp.ok) throw new Error(data.error || 'Failed to save credentials');
      updateDraft(provider, { apiKey: '' });
      setFeedbackMap((prev) => ({
        ...prev,
        [provider.id]: {
          ok: true,
          message: 'Credentials encrypted with AES-256-GCM and saved on server.',
        },
      }));
      await onRefreshBootstrap();
    } catch (err) {
      setFeedbackMap((prev) => ({
        ...prev,
        [provider.id]: {
          ok: false,
          message: err instanceof Error ? err.message : 'Save failed',
        },
      }));
    } finally {
      setBusy(provider.id, null);
    }
  };

  const handleTest = async (provider: AIProviderPublicState) => {
    const draft = getDraft(provider);
    setBusy(provider.id, 'test');
    setFeedbackMap((prev) => ({ ...prev, [provider.id]: null }));
    try {
      if (draft.apiKey.trim() || draft.selectedModel !== provider.selectedModel || (!provider.requiresApiKey && draft.baseUrl !== provider.baseUrl)) {
        await fetch(`/api/providers/${provider.id}/save`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            apiKey: draft.apiKey.trim() || undefined,
            baseUrl: !provider.requiresApiKey ? draft.baseUrl.trim() : undefined,
            selectedModel: draft.selectedModel,
          }),
        });
      }

      const resp = await fetch(`/api/providers/${provider.id}/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apiKey: draft.apiKey.trim() || undefined,
          baseUrl: !provider.requiresApiKey ? draft.baseUrl.trim() : undefined,
          model: draft.selectedModel,
        }),
      });
      const data = (await resp.json()) as {
        ok: boolean;
        message: string;
        latencyMs?: number;
      };
      if (draft.apiKey.trim() && data.ok) {
        updateDraft(provider, { apiKey: '' });
      }
      setFeedbackMap((prev) => ({
        ...prev,
        [provider.id]: {
          ok: Boolean(data.ok),
          message: data.latencyMs ? `${data.message} (${data.latencyMs}ms)` : data.message,
        },
      }));
      await onRefreshBootstrap();
    } catch (err) {
      setFeedbackMap((prev) => ({
        ...prev,
        [provider.id]: {
          ok: false,
          message: err instanceof Error ? err.message : 'Connection test failed',
        },
      }));
    } finally {
      setBusy(provider.id, null);
    }
  };

  const handleSetDefault = async (provider: AIProviderPublicState) => {
    setBusy(provider.id, 'default');
    try {
      const resp = await fetch(`/api/providers/${provider.id}/default`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      if (!resp.ok) throw new Error('Failed to set default provider');
      setFeedbackMap((prev) => ({
        ...prev,
        [provider.id]: { ok: true, message: `${provider.name} is now your default assistant brain.` },
      }));
      await onRefreshBootstrap();
    } catch (err) {
      setFeedbackMap((prev) => ({
        ...prev,
        [provider.id]: { ok: false, message: err instanceof Error ? err.message : 'Update failed' },
      }));
    } finally {
      setBusy(provider.id, null);
    }
  };

  const handleDisconnect = async (provider: AIProviderPublicState) => {
    setBusy(provider.id, 'delete');
    setFeedbackMap((prev) => ({ ...prev, [provider.id]: null }));
    try {
      const resp = await fetch(`/api/providers/${provider.id}`, {
        method: 'DELETE',
      });
      if (!resp.ok) throw new Error('Failed to delete credentials');
      updateDraft(provider, { apiKey: '' });
      setFeedbackMap((prev) => ({
        ...prev,
        [provider.id]: { ok: true, message: 'Stored credentials purged from encrypted vault.' },
      }));
      await onRefreshBootstrap();
    } catch (err) {
      setFeedbackMap((prev) => ({
        ...prev,
        [provider.id]: { ok: false, message: err instanceof Error ? err.message : 'Delete failed' },
      }));
    } finally {
      setBusy(provider.id, null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-zinc-800 pb-5">
        <div>
          <p className="font-mono text-xs uppercase tracking-widest text-red-400">
            Settings / AI Providers
          </p>
          <h2 className="mt-1 text-2xl font-semibold tracking-tight text-zinc-50">
            AI Model Engines & Encrypted Credentials
          </h2>
          <p className="mt-1 text-sm text-zinc-400">
            Configure your own API keys or local Ollama endpoint. Keys are encrypted at rest on the backend and never exposed to browser storage.
          </p>
        </div>
        <div className="flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-2 text-xs text-zinc-300">
          <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0" />
          <span>AES-256-GCM Server Vault Active</span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        {providers.map((provider) => {
          const draft = getDraft(provider);
          const busy = busyMap[provider.id];
          const feedback = feedbackMap[provider.id];
          const allModels = Array.from(
            new Set([
              draft.selectedModel,
              ...provider.discoveredModels,
              ...provider.presetModels,
            ].filter(Boolean)),
          );

          const statusBadge =
            provider.status === 'connected'
              ? { label: 'Connected', cls: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300' }
              : provider.status === 'error'
                ? { label: 'Connection Error', cls: 'border-red-500/40 bg-red-500/10 text-red-300' }
                : provider.usesEnvFallback
                  ? { label: 'Env Secret Active', cls: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300' }
                  : provider.hasKey
                    ? { label: 'Saved (Untested)', cls: 'border-amber-500/30 bg-amber-500/10 text-amber-300' }
                    : { label: 'Not Configured', cls: 'border-zinc-700 bg-zinc-800/70 text-zinc-400' };

          return (
            <section
              key={provider.id}
              className={`flex flex-col justify-between rounded-xl border bg-[#111115] p-5 transition-colors ${
                provider.isDefault ? 'border-red-500/50' : 'border-zinc-800'
              }`}
            >
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-100">
                      <ProviderLogo id={provider.id} className="h-6 w-6" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h3 className="font-display text-base font-semibold text-zinc-100 truncate">
                          {provider.name}
                        </h3>
                        {provider.isDefault && (
                          <span className="inline-flex items-center gap-1 rounded border border-red-500/40 bg-red-500/15 px-2 py-0.5 font-mono text-[11px] font-medium text-red-300 whitespace-nowrap">
                            <Star className="h-3 w-3 fill-current" /> Default AI
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-zinc-400 truncate">{provider.subtitle}</p>
                    </div>
                  </div>
                  <span
                    className={`shrink-0 rounded-md border px-2.5 py-1 font-mono text-[11px] font-medium whitespace-nowrap ${statusBadge.cls}`}
                  >
                    {statusBadge.label}
                  </span>
                </div>

                {provider.billingNote && (
                  <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/25 bg-amber-500/5 p-3 text-xs text-amber-200/90">
                    <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                    <p>{provider.billingNote}</p>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {provider.requiresApiKey ? (
                    <div className="sm:col-span-2">
                      <div className="flex items-center justify-between mb-1.5">
                        <label
                          htmlFor={`key-${provider.id}`}
                          className="text-xs font-medium text-zinc-300"
                        >
                          API Key
                        </label>
                        {provider.keyHint && (
                          <span className="font-mono text-[11px] text-zinc-400">
                            Stored: {provider.keyHint}
                          </span>
                        )}
                      </div>
                      <div className="relative flex items-center">
                        <input
                          id={`key-${provider.id}`}
                          type={draft.showKey ? 'text' : 'password'}
                          value={draft.apiKey}
                          onChange={(e) => updateDraft(provider, { apiKey: e.target.value })}
                          placeholder={
                            provider.hasKey
                              ? 'Enter new key to replace stored encrypted key'
                              : `Paste ${provider.name} API key`
                          }
                          autoComplete="off"
                          spellCheck={false}
                          className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 pr-10 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-red-500/60 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => updateDraft(provider, { showKey: !draft.showKey })}
                          aria-label={draft.showKey ? 'Hide API key' : 'Show API key'}
                          className="absolute right-2.5 text-zinc-400 hover:text-zinc-200"
                        >
                          {draft.showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="sm:col-span-2">
                      <label
                        htmlFor={`url-${provider.id}`}
                        className="mb-1.5 block text-xs font-medium text-zinc-300"
                      >
                        Local Ollama Base URL
                      </label>
                      <input
                        id={`url-${provider.id}`}
                        type="url"
                        value={draft.baseUrl}
                        onChange={(e) => updateDraft(provider, { baseUrl: e.target.value })}
                        placeholder="http://127.0.0.1:11434"
                        className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-red-500/60 focus:outline-none"
                      />
                    </div>
                  )}

                  <div className="sm:col-span-2">
                    <label
                      htmlFor={`model-${provider.id}`}
                      className="mb-1.5 block text-xs font-medium text-zinc-300"
                    >
                      Model Selection
                    </label>
                    <select
                      id={`model-${provider.id}`}
                      value={draft.selectedModel}
                      onChange={(e) => updateDraft(provider, { selectedModel: e.target.value })}
                      className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 focus:border-red-500/60 focus:outline-none"
                    >
                      {allModels.map((modelName) => (
                        <option key={modelName} value={modelName}>
                          {modelName}
                          {provider.discoveredModels.includes(modelName) ? ' (verified)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {(feedback || provider.lastError) && (
                  <div
                    className={`rounded-lg border px-3 py-2 text-xs ${
                      feedback
                        ? feedback.ok
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                          : 'border-red-500/30 bg-red-500/10 text-red-200'
                        : 'border-red-500/30 bg-red-500/10 text-red-200'
                    }`}
                  >
                    {feedback ? feedback.message : provider.lastError}
                  </div>
                )}
              </div>

              <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/80 pt-4">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => handleSave(provider)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-700 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    {busy === 'save' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                    Save Credentials
                  </button>

                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => handleTest(provider)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    {busy === 'test' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <PlugZap className="h-3.5 w-3.5" />
                    )}
                    Test Connection
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  {!provider.isDefault && (
                    <button
                      type="button"
                      disabled={Boolean(busy)}
                      onClick={() => handleSetDefault(provider)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:border-red-500/50 hover:text-white disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      <Check className="h-3.5 w-3.5" />
                      Set Default
                    </button>
                  )}

                  {(provider.hasKey || provider.status !== 'not_configured') && (
                    <button
                      type="button"
                      disabled={Boolean(busy)}
                      onClick={() => handleDisconnect(provider)}
                      title="Delete encrypted credentials"
                      className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs font-medium text-zinc-400 hover:border-red-500/40 hover:text-red-300 disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Disconnect
                    </button>
                  )}
                </div>
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
