import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A static page renders once, in `next build`, never on a request: its server-side missing keys are reported from the build or
// never. Next sets NEXT_PHASE in the build and its prerender workers.
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("next/cache", () => ({
  revalidateTag: () => {},
  unstable_cache: (fn: (...a: unknown[]) => Promise<unknown>) => fn,
}));
const { createLefine } = await import("../index.js");

const V = "mh3k2lc0-a1b2c3d4";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const DE = JSON.stringify({ home: { title: "Hallo" } });
const EVENTS = "https://cdn.test/v1/sdk/events";

let n = 0;
function edge() {
  const app = `app_build${String(++n).padStart(26, "0")}`;
  const batches: Array<{ events: Array<Record<string, unknown>> }> = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(EVENTS)) {
      batches.push(JSON.parse(String(init?.body)));
      return new Response('{"received":1}', { status: 202 });
    }
    const path = new URL(url).pathname;
    if (path === `/${app}/manifest.json`) return Response.json({ schema: 2, revision: 1, languages: [{ code: "de" }], files: { de: { version: V, sha256: sha(DE), keyCount: 1 } } });
    if (path.endsWith("/de/translations.json")) return new Response(DE);
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  const lefine = createLefine({ project: app, locales: ["de"], defaultLocale: "de", cdn: "https://cdn.test", analytics: { workspaceId: `ws_build${n}` } });
  return { lefine, batches };
}

const realFetch = globalThis.fetch;
const realPhase = process.env.NEXT_PHASE;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "performance"] });
});
afterEach(() => {
  vi.useRealTimers();
  globalThis.fetch = realFetch;
  if (realPhase === undefined) delete process.env.NEXT_PHASE;
  else process.env.NEXT_PHASE = realPhase;
});

describe("next build: static pages report their server-side missing keys", () => {
  it("a missing key in a prerendered page is sent within 10 s of the build, and the build's loads are not counted", async () => {
    process.env.NEXT_PHASE = "phase-production-build";
    const { lefine, batches } = edge();
    const t = await lefine.getStrings("de", "home");
    expect(t("title")).toBe("Hallo");
    t("nope" as "title");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(batches).toHaveLength(1);
    expect(batches[0]!.events).toEqual([{ event: "missing_key", key: "nope", namespace: "home", locale: "de", count: 1 }]);
  });

  it("what is left when the build worker's event loop ends is sent then (beforeExit)", async () => {
    process.env.NEXT_PHASE = "phase-production-build";
    const { lefine, batches } = edge();
    const t = await lefine.getStrings("de", "home");
    t("gone" as "title");
    process.emit("beforeExit", 0);
    await vi.advanceTimersByTimeAsync(0);
    expect(batches.flatMap((b) => b.events)).toContainEqual({ event: "missing_key", key: "gone", namespace: "home", locale: "de", count: 1 });
  });

  it("a request to a running server keeps the minute (and counts its loads)", async () => {
    delete process.env.NEXT_PHASE;
    const { lefine, batches } = edge();
    const t = await lefine.getStrings("de", "home");
    t("nope" as "title");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(batches).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(50_000);
    expect(batches).toHaveLength(1);
    expect(batches[0]!.events.map((e) => e.event).sort()).toEqual(["load", "missing_key"]);
  });
});
