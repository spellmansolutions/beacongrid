import { initializeApp, type FirebaseApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { getAuth, onAuthStateChanged, signInAnonymously, type User } from 'firebase/auth';
import { fetchAndActivate, getRemoteConfig, getValue, type RemoteConfig } from 'firebase/remote-config';

/**
 * Firebase wiring for Command web. Config comes from Vite env (see .env.example), never from
 * the repository. App Check is initialised before any other Firebase call so every AI Logic
 * request carries a token; on localhost a registered debug token stands in for reCAPTCHA.
 */

const env = import.meta.env;

export const firebaseConfigured = Boolean(env.VITE_FB_API_KEY && env.VITE_FB_APP_ID);

let app: FirebaseApp | null = null;
let remoteConfig: RemoteConfig | null = null;

/** Routing policy and kill switch. Defaults apply offline and before the first fetch. */
export const POLICY_DEFAULTS = {
  ai_enabled: true,
  route_capture_tags: 'PREFER_ON_DEVICE',
  route_hq_triage: 'PREFER_ON_DEVICE',
  cloud_model: 'gemini-3.5-flash-lite',
  correlation_model: 'gemini-3.5-flash-lite',
  prompt_version_correlation: 'correlation-1',
  ondevice_model_tier: 'gemini-nano',
  prompt_version_capture: 'capture-1',
  prompt_version_second_opinion: 'second-opinion-1',
  taxonomy_version: 1,
} as const;

export type Policy = {
  -readonly [K in keyof typeof POLICY_DEFAULTS]: (typeof POLICY_DEFAULTS)[K] extends boolean
    ? boolean
    : (typeof POLICY_DEFAULTS)[K] extends number
      ? number
      : string;
};

export function firebaseApp(): FirebaseApp {
  if (app) return app;
  if (!firebaseConfigured) throw new Error('Firebase is not configured: copy .env.example to .env.local');
  app = initializeApp({
    apiKey: env.VITE_FB_API_KEY,
    authDomain: env.VITE_FB_AUTH_DOMAIN,
    projectId: env.VITE_FB_PROJECT_ID,
    storageBucket: env.VITE_FB_STORAGE_BUCKET,
    messagingSenderId: env.VITE_FB_MESSAGING_SENDER_ID,
    appId: env.VITE_FB_APP_ID,
  });

  const debugToken = env.VITE_APPCHECK_DEBUG_TOKEN;
  const siteKey = env.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY;
  if (debugToken) {
    // Must be set before initializeAppCheck. The provider is then bypassed.
    (self as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN: string }).FIREBASE_APPCHECK_DEBUG_TOKEN = debugToken;
  }
  if (debugToken || siteKey) {
    initializeAppCheck(app, {
      provider: new ReCaptchaEnterpriseProvider(siteKey || 'debug-token-in-use'),
      isTokenAutoRefreshEnabled: true,
    });
  } else {
    console.warn('[BeaconGrid] App Check not initialised: AI Logic requests will be rejected.');
  }
  return app;
}

export function signIn(onUser: (u: User | null) => void): void {
  const auth = getAuth(firebaseApp());
  onAuthStateChanged(auth, onUser);
  if (!auth.currentUser) {
    signInAnonymously(auth).catch((err) => console.warn('[BeaconGrid] anonymous sign-in failed (offline?)', err));
  }
}

/** Loads the routing policy. Never throws and never blocks the app: offline, defaults apply. */
export async function loadPolicy(): Promise<Policy> {
  const policy: Policy = { ...POLICY_DEFAULTS };
  if (!firebaseConfigured) return policy;
  try {
    remoteConfig ??= getRemoteConfig(firebaseApp());
    remoteConfig.settings.minimumFetchIntervalMillis = 60_000;
    remoteConfig.defaultConfig = { ...POLICY_DEFAULTS };
    await Promise.race([fetchAndActivate(remoteConfig), new Promise((r) => setTimeout(r, 3000))]);
    for (const key of Object.keys(POLICY_DEFAULTS) as (keyof Policy)[]) {
      const v = getValue(remoteConfig, key);
      const d = POLICY_DEFAULTS[key];
      (policy as Record<string, unknown>)[key] =
        typeof d === 'boolean' ? v.asBoolean() : typeof d === 'number' ? v.asNumber() : v.asString();
    }
  } catch (err) {
    console.warn('[BeaconGrid] Remote Config unavailable, using defaults', err);
  }
  return policy;
}
