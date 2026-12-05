import { describe, expect, it, vi } from "vitest";
import { bindLifecycle, createAnalytics, detectPlatform, platformFromReactNative, resolveAnalytics, splitKey, type AnalyticsConfig } from "../index.js";
import { manifestUrl } from "../../manifest-request.js";

const WS = "ws_test1";
const APP = "app_abc123";

interface Sent {
  url: string;
  body: { v: number; ws: string; app?: string; sb: number; env: string; os?: string; events: Array<Record<string, unknown>> };
  final: boolean;
}

function setup(config: AnalyticsConfig = {}, answers: Array<{ status: number; retryAfterMs?: number }> = []) {
  let t = 1_000_000;
  const sent: Sent[] = [];
  const answer = [...answers];
  const analytics = createAnalytics({ workspaceId: WS, ...config }, {
    now: () => t,
    random: () => 0.4242,
    sdk: "js/0.12.0",
    env: "browser",
    send: async (url, body, final) => {
      sent.push({ url, body: JSON.parse(body), final });
      return answer.shift() ?? { status: 202 };
    },
  });
  return { analytics, sent, advance: (ms: number) => (t += ms) };
}

describe("recording", () => {
  it("is synchronous, returns nothing and never throws", () => {
    const { analytics } = setup();
    const app = analytics.forApp(APP);
    expect(app.missingKey("home", "title", "de")).toBeUndefined();
    // junk in, nothing out, no throw
    expect(() => app.missingKey(undefined, "bad\u0000key", "de")).not.toThrow();
    expect(() => app.missingKey("home", "k", "not a locale!")).not.toThrow();
    expect(() => app.load("de", Number.NaN, "hit", "cache")).not.toThrow();
    expect(analytics.pending).toBe(1);
  });

  it("never records a key that looks like personal data (an email address, nine digits in a row)", () => {
    const { analytics } = setup();
    const app = analytics.forApp(APP);
    app.missingKey(undefined, "Hello ali@example.com", "de");
    app.missingKey(undefined, "call 905321234567", "de");
    expect(analytics.pending).toBe(0);
    app.missingKey(undefined, "billing.2024.title", "de");
    app.missingKey(undefined, "Hello world", "de");
    expect(analytics.pending).toBe(2);
  });

  it("dedupes per session: a repeat only raises count, and once sent a key is not recorded again", async () => {
    const { analytics, sent, advance } = setup();
    const app = analytics.forApp(APP);
    for (let i = 0; i < 5; i++) app.missingKey("home", "title", "DE");
    app.missingKey("home", "title", "tr");
    expect(analytics.pending).toBe(2);
    await analytics.flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body.events).toEqual([
      { event: "missing_key", key: "title", namespace: "home", locale: "de", count: 5 },
      { event: "missing_key", key: "title", namespace: "home", locale: "tr", count: 1 },
    ]);
    // the same key again, a minute later: dropped (per-session dedupe)
    advance(61_000);
    app.missingKey("home", "title", "de");
    expect(analytics.pending).toBe(0);
  });

  it("splits a dotted key with no namespace at its first dot", () => {
    expect(splitKey(undefined, "billing.trial.ends")).toEqual({ namespace: "billing", key: "trial.ends" });
    expect(splitKey("common", "a.b")).toEqual({ namespace: "common", key: "a.b" });
    expect(splitKey(undefined, "plain")).toEqual({ key: "plain" });
  });

  it("drops a key over 128 characters instead of cutting it, so an email across the cut is never sent", async () => {
    const { analytics, sent } = setup();
    const app = analytics.forApp(APP);
    app.missingKey("n", "k".repeat(129), "de");
    app.missingKey("n", `${"a".repeat(120)}.ali@example.com`, "de");
    expect(analytics.pending).toBe(0);
    app.missingKey("n", "k".repeat(128), "de");
    await analytics.flush();
    expect((sent[0]!.body.events[0]!.key as string).length).toBe(128);
  });

  it("refuses a very long key before the personal-data regex can backtrack", () => {
    const { analytics } = setup();
    const t0 = performance.now();
    analytics.forApp(APP).missingKey(undefined, "a".repeat(100_000), "de");
    expect(performance.now() - t0).toBeLessThan(100);
    expect(analytics.pending).toBe(0);
  });

  it("caps waiting events at 200 and distinct events per session at 2000", async () => {
    const { analytics, sent, advance } = setup();
    const app = analytics.forApp(APP);
    for (let i = 0; i < 500; i++) app.missingKey("n", `k${i}`, "de");
    expect(analytics.pending).toBe(200);
    await analytics.flush();
    expect(sent[0]!.body.events).toHaveLength(200);
    for (let round = 0; round < 12; round++) {
      advance(61_000);
      for (let i = 0; i < 200; i++) app.missingKey("n", `r${round}-${i}`, "de");
      await analytics.flush();
    }
    // 200 + 9 full rounds = 2000 distinct; the rest was dropped
    advance(61_000);
    app.missingKey("n", "one-more", "de");
    expect(analytics.pending).toBe(0);
  });
});

describe("batching and flush", () => {
  it("sends one batch with the platform, a random session bucket and no id", async () => {
    const { analytics, sent } = setup({ os: "ios/18", appVersion: "2.4.1", device: "phone", locale: "pt-BR" });
    const app = analytics.forApp(APP);
    app.missingKey("n", "k", "de");
    app.load("de", 120.4, "miss", "network");
    app.fallback("pt-BR", "en");
    analytics.forProject("prj_site").contentRead("posts", "ent_1", "de");
    await analytics.flush();
    expect(sent).toHaveLength(1);
    const { body, url } = sent[0]!;
    expect(url).toBe("https://cdn.lefine.ai/v1/sdk/events");
    expect(body).toMatchObject({ v: 1, ws: WS, app: APP, sdk: "js/0.12.0", env: "browser", os: "ios/18", appv: "2.4.1", dev: "phone", loc: "pt-BR", sb: 4242 });
    expect(Object.keys(body).sort()).toEqual(["app", "appv", "dev", "env", "events", "loc", "os", "sb", "sdk", "v", "ws"]);
    expect(body.events.map((e) => e.event)).toEqual(["missing_key", "load", "fallback", "content_read"]);
    expect(body.events[1]).toMatchObject({ ms: 120, cache: "miss", source: "network" });
    expect(body.events[2]).toMatchObject({ locale_from: "pt-br", locale_to: "en" });
    expect(body.events[3]).toMatchObject({ project: "prj_site", type: "posts", entry: "ent_1", locale: "de" });
  });

  it("sends nothing when there is nothing to send, and nothing without a workspace", async () => {
    const empty = setup();
    await empty.analytics.flush();
    expect(empty.sent).toHaveLength(0);
    const noWs = setup({ workspaceId: undefined });
    noWs.analytics.forApp(APP).missingKey("n", "k", "de");
    await noWs.analytics.flush();
    expect(noWs.analytics.pending).toBe(0);
    expect(noWs.sent).toHaveLength(0);
  });

  it("flushes at most once a minute", async () => {
    const { analytics, sent, advance } = setup();
    const app = analytics.forApp(APP);
    app.missingKey("n", "a", "de");
    await analytics.flush();
    app.missingKey("n", "b", "de");
    await analytics.flush();
    advance(59_000);
    await analytics.flush();
    expect(sent).toHaveLength(1);
    advance(2_000);
    await analytics.flush();
    expect(sent).toHaveLength(2);
  });

  it("lets page hide flush early (as a beacon) but never twice within 5 s", async () => {
    const { analytics, sent, advance } = setup();
    const app = analytics.forApp(APP);
    app.missingKey("n", "a", "de");
    await analytics.flush({ final: true });
    expect(sent[0]!.final).toBe(true);
    app.missingKey("n", "b", "de");
    advance(2_000);
    await analytics.flush({ final: true });
    expect(sent).toHaveLength(1);
    advance(4_000);
    await analytics.flush({ final: true });
    expect(sent).toHaveLength(2);
  });

  it("flushes from the periodic tick without anything else calling flush", async () => {
    vi.useFakeTimers();
    try {
      const sent: unknown[] = [];
      const analytics = createAnalytics({ workspaceId: WS }, { send: async (_u, body) => (sent.push(JSON.parse(body)), { status: 202 }), flushEveryMs: 60_000 });
      analytics.forApp(APP).missingKey("n", "a", "de");
      expect(sent).toHaveLength(0); // recording does not flush
      await vi.advanceTimersByTimeAsync(60_001);
      expect(sent).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops events when offline, keeping a small number", async () => {
    const nav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", { value: { onLine: false }, configurable: true });
    try {
      const { analytics, sent } = setup();
      const app = analytics.forApp(APP);
      for (let i = 0; i < 120; i++) app.missingKey("n", `k${i}`, "de");
      await analytics.flush();
      expect(sent).toHaveLength(0);
      expect(analytics.pending).toBe(50);
    } finally {
      if (nav) Object.defineProperty(globalThis, "navigator", nav);
      else Reflect.deleteProperty(globalThis, "navigator");
    }
  });

  it("uses fetch with text/plain, keepalive and no credentials when there is no custom transport", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const analytics = createAnalytics({ workspaceId: WS }, { fetch: (async (url: string, init: RequestInit) => (calls.push({ url, init }), new Response("{}", { status: 202 }))) as typeof fetch });
    analytics.forApp(APP).missingKey("n", "a", "de");
    await analytics.flush();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init).toMatchObject({ method: "POST", keepalive: true, credentials: "omit", headers: { "Content-Type": "text/plain" } });
    expect(typeof calls[0]!.init.body).toBe("string");
  });
});

describe("switches", () => {
  it("records nothing for a type that is switched off, and nothing else changes", async () => {
    const { analytics, sent } = setup({ missingKeys: false });
    const app = analytics.forApp(APP);
    app.missingKey("n", "k", "de");
    app.load("de", 5, "hit", "cache");
    await analytics.flush();
    expect(sent[0]!.body.events.map((e) => e.event)).toEqual(["load"]);
    const noPerf = setup({ perf: false });
    noPerf.analytics.forApp(APP).load("de", 5, "hit", "cache");
    noPerf.analytics.forApp(APP).fallback("a", "b");
    noPerf.analytics.forProject("prj_x").contentRead("posts", undefined, "de");
    await noPerf.analytics.flush();
    expect(noPerf.sent[0]!.body.events.map((e) => e.event)).toEqual(["content_read"]);
    const noReads = setup({ contentReads: false });
    noReads.analytics.forProject("prj_x").contentRead("posts", undefined, "de");
    expect(noReads.analytics.pending).toBe(0);
  });

  it("analytics:false gives no instance at all", () => {
    expect(resolveAnalytics(false)).toBeNull();
  });

  it("the manifest's analytics field switches a scope, a type, or everything for that app", async () => {
    const { analytics, sent } = setup();
    const app = analytics.forApp(APP);
    app.missingKey("n", "queued", "de");
    app.policy({ enabled: true, missingKeys: false });
    app.missingKey("n", "after", "de");
    app.load("de", 1, "hit", "cache");
    await analytics.flush();
    // the policy only stops new missing keys; what was already waiting was recorded under the old rule
    expect(sent[0]!.body.events.map((e) => e.event)).toEqual(["missing_key", "load"]);
    const off = setup();
    off.analytics.forApp(APP).missingKey("n", "k", "de");
    off.analytics.forApp(APP).policy({ enabled: false });
    expect(off.analytics.pending).toBe(0);
    off.analytics.forApp(APP).load("de", 1, "hit", "cache");
    expect(off.analytics.pending).toBe(0);
    off.analytics.forProject("prj_x").contentRead("posts", undefined, "de");
    expect(off.analytics.pending).toBe(1); // another scope is not affected
  });

  it("records nothing in development unless asked", () => {
    const before = process.env.NODE_ENV;
    process.env.NODE_ENV = "development";
    try {
      const dev = setup();
      dev.analytics.forApp(APP).missingKey("n", "k", "de");
      expect(dev.analytics.pending).toBe(0);
      const forced = setup({ sendInDevelopment: true });
      forced.analytics.forApp(APP).missingKey("n", "k", "de");
      expect(forced.analytics.pending).toBe(1);
    } finally {
      process.env.NODE_ENV = before;
    }
  });
});

describe("answers", () => {
  it("410 stops the session: nothing is recorded or sent after it", async () => {
    const { analytics, sent, advance } = setup({}, [{ status: 410 }]);
    const app = analytics.forApp(APP);
    app.missingKey("n", "a", "de");
    await analytics.flush();
    expect(analytics.stopped).toBe(true);
    app.missingKey("n", "b", "de");
    expect(analytics.pending).toBe(0);
    advance(10 * 3_600_000);
    await analytics.flush();
    expect(sent).toHaveLength(1);
  });

  it("400 and 413 drop the batch and do not back off", async () => {
    const { analytics, sent, advance } = setup({}, [{ status: 400 }, { status: 413 }]);
    const app = analytics.forApp(APP);
    app.missingKey("n", "a", "de");
    await analytics.flush();
    expect(analytics.pending).toBe(0);
    app.missingKey("n", "b", "de");
    advance(61_000);
    await analytics.flush();
    expect(sent).toHaveLength(2);
    expect(analytics.pending).toBe(0);
  });

  it("a failing endpoint backs off 60 s doubling, never retries in the same tick, and drops the batch after 2 failures", async () => {
    const { analytics, sent, advance } = setup({}, [{ status: 500 }, { status: 429, retryAfterMs: 60_000 }, { status: 202 }]);
    const app = analytics.forApp(APP);
    app.missingKey("n", "a", "de");
    await analytics.flush(); // failure 1
    expect(sent).toHaveLength(1);
    expect(analytics.pending).toBe(1); // kept for one more try
    await analytics.flush({ final: true }); // same tick, even for a page hide: blocked
    advance(30_000);
    await analytics.flush();
    expect(sent).toHaveLength(1);
    advance(31_000); // 61 s after failure 1
    await analytics.flush(); // failure 2: dropped
    expect(sent).toHaveLength(2);
    expect(sent[1]!.body.events).toHaveLength(1);
    expect(analytics.pending).toBe(0);
    // the next backoff is 120 s
    app.missingKey("n", "b", "de");
    advance(100_000);
    await analytics.flush();
    expect(sent).toHaveLength(2);
    advance(21_000);
    await analytics.flush();
    expect(sent).toHaveLength(3);
  });

  it("backoff doubles up to one hour", async () => {
    const answers = Array.from({ length: 12 }, () => ({ status: 503 }));
    const { analytics, sent, advance } = setup({}, answers);
    const app = analytics.forApp(APP);
    let waited = 0;
    for (let i = 0; i < 9; i++) {
      app.missingKey("n", `k${i}`, "de");
      await analytics.flush();
      // find the gap to the next attempt
      const before = sent.length;
      let gap = 0;
      while (sent.length === before && gap < 4_000_000) {
        advance(10_000);
        gap += 10_000;
        await analytics.flush();
        if (analytics.pending === 0) break;
      }
      waited = Math.max(waited, gap);
    }
    expect(waited).toBeLessThanOrEqual(3_600_000 + 70_000);
  });

  it("a network error is a failure like any other and never reaches the caller", async () => {
    let t = 0;
    const analytics = createAnalytics({ workspaceId: WS }, { now: () => t, send: async () => { throw new Error("offline"); } });
    analytics.forApp(APP).missingKey("n", "a", "de");
    await expect(analytics.flush()).resolves.toBeUndefined();
    t += 1;
    expect(analytics.pending).toBe(1);
  });
});

describe("hub", () => {
  it("strings and content of one workspace share one queue and one flush", async () => {
    const a = resolveAnalytics({ workspaceId: "ws_shared" });
    const b = resolveAnalytics({ workspaceId: "ws_shared" });
    expect(a).toBe(b);
    expect(resolveAnalytics({ workspaceId: "ws_other" })).not.toBe(a);
  });

  it("groups events by app: one batch per app, content reads ride along", async () => {
    const { analytics, sent } = setup();
    analytics.forApp("app_one1").missingKey("n", "a", "de");
    analytics.forApp("app_two2").missingKey("n", "b", "de");
    analytics.forProject("prj_x").contentRead("posts", undefined, "de");
    await analytics.flush();
    expect(sent.map((s) => [s.body.app, s.body.events.length])).toEqual([["app_one1", 2], ["app_two2", 1]]);
  });
});

describe("platform", () => {
  it("config wins over what is detected, and values are clipped to 64", () => {
    expect(detectPlatform({ os: "android/15", appVersion: "1".repeat(80) }).appVersion).toHaveLength(64);
    expect(detectPlatform({ os: "android/15" }).os).toBe("android/15");
  });

  it("maps React Native's Platform to the allow-listed shape", () => {
    expect(platformFromReactNative({ OS: "ios", Version: "18.2" })).toEqual({ os: "ios/18", device: "phone" });
    expect(platformFromReactNative({ OS: "ios", Version: "17.1", isPad: true })).toEqual({ os: "ipados/17", device: "tablet" });
    expect(platformFromReactNative({ OS: "android", Version: 35 })).toEqual({ os: "android/15", device: "phone" });
    expect(platformFromReactNative({ OS: "android", Version: 36, isTV: true }).device).toBe("tv");
  });

  it("puts os, app, dev and loc on the manifest request, encoded, and nothing when absent", () => {
    const url = manifestUrl("https://cdn.lefine.ai/app_x", "js", 3, { os: "ios/18", appVersion: "2.4.1+b7", device: "phone", locale: "pt-BR" });
    expect(url).toContain("&rev=3&os=ios%2F18&app=2.4.1%2Bb7&dev=phone&loc=pt-BR");
    expect(manifestUrl("https://cdn.lefine.ai/app_x", "js", 3)).not.toMatch(/[&?](os|app|dev|loc)=/);
    expect(manifestUrl("https://cdn.lefine.ai/app_x", "js", 3, {})).not.toMatch(/[&?](os|app|dev|loc)=/);
  });
});

describe("lifecycle", () => {
  it("flushes on page hide and on app background, once per analytics, and detaches", async () => {
    const listeners = new Map<string, () => void>();
    const doc = { visibilityState: "visible", addEventListener: (t: string, l: () => void) => listeners.set(`doc:${t}`, l), removeEventListener: (t: string) => listeners.delete(`doc:${t}`) };
    const prev = { document: Object.getOwnPropertyDescriptor(globalThis, "document"), add: Object.getOwnPropertyDescriptor(globalThis, "addEventListener"), remove: Object.getOwnPropertyDescriptor(globalThis, "removeEventListener") };
    Object.defineProperty(globalThis, "document", { value: doc, configurable: true });
    Object.defineProperty(globalThis, "addEventListener", { value: (t: string, l: () => void) => listeners.set(`win:${t}`, l), configurable: true });
    Object.defineProperty(globalThis, "removeEventListener", { value: (t: string) => listeners.delete(`win:${t}`), configurable: true });
    try {
      const { analytics, sent, advance } = setup();
      let appStateListener: ((s: string) => void) | undefined;
      const detach = bindLifecycle(analytics, { appState: { addEventListener: (_t, l) => ((appStateListener = l), { remove: () => (appStateListener = undefined) }) } });
      expect(bindLifecycle(analytics)()).toBeUndefined(); // second bind: a no-op
      analytics.forApp(APP).missingKey("n", "a", "de");
      listeners.get("doc:visibilitychange")!(); // still visible: nothing
      expect(sent).toHaveLength(0);
      doc.visibilityState = "hidden";
      listeners.get("doc:visibilitychange")!();
      await new Promise((r) => setTimeout(r, 0));
      expect(sent).toHaveLength(1);
      expect(sent[0]!.final).toBe(true);
      advance(10_000);
      analytics.forApp(APP).missingKey("n", "b", "de");
      appStateListener!("active");
      expect(sent).toHaveLength(1);
      appStateListener!("background");
      await new Promise((r) => setTimeout(r, 0));
      expect(sent).toHaveLength(2);
      detach();
      expect(listeners.size).toBe(0);
      expect(appStateListener).toBeUndefined();
    } finally {
      for (const [name, d] of [["document", prev.document], ["addEventListener", prev.add], ["removeEventListener", prev.remove]] as const) {
        if (d) Object.defineProperty(globalThis, name, d);
        else Reflect.deleteProperty(globalThis, name);
      }
    }
  });
});
