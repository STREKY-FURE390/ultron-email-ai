import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Bot,
  Cpu,
  Link2,
  Loader2,
  Wand2,
} from 'lucide-react';
import { ActivityLogView } from './components/ActivityLogView';
import { AiProvidersView } from './components/AiProvidersView';
import { CommandHud } from './components/CommandHud';
import { ConnectedAccountsView } from './components/ConnectedAccountsView';
import { SetupWizardModal } from './components/SetupWizardModal';
import {
  connectGoogleScopes,
  disconnectGoogleWorkspace,
  initGoogleAuthListener,
  resolveEffectiveGoogleSession,
  syncCachedGoogleScopes,
  type GoogleSessionSnapshot,
} from './lib/googleAuth';
import type { BootstrapResponse } from './shared/types';

type ActiveTab = 'hud' | 'providers' | 'accounts' | 'activity';

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('hud');
  const [bootstrap, setBootstrap] = useState<BootstrapResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [showWizard, setShowWizard] = useState(false);

  const [googleSession, setGoogleSession] = useState<GoogleSessionSnapshot>({
    connected: false,
    email: null,
    displayName: null,
    accessToken: null,
    grantedScopes: [],
    needsReconnect: false,
    lastError: null,
  });

  const refreshBootstrap = useCallback(async (): Promise<void> => {
    const resp = await fetch('/api/bootstrap', { credentials: 'include' });
    if (!resp.ok) throw new Error('Failed to load OpenUltron configuration');
    const data = (await resp.json()) as BootstrapResponse;
    if (data.googleStatus.scopes.length > 0) {
      syncCachedGoogleScopes(data.googleStatus.scopes);
    }
    setBootstrap(data);
  }, []);

  useEffect(() => {
    const unsubscribe = initGoogleAuthListener((snapshot) => {
      setGoogleSession(snapshot);
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    let mounted = true;
    fetch('/api/bootstrap', { credentials: 'include' })
      .then((resp) => {
        if (!resp.ok) throw new Error('Failed to load OpenUltron configuration');
        return resp.json() as Promise<BootstrapResponse>;
      })
      .then((data) => {
        if (!mounted) return;
        if (data.googleStatus.scopes.length > 0) {
          syncCachedGoogleScopes(data.googleStatus.scopes);
        }
        setBootstrap(data);
        if (!data.wizardCompleted) {
          setShowWizard(true);
        }
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  const handleConnectGoogle = async (scopes: string[]) => {
    const snapshot = await connectGoogleScopes(scopes);
    setGoogleSession(snapshot);
    await refreshBootstrap();
  };

  const handleDisconnectGoogle = async () => {
    await disconnectGoogleWorkspace(googleSession.email);
    setGoogleSession({
      connected: false,
      email: null,
      displayName: null,
      accessToken: null,
      grantedScopes: [],
      needsReconnect: false,
      lastError: null,
    });
    await refreshBootstrap();
  };

  const handleCompleteWizard = async () => {
    setShowWizard(false);
    await fetch('/api/wizard/complete', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ completed: true }),
    });
    await refreshBootstrap();
  };

  if (loading || !bootstrap) {
    return (
      <div className="min-h-screen bg-[#09090b] hud-grid flex items-center justify-center text-zinc-300">
        <div className="flex items-center gap-3 rounded-xl border border-zinc-800 bg-[#111115] px-5 py-3.5 text-sm">
          <Loader2 className="h-4 w-4 animate-spin text-red-500" />
          <span>Initializing OpenUltron Vault & HUD...</span>
        </div>
      </div>
    );
  }

  const effectiveGoogleSession = resolveEffectiveGoogleSession(googleSession, bootstrap.googleStatus);

  const navItems: Array<{ id: ActiveTab; label: string; icon: typeof Bot; badge?: string }> = [
    { id: 'hud', label: 'Command HUD', icon: Bot },
    {
      id: 'providers',
      label: 'AI Providers',
      icon: Cpu,
      badge: bootstrap.providers.find((p) => p.id === bootstrap.defaultProvider)?.name,
    },
    {
      id: 'accounts',
      label: 'Connected Accounts',
      icon: Link2,
      badge:
        (effectiveGoogleSession.connected ? 1 : 0) + (bootstrap.microsoftStatus.connected ? 1 : 0) > 0
          ? `${(effectiveGoogleSession.connected ? 1 : 0) + (bootstrap.microsoftStatus.connected ? 1 : 0)} Active`
          : undefined,
    },
    {
      id: 'activity',
      label: 'Activity Log',
      icon: Activity,
      badge: String(bootstrap.activityLog.length),
    },
  ];

  return (
    <div className="min-h-screen bg-[#09090b] hud-grid text-zinc-100 flex flex-col lg:flex-row">
      <aside className="w-full lg:w-64 border-b lg:border-b-0 lg:border-r border-zinc-800/90 bg-[#0c0c10] shrink-0 flex flex-col justify-between">
        <div className="p-5 space-y-6">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="h-8 w-8 rounded-lg border border-red-500/50 bg-red-600/20 flex items-center justify-center">
                <span className="h-3 w-3 rounded-full bg-red-500 shadow-[0_0_12px_rgba(239,68,68,0.8)]" />
              </div>
              <div>
                <h1 className="font-display text-base font-bold tracking-wide text-zinc-50">
                  OPENULTRON
                </h1>
                <p className="font-mono text-[10px] uppercase tracking-widest text-zinc-500">
                  Personal AI HUD
                </p>
              </div>
            </div>
          </div>

          <nav className="grid grid-cols-2 gap-1.5 lg:grid-cols-1" aria-label="Primary Navigation">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left text-xs font-medium transition-colors ${
                    active
                      ? 'border-red-500/45 bg-red-500/12 text-zinc-50'
                      : 'border-transparent bg-transparent text-zinc-400 hover:border-zinc-800 hover:bg-zinc-900/60 hover:text-zinc-100'
                  }`}
                >
                  <span className="flex items-center gap-2.5 truncate">
                    <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-red-400' : 'text-zinc-500'}`} />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.badge && (
                    <span className="hidden xl:inline-block rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400 truncate max-w-[92px]">
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="hidden lg:block border-t border-zinc-800/90 p-4 space-y-2">
          <button
            type="button"
            onClick={() => setShowWizard(true)}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/80 px-3 py-2 text-xs font-medium text-zinc-300 hover:border-red-500/40 hover:text-white whitespace-nowrap"
          >
            <Wand2 className="h-3.5 w-3.5 text-red-400" />
            Setup Wizard
          </button>
        </div>
      </aside>

      <div className="flex-1 flex flex-col min-w-0">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800/90 bg-[#0c0c10]/80 px-6 py-3.5 backdrop-blur">
          <div className="font-mono text-xs text-zinc-400">
            OpenUltron /{' '}
            <span className="text-zinc-100 capitalize">
              {activeTab === 'hud'
                ? 'Command HUD'
                : activeTab === 'providers'
                  ? 'AI Providers'
                  : activeTab === 'accounts'
                    ? 'Connected Accounts'
                    : 'Activity Log'}
            </span>
          </div>

          <div className="flex items-center gap-2.5">
            <span className="font-mono text-[11px] text-zinc-400">
              Google:{' '}
              {effectiveGoogleSession.connected
                ? effectiveGoogleSession.email
                : effectiveGoogleSession.needsReconnect
                  ? `${effectiveGoogleSession.email || 'Account'} (Needs Reconnect)`
                  : 'Disconnected'}{' '}
              · Microsoft:{' '}
              {bootstrap.microsoftStatus.connected
                ? bootstrap.microsoftStatus.email
                : bootstrap.microsoftStatus.needsReconnect
                  ? `${bootstrap.microsoftStatus.email || 'Account'} (Needs Reconnect)`
                  : 'Disconnected'}
            </span>
            <button
              type="button"
              onClick={() => setShowWizard(true)}
              className="lg:hidden inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-200"
            >
              <Wand2 className="h-3.5 w-3.5 text-red-400" /> Wizard
            </button>
          </div>
        </header>

        <main className="flex-1 p-6 max-w-7xl w-full mx-auto">
          {activeTab === 'hud' && (
            <CommandHud
              bootstrap={bootstrap}
              googleSession={effectiveGoogleSession}
              onNavigate={setActiveTab}
              onOpenWizard={() => setShowWizard(true)}
              onRefreshBootstrap={refreshBootstrap}
            />
          )}

          {activeTab === 'providers' && (
            <AiProvidersView providers={bootstrap.providers} onRefreshBootstrap={refreshBootstrap} />
          )}

          {activeTab === 'accounts' && (
            <ConnectedAccountsView
              bootstrap={bootstrap}
              googleSession={effectiveGoogleSession}
              onConnectGoogle={handleConnectGoogle}
              onDisconnectGoogle={handleDisconnectGoogle}
              onRefreshBootstrap={refreshBootstrap}
            />
          )}

          {activeTab === 'activity' && <ActivityLogView entries={bootstrap.activityLog} />}
        </main>
      </div>

      {showWizard && (
        <SetupWizardModal
          bootstrap={bootstrap}
          googleSession={effectiveGoogleSession}
          onConnectGoogle={handleConnectGoogle}
          onRefreshBootstrap={refreshBootstrap}
          onFinish={handleCompleteWizard}
        />
      )}
    </div>
  );
}
