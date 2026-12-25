# lefine

## 0.12.0

### Minor Changes

- Anonymous SDK analytics, off until you pass `analytics` (`{}` is enough; Strings then takes the workspace from the manifest). Without it nothing is recorded, sent or added to the manifest request. Built once in a framework-free core (`lefine/analytics`). When on, Strings and Content report, in batches of at most one a minute, which keys had no text in which language, cache hits, load time and the platform (OS, app version, device class, language on the manifest request), and Content reads. No device id, no user id, no IP; allow-listed fields. `analytics: false` is the same as leaving it out, `missingKeys`, `perf` and `contentReads` switch one type; the manifest's `analytics` field and an answer of 410 stop it for the session. Recording never awaits, throws or fetches, repeats only raise a count, a failing endpoint backs off 60 s doubling to 1 h, and an analytics error never goes through `onError`. `lefine/react` adds `useLefineAnalytics()` and flushes on page hide; the core loads as its own chunk. `createTranslator` takes `onMissing`. Development records nothing unless `sendInDevelopment: true`. README: privacy section.
- Analytics report to the edge the texts and content come from: with `cdn` (Strings) or `cdnUrl` (Content) set to a local or staging edge, events go to `{cdn}/v1/sdk/events`, never to production. An `endpoint` you set still wins.
- A person's yes is not lost when the wait ends. When asking is on in Lefine, the CLI prints the command for later before it waits, for example `npx lefine strings publish --yes --approval apr_...`. If the terminal closes or an agent stops the run, that command does the same thing, once. `strings publish`, `init --create` and `content push` take `--approval <id>` now. An empty or malformed id is refused before anything is sent. The other commands that ask first print their command too, with `--project`, `--dir`, `--api-url` and `--json` when you used them.
- `lefine init --create "My app"` stops when the workspace already has an app with that name, and says how to connect the folder to it (`npx lefine init --app app_...`, with the `--dir`, `--output`, `--force` and `--json` you used). Before, a second run made a second app. `--new` makes a second app with the same name anyway.
- `lefine doctor` does not call an app clean when it is not. A language that misses texts is a warning with the names of the first ones, and the score is then 99 or less. So a CI job with `--threshold 100` fails while a translation is missing, once the server reports it; with 99 or less one missing text does not fail it. When the server does not say what misses, Coverage reads "no missing keys, translations not checked" (`translationsChecked: false` in `--json`). A new list, "Look at these too", has texts the scan did not see before: in conditions and template strings in JSX, page metadata, state setters and form errors. They are `info` and never lower the score.
- **Changed: `--yes` does not replace a translation any more.** `lefine strings push --yes` and `lefine import --yes` stop before they write anything when a file of a target language would replace a text that is in Lefine, say which ones, and exit 1. Before, they replaced it, also when a person wrote it. Choose one: `--no-overwrite` keeps what Lefine has, the new `--overwrite` lets your file win, as before. A CI job that pushes only the source language, or only new translations, needs no change. A CI job that pushes changed translations needs `--overwrite`.
- A push applies only what it showed. Each namespace is previewed, shown, asked and applied before the next one is looked at, so in a terminal there is one question per namespace. When something in the app changes in between, the push stops and names what went in and what did not; before, it could look again by itself and go on. After a run that failed, the namespaces after it are not tried. A very big file is waited for.
- `lefine strings push --no-overwrite` and `lefine import --no-overwrite` never replace a text that is in Lefine: only new keys and empty texts are filled, and the kept ones are named (`kept` in `--json`). A text a person saves while the push runs is not replaced either. A push that replaces texts says how many first, and how many a person wrote or approved when the server says so (`replaces` in `--json`, the warning on stderr).
- `lefine strings publish` and `lefine strings status` name the languages that still miss texts: "Not live yet: tr misses 1 text of 47: cart.giftWrap". A publish with nothing new says it too. `--json` has the same in `incomplete` (and `notChecked` when the server could not look). The exit code does not change. An older server does not send this, and then nothing new is printed.

### Patch Changes

- `lefine strings push --all`: source texts that wait for a person's yes are no longer a failure. A run that is `partial` with nothing dropped and the step `Changed source texts` waiting prints that step's detail (how many, the first keys, the link), goes on with the other languages and exits 0. In `--json`, that language has `waiting: true` and `detail`. Any other `partial` run still stops the push and exits 1.
- Each language is downloaded once. The loader no longer asks for `messages.ir.json` next to `translations.json` (the same texts, compiled), which doubled the download per language. The verified texts are compiled locally, once per version. A compiled form saved with a device copy or snapshot is still used.
- The workflow lines of `lefine ci trust add` name the source language (`--locale en`). Without it the push takes the language from an old i18n config in the repository, and that can be another one.
- The MCP tool `lefine_import_locale_files` warns first when an import replaces translations that are in Lefine: how many, how many a person wrote or approved, and which. Then it needs the plan id of that dry run (`confirmPlan`).
- A key is never printed. With a line break inside the key (a bad paste), the error text of the request had the whole key in it. Now the CLI takes off spaces and line breaks around a key, refuses a broken one before any call, and says where it came from: `LEFINE_TOKEN`, `--token` or the saved key. A `--token` typed at the wrong place (`--project --token=...`) is not repeated in the error.
- `--json` shows the sign-in code. `lefine login --json` and `lefine init --json` print the address and the code on stderr, so a person can approve the sign-in. Before, the command waited and nobody saw the code. Stdout is one JSON object, also when `init` signs in or installs a package on the way.
- With `--json`, stdout is one JSON object in two more cases. A wrong command line (a missing name, an unknown option) prints `{"ok":false,"code":"ERROR","error":"..."}`, with the same exit code as before. `lefine doctor --json --verbose` no longer mixes the analyzer's log into the JSON. An option with no value before another option (`init --create --json`) is an error, not an app named "--json".
- A workspace without a plan gets the server's own message ("This workspace has no plan yet. Start the trial ..."). Before, the CLI said that Lefine had an internal error and to tell support.
- `lefine strings publish` with nothing new keeps exit code 0 when the server words it in another way ("Nothing to publish: every ..."). "Nothing to publish: no translation is reviewed or approved yet." is still an error.
- The help says when a publish asks a person. With `lefine login`, an API key or a GitHub Actions sign-in, `strings publish` and `content publish` go live at once, unless the person turned asking on in Lefine (Settings › API keys). `init --create`, `strings languages add` and a type change in `content push` follow the same switch. Deletes, removals and `ci trust add` always ask. Only the words changed.
- `lefine strings publish` publishes a release that changes no file. A translation that is the same word as its source text, or a live file that has to be put back, was skipped with "Nothing to publish". Now the server decides. `strings status` names such a release too.
- Safer start of other programs on Windows.

## 0.11.2

### Patch Changes

- People hear about a new version. `lefine` and `lefine mcp` ask the npm registry at most once a day (1.5 s limit, in the background, cached in `~/.lefine/update-check.json`) and say it on the next start: the CLI prints one line on stderr at the end of a command (terminals only); the MCP server prints a line on stderr and adds one sentence to the `instructions` it sends the AI app (or to the first tool result when the app never sends `initialize`), so the app can tell the person to restart it. Nothing is written to stdout. Off in CI, with `LEFINE_NO_UPDATE_CHECK=1` or `NO_UPDATE_NOTIFIER`, and when the registry cannot be reached. A prerelease compares with `next` (or `latest` when that is higher), a stable version with `latest`.
- `lefine setup --local` writes a tagged command, `npx -y lefine@latest mcp` (or `@next` on a prerelease; `npx -y @lefine/mcp@<tag>` when run from `@lefine/mcp`), so every restart asks the registry. An untagged `npx -y lefine mcp` keeps the first copy npx cached, for ever. `lefine setup --doctor` flags such an entry and prints the command that replaces it.
- The end of `lefine setup` says who is signed in and who is not. It asks Claude Code (`claude mcp get lefine`) and Codex (`codex mcp list --json`), lists the sign-in step only for apps that still need it, and for Codex asks "Sign in to Codex now?" and runs `codex mcp login lefine` in the terminal (not with `--yes`, `--json`, or without a terminal). One numbered "Next" list ends with the sentence to try. The JSON report has `signedIn`.

## 0.11.1

### Patch Changes

- The MCP locale import reply says how each text was saved: source-language texts as approved, the other languages as reviewed, not approved. Before, it did not say.

## 0.11.0

### Minor Changes

- `lefine mcp` is a full MCP server. It passes Lefine's remote tools through with a cached tool list (ttl, `--tools-ttl`, served stale when the server is down), turns a 401 into "run `npx @lefine/mcp setup`", and adds local tools: `lefine_project`, `lefine_upload_file`, `lefine_upload_folder`, `lefine_import_locale_files` next to `lefine_find_similar_key` and `lefine_add_key`.
- New flags `--read-only` (also asks the server for `?level=read`), `--toolsets <list>`, `--allow-dir <dir>`, `--tools-ttl <seconds>`, each with an environment variable (`LEFINE_MCP_READ_ONLY`, `LEFINE_MCP_TOOLSETS`, `LEFINE_MCP_ALLOW_DIRS`, `LEFINE_MCP_TOOLS_TTL`).
- Local tools read files only inside the working folder and `--allow-dir` (real paths, no links out, no key folders, 8 MB, type checked against the first bytes). `lefine.ts` and `lefine.config.*` are read as text, never run.

## 0.10.0

### Minor Changes

- `npx lefine setup` is rebuilt as a wizard (@clack/prompts) and covers more apps. It lists the AI apps it finds (pre-selected) and the others you can still pick: Claude Code, Cursor, VS Code, Windsurf, Codex, Gemini CLI, Zed, and Claude Desktop / ChatGPT as steps. "Install with defaults" is one Enter (for you only, can edit, asks before it publishes); "Customize" offers read-only and one project folder. Every app gets a line with the file it changed, then a connection test (a key-less `initialize`; 401 with `resource_metadata` means reachable), then the one click each app needs to sign in (Claude Code: `/mcp`, lefine, Authenticate; Cursor: Settings > MCP > Connect; VS Code: Start; Codex: `codex mcp login lefine`), a "Try:" sentence and `npx lefine setup --remove`.
- New flags: `--readonly` (the URL gets `?level=read`), `--project`, `--list`, `--remove`, `--doctor` (old stdio `lefine` entries, an entry with another URL, `deniedMcpServers`, no `claude` command, server not reachable), `--json`, `--no-backup`, `--no-check`. Without a terminal it prints one JSON object with a `next` command and never waits for a question. An old stdio `lefine` entry, or one with another URL, is now replaced instead of left stale.
- Config paths and formats (JSON, TOML, YAML; macOS, Linux and Windows) come from `add-mcp` 2.6.1 (Apache-2.0, neon-solutions/add-mcp); Claude Code stays on `claude mcp add`, run through the shell on Windows (`claude.cmd`). Claude Desktop's `claude_desktop_config.json` is never written for the remote server (it only starts local ones): setup prints Settings > Connectors > Add custom connector. Backups (`<file>.lefine-backup`) are now owner-only (0600); a config file that is not valid JSON is left as it is (comments are fine).

## 0.9.0

### Minor Changes

- `npx lefine setup` (alias `npx lefine mcp install`) adds Lefine's MCP server to the AI apps on the machine in one command: Claude Code (`claude mcp add --transport http --scope user`), Cursor and VS Code (one `lefine` entry merged into their `mcp.json`, other servers kept, one backup), and Claude Desktop (Connectors, or `--local`). It adds the remote server (`https://dash.lefine.ai/v1/mcp`, OAuth in the app, no key stored); `--local` adds `npx -y lefine mcp` after a device login saved as the profile `mcp`. `--client`, `--yes` and `--print` (show the config, write nothing). If Claude Code says "blocked by enterprise policy" it points at `deniedMcpServers` in `~/.claude/settings.json`; it never edits your settings.
- Profiles: `lefine login --profile <name>` saves the key to `~/.lefine/profiles/<name>.json`, and `LEFINE_PROFILE=<name>` selects it. Your main login is not touched.
- `lefine mcp` run by hand in a terminal prints a two-line hint on stderr (it is the server an AI app starts, and waits for that app) instead of looking frozen.
- React Native: `createStrings({ revalidateOnForeground: { appState: AppState }, onUpdate })` checks the edge when the app returns to the foreground (at most every 15 min, `minIntervalMs`) and fetches a new release of the languages already loaded. `onUpdate({ locale, stamp })` fires once it is in; call `load` again to re-render. `strings.dispose()` stops the listener, `strings.revalidate()` checks now. The `lefine/server` bundle budget in its test went from 9 to 9.5 KB gzip for this (examples/expo shows the pattern). Same shape as `@better-i18n/expo`.

## 0.8.1

### Patch Changes

- `t.rich` handlers are typed from the call: `t.rich("terms", { a: (chunks) => <a>{chunks}</a> })` compiles in strict mode with `useStrings` and `getStrings` (it failed with TS7006 / TS2322 before, because `chunks` was `unknown[]`). `chunks` is now `any[]`; the result type is still `string | T | Array<string | T>`, with T the element the handler returns.
- A build with the Lefine edge down no longer dies on a raw `fetch failed`. With a snapshot (`npx lefine strings snapshot`, `snapshot: ...`) or a device copy the loader serves it and logs ONE warning; with none it throws ONE `EdgeUnreachableError` that says to run `npx lefine strings snapshot`. After a failure with a copy in hand the edge is not asked again for 30 s, so a build does not wait for a timeout per page.
- README quick start: `generateStaticParams` and the root layout move (create-next-app's Cache Components default), and how to build without the edge.

## 0.8.0

### Minor Changes

- `lefine import` reads Transifex and POEditor exports too: Transifex key-value and structured JSON, XLIFF 1.2 (`approved="yes"` lands approved) and 2.0, and PO; POEditor's `json` export and PO. Gettext PO files come in whole (one namespace per file, the msgid kept as the key, dots and all); fuzzy entries (POEditor's "needs review") are left out unless `--include-fuzzy`; two-form plurals become ICU, more forms are reported, not guessed. `--locale` names the language of a file that does not say it (POEditor JSON, an XLIFF with no target language). XLIFF plural groups (`id[0]`, `id[1]`) become one ICU plural.

## 0.7.0

### Minor Changes

- `lefine import <file|folder> --from crowdin|lokalise|phrase` moves a team in from another translation tool in one command: their JSON or XLIFF export, with keys, every language and review state. Signed-off texts (XLIFF `final` / `signed-off` / `approved="yes"`, Phrase `reviewed`) land approved, other translations reviewed, untranslated ones are left out. Plurals in the tools' shapes become ICU; `de-DE` maps to the app's `de` when the app has no region. Crowdin's XLIFF is refused (its ids are numbers, not keys): import its JSON export. A format without review state lands reviewed, or approved with `--state approved`. Needs the API's import `state`.

## 0.6.0

### Minor Changes

- `lefine content pages` finds pages like the API's list: `--slug a,b`, `--status published|changed|not-published|offline|scheduled` in `--locale`, `--where field=value` (repeatable; `field:=json` for a typed value such as `featured:=true`), `--expand author,tags` to show the pages relation fields point at, and `--sort` / `--order`. `--where` and `--expand` need `--type`.

## 0.5.2

### Patch Changes

- The code scan behind `lefine doctor`, `lefine strings missing` and `lefine strings unused` knows lefine's own translators: `useStrings("ns")` (lefine/react), `getStrings(locale, "ns")` and `lefine.getStrings(...)` (lefine/server, lefine/next), and `createTranslator({ namespace })` (lefine/strings). Before, their keys were read without the namespace, so a lefine app saw its keys as missing and unused.

## 0.5.1

### Patch Changes

- The CLI opens a browser only for a person at a terminal: never with `LEFINE_NO_BROWSER=1`, in CI, under a test runner, or when stdout is not a terminal (scripts, pipes). An approval page is opened only when it is a well-formed approval link on the same host as the API the CLI talks to; any other link is printed, not opened. Before, test runs and scripts could open approval links in your browser, including fake or other-server ones.

## 0.5.0

### Minor Changes

- `lefine actions [words] [--module]` searches every action this key can run, in every module (Strings, Content, Studio, Social, connected apps), with each action's input; it asks the server's own search, so a new action needs no CLI release. `lefine run <action> --input <json|@file|->` runs one by its shared name through `/v1/ops`; an action that asks first waits for a person's yes in Lefine (`--approval <id>` reruns an approved one). Server messages no longer end in a double period.
- `lefine content push` keeps content types in your repo: write them in `lefine.config.ts` with `defineContent` (from `lefine/content/config`), and the push shows what would change first. `--dry-run` stops there. A change to an existing type waits for a person's yes in Lefine, and the push never deletes a type. `lefine content types` now writes types for site settings (globals) too.
- Content: render what you publish, safely, in React or Vue.

  - `renderBlocks(blocks, renderers, { schemas })` in `lefine/content`: each section goes to the renderer of its block type. An unknown block throws `UnknownBlockError`, and a block its schema refuses throws `InvalidBlockError`, so a page never loses a section silently. Any schema with `parse()` works (Zod does).
  - `lefine/content/react` and `lefine/content/vue`: `RichText` draws a rich text field with the same tags as Lefine's HTML. Text is escaped, links keep only safe schemes, and anything outside the rich text format throws.
  - `lefine/content/media`: `mediaUrl(project, mediaId, size)` builds the URL of an image or file that an upload field holds (`original`, `thumbnail`, `medium`, `large`). It also works as `RichText`'s `uploadToSrc`.
  - `content.global(type, { locale })` reads a site setting (the footer, the navigation) from the edge, or its draft in preview.
  - `lefine/content/live-preview`: `onDocumentSaved` and, for React, `<RefreshOnSave refresh={router.refresh} />` make a draft page follow Lefine's editor.

## 0.4.1

### Patch Changes

- `LEFINE_NO_BROWSER=1` stops the CLI from opening approval and sign-in pages in a browser; the link is printed as before. For scripts and unattended runs.

## 0.4.0

### Minor Changes

- GitHub Actions sign-in with no stored secret. `lefine ci trust add <owner/name> [--ref main] [--environment] [--level]` lets one repository's runs sign in to an app (a person approves it in Lefine; the repository is held by GitHub's numeric id, found with `gh` or GitHub's API). In a job with `permissions: id-token: write` and no `LEFINE_TOKEN`, every app command asks GitHub for an OIDC token with the audience `lefine:<app id>` and trades it for a key that lasts 15 minutes. `lefine ci trust list` and `remove <id>` manage the trusts. Needs the API's `POST /v1/oidc/github`.

### Patch Changes

- The CLI prints plain text when its output is not a terminal (CI logs, a pipe, a file) or `NO_COLOR` is set; `FORCE_COLOR` turns colors back on. Before, CI logs showed raw escape codes.

## 0.3.0

### Minor Changes

- `lefine content projects | pages | page <id> | publish <id>`: the Content module from the CLI, through the same actions as the MCP server. `pages` filters by `--type`, `--search` and `--missing <locale>` (pages that still need that language). `publish` is bound to the version it shows; a person approves it in Lefine, and the CLI opens the page and waits (`--approval <id>` reruns an approved one). A workspace without Content says so.

## 0.2.0

### Minor Changes

- `lefine strings push --all [folder]` pushes every language file in a folder: the source language first, so the keys exist, then each language of the app. It reads `de.json` files (what `pull` writes, next-intl's `messages/de.json`) and i18next's `de/common.json` folders. A file for a language the app does not have is skipped with a note. `--locale <code>` with a target language sets that language's translations; the preview now says when a language file names keys Lefine does not have yet.

## 0.1.1

### Patch Changes

- `lefine strings publish` no longer says "Published." when the publish failed. When the CDN check fails, Lefine puts the previous release back, so the CLI now prints "The publish failed" with Lefine's reason, and `--json` gives `published: false`. The exit code is still 1.
- `lefine init` in a Next.js app: `<html lang>` follows the locale, and Arabic, Hebrew, Persian, Urdu and other right-to-left languages get `dir="rtl"`. create-next-app's `app/layout.tsx` (which said `lang="en"` for every language) moves into `app/[locale]/layout.tsx` with its fonts, CSS and metadata. A root layout of your own is kept, and init says what to move. A Vue, Svelte or plain JS app is no longer called React, and init names the guide for the next step.
- `lefine init` in a Next.js app: `next dev` no longer prints `Error: Route "/[locale]": Next.js encountered URL data`. `app/[locale]/layout.tsx` is now the root layout, as in Next's i18n guide: init removes create-next-app's `app/layout.tsx` and `app/page.tsx` after moving their `<html>`, fonts and CSS, so `locale` is a root param (Next 16.3+ with Partial Prefetching only lets root params be read outside `<Suspense>`). The locale layout sends an unknown locale to `notFound()`, and `app/not-found.tsx` no longer renders its own `<html>` (it nested inside Next's and broke hydration).
- `lefine strings types` writes `lefine-strings.d.ts` beside `lefine.ts`: `src/` in a Vite or TanStack Start app, where `init` puts `src/lefine.ts`. At the project root, Vite's `tsconfig.app.json` (`"include": ["src"]`) never read the file, so keys were not checked. `-o` still sets the path.
- Typed keys now reach `useStrings` (`lefine/react`) and `getStrings` (`lefine/next`, `lefine/server`) in an app that never imports `lefine/strings` itself. These entries take their types through `lefine/strings`, so the `declare module "lefine/strings"` block of `lefine-strings.d.ts` applies, also in files written by lefine 0.1.0. `lefine/strings` now also exports the `KeyOf` and `Namespace` types.
- `lefine strings types`: keys are now checked in apps that use only `lefine/next` and `lefine/react`. The generated `lefine-strings.d.ts` imports `lefine/strings`, so its `declare module "lefine/strings"` block applies. Before, an app that never imported `lefine/strings` itself got no key checks at all: `useStrings("nav")("anything")` compiled. Run the command again to get the fixed file.

## 0.1.0

### Minor Changes

- First release of `lefine`: one package for Lefine. `lefine/strings` (an ICU runtime under 2 KB gzip, our own parser and formatter), `lefine/content` (published Lefine Content from the edge, typed by `lefine content types`), `lefine/next` (App Router: locale proxy, navigation, server strings, metadata, revalidate on publish), `lefine/react` (provider and hooks), `lefine/compile` (server and build only), and the `lefine` CLI. No runtime dependencies; Next.js, React and TypeScript are optional peers.
