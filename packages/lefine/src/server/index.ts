// lefine/server: strings for any React SSR app (TanStack Start, Remix, Vite SSR, Hono). lefine/next builds on it.

import { compileMessages } from "../strings/compile.js";
import { devOnError } from "../strings/dev.js";
import type { FormatError, Formats } from "../strings/format.js";
import type { MessageTree } from "../strings/ir.js";
import { bindLifecycle, onEdge, resolveAnalytics, type AnalyticsConfig } from "../analytics/core.js";
import { createStringsLoader, DEFAULT_CDN_URL, type AppStateLike, type Manifest, type StringsStorage, type StringsUpdate } from "../strings/loader.js";
import { cdnLocale } from "../locale.js";

export type { AppStateLike, StringsStorage, StringsUpdate };
import { createTranslator, type FallbackTrees } from "../strings/translator.js";
// Types through lefine/strings, so its declaration file is in every app that uses this entry: the app's
// `declare module "lefine/strings"` (lefine strings types) then applies to getStrings and useStrings too.
import type { KeyOf, Namespace, Translator } from "../strings/index.js";

export interface ServerConfig {
  /** The app's id, `app_...`: `npx lefine init` writes it. Never a name (names change). */
  project: string;
  /** For dates in texts, the same on server and client. Default UTC. */
  timeZone?: string;
  /** Named formats for your own `{n, number, money}`-style styles. */
  formats?: Formats;
  /** Server side: a missing key, value or format, as it happens. */
  onError?: (error: FormatError) => void;
  /** Another edge (local or staging). Default https://cdn.lefine.ai. */
  cdn?: string;
  /**
   * React Native: AsyncStorage or MMKV behind `{ get, set }`. The last manifest and language files stay on the
   * device; a cold start serves them at once (no network needed) and refreshes in the background.
   */
  storage?: StringsStorage;
  /**
   * The published texts as they were at build time (`npx lefine strings snapshot` writes the file). The first
   * request after a deploy is served from it at once while the edge is asked in the background; the next render has
   * what the edge has. Without it, that first request waits for the edge (two round trips).
   */
  snapshot?: StringsSnapshot;
  /**
   * React Native: `{ appState: AppState }` (from "react-native") checks the edge when the app returns to the
   * foreground, at most every `minIntervalMs` (default 15 min), and fetches new releases of the loaded languages.
   * Pair it with `onUpdate` to re-render; `dispose()` stops it.
   */
  revalidateOnForeground?: { appState: AppStateLike; minIntervalMs?: number };
  /** A new release replaced a language's texts: call `load` again and set the new props. */
  onUpdate?: (update: StringsUpdate) => void;
  /**
   * Anonymous SDK analytics, on by default once `workspaceId` is set: missing keys per language, load time and cache use, and
   * the platform (OS, app version, device class, language) on the manifest request. No device id, no user id, no IP; batched
   * at most once a minute; `false` turns all of it off (the manifest request then carries nothing extra). Per-event switches:
   * `{ missingKeys, perf }`. What is sent and the rules: https://github.com/lefinehq/lefine docs/sdk-analytics.md
   */
  analytics?: AnalyticsConfig | false;
}

/** What `npx lefine strings snapshot` writes: the manifest and each language's verified file, by storage key. */
export type StringsSnapshot = Record<string, string>;

/** A snapshot read as storage: nothing is written back to it. */
const snapshotStorage = (snapshot: StringsSnapshot): StringsStorage => ({
  get: async (key) => (Object.hasOwn(snapshot, key) ? snapshot[key] : null),
  set: async () => undefined,
});

/**
 * Reads the live manifest and every published language from the edge, checked as a render checks them, and returns
 * them as a snapshot for `snapshot`. For a build step; `npx lefine strings snapshot` calls it.
 */
export async function createSnapshot(config: { project: string; cdn?: string; locales?: readonly string[]; fetch?: typeof fetch }): Promise<StringsSnapshot> {
  const snapshot: StringsSnapshot = {};
  const recorder: StringsStorage = { get: async () => null, set: async (key, value) => void (snapshot[key] = value) };
  const loader = createStringsLoader({ project: config.project, cdnBaseUrl: config.cdn ?? DEFAULT_CDN_URL, storage: recorder, fetch: config.fetch });
  const locales = config.locales ?? (await loader.locales());
  for (const locale of locales) await loader.load(locale);
  // The writes are fire-and-forget in the loader: let them land.
  await new Promise((r) => setTimeout(r, 0));
  return snapshot;
}

/** What `<StringsProvider {...props}>` needs: plain JSON, so it can go through a route loader or RSC. */
export interface StringsProps {
  locale: string;
  messages: MessageTree;
  timeZone: string;
  formats?: Formats;
  /** Development only: for the "strings updated" toast. */
  live?: { base: string; revision: number };
  /** For the browser's own analytics (plain JSON): the workspace, the app and the switches. Absent when analytics are off. */
  analytics?: ClientAnalytics;
  /**
   * The texts `messages` lacks, from the languages it falls back to (`fallbackOrder`), only the missing ones. Absent when
   * nothing is missing.
   */
  fallback?: Array<{ locale: string; messages: MessageTree }>;
}

/**
 * Where a text missing in `locale` is read from, in order (written down in the README, "When a text is missing"):
 *  1. the language `locale` is a regional variant of, when that is published (`de-ch` falls back to `de`);
 *  2. the app's source language (the manifest's `sourceLanguage`, else the language marked `isSource`), when published.
 * Never `locale` itself, never a language twice. Not found in any of them: the key, as before. Codes as the CDN spells them.
 */
export function fallbackOrder(locale: string, manifest: Pick<Manifest, "sourceLanguage" | "languages">): string[] {
  const asked = cdnLocale(locale);
  const published = new Set(manifest.languages.map((l) => cdnLocale(l.code)));
  const order: string[] = [];
  const base = asked.split("-")[0]!;
  if (base !== asked && published.has(base)) order.push(base);
  const sourceCode = manifest.sourceLanguage ?? manifest.languages.find((l) => l.isSource)?.code;
  const source = sourceCode ? cdnLocale(sourceCode) : undefined;
  if (source && source !== asked && !order.includes(source) && published.has(source)) order.push(source);
  return order;
}

const isLeaf = (node: unknown): boolean => typeof node === "string" || Array.isArray(node);

/** The leaves of `from` that `have` lacks (and none of `skip` has), as a tree; null when there are none. */
function missingFrom(from: MessageTree, have: readonly MessageTree[]): MessageTree | null {
  const out: MessageTree = {};
  let any = false;
  for (const [name, node] of Object.entries(from)) {
    const there = have.map((t) => (t && typeof t === "object" && !Array.isArray(t) ? (t as MessageTree)[name] : undefined));
    if (isLeaf(node)) {
      if (there.every((x) => x === undefined || !isLeaf(x))) {
        out[name] = node!;
        any = true;
      }
      continue;
    }
    const sub = missingFrom(node as MessageTree, there.filter((x): x is MessageTree => !!x && typeof x === "object" && !Array.isArray(x)));
    if (sub) {
      out[name] = sub;
      any = true;
    }
  }
  return any ? out : null;
}

/** What a browser needs to record missing keys for this app. Never a function: it crosses the server/client boundary. */
export interface ClientAnalytics {
  workspaceId: string;
  app: string;
  missingKeys?: boolean;
  endpoint?: string;
}

/** Shared with lefine/next, which passes Next's fetch and lets Next's data cache hold the manifest. */
// `wrap`: lefine/next keys t.rich output for React (react/keyed.ts). lefine/server passes none, so it imports no React
// and works in a Vue, Svelte, Hono or React Native app (framework-support.md).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Wrap = <T extends Translator<any, any>>(t: T) => T;

export function createCore(config: ServerConfig, options: { runtime?: "next"; fetch?: typeof fetch; manifestTtlMs?: number; staleWhileRevalidate?: boolean; shareInFlight?: boolean; wrap?: Wrap } = {}) {
  const { wrap = (t) => t, ...loaderOptions } = options;
  const storage = config.storage ?? (config.snapshot ? snapshotStorage(config.snapshot) : undefined);
  const compiled = new Map<string, MessageTree>();
  // Events go to the edge the texts come from (`cdn`): a local or staging app never reports to production.
  const analytics = resolveAnalytics(onEdge(config.analytics, config.cdn));
  const recorder = analytics?.forApp(config.project);
  // React Native: the AppState the app gave for foreground revalidation also tells us when it leaves the foreground (flush).
  if (analytics && config.revalidateOnForeground) bindLifecycle(analytics, { appState: config.revalidateOnForeground.appState });
  const loader = createStringsLoader({
    analytics,
    copySource: config.storage === undefined && config.snapshot ? "bundle" : "cache",
    project: config.project,
    cdnBaseUrl: config.cdn ?? DEFAULT_CDN_URL,
    storage,
    revalidateOnForeground: config.revalidateOnForeground,
    onUpdate: config.onUpdate,
    onUnpublish: () => compiled.clear(),
    ...loaderOptions,
    fetch: options.fetch,
  });
  const timeZone = config.timeZone ?? "UTC";
  try {
    new Intl.DateTimeFormat("en", { timeZone });
  } catch {
    throw new Error(`lefine: timeZone "${timeZone}" is not one Intl knows. Use an IANA name like "Europe/Istanbul".`);
  }

  /** A locale's texts: the edge's compiled file, or compiled here once per published version. */
  async function messages(locale: string, record = true): Promise<MessageTree> {
    const file = await loader.load(locale, { record });
    const key = `${file.locale}|${file.stamp}`;
    let tree = compiled.get(key);
    if (!tree) {
      tree = file.ir ?? compileMessages(file.texts);
      compiled.set(key, tree);
    }
    return tree;
  }

  /** The trees a missing text is read from, in `fallbackOrder`. A language that cannot be read is skipped, never an error. */
  async function fallbackTrees(locale: string): Promise<Array<{ locale: string; messages: MessageTree }>> {
    let order: string[];
    try {
      // The manifest the load just used: no second read (in Next, no second cache entry).
      order = fallbackOrder(locale, loader.held() ?? (await loader.manifest()));
    } catch {
      return [];
    }
    const out: Array<{ locale: string; messages: MessageTree }> = [];
    for (const other of order) {
      try {
        // Read beside the language asked for: not a load of its own in the analytics.
        out.push({ locale: other, messages: await messages(other, false) });
      } catch {
        // that language is not readable now: the next one, or the key
      }
    }
    return out;
  }

  return {
    timeZone,
    messages,
    /** The analytics of this app (null when off): `flush()` it where the process ends, or bind a lifecycle (lefine/analytics). */
    analytics,
    /** Report that a language was served instead of the one asked for (the app's own fallback), for the fallback numbers. */
    fallback: (from: string, to: string) => recorder?.fallback(from, to),
    /** Check the edge now for the loaded languages (what the foreground listener runs). */
    revalidate: loader.revalidate,
    /** Stop the foreground listener. */
    dispose: loader.dispose,

    /** `const t = await strings.getStrings(locale, "home")`; `t("title")`, `t.rich("terms", { a })`. */
    async getStrings<N extends Namespace | undefined = undefined>(locale: string, namespace?: N): Promise<Translator<KeyOf<N>, N>> {
      const tree = await messages(locale);
      const fallback: FallbackTrees = await fallbackTrees(locale);
      return wrap(createTranslator<N>({ locale, messages: tree, namespace, fallback, timeZone, formats: config.formats, onError: config.onError ?? devOnError(locale), onMissing: recorder ? (ns, key) => recorder.missingKey(ns, key, locale) : undefined }));
    },

    /** For the browser: only these namespaces, as props for `<StringsProvider>` (from a route loader). */
    async load(locale: string, namespaces: readonly string[]): Promise<StringsProps> {
      const tree = await messages(locale);
      const picked: MessageTree = {};
      for (const name of namespaces) if (tree[name] !== undefined) picked[name] = tree[name]!;
      const props: StringsProps = { locale, messages: picked, timeZone, ...(config.formats ? { formats: config.formats } : {}) };
      // Only the texts this language lacks go to the browser, from the first fallback that has them.
      const fallback: NonNullable<StringsProps["fallback"]> = [];
      const covered: MessageTree[] = [picked];
      for (const other of await fallbackTrees(locale)) {
        const from: MessageTree = {};
        for (const name of namespaces) if (other.messages[name] !== undefined) from[name] = other.messages[name]!;
        const missing = missingFrom(from, covered);
        if (missing) {
          fallback.push({ locale: other.locale, messages: missing });
          covered.push(missing);
        }
      }
      if (fallback.length > 0) props.fallback = fallback;
      const browser = clientAnalytics(config);
      if (browser) props.analytics = browser;
      if (process.env.NODE_ENV !== "production") {
        // Development only: the provider tells you when a publish lands (react/dev-toast.ts). A production build drops it.
        const revision = (await loader.manifest()).revision;
        if (typeof revision === "number") props.live = { base: `${(config.cdn ?? DEFAULT_CDN_URL).replace(/\/+$/, "")}/${config.project}`, revision };
      }
      return props;
    },

    /**
     * The source texts of these namespaces as published, not compiled: `{ namespace: { key: "text" } }`, for code
     * that reads texts as data (copy objects merged over defaults). Formatting goes through getStrings / useStrings.
     */
    async texts(locale: string, namespaces: readonly string[]): Promise<Record<string, unknown>> {
      const file = await loader.load(locale);
      const picked: Record<string, unknown> = {};
      for (const name of namespaces) if (file.texts[name] !== undefined) picked[name] = file.texts[name];
      return picked;
    },

    /** The published languages, source first, for a language menu: code (as the CDN spells it), names, flag. */
    async languages(): Promise<Language[]> {
      const list = (await loader.manifest()).languages.map((l) => ({
        code: l.code.toLowerCase(),
        name: l.name ?? l.code,
        nativeName: l.nativeName ?? l.name ?? l.code,
        flagUrl: l.flagUrl ?? null,
        isSource: l.isSource === true,
      }));
      return [...list.filter((l) => l.isSource), ...list.filter((l) => !l.isSource)];
    },
  };
}

export interface Language {
  code: string;
  name: string;
  nativeName: string;
  flagUrl: string | null;
  isSource: boolean;
}

/**
 * `const strings = createStrings({ project: "app_..." })`, once at module scope. The manifest is kept 60 s (the
 * edge's max-age), versioned files for good; a publish shows within a minute. Unknown locales throw.
 */
export function createStrings(config: ServerConfig) {
  // With a snapshot, a render never waits for the edge: what is kept is served and refreshed in the background.
  const { getStrings, load, texts, languages, revalidate, dispose, analytics, fallback } = createCore(config, { manifestTtlMs: 60_000, staleWhileRevalidate: config.snapshot !== undefined });
  return { getStrings, load, texts, languages, revalidate, dispose, analytics, fallback };
}

/** The slice of the config a browser can use: only when analytics are on and the workspace is known. */
function clientAnalytics(config: ServerConfig): ClientAnalytics | undefined {
  const a = onEdge(config.analytics, config.cdn);
  if (a === false || !a?.workspaceId || a.missingKeys === false) return undefined;
  return { workspaceId: a.workspaceId, app: config.project, ...(a.endpoint ? { endpoint: a.endpoint } : {}) };
}
