"use client";
// useLefineAnalytics: the React layer of lefine/analytics. All logic is in analytics/core.ts; this only reads it.
// The provider already flushes on page hide; this is for the app's own moments (a privacy switch, before a redirect).

import { useMemo } from "react";
import { useBrowserAnalytics } from "./context.js";

export interface LefineAnalyticsControls {
  /** False when analytics are off here (no workspace, opted out, or the server render). Not reactive: it does not change after the first render. */
  enabled: boolean;
  /** Send what waits now if the one-a-minute rule and the backoff allow it. Never throws; does nothing before the analytics chunk has loaded. */
  flush(): Promise<void>;
  /** Stop for this session and drop what waits. Persisting a user's choice is the app's job: pass `analytics: false` next start. */
  stop(): void;
}

export function useLefineAnalytics(): LefineAnalyticsControls {
  const browser = useBrowserAnalytics();
  return useMemo(
    () => ({
      enabled: browser !== null,
      flush: () => browser?.hub?.flush({ final: true }) ?? Promise.resolve(),
      stop: () => {
        if (browser) browser.off = true;
        browser?.pre.splice(0);
        browser?.hub?.stop();
      },
    }),
    [browser],
  );
}
