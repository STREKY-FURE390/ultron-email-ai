import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import type { BootstrapResponse } from '../shared/types';

const app = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
const auth = getAuth(app);

export const GOOGLE_GMAIL_BASE_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
];

export const GOOGLE_GMAIL_MODIFY_SCOPE = 'https://www.googleapis.com/auth/gmail.modify';
export const GOOGLE_CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.events';

let cachedAccessToken: string | null = null;
let cachedGrantedScopes: string[] = [];

export interface GoogleSessionSnapshot {
  connected: boolean;
  email: string | null;
  displayName: string | null;
  accessToken: string | null;
  grantedScopes: string[];
  needsReconnect: boolean;
  lastError: string | null;
}

export function getCachedGoogleToken(): string | null {
  return cachedAccessToken;
}

export function getCachedGoogleScopes(): string[] {
  return cachedGrantedScopes;
}

export function syncCachedGoogleScopes(scopes: string[]): void {
  if (scopes.length > 0) {
    cachedGrantedScopes = Array.from(new Set([...cachedGrantedScopes, ...scopes]));
  }
}

export function resolveEffectiveGoogleSession(
  clientSession: GoogleSessionSnapshot,
  backendStatus: BootstrapResponse['googleStatus'],
): GoogleSessionSnapshot {
  if (backendStatus.connected) {
    return {
      connected: true,
      email: backendStatus.email || clientSession.email,
      displayName: backendStatus.displayName || clientSession.displayName,
      accessToken: clientSession.accessToken,
      grantedScopes:
        backendStatus.scopes.length > 0 ? backendStatus.scopes : clientSession.grantedScopes,
      needsReconnect: false,
      lastError: null,
    };
  }

  if (backendStatus.needsReconnect) {
    return {
      connected: false,
      email: backendStatus.email || clientSession.email,
      displayName: backendStatus.displayName || clientSession.displayName,
      accessToken: null,
      grantedScopes: backendStatus.scopes,
      needsReconnect: true,
      lastError:
        backendStatus.lastError ||
        'Google OAuth access token expired. Click Reconnect to grant fresh access.',
    };
  }

  if (clientSession.connected && clientSession.accessToken) {
    return clientSession;
  }

  return {
    connected: false,
    email: clientSession.email,
    displayName: clientSession.displayName,
    accessToken: null,
    grantedScopes: [],
    needsReconnect: false,
    lastError: clientSession.lastError,
  };
}

export function initGoogleAuthListener(
  onUpdate: (snapshot: GoogleSessionSnapshot) => void,
): () => void {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user && cachedAccessToken) {
      onUpdate({
        connected: true,
        email: user.email,
        displayName: user.displayName,
        accessToken: cachedAccessToken,
        grantedScopes: cachedGrantedScopes,
        needsReconnect: false,
        lastError: null,
      });
      return;
    }

    if (user) {
      // Backend bootstrap.googleStatus is authoritative across page reloads
      onUpdate({
        connected: false,
        email: user.email,
        displayName: user.displayName,
        accessToken: null,
        grantedScopes: cachedGrantedScopes,
        needsReconnect: false,
        lastError: null,
      });
      return;
    }

    cachedAccessToken = null;
    cachedGrantedScopes = [];
    onUpdate({
      connected: false,
      email: null,
      displayName: null,
      accessToken: null,
      grantedScopes: [],
      needsReconnect: false,
      lastError: null,
    });
  });
}

export async function connectGoogleScopes(requestedScopes: string[]): Promise<GoogleSessionSnapshot> {
  const mergedScopes = Array.from(new Set([...cachedGrantedScopes, ...requestedScopes]));
  const provider = new GoogleAuthProvider();
  for (const scope of mergedScopes) {
    provider.addScope(scope);
  }
  provider.setCustomParameters({
    prompt: 'consent',
    include_granted_scopes: 'true',
  });

  const result = await signInWithPopup(auth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  if (!credential?.accessToken) {
    throw new Error('Google sign-in completed, but no OAuth access token was returned.');
  }

  cachedAccessToken = credential.accessToken;

  const verifyResp = await fetch('/api/google/verify', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cachedAccessToken}`,
    },
    body: JSON.stringify({
      logConnect: true,
      email: result.user.email,
      displayName: result.user.displayName,
    }),
  });
  const verifyData = (await verifyResp.json()) as {
    valid: boolean;
    email?: string | null;
    scopes?: string[];
    error?: string;
  };

  if (!verifyResp.ok || !verifyData.valid) {
    cachedAccessToken = null;
    cachedGrantedScopes = [];
    throw new Error(verifyData.error || 'Failed to verify Google OAuth token.');
  }

  cachedGrantedScopes = verifyData.scopes && verifyData.scopes.length > 0 ? verifyData.scopes : mergedScopes;

  return {
    connected: true,
    email: verifyData.email || result.user.email,
    displayName: result.user.displayName,
    accessToken: cachedAccessToken,
    grantedScopes: cachedGrantedScopes,
    needsReconnect: false,
    lastError: null,
  };
}

export async function disconnectGoogleWorkspace(email: string | null): Promise<void> {
  const tokenToRevoke = cachedAccessToken;
  cachedAccessToken = null;
  cachedGrantedScopes = [];
  await fetch('/api/google/disconnect', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(tokenToRevoke ? { Authorization: `Bearer ${tokenToRevoke}` } : {}),
    },
    body: JSON.stringify({ email }),
  }).catch(() => undefined);
  await auth.signOut().catch(() => undefined);
}
