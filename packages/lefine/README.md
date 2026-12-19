# lefine

Strings and content from Lefine for your app. No runtime dependencies.

```sh
npm i lefine && npx lefine init          # signs in, picks the app, writes lefine.ts with its id
```

```tsx
// proxy.ts
import { lefine } from "./lefine";
export default lefine.proxy;
export const config = { matcher: ["/((?!api|_next|_vercel|.*\\..*).*)"] };

// app/[locale]/layout.tsx  <- this is the ROOT layout: move <html> and <body> here and delete app/layout.tsx
// and app/page.tsx (`npx lefine init` does the move for a fresh create-next-app).
import { notFound } from "next/navigation";
import { lefine } from "../../lefine";

// Required with Cache Components (create-next-app's default): without it `next build` stops with
// "A required root parameter (locale) was not provided in generateStaticParams for /[locale]".
export const generateStaticParams = () => lefine.locales.map((locale) => ({ locale }));

export default async function LocaleLayout({ children, params }: { children: React.ReactNode; params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!lefine.locales.includes(locale)) notFound();
  return (
    <html lang={locale}>
      <body>
        <lefine.Provider locale={locale} namespaces={["nav"]}>{children}</lefine.Provider>
      </body>
    </html>
  );
}

// app/[locale]/page.tsx
const t = await lefine.getStrings(locale, "home");     // t("title"); t.rich("terms", { a: (chunks) => <a href="/terms">{chunks}</a> })

// a client component
const t = useStrings("nav");             // import { useStrings } from "lefine/react"; Link from "lefine/next/link"
```

`next build` needs the edge (`cdn.lefine.ai`) for the texts. To build when it is away, run `npx lefine strings snapshot`
first and pass the file: `createLefine({ ..., snapshot })` (`import snapshot from "./lefine-snapshot.json"`). With a
snapshot, an edge that is down logs one warning and the build uses the snapshot; without one, the build stops with one
error that says so.

| Import | What | Size (gzip) |
|---|---|---|
| `lefine/next` | `createLefine`: `proxy`, `getStrings`, `Provider`, `alternates`, `revalidate`, `locales` | server |
| `lefine/next/content` | `createNextContent`: Content under Next's cache, expired by the publish webhook; draft mode routes and `get()` | server |
| `lefine/next/link` | `Link` that keeps the locale (Next.js) | client |
| `lefine/server` | `createStrings`: `getStrings`, `load`, for TanStack Start and any React SSR | server |
| `lefine/react` | `useStrings`, `StringsProvider` (any React) | 1.7 KB |
| `lefine/strings` | `createTranslator`, `format`, for any runtime | 1.2 KB |
| `lefine/content` | `createContentClient` for Lefine Content (`list`, `get`, `global`); `renderBlocks` (throws on an unknown or invalid block) | 4.8 KB |
| `lefine/content/react` | `RichText`: a rich text field as React, the same tags as Lefine's HTML (closed node set, safe links) | client |
| `lefine/content/vue` | `RichText`: a rich text field as Vue 3, the same tags as `lefine/content/react` | client |
| `lefine/content/media` | `mediaUrl(project, mediaId, size)`: the edge URL of an image or file an upload field holds | 0.2 KB |
| `lefine/content/config` | `defineContent`: content types in your repo, for `npx lefine content push` (diff first, never deletes) | build |
| `lefine/content/live-preview` | `onDocumentSaved`, `ready`: follow Lefine's editor on a draft page; `/react`: `<RefreshOnSave refresh={router.refresh} />` | client |
| `lefine/analytics` | The anonymous analytics core (no React): `createAnalytics`, `resolveAnalytics`, `bindLifecycle`, `platformFromReactNative`. Strings and Content use it for you | 2.5 KB |
| `lefine/compile` | `compile`, `compileMessages` (server, build) | server |
| `npx lefine` | `init`, `setup` (add Lefine to Claude Code, Cursor, VS Code, Windsurf, Codex, Gemini CLI, Zed; `--list`, `--remove`, `--doctor`), `login`, `doctor`, `apps`, `strings` (`pull`, `push`, `check`, `unused`, `missing`, `publish`, `status`, `types`, `snapshot`, `keys`, `runs`, `languages`), `import`, `migrate`, `content` (`projects`, `pages`, `page`, `publish`, `push`, `types`), `actions`, `run`, `ci trust`, `mcp`. Start with `npx lefine init` | CLI |

## When a text is missing

A key with no text in the language asked for shows a text from another published language, never the key. The order:

1. the language asked for;
2. the language it is a regional variant of, when that is published (`de-CH` falls back to `de`);
3. the app's source language (the manifest's `sourceLanguage`).

The text is formatted in the language it came from (its plural rules). The key shows only when no language has the text.
The miss still counts: `onError` gets `MISSING_MESSAGE` and the dashboard's missing keys list it for the language asked for.
The browser gets only the fallback texts its language lacks (`fallback` in the provider's props), not the whole source file.

## Privacy: anonymous analytics (on, one switch to turn it off)

Strings and Content report, in batches, what the Lefine dashboard shows you: **which keys had no text in which language** (as real
apps saw them), cache hits and misses, load time, which language was served instead of the one asked for, the platform, and which
content types and entries are read. It is written once, in `lefine/analytics` (no React import); `lefine/react`, `lefine/next` and
React Native only add a thin hook. Numbers are client-reported, never proof.

**Sent:** the key (the app's own text id, cut at 128 characters), its namespace and language, load time in ms, cache result,
OS family and major version (`ios/18`), the app's version, device class (`phone`, `tablet`, `desktop`), the device language, the SDK
version, and a random number 0 to 9999 made up for the session. **Never sent:** a device id, a user id, cookies, text a person typed,
or an IP address (the edge keeps a country code, nothing finer). Every field is allow-listed or pattern-checked and clipped on the
edge too. The browser request is `POST https://cdn.lefine.ai/v1/sdk/events` (`text/plain`, no key, no preflight); with `cdn` set
(a local or staging edge) it goes to `{cdn}/v1/sdk/events` instead, never to production.

```ts
createStrings({ project: "app_...", analytics: { workspaceId: "ws_..." } });                       // on once the workspace is named
createStrings({ project: "app_...", analytics: { workspaceId: "ws_...", missingKeys: false } });   // one type off: missingKeys, perf
createStrings({ project: "app_...", analytics: false });                                           // all off: nothing recorded, nothing added to the manifest request
createContentClient({ workspaceId: "ws_...", projectId: "prj_...", analytics: { contentReads: false } });
```

How it stays quiet (each rule has a test): recording is a synchronous write that never awaits, throws, fetches or calls a loader; a
repeat only raises a count (200 events a batch, 2,000 distinct per session); at most one flush a minute (plus page hide, never twice
in 5 s); a failing endpoint backs off 60 s doubling to 1 h and a batch is dropped after 2 failures; an answer of 410 or
`analytics.enabled: false` in the manifest stops it for the session; an analytics error never goes through your `onError`. Development
(`NODE_ENV=development`) records nothing unless `sendInDevelopment: true`. The workspace can also switch it off for everyone.

Frameworks: in a browser, `<StringsProvider>` flushes on page hide (a beacon) and `useLefineAnalytics()` gives `flush()` and `stop()`.
In React Native the `appState` you give `revalidateOnForeground` also flushes when the app goes to the background; add
`...platformFromReactNative(Platform)` to `analytics` (OS and device class cannot be read from a global there). In a Next.js
app, `lefine.Provider` hands the browser the workspace and app id (plain JSON); the server records its own renders.

## Content in Next.js: cache, publish and draft mode

```ts
// content.ts
import { createNextContent } from "lefine/next/content";
export const content = createNextContent({
  workspaceId: "ws_...", projectId: "prj_...",
  preview: { key: process.env.LEFINE_PREVIEW_KEY! }, // draft mode only; a content:read-only key, server only
});

// app/api/lefine/route.ts: the same webhook as strings. Add it in Lefine for content.entry.published and .unpublished.
export { POST } from "./handler"; // export const POST = lefine.revalidate

// app/api/lefine/draft/route.ts           ->  export const GET = content.draft.enable;   (?secret=LEFINE_PREVIEW_SECRET&redirect=/blog/x)
// app/api/lefine/draft/disable/route.ts   ->  export const GET = content.draft.disable;

// a page
const posts = await (await content.get()).list("post", { locale });   // drafts in draft mode, published otherwise
// on a draft page: <RefreshOnSave refresh={router.refresh} /> from "lefine/content/live-preview/react"
```

Two keys, two jobs:

- `LEFINE_PREVIEW_KEY` must be a key with the `content:read` scope **only**. Draft mode never writes, so do not reuse your app's broad or publish key here.
- `LEFINE_PREVIEW_SECRET` is a long random string you choose. It travels in the enable URL (`?secret=`), so it lands in access logs and browser history. Give it to editors only, and rotate it when someone leaves. The enable route is a GET; a POST variant is not built.
