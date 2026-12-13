export interface GoogleUser {
  email: string | null;
  displayName: string | null;
}

export const SCOPES = ['https://www.googleapis.com/auth/drive.file'];

const DEFAULT_GOOGLE_CLIENT_ID =
  '259490906564-u7sbgs8mm8rbie5e4vjen1gtoo2dj0b0.apps.googleusercontent.com';

const GOOGLE_CLIENT_ID =
  (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined)?.trim() ||
  DEFAULT_GOOGLE_CLIENT_ID;

const GIS_SCRIPT_URL = 'https://accounts.google.com/gsi/client';
const USER_HINT_STORAGE_KEY = 'sketchfolio_user_hint';

interface TokenResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

interface GisError {
  type: string;
  message?: string;
}

interface TokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string; hint?: string }) => void;
}

interface GoogleAccountsOAuth2 {
  initTokenClient: (config: {
    client_id: string;
    scope: string;
    hint?: string;
    callback: (response: TokenResponse) => void;
    error_callback?: (error: GisError) => void;
  }) => TokenClient;
  revoke: (token: string, done?: () => void) => void;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: GoogleAccountsOAuth2;
      };
    };
  }
}

// Keep the access token strictly in memory (never localStorage or sessionStorage).
let cachedAccessToken: string | null = null;
let tokenExpiresAt = 0;
let gisLoadPromise: Promise<GoogleAccountsOAuth2> | null = null;
let silentRestoreInFlight: Promise<{ user: GoogleUser; accessToken: string } | null> | null = null;

export function getSavedUserHint(): GoogleUser | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(USER_HINT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GoogleUser>;
    if (typeof parsed !== 'object' || parsed === null) return null;
    const email = typeof parsed.email === 'string' && parsed.email ? parsed.email : null;
    const displayName =
      typeof parsed.displayName === 'string' && parsed.displayName ? parsed.displayName : null;
    if (!email && !displayName) {
      return { email: null, displayName: null };
    }
    return { email, displayName };
  } catch {
    return null;
  }
}

function saveUserHint(user: GoogleUser): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      USER_HINT_STORAGE_KEY,
      JSON.stringify({
        email: user.email,
        displayName: user.displayName,
      })
    );
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function clearUserHint(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(USER_HINT_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

function loadGoogleIdentityServices(): Promise<GoogleAccountsOAuth2> {
  const existing = window.google?.accounts?.oauth2;
  if (existing) {
    return Promise.resolve(existing);
  }
  if (gisLoadPromise) {
    return gisLoadPromise;
  }

  gisLoadPromise = new Promise<GoogleAccountsOAuth2>((resolve, reject) => {
    const finishIfReady = () => {
      const oauth2 = window.google?.accounts?.oauth2;
      if (oauth2) {
        resolve(oauth2);
        return true;
      }
      return false;
    };

    const existingScript = document.querySelector<HTMLScriptElement>(
      `script[src="${GIS_SCRIPT_URL}"]`
    );

    if (existingScript) {
      const started = Date.now();
      const poll = () => {
        if (finishIfReady()) return;
        if (Date.now() - started > 10000) {
          gisLoadPromise = null;
          reject(new Error('Google Sign-In failed to load. Check your connection and try again.'));
          return;
        }
        window.setTimeout(poll, 50);
      };
      poll();
      return;
    }

    const script = document.createElement('script');
    script.src = GIS_SCRIPT_URL;
    script.async = true;
    script.defer = true;
    script.onload = () => {
      if (!finishIfReady()) {
        gisLoadPromise = null;
        reject(new Error('Google Identity Services did not initialize properly.'));
      }
    };
    script.onerror = () => {
      gisLoadPromise = null;
      reject(new Error('Could not load Google Sign-In script.'));
    };
    document.head.appendChild(script);
  });

  return gisLoadPromise;
}

async function fetchDriveUserProfile(accessToken: string): Promise<GoogleUser> {
  try {
    const res = await fetch(
      'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName)',
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      }
    );
    if (!res.ok) {
      return { email: null, displayName: null };
    }
    const data = (await res.json()) as {
      user?: { emailAddress?: string; displayName?: string };
    };
    return {
      email: data.user?.emailAddress ?? null,
      displayName: data.user?.displayName ?? null,
    };
  } catch {
    return { email: null, displayName: null };
  }
}

export const googleSignIn = async (): Promise<{
  user: GoogleUser;
  accessToken: string;
}> => {
  const oauth2 = await loadGoogleIdentityServices();
  const savedHint = getSavedUserHint();

  const accessToken = await new Promise<string>((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: GOOGLE_CLIENT_ID,
      scope: SCOPES.join(' '),
      ...(savedHint?.email ? { hint: savedHint.email } : {}),
      callback: (response) => {
        if (response.error) {
          reject(
            new Error(
              response.error_description ||
                `Google Sign-In failed (${response.error}).`
            )
          );
          return;
        }
        if (!response.access_token) {
          reject(new Error('Could not obtain Google Drive access token.'));
          return;
        }
        const expiresInMs = Math.max(60, response.expires_in ?? 3600) * 1000;
        tokenExpiresAt = Date.now() + expiresInMs - 30_000;
        resolve(response.access_token);
      },
      error_callback: (err) => {
        if (err.type === 'popup_closed') {
          reject(new Error('Google sign-in popup was closed before completing.'));
          return;
        }
        if (err.type === 'popup_failed_to_open') {
          reject(
            new Error(
              'Sign-in popup was blocked by your browser. Please allow popups for this site.'
            )
          );
          return;
        }
        reject(new Error(err.message || 'Google Sign-In could not be started.'));
      },
    });

    client.requestAccessToken({
      prompt: '',
      ...(savedHint?.email ? { hint: savedHint.email } : {}),
    });
  });

  cachedAccessToken = accessToken;
  const profile = await fetchDriveUserProfile(accessToken);
  const user: GoogleUser = {
    email: profile.email ?? savedHint?.email ?? null,
    displayName: profile.displayName ?? savedHint?.displayName ?? null,
  };
  saveUserHint(user);
  return { user, accessToken };
};

export const restoreGoogleSessionSilent = async (): Promise<{
  user: GoogleUser;
  accessToken: string;
} | null> => {
  const savedHint = getSavedUserHint();
  if (!savedHint) return null;

  if (silentRestoreInFlight) {
    return silentRestoreInFlight;
  }

  silentRestoreInFlight = (async () => {
    try {
      const oauth2 = await loadGoogleIdentityServices();

      const accessToken = await new Promise<string | null>((resolve) => {
        let settled = false;
        const finish = (token: string | null) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timeoutId);
          resolve(token);
        };

        const timeoutId = window.setTimeout(() => finish(null), 6000);

        const client = oauth2.initTokenClient({
          client_id: GOOGLE_CLIENT_ID,
          scope: SCOPES.join(' '),
          ...(savedHint.email ? { hint: savedHint.email } : {}),
          callback: (response) => {
            if (response.error || !response.access_token) {
              finish(null);
              return;
            }
            const expiresInMs = Math.max(60, response.expires_in ?? 3600) * 1000;
            tokenExpiresAt = Date.now() + expiresInMs - 30_000;
            finish(response.access_token);
          },
          error_callback: () => {
            finish(null);
          },
        });

        client.requestAccessToken({
          prompt: 'none',
          ...(savedHint.email ? { hint: savedHint.email } : {}),
        });
      });

      if (!accessToken) {
        return null;
      }

      cachedAccessToken = accessToken;
      const profile = await fetchDriveUserProfile(accessToken);
      const user: GoogleUser = {
        email: profile.email ?? savedHint.email ?? null,
        displayName: profile.displayName ?? savedHint.displayName ?? null,
      };
      saveUserHint(user);
      return { user, accessToken };
    } catch {
      return null;
    } finally {
      silentRestoreInFlight = null;
    }
  })();

  return silentRestoreInFlight;
};

export const getAccessToken = (): string | null => {
  if (!cachedAccessToken) return null;
  if (tokenExpiresAt > 0 && Date.now() > tokenExpiresAt) {
    cachedAccessToken = null;
    tokenExpiresAt = 0;
    return null;
  }
  return cachedAccessToken;
};

export const ensureFreshAccessToken = async (): Promise<string | null> => {
  const active = getAccessToken();
  if (active) return active;
  const restored = await restoreGoogleSessionSilent();
  return restored?.accessToken ?? null;
};

export const invalidateAccessToken = (): void => {
  cachedAccessToken = null;
  tokenExpiresAt = 0;
};

export const logout = async (): Promise<void> => {
  const tokenToRevoke = cachedAccessToken;
  cachedAccessToken = null;
  tokenExpiresAt = 0;
  clearUserHint();

  if (!tokenToRevoke) return;
  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2) return;

  await new Promise<void>((resolve) => {
    const timer = window.setTimeout(resolve, 1500);
    oauth2.revoke(tokenToRevoke, () => {
      window.clearTimeout(timer);
      resolve();
    });
  });
};
