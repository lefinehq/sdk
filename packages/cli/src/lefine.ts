#!/usr/bin/env node
/**
 * Lefine CLI (`lefine`). Separate entry from `better-i18n`, which keeps
 * working exactly as before for existing Better users.
 */

import { Option, program, type Command } from "commander";
import { readFileSync } from "node:fs";
import { loginCommand, logoutCommand, whoamiCommand } from "./lefine/auth-commands.js";
import { resolveLefineAuth } from "./lefine/credentials.js";
import { actionsCommand, runCommand } from "./lefine/actions-commands.js";
import { checkApprovalOption } from "./lefine/approval-option.js";
import { importCommand } from "./lefine/import-command.js";
import { ciTrustAddCommand, ciTrustListCommand, ciTrustRemoveCommand } from "./lefine/ci-commands.js";
import { contentPageCommand, contentPagesCommand, contentProjectsCommand, contentPublishCommand } from "./lefine/content-manage.js";
import { contentTypesCommand } from "./lefine/content-types.js";
import { contentPushCommand } from "./lefine/content-push.js";
import { initCommand } from "./lefine/init-command.js";
import { jsonUsageErrors } from "./lefine/json-usage.js";
import { runBridge } from "./lefine/mcp-bridge.js";
import { MCP_ABOUT, resolveMcpOptions } from "./lefine/mcp-config.js";
import { allowedRoots } from "./lefine/mcp-paths.js";
import { migrateCommand } from "./lefine/migrate.js";
import { MCP_HINT, setupCommand, type SetupOptions } from "./lefine/setup-command.js";
import { aiNotice, cachedUpdate, cliNotice, hostPackage, refreshUpdate, serverNotice, setHost } from "./lefine/update-check.js";

import {
  stringsCheckCommand,
  stringsPublishCommand,
  stringsPullCommand,
  stringsPushCommand,
  stringsStatusCommand,
  stringsTypesCommand,
} from "./lefine/strings-commands.js";
import { stringsMissingCommand, stringsUnusedCommand } from "./lefine/strings-usage.js";
import { lefineDoctorCommand } from "./lefine/doctor-command.js";
import { stringsSnapshotCommand } from "./lefine/strings-snapshot.js";
import { appsCommand, keysCreateCommand, keysDeleteCommand, keysListCommand, languagesAddCommand, languagesRemoveCommand, runsCommand } from "./lefine/strings-manage.js";

/* No project env-file loading here, on purpose: a cloned project must not be
   able to set LEFINE_API_URL or LEFINE_TOKEN and redirect the user's key. */

/* The version of the package this file runs from (`dist/lefine.js` sits one
   level under the package root). Read at run time so it works on Node
   without JSON import attributes. */
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf-8")) as { name: string; version: string };
// The source is shared with the Better CLI: only a Lefine package name is used for the update check and the config tag.
setHost({ name: pkg.name === "lefine" || pkg.name.startsWith("@lefine/") ? pkg.name : "lefine", version: pkg.version });

/* "A newer version is out" (update-check.ts). The CLI says it once, at the end of a command, on stderr, and only for
   a person at a terminal. The MCP server has its own (below): stdout there is the protocol. */
const serverRun = process.argv[2] === "mcp" && process.argv[3] !== "install";
if (!serverRun && process.stderr.isTTY) {
  const host = hostPackage();
  const known = cachedUpdate(host);
  if (known) process.once("exit", () => process.stderr.write(`\n${cliNotice(known)}\n`));
  void refreshUpdate(host);
}

program
  .name("lefine")
  .description("Lefine from the terminal: sign in, then push, check, publish and pull your strings")
  .version(pkg.version);
jsonUsageErrors(program);
checkApprovalOption(program);

program
  .command("login")
  .description("Sign in through the browser (device code, works over SSH)")
  .option("--token <key>", "Use an access key (lfn_...) instead of the browser")
  .option("--no-browser", "Do not try to open the browser")
  .option("--profile <name>", "Save the key as ~/.lefine/profiles/<name>.json (select it with LEFINE_PROFILE=<name>), not as your main login")
  .option("--api-url <url>", "API origin (default: LEFINE_API_URL or https://dash.lefine.ai)")
  .option("--json", "Machine-readable output")
  .action((options) => loginCommand(options));

program
  .command("init")
  .description("Sign in, pick the app, install lefine, and write lefine.ts plus a first translated page for Next or TanStack Start")
  .option("--app <id|slug>", "The app, without the question (CI)")
  .option("--create <name>", "Create a new Strings app with this name first. Asks a person first if asking is on in Lefine")
  .option("--new", "With --create: make the app even when one has this name")
  .option("--approval <id>", "With --create: use the yes a person already gave (the waiting run prints this command)")
  .option("--source-locale <tag>", "With --create: the source language (default: en)")
  .option("--languages <tags>", "With --create: target languages, comma separated (e.g. de,pt-BR)")
  .option("-d, --dir <path>", "The app's directory")
  .option("-o, --output <path>", "Where lefine.ts goes (default: the framework's place)")
  .option("--force", "Replace an existing lefine.ts (never your pages)")
  .option("--no-install", "Do not add lefine to package.json")
  .option("--api-url <url>", "API origin")
  .option("--json", "Machine-readable output")
  .action((options) => initCommand(options));

program
  .command("logout")
  .description("Remove the saved key from this machine")
  .option("--json", "Machine-readable output")
  .action(logoutCommand);

program
  .command("whoami")
  .description("Show who you are signed in as")
  .option("--api-url <url>", "API origin")
  .option("--json", "Machine-readable output")
  .action(whoamiCommand);

const strings = program.command("strings").description("Your app's strings: pull, push, check, unused, missing, publish, status, types, keys, runs, languages");

const projectOptions = (cmd: ReturnType<typeof program.command>) =>
  cmd
    .option("-p, --project <app-id>", "The app's id, app_... (default: from lefine.ts or i18n.config.ts). workspace/app also works, as an alias")
    .option("-d, --dir <path>", "Directory with the config and code")
    .option("--api-url <url>", "API origin")
    .option("--json", "Machine-readable output");

projectOptions(program.command("doctor").description("One report and a 0-100 score: hard-coded text in the code, texts that break, missing and unused keys"))
  .option("--threshold <score>", "Fail under this score (default 70). With 100, a missing translation fails it")
  .option("--verbose", "Show every finding")
  .action((options) => lefineDoctorCommand(options));

strings
  .command("pull")
  .description("Download translations from the CDN to local JSON files")
  .option("-p, --project <app-id>", "The app's id, app_... (default: from lefine.ts, else i18n.config.ts). workspace/app also works, as an alias")
  .option("-o, --output <path>", "Output directory (default: ./locales)")
  .option("-l, --locales <codes>", "Comma-separated locale codes (default: all)")
  .option("-d, --dir <path>", "Directory with the config")
  .option("--cdn-url <url>", "CDN origin (default: LEFINE_CDN_URL or https://cdn.lefine.ai)")
  .option("--since <revision>", "List what changed since this revision first")
  .option("--force", "Download every locale even when it is unchanged since the last pull")
  .option("--verbose", "Show detail per locale")
  .option("--json", "Machine-readable output")
  .action(stringsPullCommand);

projectOptions(strings.command("push").description("Show what would change, then push the source file (or translations) to Lefine"))
  .option("--file <path>", "Source locale file: JSON, YAML, XLIFF, Android XML or .properties (default: <output>/<default locale>.json)")
  .option("--namespace <name>", "For a YAML, XLIFF, XML or .properties file: its namespace (default: the file's name)")
  .option("--locale <code>", "The file's language (default: the source). Another language sets its translations")
  .option("--all [folder]", "Every language file in the folder (default: <output>): de.json or i18next's de/common.json. Source first")
  // --overwrite first: declared after its --no- form, commander turns it on when neither is given.
  .option("--overwrite", "With --yes: also replace translations that are in Lefine. --yes alone stops at them")
  .option("--no-overwrite", "Never replace a text that is in Lefine: only new keys and empty texts are filled")
  .option("--include-same", "Also take a translation that is the source text unchanged (a product name, a quote). Left out otherwise, and named")
  .option("-y, --yes", "Apply without asking (required in CI). It does not replace a translation")
  .action((options) => stringsPushCommand(options));

projectOptions(strings.command("check").description("Server checks (ICU, placeholders, markup) plus a scan of your code"))
  .option("--file <path>", "Source locale file")
  .option("--locale <code>", "Source locale")
  .action(stringsCheckCommand);

projectOptions(strings.command("unused").description("Keys in Lefine your code never uses (a scan of the code, compared on the server)"))
  .option("--namespace <name>", "Only this namespace")
  .option("--ci", "Exit 1 when a key is unused")
  .option("--delete", "Delete them (a person approves it in Lefine; the CLI opens the page and waits)")
  .option("--approval <id>", "Run a delete a person already approved")
  .option("-y, --yes", "Skip the question here; the person still approves in Lefine")
  .action((options) => stringsUnusedCommand(options));

projectOptions(strings.command("missing").description("Names in your code with no key in Lefine (users would see the raw name)"))
  .option("--namespace <name>", "Only this namespace")
  .action((options) => stringsMissingCommand(options));

projectOptions(strings.command("publish").description("Publish to the CDN and wait until every locale is verified. Goes live at once, unless you turned asking on in Lefine (Settings › API keys)"))
  .option("-y, --yes", "Skip the question here. If asking is on in Lefine, the CLI opens the page and waits for a yes")
  .option("--approval <id>", "Run a publish a person already approved")
  .action((options) => stringsPublishCommand(options));

projectOptions(strings.command("status").description("Live revision, pending changes and the last CDN check")).action(
  stringsStatusCommand,
);

projectOptions(strings.command("types").description("Write a .d.ts with every key of the app, so the editor knows keys added in Lefine"))
  .option("-o, --output <path>", "File to write (default: lefine-strings.d.ts)")
  .option("--binding <name>", "Register the types with next-intl, use-intl, lefine/strings or none (default: from package.json)")
  .action(stringsTypesCommand);

projectOptions(strings.command("snapshot").description("Write the published texts to a file for createLefine({ snapshot }): the first request after a deploy is served from it"))
  .option("-o, --output <path>", "File to write (default: lefine-snapshot.json)")
  .option("--cdn-url <url>", "CDN origin (default: LEFINE_CDN_URL or https://cdn.lefine.ai)")
  .action((options) => stringsSnapshotCommand(options));

const keys = strings.command("keys").description("The app's keys: list, create, delete");
projectOptions(keys.command("list").description("Keys with their source text (or --locale), page by page"))
  .option("--namespace <name>", "Only this namespace")
  .option("--search <text>", "Part of the key or of any of its texts")
  .option("--locale <code>", "Which text to show (default: the source locale)")
  .option("--limit <n>", "Keys per page, 1-200 (default 50)")
  .option("--all", "Every page")
  .action((options) => keysListCommand(options));
projectOptions(keys.command("create <namespace.key>").description("Add a key (live with the next publish)"))
  .option("--text <source>", "Its source text")
  .option("--description <text>", "A note for translators")
  .action((name, options) => keysCreateCommand(name, options));
projectOptions(keys.command("delete <keys...>").description("Delete keys by namespace.key or id (a person approves it in Lefine)"))
  .option("--approval <id>", "Run a delete a person already approved")
  .option("-y, --yes", "Skip the question here; the person still approves in Lefine")
  .action((names, options) => keysDeleteCommand(names, options));

projectOptions(strings.command("runs [id]").description("Recent syncs, imports and publishes, or one with its steps"))
  .option("--kind <kind>", "Only this kind of run")
  .option("--limit <n>", "How many, 1-50 (default 10)")
  .action((id, options) => runsCommand(id, options));

const languages = strings.command("languages").description("The app's languages");
projectOptions(languages.command("add <locale>").description("Add a language. Asks a person first if asking is on in Lefine"))
  .option("--approval <id>", "Run an add a person already approved")
  .action((locale, options) => languagesAddCommand(locale, options));
projectOptions(languages.command("remove <locale>").description("Remove a language and its translations (a person approves it in Lefine)"))
  .option("--approval <id>", "Run a remove a person already approved")
  .option("-y, --yes", "Skip the question here; the person still approves in Lefine")
  .action((locale, options) => languagesRemoveCommand(locale, options));

program
  .command("apps")
  .description("Your workspace's apps, with their ids")
  .option("--api-url <url>", "API origin")
  .option("--json", "Machine-readable output")
  .action(appsCommand);

projectOptions(
  program
    .command("import <path>")
    .description("Move in from Crowdin, Lokalise, Phrase, Transifex or POEditor: their export (a file or folder of JSON, XLIFF or PO) with keys, translations and review state"),
)
  .requiredOption("--from <tool>", "crowdin, lokalise, phrase, transifex or poeditor")
  .option("--locale <code>", "The language of a file that does not say it (POEditor JSON, an XLIFF with no target language)")
  .option("--include-fuzzy", "PO entries marked fuzzy (needs review in the tool) come in as reviewed instead of being left out")
  .option("--namespace <name>", "Namespace for keys with no dot in them (default common)")
  .option("--state <state>", "For a format with no review state: reviewed (default) or approved (an export made with the tool's approved-only filter)")
  // --overwrite first: declared after its --no- form, commander turns it on when neither is given.
  .option("--overwrite", "With --yes: also replace translations that are in Lefine. --yes alone stops at them")
  .option("--no-overwrite", "Never replace a text that is in Lefine: only new keys and empty texts are filled")
  .option("--include-same", "Also take a translation that is the source text unchanged (a product name, a quote). Left out otherwise, and named")
  .option("-y, --yes", "Apply without asking (required in CI). It does not replace a translation")
  .action((path, options) => importCommand(path, options));

program
  .command("actions [words...]")
  .description("Search every action this key can run, in every module: name, what it does, its input")
  .option("--module <module>", "Only strings, content, studio, social, brain, sites or integrations")
  .option("--limit <n>", "How many, 1-10 (default 10)")
  .option("--api-url <url>", "API origin")
  .option("--json", "Machine-readable output")
  .action((words, options) => actionsCommand(words ?? [], options));

program
  .command("run <action>")
  .description("Run one action by its name (see lefine actions); one that asks first waits for a person's yes in Lefine")
  .option("--input <json>", "The input: JSON, @file.json, or - for stdin")
  .option("--approval <id>", "Run an action a person already approved")
  .option("--api-url <url>", "API origin")
  .option("--json", "Machine-readable output")
  .action((action, options) => runCommand(action, options));

const ci = program.command("ci").description("CI sign-in: GitHub Actions runs that sign in with no stored secret");
const trust = ci.command("trust").description("Which GitHub repositories may sign in to the app from GitHub Actions");

projectOptions(trust.command("add <owner/name>").description("Let this repository's GitHub Actions runs sign in to the app (a person approves it in Lefine)"))
  .option("--repository-id <id>", "GitHub's numeric id (default: from gh or GitHub's API)")
  .option("--ref <ref>", "Only runs on this branch or ref (main, refs/tags/v1)")
  .option("--environment <name>", "Only jobs in this GitHub environment")
  .option("--level <level>", "read, write or publish (default write). With publish, a publish goes live at once, unless the person who added the trust turned asking on in Lefine")
  .option("--approval <id>", "Run an add a person already approved")
  .action((repository, options) => ciTrustAddCommand(repository, options));

projectOptions(trust.command("list").description("The repositories the app trusts")).action(ciTrustListCommand);

projectOptions(trust.command("remove <id>").description("Stop a repository from signing in")).action((id, options) => ciTrustRemoveCommand(id, options));

const content = program.command("content").description("Your website content: projects, pages, publish, and typed models for lefine/content");

const contentOptions = (cmd: Command) =>
  cmd
    .option("-p, --project <id|slug>", "Content project (default: the only one in the workspace)")
    .option("--api-url <url>", "API origin")
    .option("--json", "Machine-readable output");

contentOptions(content.command("projects").description("Your workspace's Content projects, with their ids and languages")).action(contentProjectsCommand);

contentOptions(content.command("pages").description("A project's pages, newest first, with what is live in each language"))
  .option("--type <slug|id>", "Only this content type")
  .option("--search <text>", "Part of the title or slug")
  .option("--missing <locale>", "Only pages that still need this language")
  .option("--slug <slugs>", "Only these slugs, comma-separated (up to 50)")
  .option("--status <status>", "Only pages that are published, changed, not-published, offline or scheduled in --locale")
  .option("--locale <code>", "The language --status and a translated --where field are read in (default: the main language)")
  .option("--where <field=value>", "Only pages whose field has this value; repeat for more (AND). field:=json for a typed value: featured:=true, views:=3. Needs --type", (v: string, prev: string[] = []) => [...prev, v])
  .option("--expand <fields>", "Show the pages these relation fields point at, comma-separated (up to 5). Needs --type")
  .option("--sort <field>", "updatedAt (default) or createdAt")
  .option("--order <order>", "desc (default) or asc")
  .option("--limit <n>", "Pages per call, 1-50 (default 20)")
  .option("--all", "Every page")
  .action(contentPagesCommand);

contentOptions(content.command("page <id>").description("One page: its languages and its data")).action((id, options) => contentPageCommand(id, options));

contentOptions(content.command("publish <id>").description("Publish a page's latest version. Goes live at once, unless you turned asking on in Lefine (Settings › API keys)"))
  .option("--locales <codes>", "Comma-separated languages (default: every language of the project)")
  .option("--approval <id>", "Run a publish a person already approved")
  .option("-y, --yes", "Skip the question here. If asking is on in Lefine, the CLI opens the page and waits for a yes")
  .action((id, options) => contentPublishCommand(id, options));

contentOptions(content.command("push").description("Make Lefine's content types match lefine.config.ts: shows the diff first, never deletes. A type change asks a person first if asking is on in Lefine"))
  .option("-c, --config <path>", "Config file (default: lefine.config.ts, .mts, .mjs, .js or .json here)")
  .option("-d, --dir <path>", "Directory to look in")
  .option("--dry-run", "Show what would change and stop")
  .option("--approval <id>", "Use the yes a person already gave, for the first type that still changes")
  .option("-y, --yes", "Skip the question here. If asking is on in Lefine, the CLI opens the page and waits for a yes")
  .action((options) => contentPushCommand(options));

content
  .command("types")
  .description("Write a TypeScript file with one type per content type of a Content project")
  .option("-p, --project <id|slug>", "Content project (default: the only one in the workspace)")
  .option("-o, --output <path>", "File to write (default: lefine-content.ts)")
  .option("-d, --dir <path>", "Directory to write in")
  .option("--api-url <url>", "API origin")
  .option("--json", "Machine-readable output")
  .action(contentTypesCommand);

program
  .command("migrate [dir]")
  .description("Move next-intl / @better-i18n code to lefine: rewrites what maps one to one, lists the rest (dry run unless --write)")
  .option("--write", "Change the files")
  .option("--lefine-import <path>", "Where your lefine.ts is imported from (default: @/lefine)")
  .action((dir, options) => migrateCommand(dir, options));

const addSetupOptions = (cmd: Command): Command =>
  cmd
    .option("--client <name...>", "Only these apps: claude-code, cursor, vscode, windsurf, codex, gemini-cli, zed, claude-desktop, chatgpt (repeat or comma-separate)")
    .option("-y, --yes", "Set up every app found, without asking")
    .option("--readonly", "Read-only access: the AI can look, not change (adds ?level=read to the URL)")
    .option("--project", "Write the config for this project folder only, not for your user")
    .option("--local", "Add the local server (npx -y lefine mcp) with a saved key, instead of the remote one with OAuth")
    .option("--list", "Show where Lefine is set up")
    .option("--remove", "Take Lefine out of your AI apps")
    .option("--doctor", "Find problems: old entries, a blocked server, no claude command, server not reachable")
    .option("--print", "Show the config for each app, change nothing")
    .option("--json", "Print one JSON object (the default without a terminal) with a `next` command")
    .option("--no-backup", "Do not back up a config file before changing it")
    .option("--no-check", "Skip the connection test")
    .option("--api-url <url>", "API origin (default: LEFINE_API_URL or https://dash.lefine.ai)")
    .action(async (options: SetupOptions) => {
      process.exitCode = await setupCommand(options);
    });

addSetupOptions(
  program
    .command("setup")
    .description("Add Lefine to your AI apps (Claude Code, Cursor, VS Code, Windsurf, Codex, Gemini CLI, Zed, Claude Desktop, ChatGPT)"),
);

const mcp = program
  .command("mcp")
  .description("Lefine as a local MCP server (stdio), started by an AI app. To add Lefine to your apps: lefine setup");

addSetupOptions(mcp.command("install").description("Same as `lefine setup`"));

mcp
  .option("--read-only", "Only reading tools (also asks the server for a read ceiling)")
  .addOption(new Option("--readonly", "Same as --read-only").hideHelp())
  .option("--toolsets <list>", "Only these modules, comma separated (strings, content, studio, social, sites, brain, integrations)")
  .option("--allow-dir <dir...>", "A folder besides the working folder that local tools may read (repeatable)")
  .option("--tools-ttl <seconds>", "How long the server's tool list is kept (default 300)")
  .addHelpText("after", `\n${MCP_ABOUT}\n`);

mcp.action(async (flags: { readOnly?: boolean; readonly?: boolean; toolsets?: string; allowDir?: string[]; toolsTtl?: string }) => {
  let options: ReturnType<typeof resolveMcpOptions>;
  try {
    options = resolveMcpOptions(flags);
    allowedRoots(process.cwd(), options.allowDirs);
  } catch (err) {
    process.stderr.write(`lefine mcp: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(2);
  }
  let found: ReturnType<typeof resolveLefineAuth>;
  try {
    found = resolveLefineAuth({});
  } catch (err) {
    process.stderr.write(`lefine mcp: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
  // Run by hand, the server waits for an app on stdin and looks stuck: say what it is, on stderr (stdout is MCP only).
  if (process.stdin.isTTY) process.stderr.write(`${MCP_HINT}\n`);
  if (!found) process.stderr.write("lefine mcp: not signed in. Run `npx @lefine/mcp setup` or set LEFINE_TOKEN.\n");
  // The cached answer of an earlier day: said now (stderr, and the AI app via `instructions`). A refresh runs in the background for the next start.
  const host = hostPackage();
  const update = cachedUpdate(host);
  if (update) process.stderr.write(`${serverNotice(update)}\n`);
  void refreshUpdate(host);
  const mode = [options.readOnly ? "read-only" : "", options.toolsets ? `toolsets ${[...options.toolsets].join(",")}` : ""].filter(Boolean).join(", ");
  process.stderr.write(`lefine mcp ${pkg.version}${mode ? ` (${mode})` : ""}\n`);
  await runBridge(process.stdin, {
    auth: found ? { token: found.token, apiUrl: found.apiUrl } : null,
    fetch,
    write: (line) => process.stdout.write(`${line}\n`),
    log: (line) => process.stderr.write(`${line}\n`),
    clientVersion: pkg.version,
    options,
    updateNote: update ? aiNotice(update) : null,
  });
});

program.parse();
