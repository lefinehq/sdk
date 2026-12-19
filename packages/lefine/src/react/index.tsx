"use client";
// lefine/react: useStrings and StringsProvider, for any React app. In Next, lefine.Provider renders the provider.

import { useMemo } from "react";
import { devOnError } from "../strings/dev.js";
import { createTranslator } from "../strings/translator.js";
// Types through lefine/strings, so its declaration file is in every app that uses this entry: the app's
// `declare module "lefine/strings"` (lefine strings types) then applies to getStrings and useStrings too.
import type { KeyOf, Namespace, Translator } from "../strings/index.js";
import type { FormatError } from "../strings/format.js";
import { useBrowserAnalytics, useLefine } from "./context.js";
import { devMarked } from "./dev-overlay.js";
import { keyed } from "./keyed.js";

export { StringsProvider } from "./context.js";
export { useLefineAnalytics } from "./analytics.js";

/** `t` for one namespace; only the namespaces the provider got are here. */
export function useStrings<N extends Namespace | undefined = undefined>(namespace?: N): Translator<KeyOf<N>, N> {
  const { locale, messages, fallback, timeZone, formats } = useLefine();
  const browser = useBrowserAnalytics();
  return useMemo(() => {
    // A missing key is one synchronous write into the analytics queue (no state, no fetch): it cannot cause another render.
    const onMissing = browser
      ? (ns: string | undefined, key: string) => {
          // Until the analytics chunk is in, a miss waits in a short list; after, it is one sync write. No state either way.
          if (browser.off) return;
          if (browser.recorder) browser.recorder.missingKey(ns, key, locale);
          else if (browser.pre.length < 200) browser.pre.push([ns, key, locale]);
        }
      : undefined;
    // Same timeZone and formats as the server (they come with the messages), so hydration matches.
    if (process.env.NODE_ENV !== "production") {
      // Development: each problem is logged once and its text gets a badge (dev-overlay.ts). A production build drops this block.
      const sink: FormatError[] = [];
      const log = devOnError(locale);
      const onError = (e: FormatError) => {
        sink.push(e);
        log?.(e);
      };
      const t = keyed(createTranslator<N>({ locale, messages, namespace, fallback, timeZone, formats, onError, onMissing }));
      // React Native has no DOM to draw badges on: there the problems are only logged, and texts stay unmarked.
      return typeof navigator !== "undefined" && navigator.product === "ReactNative" ? t : devMarked(t, sink);
    }
    return keyed(createTranslator<N>({ locale, messages, namespace, fallback, timeZone, formats, onMissing }));
  }, [locale, messages, fallback, namespace, timeZone, formats, browser]);
}
