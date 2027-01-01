# @lefine/cli

Lefine from the terminal. Sign in, then pull, push, check and publish your app strings.

## Install

Needs Node 20 or newer.

```sh
npm install --global @lefine/cli     # or: pnpm add -g @lefine/cli
yarn global add @lefine/cli          # or: bun add -g @lefine/cli
npx @lefine/cli --help               # no install
```

This gives you the `lefine` command.

## Sign in

```sh
lefine login
```

The CLI prints a short code and a link, and tries to open your browser. Open the link, check the code, and pick the workspace and the access you want to give. It works over SSH and in containers, because nothing listens on your machine.

- `lefine login --no-browser` prints the link and does not try to open it.
- `lefine login --token lfn_...` saves an access key you created in Settings, API keys.
- `lefine login --api-url <url>` signs in to another server.
- `lefine login --profile <name>` saves the key as a separate profile; use it with `LEFINE_PROFILE=<name>`.
- `lefine whoami` shows who you are, the workspace, and what the key may do.
- `lefine logout` removes the saved key from this machine.

The key is saved in `~/.lefine/credentials.json`. The folder is private to you (mode 0700) and so is the file (mode 0600). A saved key is only ever sent to the server it was saved for. If `--api-url` or `LEFINE_API_URL` points somewhere else, the CLI stops and tells you to log in again for that server.

## Start here: `lefine init`

```sh
cd my-next-app
lefine init
```
Signs you in if needed, asks which app this folder is, installs `lefine`, and writes `lefine.ts` plus a first translated page. It works for Next.js and TanStack Start. After this, every command below finds the app from `lefine.ts`, so you do not pass `-p`.

- `--app <id|slug>` picks the app without the question (CI).
- `--create <name>` makes a new Strings app first (`--source-locale`, default `en`; `--languages de,pt-BR`) and writes `lefine.ts` for it. If asking is on in Lefine, a person approves the new app there; the CLI prints the link and waits. When the workspace already has an app with that name it stops and names it; `--new` makes a second one anyway. It never replaces an existing `lefine.ts`, and it makes a Strings app only: a Content project is made in Lefine or with the server's `content.projects.create`.
- `-d <path>` is the app's folder, `-o <path>` is where `lefine.ts` goes.
- `--force` replaces an existing `lefine.ts` (never your pages). `--no-install` leaves `package.json` alone.

`lefine apps` lists your workspace's apps with their ids (`app_...`).

## Which project does a command mean?

| Command | Flag | Takes |
| --- | --- | --- |
| `init` | `--app` | an app id or slug |
| `strings ...`, `doctor`, `import`, `ci trust` | `-p, --project` | an app id (`app_...`). `workspace/app` still works as an alias |
| `content ...` | `-p, --project` | a Content project id or slug (can be left out when the workspace has one) |

Without `-p`, the app comes from `lefine.ts` in the current folder, then from `i18n.config.ts` (older projects). Add `-d <path>` to use another folder. The app must belong to the workspace of your key, or the CLI stops before it changes anything.

## Check your code

```sh
lefine doctor
```
One report and a score from 0 to 100: hard-coded text in your code, texts that break, missing keys, unused keys and languages that miss texts. "Look at these too" lists texts that are only likely ones (in a condition, page metadata, a form error); they take no points off. `--threshold <score>` fails under that score (default 70). With `--threshold 100` a missing translation fails it. `--verbose` shows every finding.

## Strings

All strings commands except `pull` take `--json` for machine-readable output.

```sh
lefine strings status
```
Shows the live version, how many changes are waiting to be published, and the last CDN check.

```sh
lefine strings pull -o ./locales
```
Downloads the published translations to JSON files. Each file is checked against the sha256 in the manifest, and an empty file is never written. A second pull only downloads the locales that changed (`--force` downloads all). `-l en,de` picks locales, `--since 12` lists what changed since revision 12, `--cdn-url` reads from another CDN.

```sh
lefine strings push
```
Reads your source file (`<output>/<default locale>.json`, shaped `{ "namespace": { "key": "text" } }`), shows what would change, and asks before it applies. The file can also be YAML, XLIFF, Android XML or `.properties` (`--namespace` names it). `--file <path>` and `--locale <code>` pick another file or language. `--all [folder]` pushes every language file, source first. Each namespace is shown, asked and applied on its own; when something in the app changes in between, the push stops and says what went in. Add `--yes` to apply without asking. `--yes` does not replace a translation that is in Lefine: the push stops before it writes anything and exits 1. Then choose: `--no-overwrite` keeps every text Lefine has (only new keys and empty texts are filled, and it says which ones it kept), `--overwrite` lets your file win. A changed source text goes on with `--yes`. It can wait for a person's yes in Lefine: the push prints how many and the link, goes on with the other languages and exits 0 (`--json` says `waiting: true` with the same text). A dropped key still exits 1. What a push replaces is said first (with `--json`: on stderr, and as `replaces` in the result). A translation that is the source text unchanged (three words or more) is left out and named, because it is often a text nobody translated. If it is right as it is, like a company name, add `--include-same`.

```sh
lefine strings check
```
Runs the server checks (placeholders, ICU plurals, markup) and scans your code for keys missing from the source file. Problems are grouped by key. A plain text in an object (`{ label: "Pricing" }`) is not one of them.

```sh
lefine strings unused
lefine strings missing
```
`unused` lists keys in Lefine that your code never uses. `--ci` exits 1 when there is one, `--delete` removes them after a person approves it in Lefine. When a file or folder cannot be read, or a file has a syntax error, it says which one, lists no key as unused and deletes nothing. `missing` lists names in your code that have no key in Lefine. A text in an object that can be a key or a plain text is "not sure", and does not change the exit code. Both take `--namespace <name>`.

```sh
lefine strings publish
```
Publishes and waits until every locale is read back from the CDN. It goes live at once, unless you turned asking on in Lefine (Settings › API keys): then the CLI opens the approval page and waits for a yes. `--yes` only skips the question in the terminal. Before it waits, it prints the command for later: the same one with `--approval <id>`. Run that if the wait was stopped; it publishes once. After a publish it names the languages that still miss texts ("Not live yet"); that does not change the exit code. It also says what a visitor sees there: the source text, or the key's name when "Fill missing translations with the source language" is off for the app. Turn it on in Lefine, or with `npx lefine run strings.apps.setCdnFallback --input '{"appId":"app_...","enabled":true}'`, and publish again.

```sh
lefine strings keys list
lefine strings keys create common.hello --text "Hello"
lefine strings keys delete common.hello
```
List keys (`--namespace`, `--search`, `--locale`, `--limit`, `--all`), add a key (`--text`, `--description`), or delete keys by `namespace.key` or id. A delete needs a person's approval in Lefine. `--approval <id>` runs one that was already approved.

```sh
lefine strings runs [id]
```
Recent syncs, imports and publishes, or one run with its steps. `--kind` and `--limit` filter.

```sh
lefine strings languages add de
```
Adds a language to the app. If asking is on in Lefine, a person approves it there first.

```sh
lefine strings languages remove de
```
Removes a language and deletes its translations. It shows how many translations go, asks you first (`-y` skips that question), and a person still approves in Lefine. Lefine cannot undo it. The next publish takes the language off the CDN.

```sh
lefine strings types
```
Writes `lefine-strings.d.ts` with every key of the app and its source text, including keys added in Lefine that are not published yet. With next-intl or use-intl in your `package.json` (also through `@better-i18n/next` or `@better-i18n/use-intl`), the file registers itself, so `useTranslations("common")("hello", { name })` checks the key and its arguments. `--binding next-intl|use-intl|@lefine/strings|none` overrides the guess, `-o <file.d.ts>` writes elsewhere. Keep the file inside your tsconfig `include` and run the command again after keys change. Needs `strings:read`.

```sh
lefine strings snapshot
```
Writes the published texts to `lefine-snapshot.json` for `createLefine({ snapshot })`, so the first request after a deploy is served from it. `-o` writes elsewhere.

## Move in and migrate

```sh
lefine import ./export --from crowdin
```
Moves in from Crowdin, Lokalise, Phrase, Transifex or POEditor: their export (a file or folder of JSON, XLIFF or PO) with keys, translations and review state. `--from` is required. `--locale` sets the language of a file that does not say it, `--include-fuzzy` brings in fuzzy PO entries as reviewed, `--namespace` is for keys with no dot (default `common`), `--state reviewed|approved` is for formats with no review state. Add `--yes` to apply without asking. As with `strings push`, `--yes` stops at a translation it would replace: `--no-overwrite` keeps every text Lefine already has, `--overwrite` replaces them. `--include-same` works as in `strings push`.

```sh
lefine migrate ./src
lefine migrate ./src --write
```
Moves next-intl and `@better-i18n` code to lefine. It rewrites the calls that map one to one. A call it cannot move safely stays as it is, with its import, and is listed with its line: your own hooks, shadowed names and comments are never touched, and a second run changes nothing. It is a dry run unless you pass `--write`. `--lefine-import <path>` sets where your `lefine.ts` is imported from (default `@/lefine`).

## Content

All content commands take `-p <id|slug>`, `--api-url` and `--json`.

```sh
lefine content projects
lefine content pages --type post --status published
lefine content page <id>
```
`projects` lists your Content projects with their ids and languages. `pages` lists a project's pages, newest first, with what is live in each language. Filters: `--type`, `--search`, `--missing <locale>`, `--slug`, `--status`, `--locale`, `--where field=value` (repeat for more), `--expand`, `--sort`, `--order`, `--limit`, `--all`. `page` shows one page with its languages and data.

```sh
lefine content publish <id>
```
Publishes a page's latest version. It goes live at once, unless you turned asking on in Lefine (Settings › API keys). `--locales de,fr` limits the languages.

```sh
lefine content push
```
Makes Lefine's content types match your `lefine.config.ts`. It shows the diff first and never deletes. If asking is on in Lefine, a person approves a type change there. `--dry-run` shows the diff and stops, `-c <path>` picks another config.

```sh
lefine content types
```
Writes `lefine-content.ts`: one TypeScript type per content type of your Content project, plus the project's ids and languages, for `lefine/content` (from the `lefine` package). Run it again after you change a content type. Needs a key with `content:read`.

## Actions

Every module (strings, content, studio, social, integrations) exposes its operations as named actions.

```sh
lefine actions publish --module strings
lefine run strings.status --input '{}'
```
`actions` searches the actions your key can run: name, what it does, its input. `run <action>` runs one. `--input` is JSON, `@file.json`, or `-` for stdin. An action that asks first waits for a person's yes in Lefine. `--approval <id>` runs one that was already approved.

## CI sign-in without a secret

```sh
lefine ci trust add acme/web --ref main
lefine ci trust list
lefine ci trust remove <id>
```
Lets a GitHub repository sign in to the app from GitHub Actions with no stored secret. A person approves `add` in Lefine. `--ref`, `--environment` and `--level read|write|publish` narrow it. `list` shows trusted repositories, `remove` stops one.

## MCP

```sh
npx lefine setup
```
Adds Lefine to the AI apps on this machine. It asks which apps (the ones it finds are pre-selected), then "Install with defaults" (for you only, can edit, asks before it publishes) or "Customize" (read-only, one project folder). It adds the remote server `https://dash.lefine.ai/v1/mcp`, checks that the server answers, and prints the one click each app needs to sign in (Claude Code: `/mcp`, pick lefine, Authenticate; Cursor: Settings > MCP > Connect; VS Code: Start). You pick the workspace in the browser; no key is stored. `lefine mcp install` and `npx @lefine/mcp` do the same.

Apps: Claude Code, Cursor, VS Code, Windsurf, Codex, Gemini CLI, Zed. Claude Desktop and ChatGPT take remote servers in their own settings (Settings > Connectors > Add custom connector), so for them setup prints the steps and writes no file.

| Flag | What it does |
|---|---|
| `--yes` | Every app found, no questions |
| `--client <name...>` | Only these: `claude-code`, `cursor`, `vscode`, `windsurf`, `codex`, `gemini-cli`, `zed`, `claude-desktop`, `chatgpt` |
| `--readonly` | Read-only: the URL gets `?level=read` |
| `--project` | Write the config for this folder only |
| `--list` | Where Lefine is set up |
| `--remove` | Take it out again (no questions, no tour) |
| `--doctor` | Old stdio `lefine` entries, a blocked `deniedMcpServers`, no `claude` command, server not reachable |
| `--print` | Show the config for each app, change nothing |
| `--no-backup`, `--no-check` | Skip the backup, skip the connection test |
| `--json` | One JSON object with a `next` command. This is also the default without a terminal, and nothing then waits for a question |

- Claude Code: runs `claude mcp add --transport http --scope user lefine <url>` (on Windows through the shell, because `claude` is often `claude.cmd`). If it says "blocked by enterprise policy", look for `lefine` in `deniedMcpServers` in `~/.claude/settings.json` (or a policy from your admin) and remove it. Setup never edits your settings.
- The other apps: one `lefine` entry is merged into each app's MCP config (paths and formats come from [add-mcp](https://github.com/neon-solutions/add-mcp), Apache-2.0). Other servers stay; comments in a JSON file stay; a file that is not valid JSON is left alone. The file is copied once to `<file>.lefine-backup`, readable by you only (the backup may hold other servers' keys).
- `--local` adds the stdio server (`npx -y lefine mcp`) instead. It signs in first (browser device code) and saves the key as the profile `mcp` (`~/.lefine/profiles/mcp.json`), selected by `LEFINE_PROFILE=mcp` in the app's config, so the key is not in the config file. Your own login stays as it is.
- The connection test sends `initialize` without a key; a Lefine server answers 401 with `resource_metadata`, which counts as reachable.

```sh
lefine mcp
```
The local MCP server itself (stdio). An AI app starts it; run by hand in a terminal it prints a hint and waits.

## CI

Do not run `lefine login` in CI. Create an access key in Settings, API keys, store it as a secret, and pass it as `LEFINE_TOKEN`. Anything that changes data needs `--yes` there, because nobody can answer a question.

```yaml
- run: npx @lefine/cli strings push --yes --locale en # your app's source language
  env:
    LEFINE_TOKEN: ${{ secrets.LEFINE_TOKEN }}
- run: npx @lefine/cli strings publish --yes
  env:
    LEFINE_TOKEN: ${{ secrets.LEFINE_TOKEN }}
```

If CI also pushes translations (`--all`, or `--locale de`) and your files should win over what people write in Lefine, add `--overwrite`. Without it the job fails when a translation would be replaced, and says so.

`LEFINE_TOKEN` wins over a saved key. Give the key only the access the job needs: read to check and pull, write to push, publish to publish.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | It worked. For `publish`: every locale is verified on the CDN. Nothing to push or publish is also `0`. |
| `1` | It did not work: not signed in, wrong workspace, missing access, a failed request, a `check` that found problems, a `publish` that is not verified on the CDN, or `push`/`publish` without `--yes` where nobody can answer. |

## Settings

| Setting | Default |
| --- | --- |
| `--api-url`, `LEFINE_API_URL` | `https://dash.lefine.ai` |
| `--cdn-url`, `LEFINE_CDN_URL` (pull) | `https://cdn.lefine.ai` |
| `LEFINE_TOKEN` | the key saved by `lefine login` |
| `LEFINE_PROFILE` | use `~/.lefine/profiles/<name>.json` (made by `lefine login --profile <name>`) instead of your main login |
| `LEFINE_HOME` | `~/.lefine` |

The CLI does not read these from `.env` files in your project, so a cloned repository cannot point your key at another server.

## License

MIT
