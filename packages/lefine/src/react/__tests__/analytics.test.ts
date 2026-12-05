// @vitest-environment jsdom
import { createElement as h, act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { compileMessages } from "../../strings/compile.js";
import { StringsProvider } from "../context.js";
import { useLefineAnalytics, useStrings } from "../index.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const realFetch = globalThis.fetch;
// A production build: the dev overlay (it needs requestAnimationFrame and marks texts) is not part of what this tests.
beforeEach(() => {
  vi.stubEnv("NODE_ENV", "production");
});
afterEach(() => {
  globalThis.fetch = realFetch;
  vi.unstubAllEnvs();
});

it("a missing key seen before the analytics chunk loads is kept, drained into the hub, and flushed by the hook; no extra render", async () => {
  const batches: Array<{ app: string; ws: string; events: Array<Record<string, unknown>> }> = [];
  globalThis.fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    batches.push(JSON.parse(String(init?.body)));
    return new Response('{"accepted":1}', { status: 202 });
  }) as typeof fetch;

  let renders = 0;
  let controls: ReturnType<typeof useLefineAnalytics> | undefined;
  function Page() {
    renders++;
    const t = useStrings("common");
    controls = useLefineAnalytics();
    return h("p", null, t("missing"), t("missing"));
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => {
    root.render(h(StringsProvider, { locale: "de", messages: compileMessages({ common: { x: "y" } }), analytics: { workspaceId: "ws_dom1", app: "app_dom1", endpoint: "https://cdn.test/v1/sdk/events" } }, h(Page)));
  });
  // let the dynamic import settle
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
  expect(host.textContent).toBe("common.missingcommon.missing");
  expect(controls!.enabled).toBe(true);
  await controls!.flush();
  expect(batches).toHaveLength(1);
  expect(batches[0]).toMatchObject({ ws: "ws_dom1", app: "app_dom1", env: "browser" });
  expect(batches[0]!.events).toContainEqual({ event: "missing_key", key: "missing", namespace: "common", locale: "de", count: 2 });
  // loading the analytics chunk did not render the page again (one render, StrictMode is off here)
  expect(renders).toBe(1);

  // stop() is the opt-out: later misses are not recorded
  controls!.stop();
  await act(async () => root.unmount());
});

it("no analytics prop: the hook says it is off and flush is a no-op", async () => {
  let controls: ReturnType<typeof useLefineAnalytics> | undefined;
  function Page() {
    controls = useLefineAnalytics();
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(h(StringsProvider, { locale: "en", messages: compileMessages({}) }, h(Page))));
  expect(controls!.enabled).toBe(false);
  await expect(controls!.flush()).resolves.toBeUndefined();
  await act(async () => root.unmount());
});
