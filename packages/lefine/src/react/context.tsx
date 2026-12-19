"use client";
// What useStrings (and lefine/next's Link) read: compiled messages, their formatting, and in Next the routing.

import { createContext, useContext, useEffect, useMemo, type ReactNode } from "react";
import type { Analytics, AppRecorder } from "../analytics/core.js";
import { startDevOverlay } from "./dev-overlay.js";
import { type LiveStrings, watchPublishes } from "./dev-toast.js";
import type { Formats } from "../strings/format.js";
import type { MessageTree } from "../strings/ir.js";
import type { Routing } from "../next/routing.js";

export interface LefineContext {
  locale: string;
  messages: MessageTree;
  /** Set by lefine.Provider in Next, for Link. */
  routing?: Routing;
  timeZone: string;
  formats?: Formats;
  /** Development only: where the app's manifest is and the revision rendered, for the "strings updated" toast. */
  live?: LiveStrings;
  /** From the server: the texts `messages` lacks, from the languages it falls back to, in order (lefine/server `fallbackOrder`). */
  fallback?: ReadonlyArray<{ locale: string; messages: MessageTree }>;
  /** From the server (plain JSON): the workspace and app this browser reports missing keys for. Absent: analytics are off here. */
  analytics?: { workspaceId: string; app: string; missingKeys?: boolean; endpoint?: string };
}

/**
 * The browser's analytics, filled in after the analytics chunk has loaded (a dynamic import: the core is not part of what a
 * page pays before it is interactive). Until then a missing key waits in `pre` (at most 200); then it is drained into the
 * recorder. Nothing here is React state: loading the core never re-renders anything.
 */
export interface BrowserAnalytics {
  hub?: Analytics;
  recorder?: AppRecorder;
  pre: Array<[namespace: string | undefined, key: string, locale: string]>;
  /** `useLefineAnalytics().stop()` ran: nothing is recorded or queued any more. */
  off?: boolean;
}

const Context = createContext<LefineContext | null>(null);
const AnalyticsContext = createContext<BrowserAnalytics | null>(null);

export function StringsProvider({ children, ...value }: LefineContext & { children?: ReactNode }) {
  const { analytics } = value;
  const browser = useMemo<BrowserAnalytics | null>(
    // Only in the browser (or React Native): the server render would count a text the browser counts again on hydration.
    () => (analytics && typeof window !== "undefined" ? { pre: [] } : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [analytics?.workspaceId, analytics?.app, analytics?.missingKeys, analytics?.endpoint],
  );
  useEffect(() => {
    if (!browser || !analytics) return;
    let cancelled = false;
    let detach: (() => void) | undefined;
    import("../analytics/core.js").then(
      (core) => {
        if (cancelled || browser.off) return;
        const hub = core.resolveAnalytics({ workspaceId: analytics.workspaceId, missingKeys: analytics.missingKeys, endpoint: analytics.endpoint });
        if (!hub) return;
        const recorder = hub.forApp(analytics.app);
        for (const [ns, key, locale] of browser.pre.splice(0)) recorder.missingKey(ns, key, locale);
        browser.hub = hub;
        browser.recorder = recorder;
        // Flush when the page hides. A listener, never a render: bindLifecycle is once per hub.
        detach = core.bindLifecycle(hub);
      },
      () => {
        // A blocked chunk means no analytics, never an error in the app.
        browser.pre.length = 0;
      },
    );
    return () => {
      cancelled = true;
      detach?.();
    };
    // `analytics` is read once per `browser`, which is keyed by its fields: a new props object must not reload the chunk.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [browser]);

  // Development only (a production build drops it): badges on texts with a problem.
  if (process.env.NODE_ENV !== "production") {
    useEffect(startDevOverlay, []);
    // "N strings updated in Lefine · Reload" when a publish lands while you work (dev-toast.ts).
    useEffect(() => watchPublishes(value.live, value.locale), [value.live?.base, value.live?.revision, value.locale]);
  }
  return (
    <Context.Provider value={value}>
      <AnalyticsContext.Provider value={browser}>{children}</AnalyticsContext.Provider>
    </Context.Provider>
  );
}

export function useBrowserAnalytics(): BrowserAnalytics | null {
  return useContext(AnalyticsContext);
}

export function useLefine(): LefineContext {
  const value = useContext(Context);
  if (!value) throw new Error("lefine: put <StringsProvider> (or <lefine.Provider> in Next) above this component.");
  return value;
}
