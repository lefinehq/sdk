/**
 * `lefine/analytics`: the anonymous SDK analytics, built ONCE. No React, no Next, no DOM import; React, Next and React Native only
 * add a thin lifecycle hook on top (react/analytics.ts). Contract: lefine `docs/sdk-analytics.md`.
 *
 * What it sends: missing keys, load timing, fallbacks and content reads, batched, to `POST {cdn}/v1/sdk/events`. Never an
 * id of a device or a person, never an IP. `sb` is a random number 0 to 9999 made up per session. Client-reported, never proof.
 *
 * The no-loop rules (each has a test, analytics/__tests__/core.test.ts):
 *  1. Recording is a synchronous memory write that returns nothing. It never awaits, throws, fetches, calls a loader or sets state.
 *  2. A repeat of one event in a session is dropped: it only raises `count` while its first copy waits for a flush. Hard cap
 *     of 200 waiting events (the endpoint's batch limit) and of 2,000 distinct events per session; past it, new ones are dropped.
 *  3. At most one flush a minute, on a periodic tick that recording does not reset or shorten. (Page hide and app background
 *     may flush early, never twice within 5 s.)
 *  4. A failing endpoint backs off 60 s doubling to 1 h; a batch is dropped after 2 failures; nothing is retried in the same tick.
 *  5. 410 (or `analytics:false`, or `enabled:false` in the manifest) turns recording into a no-op for the session.
 *  6. Errors are swallowed here. They never go through the translator's `onError`, so analytics cannot re-enter a render.
 *
 * Not here on purpose: the strings and content loaders are never called from this file.
 */

import { clientInfoHeaders } from "../client-info.js";
import { sdkEnvironment, sdkRuntime } from "../manifest-request.js";
import { SDK_VERSION } from "../version.js";

export const DEFAULT_EVENTS_URL = "https://cdn.lefine.ai/v1/sdk/events";

/** The events endpoint of an edge: `{cdn}/v1/sdk/events`. Production only when no edge is given. */
export function eventsUrlOf(cdn: string | undefined): string {
  return cdn ? `${cdn.replace(/\/+$/, "")}/v1/sdk/events` : DEFAULT_EVENTS_URL;
}

/**
 * The config with its endpoint on the app's own edge: an app pointed at a local or staging edge (`cdn`) reports there, never to
 * production. An endpoint the app set itself wins.
 */
export function onEdge<T extends AnalyticsConfig>(config: T | false | undefined, cdn: string | undefined): T | false | undefined {
  if (!config || config.endpoint || !cdn) return config;
  return { ...config, endpoint: eventsUrlOf(cdn) };
}

/** The limits the events endpoint itself enforces (it refuses a larger batch). */
const MAX_EVENTS = 200;
const MAX_SEEN = 2_000;
const MAX_KEY = 128;
const OFFLINE_CAP = 50;
const FLUSH_EVERY_MS = 60_000;
const LIFECYCLE_FLOOR_MS = 5_000;
const BACKOFF_START_MS = 60_000;
const BACKOFF_MAX_MS = 3_600_000;
const MAX_FAILURES = 2;

const clock: () => number = typeof performance !== "undefined" && typeof performance.now === "function" ? () => performance.now() : Date.now;

export type CacheState = "hit" | "miss" | "stale";
export type LoadSource = "network" | "cache" | "bundle";

/** What the manifest may say (`analytics` field). Absent means all on. */
export interface AnalyticsPolicy {
  enabled?: boolean;
  missingKeys?: boolean;
  perf?: boolean;
  contentReads?: boolean;
}

/** Coarse and allow-listed on the server side too: OS family and major version, app version, device class, device language. */
export interface Platform {
  /** `ios/18`, `android/15`, `macos`, `web`. */
  os?: string;
  /** The app's own version. */
  appVersion?: string;
  /** `phone`, `tablet`, `desktop`, `tv`, `watch`, `car`, `other`. */
  device?: string;
  /** The device language, BCP 47. */
  locale?: string;
}

export interface AnalyticsConfig extends Platform {
  /** `ws_...`: the batch names its workspace. Without it nothing is recorded or sent (the platform fields on the manifest request still go). */
  workspaceId?: string;
  /** Per-event switches, all on by default. `false` for one stops that event type, nothing else. */
  missingKeys?: boolean;
  perf?: boolean;
  contentReads?: boolean;
  /** Another endpoint. Default `{cdn}/v1/sdk/events` of the app's edge, so https://cdn.lefine.ai/v1/sdk/events unless `cdn` is set. */
  endpoint?: string;
  /** Development (`NODE_ENV=development`) records nothing, so your own testing does not count as users. `true` records anyway. */
  sendInDevelopment?: boolean;
}

/** What `createAnalytics` takes on top of the config: seams for tests and for hosts with their own transport. */
export interface AnalyticsRuntime {
  fetch?: typeof fetch;
  /** Replaces the whole transport (tests). `final` is true for a page hide or app background. */
  send?: (url: string, body: string, final: boolean) => Promise<{ status: number; retryAfterMs?: number }>;
  now?: () => number;
  random?: () => number;
  /** Which SDK and where it runs; default from the globals. */
  sdk?: string;
  env?: string;
  /** Default 60 s. */
  flushEveryMs?: number;
}

type EventBody =
  | { event: "missing_key"; key: string; namespace?: string; locale: string; count: number }
  | { event: "load"; locale: string; ms: number; cache: CacheState; source: LoadSource; count: number }
  | { event: "fallback"; locale_from: string; locale_to: string; count: number }
  | { event: "content_read"; project: string; type: string; entry?: string; locale?: string; count: number };

interface Item {
  /** The Strings app this belongs to; absent for a content read (it names its project). */
  app?: string;
  body: EventBody;
  failures: number;
}

/** One workspace's recorders and queue: strings and content in one process share it, so one flush a minute covers both. */
export interface Analytics {
  readonly workspaceId: string | undefined;
  readonly platform: Platform;
  /** True once something turned it off for the session (410, `enabled:false`). */
  readonly stopped: boolean;
  /** Events waiting for the next flush. */
  readonly pending: number;
  forApp(app: string): AppRecorder;
  forProject(project: string): ProjectRecorder;
  /** Send what waits now, if the minute, the backoff and the network allow it. Never throws. `final`: page hide / background (beacon). */
  flush(options?: { final?: boolean }): Promise<void>;
  /** Stop for the session: drop what waits and ignore everything after. */
  stop(): void;
  /** The workspace id, when the first setup could not give it (a manifest that names it). */
  learnWorkspace(id: unknown): void;
}

export interface AppRecorder {
  /** `key` is the app's key as written (`namespace` given, or the first dotted segment is the namespace). */
  missingKey(namespace: string | undefined, key: string, locale: string): void;
  load(locale: string, ms: number, cache: CacheState, source: LoadSource): void;
  fallback(from: string, to: string): void;
  /** The manifest's `analytics` field, as the loader read it. */
  policy(policy: unknown): void;
}

export interface ProjectRecorder {
  contentRead(type: string, entry: string | undefined, locale: string | undefined): void;
  policy(policy: unknown): void;
}

const WORKSPACE = /^ws_[a-z0-9][a-z0-9_-]{0,100}$/;
const LOCALE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/;
const NAMESPACE = /^[A-Za-z0-9_.-]{1,64}$/;
const MODEL = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const ENTRY = /^[a-z]+_[a-z0-9]{1,64}$/i;
// biome-ignore lint/suspicious/noControlCharactersInRegex: the point
const CONTROL = /[\u0000-\u001f\u007f]/;
/** A key that looks like a person's data (an email address, nine digits in a row) is an app that passed a value where a key belongs: never sent. The edge applies the same rule. */
// The same rule the events endpoint applies: no overlapping quantifiers around "@", and it only ever sees a string
// already capped by length (security review 2026-12-05), so a long value cannot make it backtrack.
export const LOOKS_PERSONAL = /[^\s@]+@[^\s@]+\.[^\s@]+|\d{9,}/;
/** Longest whole key (namespace + "." + key) the personal-data check reads; a longer one is dropped before the regex runs. */
const MAX_WHOLE_KEY = 256;

function isDevelopment(): boolean {
  try {
    return process.env.NODE_ENV === "development";
  } catch {
    return false; // no `process` and no bundler to replace it: a browser build, not development
  }
}

const asPolicy = (value: unknown): AnalyticsPolicy | null => {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  const on = (x: unknown) => x !== false;
  return { enabled: on(v.enabled), missingKeys: on(v.missingKeys), perf: on(v.perf), contentReads: on(v.contentReads) };
};

/** Normalise `(namespace?, key)`: the file format is `{ namespace: { key } }`, so a key with no namespace splits at its first dot. */
export function splitKey(namespace: string | undefined, key: string): { namespace?: string; key: string } {
  if (namespace) return { namespace, key };
  const dot = key.indexOf(".");
  return dot > 0 && dot < key.length - 1 ? { namespace: key.slice(0, dot), key: key.slice(dot + 1) } : { key };
}

export function createAnalytics(config: AnalyticsConfig, runtime: AnalyticsRuntime = {}): Analytics {
  const now = runtime.now ?? clock;
  const every = runtime.flushEveryMs ?? FLUSH_EVERY_MS;
  const url = config.endpoint ?? DEFAULT_EVENTS_URL;
  const types = { missingKeys: config.missingKeys !== false, perf: config.perf !== false, contentReads: config.contentReads !== false };
  const platform = detectPlatform(config);
  const development = config.sendInDevelopment !== true && isDevelopment();
  let workspace = config.workspaceId && WORKSPACE.test(config.workspaceId) ? config.workspaceId : undefined;
  let stopped = false;
  /** Per scope (app or project): what its manifest said. */
  const policies = new Map<string, AnalyticsPolicy>();
  /** Waiting events by dedupe key; a repeat raises `count`. */
  let queue = new Map<string, Item>();
  /** Every distinct event of the session (dedupe memory); a key sent once is not recorded again. */
  const seen = new Set<string>();
  let lastFlush = -Infinity;
  let blockedUntil = -Infinity;
  let backoff = BACKOFF_START_MS;
  let sending = false;
  let session: number | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;

  const allowed = (scope: string, type: keyof typeof types): boolean => {
    if (stopped || development || !workspace || !types[type]) return false;
    const p = policies.get(scope);
    return !p || (p.enabled !== false && p[type] !== false);
  };

  /** The one write path: sync, never throws, never calls anything but the clock-free map. */
  function record(scope: string, dedupe: string, app: string | undefined, body: EventBody): void {
    try {
      const id = `${scope}\u0000${dedupe}`;
      const waiting = queue.get(id);
      if (waiting) {
        waiting.body.count += 1;
        return;
      }
      if (seen.has(id) || seen.size >= MAX_SEEN || queue.size >= MAX_EVENTS) return;
      seen.add(id);
      queue.set(id, { app, body, failures: 0 });
      arm();
    } catch {
      // never reaches the app
    }
  }

  /** One periodic tick (not one per record): it flushes on its own schedule and stops itself when nothing waits. */
  function arm(): void {
    if (timer !== undefined || stopped) return;
    try {
      timer = setInterval(() => {
        void flush();
        if (queue.size === 0 && timer !== undefined) {
          clearInterval(timer);
          timer = undefined;
        }
      }, every);
      // A server process (or a test) must not stay alive for analytics.
      (timer as { unref?: () => void }).unref?.();
    } catch {
      // A host without timers (or one that forbids them at module scope): lifecycle flushes still work.
    }
  }

  function stop(): void {
    stopped = true;
    queue = new Map();
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
  }

  function offline(): boolean {
    try {
      return (globalThis as { navigator?: { onLine?: boolean } }).navigator?.onLine === false;
    } catch {
      return false;
    }
  }

  async function transport(body: string, final: boolean): Promise<{ status: number; retryAfterMs?: number }> {
    if (runtime.send) return runtime.send(url, body, final);
    const nav = (globalThis as { navigator?: { sendBeacon?: (url: string, data?: string) => boolean } }).navigator;
    if (final && typeof nav?.sendBeacon === "function") {
      // The page is going away: a beacon survives it. No answer can be read, so a queued beacon counts as sent.
      return { status: nav.sendBeacon(url, body) ? 202 : 0 };
    }
    const doFetch = runtime.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
    // text/plain keeps the request CORS-simple (no preflight); keepalive lets it finish after the page hides. No cookies.
    const res = await doFetch(url, {
      method: "POST",
      body,
      headers: { "Content-Type": "text/plain", ...clientInfoHeaders() },
      keepalive: true,
      credentials: "omit",
      cache: "no-store",
      signal: typeof AbortSignal !== "undefined" && "timeout" in AbortSignal ? AbortSignal.timeout(10_000) : undefined,
    });
    const retry = Number(res.headers.get("retry-after"));
    return { status: res.status, retryAfterMs: Number.isFinite(retry) && retry > 0 ? Math.min(retry, 3600) * 1000 : undefined };
  }

  /** Batches by app: one POST normally. Content reads ride with the first group. */
  function groups(items: Item[]): Array<{ app?: string; items: Item[] }> {
    const byApp = new Map<string, Item[]>();
    const loose: Item[] = [];
    for (const item of items) {
      if (item.app) (byApp.get(item.app) ?? byApp.set(item.app, []).get(item.app)!).push(item);
      else loose.push(item);
    }
    const out = [...byApp].map(([app, list]) => ({ app, items: list }));
    if (loose.length === 0) return out;
    if (out.length === 0) return [{ items: loose }];
    out[0]!.items.push(...loose);
    return out;
  }

  function fail(items: Item[]): void {
    blockedUntil = now() + backoff;
    backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
    for (const item of items) {
      item.failures += 1;
      // The third time is never: a batch is dropped after 2 failures. What was recorded meanwhile stays first.
      if (item.failures >= MAX_FAILURES) continue;
      const id = `${item.app ?? ""}\u0000retry\u0000${JSON.stringify(item.body)}`;
      if (queue.size < MAX_EVENTS) queue.set(id, item);
    }
    arm();
  }

  async function flush(options: { final?: boolean } = {}): Promise<void> {
    try {
      if (stopped || sending || !workspace || queue.size === 0) return;
      const t = now();
      if (t < blockedUntil) return;
      if (t - lastFlush < (options.final ? LIFECYCLE_FLOOR_MS : every)) return;
      if (offline()) {
        // Offline: keep only a small number; the rest is dropped, not carried for hours.
        queue = new Map([...queue].slice(0, OFFLINE_CAP));
        return;
      }
      const taken = [...queue.values()].slice(0, MAX_EVENTS);
      queue = new Map();
      lastFlush = t;
      sending = true;
      session ??= Math.floor((runtime.random ?? Math.random)() * 10_000);
      let failed: Item[] = [];
      try {
        for (const group of groups(taken)) {
          const body = JSON.stringify({
            v: 1,
            ws: workspace,
            ...(group.app ? { app: group.app } : {}),
            sdk: runtime.sdk ?? `${sdkRuntime()}/${SDK_VERSION}`,
            env: runtime.env ?? sdkEnvironment(),
            ...(platform.os ? { os: platform.os } : {}),
            ...(platform.appVersion ? { appv: platform.appVersion } : {}),
            ...(platform.device ? { dev: platform.device } : {}),
            ...(platform.locale ? { loc: platform.locale } : {}),
            sb: session,
            events: group.items.map((i) => i.body),
          });
          const { status, retryAfterMs } = await transport(body, options.final === true).catch(() => ({ status: 0 as number, retryAfterMs: undefined }));
          if (status === 410) {
            stop();
            return;
          }
          if (status === 202 || status === 200 || status === 204) {
            backoff = BACKOFF_START_MS;
            continue;
          }
          // 400/413 and the other 4xx: the batch is wrong, resending it is wrong too. 429, 5xx, no answer: back off.
          if (status >= 400 && status < 500 && status !== 429 && status !== 408) continue;
          failed = failed.concat(group.items);
          if (retryAfterMs) backoff = Math.max(backoff, retryAfterMs);
        }
      } finally {
        sending = false;
      }
      if (failed.length > 0) fail(failed);
    } catch {
      // never reaches the app
    }
  }

  const recorderPolicy = (scope: string) => (policy: unknown) => {
    const p = asPolicy(policy);
    if (!p) return;
    policies.set(scope, p);
    // A scope that switched analytics off: what it recorded and waits is dropped.
    if (p.enabled === false) for (const [id] of queue) if (id.startsWith(`${scope}\u0000`)) queue.delete(id);
  };

  return {
    get workspaceId() {
      return workspace;
    },
    platform,
    get stopped() {
      return stopped;
    },
    get pending() {
      return queue.size;
    },
    flush,
    stop,
    learnWorkspace(id) {
      if (!workspace && typeof id === "string" && WORKSPACE.test(id)) workspace = id;
    },
    forApp(app) {
      return {
        missingKey(namespace, key, locale) {
          if (!allowed(app, "missingKeys")) return;
          // The whole key, before it is split at its first dot: "Hello ali@example.com" would otherwise leave only "com".
          // Length first, so the regex only ever sees a bounded string.
          if (key.length > MAX_WHOLE_KEY || LOOKS_PERSONAL.test(key)) return;
          const split = splitKey(namespace, key);
          // Over 128 is dropped, never cut: the edge refuses it too, and a cut key would name a different text.
          if (split.key.length > MAX_KEY) return;
          const k = split.key;
          const lc = locale.toLowerCase();
          if (!k || CONTROL.test(k) || !LOCALE.test(lc)) return;
          const ns = split.namespace && NAMESPACE.test(split.namespace) ? split.namespace : undefined;
          record(app, `m|${ns ?? ""}|${lc}|${k}`, app, { event: "missing_key", key: k, ...(ns ? { namespace: ns } : {}), locale: lc, count: 1 });
        },
        load(locale, ms, cache, source) {
          if (!allowed(app, "perf")) return;
          const lc = locale.toLowerCase();
          if (!LOCALE.test(lc) || !Number.isFinite(ms)) return;
          record(app, `l|${lc}|${cache}|${source}`, app, { event: "load", locale: lc, ms: Math.max(0, Math.round(ms)), cache, source, count: 1 });
        },
        fallback(from, to) {
          if (!allowed(app, "perf")) return;
          const a = from.toLowerCase();
          const b = to.toLowerCase();
          if (!LOCALE.test(a) || !LOCALE.test(b) || a === b) return;
          record(app, `f|${a}|${b}`, app, { event: "fallback", locale_from: a, locale_to: b, count: 1 });
        },
        policy: recorderPolicy(app),
      };
    },
    forProject(project) {
      return {
        contentRead(type, entry, locale) {
          if (!allowed(project, "contentReads") || !MODEL.test(type)) return;
          const lc = locale?.toLowerCase();
          const e = entry && ENTRY.test(entry) ? entry : undefined;
          const l = lc && LOCALE.test(lc) ? lc : undefined;
          record(project, `c|${type}|${e ?? ""}|${l ?? ""}`, undefined, { event: "content_read", project, type, ...(e ? { entry: e } : {}), ...(l ? { locale: l } : {}), count: 1 });
        },
        policy: recorderPolicy(project),
      };
    },
  };
}

// ── One hub per workspace, so Strings and Content in one process share a queue and one flush a minute.

const hubs = new Map<string, Analytics>();

/**
 * The analytics of this config, or null when the app did not turn them on: off is the default, an object (`{}` is enough)
 * turns them on. With a workspace id the hub is shared by everything that names the same workspace; without one, an
 * instance that waits for the manifest to name it.
 */
export function resolveAnalytics(config: AnalyticsConfig | false | undefined, runtime?: AnalyticsRuntime): Analytics | null {
  if (!config) return null;
  const c = config;
  // A custom runtime (a test, an own transport) gets its own instance.
  if (!c.workspaceId || runtime) return createAnalytics(c, runtime);
  const key = `${c.workspaceId}|${c.endpoint ?? ""}`;
  let hub = hubs.get(key);
  if (!hub) hubs.set(key, (hub = createAnalytics(c)));
  return hub;
}

// ── Platform: coarse, allow-listed, from the globals; the app can say better.

/** `os`, `appVersion`, `device`, `locale` for the manifest request and the batch. Config wins over what is detected. Never throws. */
export function detectPlatform(overrides: Platform = {}): Platform {
  let found: Platform = {};
  try {
    found = fromGlobals();
  } catch {
    // A host can block reading globals.
  }
  const pick = <K extends keyof Platform>(k: K) => overrides[k] ?? found[k];
  const out: Platform = {};
  for (const k of ["os", "appVersion", "device", "locale"] as const) {
    const v = pick(k);
    if (v) out[k] = v.slice(0, 64);
  }
  return out;
}

const major = (s: string | undefined) => (s ? s.split(/[._]/)[0] : undefined);

function fromGlobals(): Platform {
  const g = globalThis as { navigator?: { userAgent?: string; language?: string; maxTouchPoints?: number; product?: string }; document?: unknown };
  const nav = g.navigator;
  const locale = nav?.language && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(nav.language) ? nav.language : undefined;
  if (!g.document || nav?.product === "ReactNative") return locale ? { locale } : {};
  const ua = nav?.userAgent ?? "";
  if (/iPhone|iPod/.test(ua)) return { os: `ios/${major(/OS (\d+)[._]/.exec(ua)?.[1]) ?? ""}`.replace(/\/$/, ""), device: "phone", locale };
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && (nav?.maxTouchPoints ?? 0) > 1)) return { os: "ipados", device: "tablet", locale };
  if (/Android/.test(ua)) return { os: `android/${major(/Android (\d+)/.exec(ua)?.[1]) ?? ""}`.replace(/\/$/, ""), device: /Mobile/.test(ua) ? "phone" : "tablet", locale };
  if (/Macintosh|Mac OS X/.test(ua)) return { os: "macos", device: "desktop", locale };
  if (/Windows/.test(ua)) return { os: "windows", device: "desktop", locale };
  if (/CrOS/.test(ua)) return { os: "chromeos", device: "desktop", locale };
  if (/Linux/.test(ua)) return { os: "linux", device: "desktop", locale };
  return { os: "web", device: "other", locale };
}

/** The Android release for an API level (React Native's `Platform.Version` is the level). */
const ANDROID_RELEASE: Record<number, number> = { 28: 9, 29: 10, 30: 11, 31: 12, 32: 12, 33: 13, 34: 14, 35: 15, 36: 16 };

/** `platformFromReactNative(Platform)` for `createStrings({ analytics: { ...platformFromReactNative(Platform) } })`. Nothing is imported. */
export function platformFromReactNative(p: { OS?: string; Version?: string | number; isPad?: boolean; isTV?: boolean }): Platform {
  const os = p.OS === "ios" ? (p.isPad ? "ipados" : "ios") : p.OS;
  const version = p.OS === "android" ? ANDROID_RELEASE[Number(p.Version)] : major(String(p.Version ?? ""));
  const family = os === "ios" || os === "ipados" || os === "android" || os === "macos" || os === "windows" || os === "web" ? os : undefined;
  return {
    ...(family ? { os: version ? `${family}/${version}` : family } : {}),
    device: p.isTV ? "tv" : p.isPad ? "tablet" : p.OS === "ios" || p.OS === "android" ? "phone" : p.OS === "macos" || p.OS === "windows" ? "desktop" : "other",
  };
}

// ── Lifecycle: the one place that knows about page hide and app background (hooks call this, nothing else does).

export interface AppStateLike {
  addEventListener(type: "change", listener: (state: string) => void): { remove(): void } | void;
}

const bound = new WeakSet<Analytics>();

/**
 * Flush when the page goes hidden or the app leaves the foreground. Once per analytics; returns a function that detaches.
 * Browser: `visibilitychange` (hidden) and `pagehide` (a beacon). React Native: pass `appState` (from "react-native").
 */
export function bindLifecycle(analytics: Analytics, options: { appState?: AppStateLike } = {}): () => void {
  if (bound.has(analytics)) return () => {};
  bound.add(analytics);
  const undo: Array<() => void> = [];
  try {
    const doc = (globalThis as { document?: { visibilityState?: string; addEventListener?: (t: string, l: () => void) => void; removeEventListener?: (t: string, l: () => void) => void } }).document;
    const win = globalThis as { addEventListener?: (t: string, l: () => void) => void; removeEventListener?: (t: string, l: () => void) => void };
    if (doc?.addEventListener && win.addEventListener) {
      const hidden = () => {
        if (doc.visibilityState === "hidden") void analytics.flush({ final: true });
      };
      const hide = () => void analytics.flush({ final: true });
      doc.addEventListener("visibilitychange", hidden);
      win.addEventListener("pagehide", hide);
      undo.push(() => doc.removeEventListener?.("visibilitychange", hidden), () => win.removeEventListener?.("pagehide", hide));
    }
    const sub = options.appState?.addEventListener("change", (state) => {
      if (state !== "active") void analytics.flush({ final: true });
    });
    if (sub) undo.push(() => sub.remove());
  } catch {
    // no lifecycle to bind: the periodic tick still flushes
  }
  return () => {
    bound.delete(analytics);
    for (const fn of undo) fn();
  };
}
