import { createHash } from "node:crypto";
import { createElement as h } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createContentClient } from "../../content/index.js";
import { CDN, PROJECT, createFakeEdge } from "../../content/__tests__/fake-edge.js";
import { StringsProvider, useStrings } from "../../react/index.js";
import { createStrings } from "../../server/index.js";
import { compileMessages } from "../../strings/compile.js";
import { createTranslator } from "../../strings/translator.js";

const V = "mh3k2lc0-a1b2c3d4";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const TEXTS: Record<string, string> = {
  en: JSON.stringify({ nav: { pricing: "Pricing" } }),
  tr: JSON.stringify({ nav: { pricing: "Fiyatlar" } }),
};
const EVENTS = "https://cdn.test/v1/sdk/events";

let n = 100;
/** A fake edge for one app: serves the manifest (with `analytics` when given), the files, and records the event batches. */
function edge(manifestExtra: Record<string, unknown> = {}, eventsStatus = 202) {
  const app = `app_${String(++n).padStart(32, "0")}`;
  const urls: string[] = [];
  const batches: Array<{ app?: string; events: Array<Record<string, unknown>> }> = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    urls.push(url.pathname + url.search);
    if (url.pathname === "/v1/sdk/events") {
      batches.push(JSON.parse(String(init?.body)));
      return new Response(eventsStatus === 410 ? '{"analytics":"off"}' : '{"accepted":1}', { status: eventsStatus });
    }
    if (url.pathname === `/${app}/manifest.json`) {
      const files = Object.fromEntries(Object.entries(TEXTS).map(([lc, body]) => [lc, { version: V, sha256: sha(body), keyCount: 1 }]));
      return Response.json({ schema: 2, revision: 1, languages: [{ code: "tr" }, { code: "en", isSource: true }], files, ...manifestExtra });
    }
    const m = /\/v\/[^/]+\/([^/]+)\/translations\.json$/.exec(url.pathname);
    return m ? new Response(TEXTS[m[1]!]) : new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { app, urls, batches, ws: `ws_int${n}` };
}

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const platform = { os: "ios/18", appVersion: "2.4.1", device: "phone", locale: "pt-BR" };

describe("strings: createStrings with analytics", () => {
  it("asks for the manifest with os/app/dev/loc, times the load, counts a missing key, and sends one batch", async () => {
    const e = edge();
    const strings = createStrings({ project: e.app, cdn: "https://cdn.test", analytics: { workspaceId: e.ws, endpoint: EVENTS, ...platform } });
    const t = await strings.getStrings("tr", "nav");
    expect(t("pricing")).toBe("Fiyatlar");
    expect(t("nope")).toBe("nav.nope");
    t("nope");
    const manifestRequest = e.urls.find((u) => u.includes("manifest.json"))!;
    expect(manifestRequest).toContain("&os=ios%2F18&app=2.4.1&dev=phone&loc=pt-BR");

    await strings.analytics!.flush();
    expect(e.batches).toHaveLength(1);
    const events = e.batches[0]!.events;
    expect(e.batches[0]!.app).toBe(e.app);
    expect(events).toContainEqual({ event: "missing_key", key: "nope", namespace: "nav", locale: "tr", count: 2 });
    const load = events.find((x) => x.event === "load")!;
    expect(load).toMatchObject({ locale: "tr", cache: "miss", source: "network" });
    expect(typeof load.ms).toBe("number");
  });

  it("a warm load is a cache hit, not a second miss", async () => {
    const e = edge();
    const strings = createStrings({ project: e.app, cdn: "https://cdn.test", analytics: { workspaceId: e.ws, endpoint: EVENTS } });
    await strings.getStrings("en", "nav");
    await strings.getStrings("en", "nav");
    await strings.analytics!.flush();
    const loads = e.batches[0]!.events.filter((x) => x.event === "load");
    expect(loads.map((l) => [l.cache, l.source])).toEqual([["miss", "network"], ["hit", "cache"]]);
  });

  it("is off by default: with no `analytics` nothing is added to the manifest request, recorded or sent, also when the manifest names the workspace", async () => {
    const e = edge({ workspaceId: "ws_named1" });
    const strings = createStrings({ project: e.app, cdn: "https://cdn.test" });
    const t = await strings.getStrings("tr", "nav");
    expect(t("nope")).toBe("nav.nope");
    await strings.analytics?.flush();
    expect(strings.analytics).toBeNull();
    expect((await strings.load("tr", ["nav"])).analytics).toBeUndefined();
    expect(e.urls.find((u) => u.includes("manifest.json"))).not.toMatch(/[&?](os|app|dev|loc)=/);
    expect(e.urls.every((u) => !u.includes("/v1/sdk/events"))).toBe(true);
  });

  it("`analytics: {}` turns it on, with the workspace the manifest names", async () => {
    const e = edge({ workspaceId: "ws_named2" });
    const strings = createStrings({ project: e.app, cdn: "https://cdn.test", analytics: {} });
    (await strings.getStrings("tr", "nav"))("nope");
    await strings.analytics!.flush();
    expect(e.batches).toHaveLength(1);
  });

  it("analytics:false adds nothing to the manifest request, records nothing and sends nothing", async () => {
    const e = edge();
    const strings = createStrings({ project: e.app, cdn: "https://cdn.test", analytics: false });
    const t = await strings.getStrings("tr", "nav");
    t("nope");
    expect(strings.analytics).toBeNull();
    expect(e.urls.find((u) => u.includes("manifest.json"))).not.toMatch(/[&?](os|app|dev|loc)=/);
    expect(e.batches).toHaveLength(0);
    expect(e.urls.every((u) => !u.includes("/v1/sdk/events"))).toBe(true);
  });

  it("without a workspace id nothing is recorded, but the platform still goes on the manifest request", async () => {
    const e = edge();
    const strings = createStrings({ project: e.app, cdn: "https://cdn.test", analytics: { ...platform } });
    (await strings.getStrings("tr", "nav"))("nope");
    await strings.analytics!.flush();
    expect(e.batches).toHaveLength(0);
    expect(e.urls.find((u) => u.includes("manifest.json"))).toContain("os=ios%2F18");
  });

  it("the manifest can switch missing keys or everything off", async () => {
    const off = edge({ analytics: { enabled: false } });
    const a = createStrings({ project: off.app, cdn: "https://cdn.test", analytics: { workspaceId: off.ws, endpoint: EVENTS } });
    (await a.getStrings("tr", "nav"))("nope");
    await a.analytics!.flush();
    expect(off.batches).toHaveLength(0);

    const keys = edge({ analytics: { missingKeys: false } });
    const b = createStrings({ project: keys.app, cdn: "https://cdn.test", analytics: { workspaceId: keys.ws, endpoint: EVENTS } });
    (await b.getStrings("tr", "nav"))("nope");
    await b.analytics!.flush();
    expect(keys.batches[0]!.events.map((x) => x.event)).toEqual(["load"]);
  });

  it("410 from the endpoint stops it for the session, and the flush never touches the strings loader", async () => {
    const e = edge({}, 410);
    const strings = createStrings({ project: e.app, cdn: "https://cdn.test", analytics: { workspaceId: e.ws, endpoint: EVENTS } });
    const t = await strings.getStrings("tr", "nav");
    t("nope");
    const before = e.urls.filter((u) => !u.includes("/v1/sdk/events")).length;
    await strings.analytics!.flush();
    expect(strings.analytics!.stopped).toBe(true);
    // the flush made exactly one request, to the events endpoint: no manifest, no locale file
    expect(e.urls.filter((u) => !u.includes("/v1/sdk/events")).length).toBe(before);
    t("again");
    expect(strings.analytics!.pending).toBe(0);
  });

  it("React Native: the AppState given for revalidation also flushes when the app goes to the background", async () => {
    const e = edge();
    const listeners: Array<(state: string) => void> = [];
    const appState = { addEventListener: (_t: "change", l: (state: string) => void) => (listeners.push(l), { remove() {} }) };
    const strings = createStrings({ project: e.app, cdn: "https://cdn.test", revalidateOnForeground: { appState }, analytics: { workspaceId: e.ws, endpoint: EVENTS } });
    (await strings.getStrings("tr", "nav"))("nope");
    for (const l of listeners) l("background");
    await new Promise((r) => setTimeout(r, 10));
    expect(e.batches).toHaveLength(1);
    expect(e.batches[0]!.events.some((x) => x.event === "missing_key")).toBe(true);
    strings.dispose();
  });

  it("the browser props carry the workspace and app, plain JSON, and never when off", async () => {
    const e = edge();
    const on = createStrings({ project: e.app, cdn: "https://cdn.test", analytics: { workspaceId: e.ws } });
    const props = await on.load("tr", ["nav"]);
    // `cdn` is set, so the browser reports to that edge too.
    expect(JSON.parse(JSON.stringify(props)).analytics).toEqual({ workspaceId: e.ws, app: e.app, endpoint: "https://cdn.test/v1/sdk/events" });
    const off = createStrings({ project: e.app, cdn: "https://cdn.test", analytics: false });
    expect((await off.load("tr", ["nav"])).analytics).toBeUndefined();
    const noKeys = createStrings({ project: e.app, cdn: "https://cdn.test", analytics: { workspaceId: e.ws, missingKeys: false } });
    expect((await noKeys.load("tr", ["nav"])).analytics).toBeUndefined();
  });
});

describe("no loops", () => {
  it("a throwing recorder never reaches the translator's caller, and onError is called once per miss, by the translator only", () => {
    const onError = vi.fn();
    const onMissing = vi.fn(() => {
      throw new Error("analytics broke");
    });
    const t = createTranslator({ locale: "en", messages: compileMessages({ a: { b: "x" } }), namespace: "a", onError, onMissing });
    expect(t("nope")).toBe("a.nope");
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith({ code: "MISSING_MESSAGE", name: "a.nope" });
    expect(onMissing).toHaveBeenCalledWith("a", "nope");
    // a key that exists does not call it
    expect(t("b")).toBe("x");
    expect(onMissing).toHaveBeenCalledTimes(1);
  });

  it("a missing key in a React render renders once: it is a write, not state", () => {
    let renders = 0;
    function Page() {
      renders++;
      const t = useStrings("common");
      return h("p", null, t("missing"));
    }
    const html = renderToString(h(StringsProvider, { locale: "en", messages: compileMessages({ common: { x: "y" } }), analytics: { workspaceId: "ws_react1", app: "app_react1" } }, h(Page)));
    expect(html).toContain("common.missing");
    expect(renders).toBe(1);
  });
});

describe("content: createContentClient with analytics", () => {
  /** Content reads go through the client's fetch; the analytics batch goes through the global one (never a cached wrapper). */
  function setup(analytics: Parameters<typeof createContentClient>[0]["analytics"]) {
    const fake = createFakeEdge();
    const batches: Array<{ events: Array<Record<string, unknown>>; ws: string }> = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      batches.push(JSON.parse(String(init?.body)));
      return new Response("{}", { status: 202 });
    }) as typeof fetch;
    const content = createContentClient({ ...PROJECT, cdnUrl: CDN, fetch: fake.fetch, analytics });
    return { fake, content, batches };
  }

  it("counts what is read: the entry served and its language, a list per type; the manifest request carries the platform", async () => {
    const endpoint = `${CDN}/v1/sdk/events`;
    const { content, batches, fake } = setup({ ...platform, endpoint });
    await content.list("posts", { locale: "en" });
    const page = await content.get("posts", { locale: "en", slug: "hello" });
    expect(page?.id).toBe("ent_hello");
    const manifestRequest = fake.requests.find((r) => r.path.endsWith("manifest.json"))!;
    expect(manifestRequest).toBeDefined();
    const { resolveAnalytics } = await import("../index.js");
    const hub = resolveAnalytics({ workspaceId: PROJECT.workspaceId, endpoint })!;
    await hub.flush();
    expect(batches).toHaveLength(1);
    expect(batches[0]!.ws).toBe(PROJECT.workspaceId);
    expect(batches[0]!.events).toContainEqual({ event: "content_read", project: PROJECT.projectId, type: "posts", locale: "en", count: 1 });
    expect(batches[0]!.events).toContainEqual({ event: "content_read", project: PROJECT.projectId, type: "posts", entry: "ent_hello", locale: "en", count: 1 });
  });

  it("the platform goes on the content manifest request", async () => {
    const seen: string[] = [];
    const fake = createFakeEdge();
    const content = createContentClient({ ...PROJECT, cdnUrl: CDN, analytics: { ...platform, endpoint: `${CDN}/v1/sdk/events-2` }, fetch: (input, init) => (seen.push(input), fake.fetch(input, init)) });
    await content.languages();
    expect(seen.find((u) => u.includes("manifest.json"))).toContain("&os=ios%2F18&app=2.4.1&dev=phone&loc=pt-BR");
  });

  it.each([["left out (the default)", undefined], ["false", false as const]])("analytics %s: nothing on the manifest request, nothing recorded", async (_name, analytics) => {
    const { resolveAnalytics } = await import("../index.js");
    const workspaceId = `ws_off${++n}`;
    const hub = resolveAnalytics({ workspaceId, endpoint: `${CDN}/v1/sdk/events` })!;
    const seen: string[] = [];
    const fake = createFakeEdge();
    const content = createContentClient({ ...PROJECT, workspaceId, cdnUrl: CDN, analytics, fetch: (input, init) => (seen.push(input), fake.fetch(input.replace(workspaceId, PROJECT.workspaceId), init)) });
    await content.list("posts", { locale: "en" });
    expect(seen.find((u) => u.includes("manifest.json"))).not.toMatch(/[&?](os|app|dev|loc)=/);
    expect(hub.pending).toBe(0);
  });
});

describe("the events endpoint follows the app's edge (cdn)", () => {
  it("without `endpoint`, Strings reports to {cdn}/v1/sdk/events, on the server and in the browser props", async () => {
    const e = edge();
    const posts: string[] = [];
    const inner = globalThis.fetch;
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => (init?.method === "POST" && posts.push(String(input)), inner(input, init))) as typeof fetch;
    // A trailing slash on `cdn` is not doubled.
    const strings = createStrings({ project: e.app, cdn: "http://localhost:8787/", analytics: { workspaceId: e.ws } });
    const t = await strings.getStrings("tr", "nav");
    t("nope");
    await strings.analytics!.flush();
    expect(e.batches).toHaveLength(1);
    expect(posts).toEqual(["http://localhost:8787/v1/sdk/events"]);
    expect((await strings.load("tr", ["nav"])).analytics?.endpoint).toBe("http://localhost:8787/v1/sdk/events");
  });

  it("an endpoint the app sets wins; without `cdn` it is production", async () => {
    const { DEFAULT_EVENTS_URL, eventsUrlOf, onEdge } = await import("../core.js");
    expect(DEFAULT_EVENTS_URL).toBe("https://cdn.lefine.ai/v1/sdk/events");
    expect(eventsUrlOf(undefined)).toBe(DEFAULT_EVENTS_URL);
    expect(eventsUrlOf("https://staging.cdn.test/cdn//")).toBe("https://staging.cdn.test/cdn/v1/sdk/events");
    expect(onEdge({ workspaceId: "ws_a" }, "http://localhost:8787/cdn")).toEqual({ workspaceId: "ws_a", endpoint: "http://localhost:8787/cdn/v1/sdk/events" });
    expect(onEdge({ workspaceId: "ws_a", endpoint: "https://mine.test/e" }, "http://localhost:8787/cdn")).toEqual({ workspaceId: "ws_a", endpoint: "https://mine.test/e" });
    expect(onEdge({ workspaceId: "ws_a" }, undefined)).toEqual({ workspaceId: "ws_a" });
    expect(onEdge(false, "http://localhost:8787/cdn")).toBe(false);
  });

  it("without `endpoint`, Content reads are counted for {cdnUrl}/v1/sdk/events", async () => {
    const { resolveAnalytics } = await import("../index.js");
    const onEdgeHub = resolveAnalytics({ workspaceId: PROJECT.workspaceId, endpoint: `${CDN}/v1/sdk/events` })!;
    const prodHub = resolveAnalytics({ workspaceId: PROJECT.workspaceId })!;
    const [before, prodBefore] = [onEdgeHub.pending, prodHub.pending];
    const fake = createFakeEdge();
    const content = createContentClient({ ...PROJECT, cdnUrl: CDN, fetch: fake.fetch, analytics: { ...platform } });
    await content.list("posts", { locale: "de" });
    expect(onEdgeHub.pending).toBeGreaterThan(before);
    expect(prodHub.pending).toBe(prodBefore);
  });
});
