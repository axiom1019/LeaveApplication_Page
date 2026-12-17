import type { ApiContract, ApiError, ApiName, ApiResult } from '@shared/api';

interface ScriptRun {
  withSuccessHandler(fn: (v: unknown) => void): ScriptRun;
  withFailureHandler(fn: (e: Error) => void): ScriptRun;
  [fn: string]: unknown;
}
declare global {
  interface Window {
    google?: { script: { run: ScriptRun } };
  }
}

export const isAppsScript = () => !!window.google?.script;

export class ApiCallError extends Error {
  readonly code: ApiError['code'];
  readonly details: unknown;
  constructor(error: ApiError) {
    super(error.message);
    this.code = error.code;
    this.details = error.details;
  }
  get fields(): Record<string, string> {
    return (this.details as { fields?: Record<string, string> } | undefined)?.fields ?? {};
  }
}

// ---- session token (code sign-in). Kept in localStorage when the browser allows it.
const TOKEN_KEY = 'leave.session';
let memToken: string | null = null;
export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? memToken;
  } catch {
    return memToken;
  }
}
export function setToken(t: string | null) {
  memToken = t;
  loaded.clear(); // another person's data must never show
  try {
    if (t) localStorage.setItem(TOKEN_KEY, t);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage blocked: the token lives in memory until the page closes */
  }
}

// ---- signed out: after Sign out, don't let the server sign the person in from their Google account.
const SIGNED_OUT_KEY = 'leave.signedOut';
let memSignedOut = false;
export function isSignedOut(): boolean {
  try {
    return localStorage.getItem(SIGNED_OUT_KEY) === '1' || memSignedOut;
  } catch {
    return memSignedOut;
  }
}
export function setSignedOut(on: boolean) {
  memSignedOut = on;
  try {
    if (on) localStorage.setItem(SIGNED_OUT_KEY, '1');
    else localStorage.removeItem(SIGNED_OUT_KEY);
  } catch {
    /* storage blocked: remembered until the page closes */
  }
}

type Transport = (name: ApiName, input: unknown) => Promise<ApiResult<unknown>>;

const appsScriptTransport: Transport = (name, input) =>
  new Promise((resolve, reject) => {
    const run = window.google!.script.run.withSuccessHandler((v) => resolve(v as ApiResult<unknown>)).withFailureHandler(reject);
    (run[name] as (i: unknown) => void)(input);
  });

let devTransport: Transport | null = null;
async function transport(): Promise<Transport> {
  if (isAppsScript()) return appsScriptTransport;
  if (import.meta.env.DEV) {
    devTransport ??= (await import('./devBridge')).devTransport;
    return devTransport;
  }
  throw new Error('Open this page from the Apps Script web app address.');
}

let onUnauthenticated: (() => void) | null = null;
export const setUnauthenticatedHandler = (fn: () => void) => {
  onUnauthenticated = fn;
};

/**
 * Calls still waiting for the server, by name and input. A second identical call (a double click,
 * or clicking again because the page is slow) gets the first call's answer instead of being sent
 * again, so nothing is saved twice.
 */
const inFlight = new Map<string, Promise<unknown>>();
const busyListeners = new Set<(n: number) => void>();
export const onBusyChange = (fn: (n: number) => void) => {
  busyListeners.add(fn);
  return () => void busyListeners.delete(fn);
};
/** Calls that change something; while one runs, the page shows "Saving…". */
const SAVES = /^api_(save|delete|add|remove|file|sign|record|withdraw|cancel|import|correct|send|upload(Signature|Attendance))/;
let lastSaving = 0;
const tell = () => {
  const n = [...inFlight.keys()].filter((k) => SAVES.test(k.slice(0, k.indexOf(':')))).length;
  // Only when the number of saves changes: pages start loading while they render, and telling the
  // app then would update it in the middle of a render.
  if (n === lastSaving) return;
  lastSaving = n;
  busyListeners.forEach((fn) => fn(n));
};

/*
 * What each page last loaded, kept in memory until the tab closes. A page opened again shows it at
 * once while the fresh copy loads (useLoad). Any save clears it, so a change is never hidden.
 */
const loaded = new Map<string, unknown>();
export const recallLoad = (key: string) => loaded.get(key);
export const rememberLoad = (key: string, value: unknown) => void loaded.set(key, value);
let capture: string[] | null = null;
/** Runs `run` and lists the API calls it starts straight away, as a key for what it loads. */
export function captureCalls<T>(run: () => T): { result: T; key: string } {
  const outer = capture;
  capture = [];
  try {
    const result = run();
    return { result, key: capture.join('|') };
  } finally {
    capture = outer;
  }
}

export function api<K extends ApiName>(name: K, input?: ApiContract[K][0]): Promise<ApiContract[K][1]> {
  const id = `${name}:${JSON.stringify(input ?? {})}`;
  capture?.push(id);
  const running = inFlight.get(id);
  if (running) return running as Promise<ApiContract[K][1]>;
  const p = send(name, input);
  const done = () => {
    inFlight.delete(id);
    if (SAVES.test(name)) loaded.clear();
    tell();
  };
  p.then(done, done);
  inFlight.set(id, p);
  tell();
  return p;
}

async function send<K extends ApiName>(name: K, input?: ApiContract[K][0]): Promise<ApiContract[K][1]> {
  const t = await transport();
  const token = getToken();
  let res: ApiResult<unknown>;
  try {
    res = await t(name, { ...(input ?? {}), ...(token ? { token } : {}), ...(isSignedOut() ? { signedOut: true } : {}) });
  } catch {
    // Apps Script could not be reached or timed out (no internet, Google busy): nothing was saved
    // unless the server finished before the reply was lost, so say what to check.
    throw new ApiCallError({ code: 'INTERNAL', message: 'Could not reach the server. Check your internet connection, then try again. If you were saving, check the list first so it is not saved twice.' });
  }
  if (!res.ok) {
    if (res.error.code === 'UNAUTHENTICATED' && name !== 'api_session') onUnauthenticated?.();
    throw new ApiCallError(res.error);
  }
  return res.data as ApiContract[K][1];
}

export const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');
export const fieldErrors = (e: unknown): Record<string, string> => (e instanceof ApiCallError ? e.fields : {});
export const newKey = () => crypto.randomUUID();
