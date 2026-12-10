import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Copy,
  KeyRound,
  Loader2,
  Mail,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Unplug,
  X,
} from 'lucide-react';
import {
  GOOGLE_CALENDAR_SCOPE,
  GOOGLE_GMAIL_BASE_SCOPES,
  GOOGLE_GMAIL_MODIFY_SCOPE,
  type GoogleSessionSnapshot,
} from '../lib/googleAuth';
import { isTrustedOAuthOrigin } from '../lib/oauthOrigin';
import type { BootstrapResponse, MicrosoftServiceId } from '../shared/types';
import { GmailMark, GoogleCalendarMark, GoogleMark, MicrosoftMark } from './ProviderLogos';

interface ConnectedAccountsViewProps {
  bootstrap: BootstrapResponse;
  googleSession: GoogleSessionSnapshot;
  onConnectGoogle: (scopes: string[]) => Promise<void>;
  onDisconnectGoogle: () => Promise<void>;
  onRefreshBootstrap: () => Promise<void>;
}

interface ConsentRequest {
  provider: 'google' | 'microsoft';
  serviceId: string;
  title: string;
  description: string;
  baseScopes: string[];
  optionalScope?: { scope: string; label: string; rationale: string };
}

export function ConnectedAccountsView({
  bootstrap,
  googleSession,
  onConnectGoogle,
  onDisconnectGoogle,
  onRefreshBootstrap,
}: ConnectedAccountsViewProps) {
  const [consentModal, setConsentModal] = useState<ConsentRequest | null>(null);
  const [includeOptionalScope, setIncludeOptionalScope] = useState(false);
  const [busyService, setBusyService] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [statusSuccess, setStatusSuccess] = useState<string | null>(null);
  const [copiedUri, setCopiedUri] = useState(false);

  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const stopPolling = () => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!isTrustedOAuthOrigin(event.origin)) return;
      if (!popupRef.current || event.source !== popupRef.current) return;

      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopPolling();
        popupRef.current = null;
        setBusyService(null);
        setStatusError(null);
        setStatusSuccess('Microsoft OAuth authentication completed successfully.');
        void onRefreshBootstrap();
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopPolling();
        popupRef.current = null;
        setBusyService(null);
        setStatusError(event.data?.error || 'Microsoft OAuth failed.');
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopPolling();
    };
  }, [onRefreshBootstrap]);

  const launchMicrosoftPopup = async (
    service: MicrosoftServiceId,
    includeMailReadWrite: boolean,
  ) => {
    setStatusError(null);
    setStatusSuccess(null);
    setBusyService(service);
    try {
      const resp = await fetch(
        `/api/oauth/microsoft/url?service=${encodeURIComponent(service)}&includeMailReadWrite=${includeMailReadWrite}`,
        { credentials: 'include' },
      );
      const data = (await resp.json()) as { url?: string; error?: string };
      if (!resp.ok || !data.url) {
        throw new Error(data.error || 'Failed to construct Microsoft OAuth authorization URL.');
      }

      const popup = window.open(data.url, 'openultron_ms_oauth', 'width=620,height=720');
      if (!popup) {
        setBusyService(null);
        setStatusError('Popup blocked by browser. Allow popups for this site to connect Microsoft.');
        return;
      }

      popupRef.current = popup;
      stopPolling();
      pollTimerRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopPolling();
        popupRef.current = null;
        setBusyService(null);
        await onRefreshBootstrap();
      }, 500);
    } catch (err) {
      setBusyService(null);
      setStatusError(err instanceof Error ? err.message : 'Microsoft OAuth launch failed.');
    }
  };

  const handleConfirmConsent = async () => {
    if (!consentModal) return;
    const req = consentModal;
    const withOptional = includeOptionalScope && req.optionalScope ? req.optionalScope.scope : null;
    setConsentModal(null);

    if (req.provider === 'google') {
      const scopes = withOptional ? [...req.baseScopes, withOptional] : req.baseScopes;
      setBusyService(req.serviceId);
      setStatusError(null);
      setStatusSuccess(null);
      try {
        await onConnectGoogle(scopes);
        setStatusSuccess(`Connected ${req.title} with verified permissions.`);
      } catch (err) {
        setStatusError(err instanceof Error ? err.message : `Failed to connect ${req.title}`);
      } finally {
        setBusyService(null);
      }
    } else {
      await launchMicrosoftPopup(
        req.serviceId as MicrosoftServiceId,
        Boolean(withOptional),
      );
    }
  };

  const handleMicrosoftRefresh = async () => {
    setBusyService('ms_refresh');
    setStatusError(null);
    try {
      const resp = await fetch('/api/oauth/microsoft/refresh', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = (await resp.json()) as { error?: string };
      if (!resp.ok) throw new Error(data.error || 'Token refresh failed');
      setStatusSuccess('Microsoft OAuth token refreshed successfully.');
      await onRefreshBootstrap();
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Refresh failed');
      await onRefreshBootstrap();
    } finally {
      setBusyService(null);
    }
  };

  const handleMicrosoftDisconnect = async () => {
    setBusyService('ms_disconnect');
    setStatusError(null);
    try {
      const resp = await fetch('/api/oauth/microsoft/disconnect', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
      });
      if (!resp.ok) throw new Error('Failed to disconnect Microsoft account');
      setStatusSuccess('Microsoft account disconnected and tokens revoked.');
      await onRefreshBootstrap();
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Disconnect failed');
    } finally {
      setBusyService(null);
    }
  };

  const gmailHasRead = googleSession.grantedScopes.some(
    (s) => s.includes('gmail.readonly') || s.includes('gmail.modify') || s.includes('mail.google.com'),
  );
  const gmailHasSend = googleSession.grantedScopes.some(
    (s) => s.includes('gmail.send') || s.includes('gmail.modify') || s.includes('mail.google.com'),
  );
  const gmailHasModify = googleSession.grantedScopes.some(
    (s) => s.includes('gmail.modify') || s.includes('mail.google.com'),
  );
  const googleCalGranted = googleSession.grantedScopes.some(
    (s) => s.includes('calendar.events') || s.endsWith('/calendar'),
  );

  const gmailConnected = googleSession.connected && (gmailHasRead || gmailHasSend);
  const googleCalConnected = googleSession.connected && googleCalGranted;

  const ms = bootstrap.microsoftStatus;
  const msHasMail = ms.connected && ms.scopes.some((s) => s.toLowerCase().includes('mail.read'));
  const msHasMailWrite = ms.connected && ms.scopes.some((s) => s.toLowerCase().includes('mail.readwrite'));
  const msHasCal = ms.connected && ms.scopes.some((s) => s.toLowerCase().includes('calendars.readwrite'));
  const ms365Full = msHasMail && msHasCal;

  const callbackUrlDisplay =
    typeof window !== 'undefined'
      ? `${window.location.origin}/auth/microsoft/callback`
      : bootstrap.microsoftRedirectUris.activeCallbackUrl;

  const copyCallback = async () => {
    await navigator.clipboard.writeText(callbackUrlDisplay);
    setCopiedUri(true);
    setTimeout(() => setCopiedUri(false), 2000);
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-zinc-800 pb-5">
        <div>
          <p className="font-mono text-xs uppercase tracking-widest text-red-400">
            Settings / Connected Accounts
          </p>
          <h2 className="mt-1 text-2xl font-semibold tracking-tight text-zinc-50">
            Google Workspace & Microsoft 365 OAuth
          </h2>
          <p className="mt-1 text-sm text-zinc-400">
            Least-privilege OAuth 2.0 connections. Outbound emails and calendar mutations always wait for your explicit confirmation.
          </p>
        </div>
      </div>

      {statusError && (
        <div className="flex items-start gap-2.5 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
          <span>{statusError}</span>
        </div>
      )}

      {statusSuccess && (
        <div className="flex items-start gap-2.5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
          <span>{statusSuccess}</span>
        </div>
      )}

      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <GoogleMark className="h-5 w-5" />
            <h3 className="font-display text-sm font-semibold uppercase tracking-wider text-zinc-200">
              Google Integrations
            </h3>
          </div>
          {googleSession.email && (
            <span className="font-mono text-xs text-zinc-400">
              Account: {googleSession.email}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <article className="flex flex-col justify-between rounded-xl border border-zinc-800 bg-[#111115] p-5">
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-11 w-11 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900">
                    <GmailMark className="h-6 w-6" />
                  </div>
                  <div>
                    <h4 className="font-display text-base font-semibold text-zinc-100">Gmail</h4>
                    <p className="text-xs text-zinc-400">Read, search, draft replies & approval-gated send</p>
                  </div>
                </div>
                <span
                  className={`rounded-md border px-2.5 py-1 font-mono text-[11px] font-medium whitespace-nowrap ${
                    gmailConnected
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                      : googleSession.needsReconnect
                        ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                        : 'border-zinc-700 bg-zinc-800/70 text-zinc-400'
                  }`}
                >
                  {gmailConnected
                    ? 'Connected'
                    : googleSession.needsReconnect
                      ? 'Needs Reconnect'
                      : 'Not Connected'}
                </span>
              </div>

              <div className="rounded-lg border border-zinc-800/90 bg-zinc-950/70 p-3 text-xs space-y-1.5">
                <div className="flex justify-between gap-2">
                  <span className="text-zinc-400">Connected Email</span>
                  <span className="font-mono text-zinc-200">
                    {gmailConnected || googleSession.needsReconnect
                      ? googleSession.email || 'Verified Google User'
                      : 'None'}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-zinc-400">Permissions</span>
                  <span className="font-mono text-zinc-300 text-right">
                    {gmailConnected
                      ? [
                          gmailHasRead && 'gmail.readonly',
                          gmailHasSend && 'gmail.send',
                          gmailHasModify && 'gmail.modify',
                        ]
                          .filter(Boolean)
                          .join(' · ')
                      : 'gmail.readonly · gmail.send (minimal)'}
                  </span>
                </div>
                {googleSession.needsReconnect && googleSession.lastError && (
                  <p className="text-[11px] text-amber-300 pt-1">{googleSession.lastError}</p>
                )}
              </div>
            </div>

            <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/80 pt-4">
              {!gmailConnected ? (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={Boolean(busyService)}
                    onClick={() => {
                      setIncludeOptionalScope(false);
                      setConsentModal({
                        provider: 'google',
                        serviceId: 'gmail',
                        title: googleSession.needsReconnect ? 'Gmail Reconnect' : 'Gmail',
                        description:
                          'Allow OpenUltron to read, search, and prepare replies from your Gmail inbox, and send messages only after your explicit approval.',
                        baseScopes: GOOGLE_GMAIL_BASE_SCOPES,
                        optionalScope: {
                          scope: GOOGLE_GMAIL_MODIFY_SCOPE,
                          label: 'Include Gmail Modify (gmail.modify)',
                          rationale: 'Only needed if you want OpenUltron to save server-side Gmail Drafts or manage labels.',
                        },
                      });
                    }}
                    className="inline-flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-100 px-3.5 py-2 text-xs font-semibold text-zinc-900 hover:bg-white disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <GoogleMark className="h-4 w-4" />
                    {busyService === 'gmail'
                      ? 'Connecting...'
                      : googleSession.needsReconnect
                        ? 'Reconnect Gmail'
                        : 'Sign in with Google'}
                  </button>
                  {googleSession.needsReconnect && (
                    <button
                      type="button"
                      disabled={Boolean(busyService)}
                      onClick={onDisconnectGoogle}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs font-medium text-zinc-400 hover:border-red-500/40 hover:text-red-300 whitespace-nowrap shrink-0"
                    >
                      <Unplug className="h-3.5 w-3.5" />
                      Disconnect
                    </button>
                  )}
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={Boolean(busyService)}
                    onClick={() => {
                      setIncludeOptionalScope(!gmailHasModify);
                      setConsentModal({
                        provider: 'google',
                        serviceId: 'gmail',
                        title: 'Gmail Reconnect / Permissions',
                        description: 'Refresh your Google OAuth session or upgrade incremental Gmail permissions.',
                        baseScopes: GOOGLE_GMAIL_BASE_SCOPES,
                        optionalScope: {
                          scope: GOOGLE_GMAIL_MODIFY_SCOPE,
                          label: 'Enable Gmail Modify (gmail.modify)',
                          rationale: 'Grants draft creation & label modification when explicitly requested.',
                        },
                      });
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-700 whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Reconnect
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyService)}
                    onClick={onDisconnectGoogle}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-400 hover:border-red-500/40 hover:text-red-300 whitespace-nowrap shrink-0"
                  >
                    <Unplug className="h-3.5 w-3.5" />
                    Disconnect
                  </button>
                </div>
              )}
            </div>
          </article>

          <article className="flex flex-col justify-between rounded-xl border border-zinc-800 bg-[#111115] p-5">
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-11 w-11 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900">
                    <GoogleCalendarMark className="h-6 w-6" />
                  </div>
                  <div>
                    <h4 className="font-display text-base font-semibold text-zinc-100">
                      Google Calendar
                    </h4>
                    <p className="text-xs text-zinc-400">
                      Read agenda and schedule, update, or cancel events with approval
                    </p>
                  </div>
                </div>
                <span
                  className={`rounded-md border px-2.5 py-1 font-mono text-[11px] font-medium whitespace-nowrap ${
                    googleCalConnected
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                      : googleSession.needsReconnect
                        ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                        : 'border-zinc-700 bg-zinc-800/70 text-zinc-400'
                  }`}
                >
                  {googleCalConnected
                    ? 'Connected'
                    : googleSession.needsReconnect
                      ? 'Needs Reconnect'
                      : 'Not Connected'}
                </span>
              </div>

              <div className="rounded-lg border border-zinc-800/90 bg-zinc-950/70 p-3 text-xs space-y-1.5">
                <div className="flex justify-between gap-2">
                  <span className="text-zinc-400">Connected Email</span>
                  <span className="font-mono text-zinc-200">
                    {googleCalConnected || googleSession.needsReconnect
                      ? googleSession.email || 'Verified Google User'
                      : 'None'}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-zinc-400">Permissions</span>
                  <span className="font-mono text-zinc-300">
                    {googleCalConnected ? 'calendar.events (read/write)' : 'calendar.events'}
                  </span>
                </div>
                {googleSession.needsReconnect && googleSession.lastError && (
                  <p className="text-[11px] text-amber-300 pt-1">{googleSession.lastError}</p>
                )}
              </div>
            </div>

            <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/80 pt-4">
              {!googleCalConnected ? (
                <button
                  type="button"
                  disabled={Boolean(busyService)}
                  onClick={() => {
                    setIncludeOptionalScope(false);
                    setConsentModal({
                      provider: 'google',
                      serviceId: 'google_calendar',
                      title: googleSession.needsReconnect ? 'Google Calendar Reconnect' : 'Google Calendar',
                      description:
                        'Allow OpenUltron to read your schedule and propose event creation, updates, or cancellations pending your confirmation.',
                      baseScopes: [GOOGLE_CALENDAR_SCOPE],
                    });
                  }}
                  className="inline-flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-100 px-3.5 py-2 text-xs font-semibold text-zinc-900 hover:bg-white disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <GoogleMark className="h-4 w-4" />
                  {busyService === 'google_calendar'
                    ? 'Connecting...'
                    : googleSession.needsReconnect
                      ? 'Reconnect Calendar'
                      : 'Sign in with Google'}
                </button>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={Boolean(busyService)}
                    onClick={() => {
                      setIncludeOptionalScope(false);
                      setConsentModal({
                        provider: 'google',
                        serviceId: 'google_calendar',
                        title: 'Google Calendar Reconnect',
                        description: 'Refresh Google Calendar OAuth access.',
                        baseScopes: [GOOGLE_CALENDAR_SCOPE],
                      });
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-700 whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Reconnect
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyService)}
                    onClick={onDisconnectGoogle}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-400 hover:border-red-500/40 hover:text-red-300 whitespace-nowrap shrink-0"
                  >
                    <Unplug className="h-3.5 w-3.5" />
                    Disconnect
                  </button>
                </div>
              )}
            </div>
          </article>
        </div>
      </div>

      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <MicrosoftMark className="h-5 w-5" />
            <h3 className="font-display text-sm font-semibold uppercase tracking-wider text-zinc-200">
              Microsoft Identity & Graph Integrations
            </h3>
          </div>
          {ms.email && (
            <span className="font-mono text-xs text-zinc-400">Account: {ms.email}</span>
          )}
        </div>

        {!bootstrap.microsoftConfigured && (
          <div className="rounded-xl border border-amber-500/35 bg-amber-500/5 p-4 text-xs text-amber-100 space-y-2">
            <div className="flex items-center gap-2 font-semibold text-amber-300">
              <KeyRound className="h-4 w-4" />
              <span>Microsoft App Registration Required (MICROSOFT_CLIENT_ID not set)</span>
            </div>
            <p className="text-zinc-300">
              Register an app in Microsoft Entra ID (supporting Personal & Organizational accounts), add the redirect URI below as a Web/SPA platform, and configure <code className="font-mono text-amber-200">MICROSOFT_CLIENT_ID</code> and <code className="font-mono text-amber-200">MICROSOFT_CLIENT_SECRET</code> in Secrets.
            </p>
            <div className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2">
              <code className="font-mono text-[11px] text-zinc-200 truncate">
                {callbackUrlDisplay}
              </code>
              <button
                type="button"
                onClick={copyCallback}
                className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200 hover:bg-zinc-800 whitespace-nowrap shrink-0"
              >
                <Copy className="h-3 w-3" />
                {copiedUri ? 'Copied' : 'Copy URI'}
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {[
            {
              id: 'outlook_mail' as MicrosoftServiceId,
              title: 'Outlook Mail',
              desc: 'Read, search, draft & approval-gated send via Graph API',
              icon: <Mail className="h-5 w-5 text-sky-400" />,
              connected: msHasMail,
              scopesLabel: msHasMail
                ? ['Mail.Read', 'Mail.Send', msHasMailWrite ? 'Mail.ReadWrite' : null, 'offline_access']
                    .filter(Boolean)
                    .join(' · ')
                : 'Mail.Read · Mail.Send · offline_access',
              baseScopes: ['User.Read', 'offline_access', 'Mail.Read', 'Mail.Send'],
              optionalScope: {
                scope: 'Mail.ReadWrite',
                label: 'Include Mail.ReadWrite (Incremental)',
                rationale: 'Only needed to save drafts directly into your Outlook Drafts folder.',
              },
            },
            {
              id: 'outlook_calendar' as MicrosoftServiceId,
              title: 'Outlook Calendar',
              desc: 'Read schedule & manage events with explicit confirmation',
              icon: <Calendar className="h-5 w-5 text-sky-400" />,
              connected: msHasCal,
              scopesLabel: msHasCal ? 'Calendars.ReadWrite · offline_access' : 'Calendars.ReadWrite · offline_access',
              baseScopes: ['User.Read', 'offline_access', 'Calendars.ReadWrite'],
            },
            {
              id: 'microsoft_365' as MicrosoftServiceId,
              title: 'Microsoft 365',
              desc: 'Unified personal & organizational Mail + Calendar bundle',
              icon: <MicrosoftMark className="h-5 w-5" />,
              connected: ms365Full,
              scopesLabel: ms365Full
                ? ['Mail.Read', 'Mail.Send', 'Calendars.ReadWrite', msHasMailWrite ? 'Mail.ReadWrite' : null]
                    .filter(Boolean)
                    .join(' · ')
                : 'Mail.Read · Mail.Send · Calendars.ReadWrite',
              baseScopes: ['User.Read', 'offline_access', 'Mail.Read', 'Mail.Send', 'Calendars.ReadWrite'],
              optionalScope: {
                scope: 'Mail.ReadWrite',
                label: 'Include Mail.ReadWrite (Incremental)',
                rationale: 'Required only when writing server-side drafts or modifying message state.',
              },
            },
          ].map((card) => (
            <article
              key={card.id}
              className="flex flex-col justify-between rounded-xl border border-zinc-800 bg-[#111115] p-5"
            >
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900">
                      {card.icon}
                    </div>
                    <div>
                      <h4 className="font-display text-base font-semibold text-zinc-100">{card.title}</h4>
                      <p className="text-xs text-zinc-400">{card.desc}</p>
                    </div>
                  </div>
                  <span
                    className={`rounded-md border px-2 py-0.5 font-mono text-[11px] font-medium whitespace-nowrap ${
                      card.connected
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                        : ms.needsReconnect
                          ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                          : 'border-zinc-700 bg-zinc-800/70 text-zinc-400'
                    }`}
                  >
                    {card.connected ? 'Connected' : ms.needsReconnect ? 'Needs Reconnect' : 'Not Connected'}
                  </span>
                </div>

                <div className="rounded-lg border border-zinc-800/90 bg-zinc-950/70 p-3 text-xs space-y-1.5">
                  <div className="flex justify-between gap-2">
                    <span className="text-zinc-400">Account</span>
                    <span className="font-mono text-zinc-200 truncate">
                      {card.connected || ms.needsReconnect ? ms.email || 'Connected' : 'None'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-zinc-400">Scopes</span>
                    <span className="font-mono text-zinc-300 text-right">{card.scopesLabel}</span>
                  </div>
                  {ms.lastError && ms.needsReconnect && (
                    <p className="text-[11px] text-red-300 pt-1">{ms.lastError}</p>
                  )}
                </div>
              </div>

              <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/80 pt-4">
                {!card.connected ? (
                  <button
                    type="button"
                    disabled={Boolean(busyService) || !bootstrap.microsoftConfigured}
                    onClick={() => {
                      setIncludeOptionalScope(false);
                      setConsentModal({
                        provider: 'microsoft',
                        serviceId: card.id,
                        title: card.title,
                        description:
                          'Connect your personal Microsoft or organizational Entra ID account using OAuth 2.0 Authorization Code + PKCE.',
                        baseScopes: card.baseScopes,
                        optionalScope: card.optionalScope,
                      });
                    }}
                    className="inline-flex items-center gap-2 rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-900 hover:bg-white disabled:opacity-45 whitespace-nowrap shrink-0"
                  >
                    {busyService === card.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <MicrosoftMark className="h-3.5 w-3.5" />
                    )}
                    Connect Account
                  </button>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={Boolean(busyService)}
                      onClick={() => {
                        setIncludeOptionalScope(false);
                        setConsentModal({
                          provider: 'microsoft',
                          serviceId: card.id,
                          title: `${card.title} Reconnect`,
                          description: 'Re-authenticate or grant incremental Microsoft Graph permissions.',
                          baseScopes: card.baseScopes,
                          optionalScope: card.optionalScope,
                        });
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-700 whitespace-nowrap shrink-0"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      Reconnect
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(busyService)}
                      onClick={handleMicrosoftRefresh}
                      className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 whitespace-nowrap shrink-0"
                    >
                      Refresh Token
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(busyService)}
                      onClick={handleMicrosoftDisconnect}
                      className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs font-medium text-zinc-400 hover:border-red-500/40 hover:text-red-300 whitespace-nowrap shrink-0"
                    >
                      <Unplug className="h-3.5 w-3.5" />
                      Disconnect
                    </button>
                  </div>
                )}
              </div>
            </article>
          ))}
        </div>
      </div>

      {consentModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="consent-modal-title"
        >
          <div className="w-full max-w-lg rounded-2xl border border-zinc-700 bg-[#111115] p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <ShieldCheck className="h-5 w-5 text-red-400" />
                <h3 id="consent-modal-title" className="font-display text-lg font-semibold text-zinc-50">
                  Permission Consent — {consentModal.title}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setConsentModal(null)}
                className="text-zinc-400 hover:text-zinc-100"
                aria-label="Close permission dialog"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <p className="mt-3 text-sm text-zinc-300">{consentModal.description}</p>

            <div className="mt-4 rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-2.5">
              <p className="font-mono text-[11px] uppercase tracking-wider text-zinc-400">
                Minimum Scopes Requested
              </p>
              <ul className="space-y-1.5">
                {consentModal.baseScopes.map((scope) => (
                  <li key={scope} className="flex items-center gap-2 font-mono text-xs text-zinc-200">
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                    <span className="truncate">{scope}</span>
                  </li>
                ))}
              </ul>
            </div>

            {consentModal.optionalScope && (
              <label className="mt-4 flex items-start gap-3 rounded-xl border border-zinc-800 bg-zinc-900/50 p-3.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeOptionalScope}
                  onChange={(e) => setIncludeOptionalScope(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-zinc-700 accent-red-600"
                />
                <div className="text-xs">
                  <span className="font-medium text-zinc-100 block">{consentModal.optionalScope.label}</span>
                  <span className="text-zinc-400">{consentModal.optionalScope.rationale}</span>
                </div>
              </label>
            )}

            <div className="mt-4 flex items-start gap-2 rounded-lg border border-zinc-800 bg-zinc-900/40 px-3 py-2 text-xs text-zinc-400">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <span>
                OpenUltron will never send emails or modify/cancel calendar events without your explicit per-action approval.
              </span>
            </div>

            <div className="mt-6 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setConsentModal(null)}
                className="rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmConsent}
                className="rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-500"
              >
                Continue to {consentModal.provider === 'google' ? 'Google' : 'Microsoft'} OAuth
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
