/**
 * `lefine strings pull | push | check | publish | status`.
 *
 * Everything that changes data goes through the shared actions
 * (`strings.*` at `POST /v1/ops/:name`). `pull` reads the public CDN and
 * reuses the existing v2 pull (manifest, sha256, never writes `{}`).
 */

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { confirm } from "@inquirer/prompts";
import type { Issue, ProjectContext } from "../analyzer/types.js";
import { syntaxErrorAt, unreadAt } from "../analyzer/unread.js";
import { pullCommand } from "../commands/pull.js";
import { detectProjectContext } from "../context/detector.js";
import { bold, cyan, dim, green, red, yellow } from "../utils/colors.js";
import { getSummary } from "../utils/key-comparison.js";
import type { RemoteTranslations } from "../utils/json-keys.js";
import { unreadMessage } from "../utils/key-mentions.js";
import { fail, openInBrowser, out, type GlobalOptions } from "./auth-commands.js";
import { callWithApproval, LefineError, createOpClient, getMe, type OpClient } from "./client.js";
import { DEFAULT_CDN_URL, resolveLefineAuth } from "./credentials.js";
import { githubActionsAuth } from "./github-oidc.js";
import { previewKeeping, refusal, replacedBy, replacedExactly, replacedKeys, replaceWarning, type Replaced } from "./keep-existing.js";
import { notLiveJson, notLiveLines } from "./not-live.js";
import { apart, EVERY_NAMESPACE, namesIn, type Part, parts, previewTogether, together, withoutAlone } from "./push-parts.js";
import { rerunWith } from "./rerun.js";
import { safeText } from "./safe-text.js";
import { detectBinding, fetchSourceKeys, renderStringsTypes, type TypesBinding } from "./strings-types.js";
import {
  NOTHING_TO_PUBLISH,
  releasesWithoutChanges,
  itemsOf,
  type AppSummary,
  type ChangeItem,
  type CheckPage,
  type DeliveryChecks,
  type ImportFileInput,
  type ImportPreview,
  type SourceCopies,
  type ReleasePreview,
  type Run,
  type RunOutput,
} from "./types.js";

export interface StringsOptions extends GlobalOptions {
  project?: string;
  dir?: string;
  yes?: boolean;
}

// ── Shared plumbing ────────────────────────────────────────────────────

export interface Target {
  /** The app's id: what --project and lefine.ts name. Never changes. */
  appId?: string;
  /** The name alias (workspace/app slugs, from --project or i18n.config.ts): checked against the key's workspace. */
  workspace: string;
  app: string;
  context: ProjectContext | null;
  rootDir: string;
}

const APP_ID = /^app_[a-z0-9]{3,64}$/;

/** The app id `npx lefine init` wrote into lefine.ts (or src/lefine.ts), if any. */
function appIdFromLefineFile(rootDir: string): string | undefined {
  for (const file of ["lefine.ts", "src/lefine.ts"]) {
    const path = resolve(rootDir, file);
    if (!existsSync(path)) continue;
    const id = /project:\s*["'](app_[a-z0-9]{3,64})["']/.exec(readFileSync(path, "utf-8"))?.[1];
    if (id) return id;
  }
  return undefined;
}

/** The app: --project (its id, or the workspace/app alias), else lefine.ts, else i18n.config.ts. */
export async function resolveTarget(options: StringsOptions): Promise<Target> {
  const rootDir = resolve(options.dir || process.cwd());
  if (options.project) {
    const context = await detectProjectContext(rootDir, false);
    if (APP_ID.test(options.project)) return { appId: options.project, workspace: "", app: options.project, context, rootDir };
    const [workspace, app, ...rest] = options.project.split("/");
    if (!workspace || !app || rest.length > 0) {
      throw new Error(`Invalid project "${s(options.project)}". Use the app id (app_..., see \`lefine apps\`), or workspace/app as an alias.`);
    }
    return { workspace, app, context, rootDir };
  }
  const context = await detectProjectContext(rootDir, false);
  const fromFile = appIdFromLefineFile(rootDir);
  if (fromFile) return { appId: fromFile, workspace: "", app: fromFile, context, rootDir };
  if (!context) {
    throw new Error("No app found. Run `npx lefine init`, or pass --project with the app id (see `lefine apps`).");
  }
  return { workspace: context.workspaceId, app: context.projectSlug, context, rootDir };
}

/** How a command names the app it works on: the name, and the id that never changes. */
export const appLabel = (session: Session): string => `${session.app.name} (${session.app.id})`;

export interface Session {
  ops: OpClient;
  /** The app's id in the key's workspace. */
  appId: string;
  app: AppSummary;
  /** The server does not take many namespaces in one import: each goes on its own. */
  oneByOne?: boolean;
}

/**
 * The key decides the workspace on the server, the config only names one. Before
 * anything is read or written, check they are the same, then find the app.
 */
export async function openSession(options: StringsOptions, target: Target): Promise<Session> {
  // No key given: in GitHub Actions, the run's own OIDC token signs in to the app it names (no stored secret).
  const auth = resolveLefineAuth(options) ?? (target.appId ? await githubActionsAuth(target.appId, options) : null);
  if (!auth) throw new LefineError("UNAUTHORIZED", "no key");
  if (target.appId) {
    // An id names one app: the key's own app list says whether this key reaches it.
    const ops = createOpClient(auth.apiUrl, auth.token);
    const app = itemsOf<AppSummary>(await ops.callOp("strings.apps.list", {})).find((a) => a.id === target.appId);
    if (!app) throw new LefineError("NOT_FOUND", `no app ${target.appId} for this key (see \`lefine apps\`, or \`lefine login\` for another workspace)`);
    return { ops, appId: app.id, app };
  }
  const me = await getMe(auth.apiUrl, auth.token);
  if (target.workspace !== me.workspace.slug && target.workspace !== me.workspace.id) {
    throw new Error(
      `Your key is for workspace ${safeText(me.workspace.slug)}, but this project is ${safeText(target.workspace)}/${safeText(target.app)}. Run \`lefine login\` and pick ${safeText(target.workspace)}.`,
    );
  }
  const ops = createOpClient(auth.apiUrl, auth.token);
  const apps = itemsOf<AppSummary>(await ops.callOp("strings.apps.list", {}));
  const app = apps.find((a) => a.slug === target.app);
  if (!app) {
    throw new LefineError("NOT_FOUND", `no app "${target.app}" in workspace ${me.workspace.slug}`);
  }
  return { ops, appId: app.id, app };
}

export type Ask = (config: { message: string; default?: boolean }) => Promise<boolean>;

const canAsk = (options: StringsOptions): boolean => Boolean(process.stdin.isTTY && process.stdout.isTTY && !options.json);

/** Ask in a terminal; refuse in CI where nobody can answer. */
export async function confirmOrExplain(question: string, options: StringsOptions, ask: Ask = confirm): Promise<boolean> {
  if (options.yes) return true;
  if (!canAsk(options)) {
    throw new Error("This changes your workspace and needs confirmation. Run it again with --yes.");
  }
  return ask({ message: question, default: false });
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const s = safeText;
/** A count from the server, printed as a number or not at all. */
const num = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);

export interface SourceFileOptions {
  /** Source locale file; default `<pull.output or ./locales>/<defaultLocale>.json`. */
  file?: string;
  locale?: string;
}

/** "zh-hans" or "pt_br" as the canonical BCP 47 tag the API takes ("zh-Hans", "pt-BR"). */
export function canonicalLocale(tag: string): string {
  const raw = tag.trim().replace(/_/g, "-");
  try {
    return Intl.getCanonicalLocales(raw)[0] ?? raw;
  } catch {
    throw new Error(`"${s(tag)}" is not a language tag. Use one like en, de, pt-BR or zh-Hans.`);
  }
}

function readSource(target: Target, options: SourceFileOptions): { locale: string; messages: RemoteTranslations; path: string } {
  const locale = canonicalLocale(options.locale || target.context?.defaultLocale || "en");
  // Files are named in lower case, as the CDN serves them (zh-hans.json); the API takes the
  // canonical tag (zh-Hans).
  const path = options.file
    ? resolve(options.file)
    : resolve(target.rootDir, target.context?.pull?.output || "./locales", `${locale.toLowerCase()}.json`);
  if (!existsSync(path)) {
    throw new Error(`Source file not found: ${path}. Pass --file, or run \`lefine strings pull\` first.`);
  }
  let messages: unknown;
  try {
    messages = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    throw new Error(`${path} is not valid JSON.`);
  }
  if (!messages || typeof messages !== "object" || Array.isArray(messages)) {
    throw new Error(`${path} must be a JSON object of namespaces.`);
  }
  return { locale, messages: messages as RemoteTranslations, path };
}

// ── pull ───────────────────────────────────────────────────────────────

export interface PullStringsOptions extends StringsOptions {
  output?: string;
  locales?: string;
  cdnUrl?: string;
  since?: string;
  verbose?: boolean;
}

export async function stringsPullCommand(options: PullStringsOptions): Promise<void> {
  try {
    // Same app lookup as every other strings command: --project, else lefine.ts, else i18n.config.ts.
    const target = await resolveTarget(options);
    await pullCommand({
      ...options,
      project: target.appId ?? options.project,
      cdnUrl: options.cdnUrl || process.env.LEFINE_CDN_URL || target.context?.cdnBaseUrl || DEFAULT_CDN_URL,
    });
  } catch (err) {
    fail(err, options.json);
  }
}

// ── push ───────────────────────────────────────────────────────────────

export interface PushOptions extends StringsOptions, SourceFileOptions {
  /** For a YAML, XLIFF, Android XML or .properties file: the namespace it goes into (default: the file's name). */
  namespace?: string;
  /** Push every language file in this folder (true: `<pull.output or ./locales>`), the source first. */
  all?: string | boolean;
  /**
   * False (`--no-overwrite`): a text Lefine has is never replaced; only new and empty ones are filled. True
   * (`--overwrite`): translations are replaced without a person's yes in the terminal, which `--yes` alone does not do.
   */
  overwrite?: boolean;
  /** `--include-same`: a translation that is the source text unchanged (a product name, a quote) goes in instead of being left out. */
  includeSame?: boolean;
}

/** Files Lefine reads besides JSON (#77). The CLI sends them as they are; the API's own parsers read them. */
const OTHER_FORMATS = /\.(ya?ml|xml|xlf|xliff|properties)$/i;

/**
 * A non-JSON source file as one import: the whole file, under one namespace. The namespace is --namespace, else the
 * file's name (`common.yaml` -> common); a file named for its language (`de.xml`) needs --namespace.
 */
function otherFormatInput(target: Target, options: PushOptions, appId: string): ImportFileInput | null {
  if (!options.file || !OTHER_FORMATS.test(options.file)) return null;
  const path = resolve(options.file);
  if (!existsSync(path)) throw new Error(`Source file not found: ${path}.`);
  const locale = canonicalLocale(options.locale || target.context?.defaultLocale || "en");
  const fileName = path.split(/[\\/]/).pop()!;
  const base = fileName.replace(OTHER_FORMATS, "");
  const named = /^[a-z]{2,3}([-_][A-Za-z0-9]{2,8})*$/i.test(base) && canonicalLocale(base).toLowerCase() === base.replace(/_/g, "-").toLowerCase();
  const namespace = options.namespace ?? (named ? null : base);
  if (!namespace) throw new Error(`${fileName} is named for a language. Say which namespace it goes into: --namespace <name>.`);
  return { appId, locale, namespace, fileName, content: readFileSync(path, "utf-8") };
}

/** A namespace of which --no-overwrite left nothing to send: no call was made, so there is no digest. */
const NOTHING_LEFT: ImportPreview = {
  digest: "",
  source: 0,
  tally: { created: 0, updated: 0, skipped: 0, dropped: 0 },
  dropped: [],
  newNamespace: false,
  alreadyImported: null,
  changes: { locales: [] },
};

export interface PushSource {
  locale: string;
  messages: RemoteTranslations;
  path: string;
}

export interface PushResult {
  locale: string;
  applied: boolean;
  tally: { created: number; updated: number; skipped: number; dropped: number };
  /** Texts in Lefine the push writes over. Absent when there are none. */
  replaces?: Replaced;
  /** --no-overwrite: texts of the file that were left out because Lefine has another one. `keys` names the first 20. */
  kept?: { texts: number; keys: string[] };
  /** Texts of the file that did not go in because they are the source text unchanged. `keys` names the first 20. */
  sourceCopies?: SourceCopies;
  runs: Run[];
  /** Runs that did not finish cleanly. A run whose changed source texts only wait for a person is not one. */
  bad: Run[];
  /** Changed source texts wait for a person's yes in Lefine (finding 36). */
  waiting?: true;
  /** What the waiting step says: how many, the first keys, the link where a person answers. */
  detail?: string;
}

/**
 * Whether a push that nobody watches (`--yes`, CI) has to end with exit 1: texts were left out and the language still misses
 * them. In a terminal the lines say it.
 */
export const missesTexts = (results: PushResult[], options: StringsOptions): boolean => (options.yes || !canAsk(options)) && results.some((r) => (r.sourceCopies?.missing ?? 0) > 0);

/** The step a source push leaves waiting when it would change source texts that need a person's yes. */
export const WAITING_STEP = "Changed source texts";

/**
 * A run that only waits for a person: `partial`, nothing dropped, and the step `Changed source texts` waiting. The
 * push did its part (new texts are in), so it is not a failure. Any other `partial` is. Returns that step's detail.
 */
export function waitingDetail(run: Run): string | null {
  if (run.status !== "partial" || num(run.tally?.dropped) !== 0) return null;
  const step = run.steps.find((st) => st.name === WAITING_STEP && st.status === "waiting");
  return step ? step.detail : null;
}

export async function stringsPushCommand(options: PushOptions, ask: Ask = confirm): Promise<void> {
  try {
    const target = await resolveTarget(options);
    const session = await openSession(options, target);
    if (options.all !== undefined) return await pushAll(target, session, options, ask);
    const other = otherFormatInput(target, options, session.appId);
    const source = other ? { locale: other.locale, messages: {} as RemoteTranslations, path: resolve(options.file!) } : readSource(target, options);
    await refuseToReplace(session, [{ source, other }], options);
    const result = await pushOne(session, source, other, options, ask);
    out(options.json, { applied: result.applied, tally: result.tally, ...(result.replaces ? { replaces: result.replaces } : {}), ...(result.kept ? { kept: result.kept } : {}), ...(result.sourceCopies ? { sourceCopies: result.sourceCopies } : {}), ...(result.waiting ? { waiting: true, detail: result.detail } : {}), ...(result.runs.length ? { runs: result.runs } : {}) }, () => {});
    if (result.bad.length > 0 || missesTexts([result], options)) process.exit(1);
  } catch (err) {
    fail(err, options.json);
  }
}

/** A file or folder name that is a language tag: `de`, `pt-br`, `pt_BR`, `zh-hans`. */
function localeName(name: string): string | null {
  if (!/^[a-z]{2,3}([-_][A-Za-z0-9]{2,8})*$/i.test(name)) return null;
  try {
    return canonicalLocale(name);
  } catch {
    return null;
  }
}

/**
 * Every language file in a folder, as push reads them: `de.json` holding `{ namespace: { key: text } }` (what pull
 * writes, and next-intl's `messages/de.json`), or i18next's `de/common.json`, one file per namespace.
 */
export function readLocaleFolder(folder: string): PushSource[] {
  if (!existsSync(folder) || !statSync(folder).isDirectory()) throw new Error(`Folder not found: ${folder}. Pass it: --all <folder>.`);
  const found = new Map<string, PushSource>();
  const asObject = (file: string): Record<string, unknown> => {
    let value: unknown;
    try {
      value = JSON.parse(readFileSync(file, "utf-8"));
    } catch {
      throw new Error(`${s(file)} is not valid JSON.`);
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${s(file)} must be a JSON object.`);
    return value as Record<string, unknown>;
  };
  for (const entry of readdirSync(folder).sort()) {
    const full = join(folder, entry);
    if (entry.endsWith(".json") && statSync(full).isFile()) {
      const locale = localeName(entry.slice(0, -5));
      if (!locale) continue;
      if (found.has(locale)) throw new Error(`Two files for ${s(locale)} in ${s(folder)}. Keep one.`);
      found.set(locale, { locale, messages: asObject(full) as RemoteTranslations, path: full });
    } else if (statSync(full).isDirectory()) {
      const locale = localeName(entry);
      if (!locale) continue;
      if (found.has(locale)) throw new Error(`Two files for ${s(locale)} in ${s(folder)}. Keep one.`);
      const messages: Record<string, unknown> = {};
      for (const file of readdirSync(full).sort()) {
        if (file.endsWith(".json") && statSync(join(full, file)).isFile()) messages[file.slice(0, -5)] = asObject(join(full, file));
      }
      if (Object.keys(messages).length > 0) found.set(locale, { locale, messages: messages as RemoteTranslations, path: full });
    }
  }
  return [...found.values()];
}

/**
 * `push --all`: the source language first, so the keys exist, then each language of the app that has a file. Each
 * language is shown and confirmed on its own; a file for a language the app does not have is skipped with a note.
 */
async function pushAll(target: Target, session: Session, options: PushOptions, ask: Ask): Promise<void> {
  if (options.file || options.locale) throw new Error("--all reads every language file in a folder; leave out --file and --locale.");
  const folder = resolve(typeof options.all === "string" ? options.all : resolve(target.rootDir, target.context?.pull?.output || "./locales"));
  const files = readLocaleFolder(folder);
  const sourceLocale = canonicalLocale(session.app.sourceLocale);
  const lower = (l: string) => l.toLowerCase();
  const source = files.find((f) => lower(f.locale) === lower(sourceLocale));
  if (!source) throw new Error(`No ${s(sourceLocale)} file in ${s(folder)}. The source language goes first: it makes the keys the others translate.`);
  const targets = new Set(session.app.targetLocales.map((l) => lower(canonicalLocale(l))));
  const skipped = files.filter((f) => f !== source && !targets.has(lower(f.locale))).map((f) => f.locale);
  const order = [source, ...files.filter((f) => f !== source && targets.has(lower(f.locale)))];
  if (!options.json && skipped.length > 0) {
    console.log();
    console.log(yellow(`  Skipped ${skipped.map(s).join(", ")}: not a language of this app. Add one with \`lefine strings languages add <locale>\`.`));
  }
  const results: PushResult[] = [];
  const sources = order.map((file) => ({ source: { ...file, locale: file === source ? sourceLocale : file.locale }, other: null }));
  await refuseToReplace(session, sources, options);
  for (const { source: file } of sources) {
    const result = await pushOne(session, file, null, options, ask);
    results.push(result);
    if (result.bad.length > 0) break;
  }
  const bad = results.some((r) => r.bad.length > 0);
  out(
    options.json,
    { applied: !bad && results.some((r) => r.applied), locales: results.map(({ bad: _, ...r }) => r), skipped },
    () => {},
  );
  if (bad || missesTexts(results, options)) process.exit(1);
}

const isSourceLocale = (session: Session, locale: string) => canonicalLocale(locale).toLowerCase() === canonicalLocale(session.app.sourceLocale).toLowerCase();

export interface PushFile {
  source: PushSource;
  /** A file the API reads as it is (YAML, XLIFF, ...). */
  other: ImportFileInput | null;
  /** `lefine import`: a target language keeps what was signed off in the other tool. */
  state?: "reviewed" | "approved";
}

/** One import per namespace: top-level keys of a JSON file, or the whole of another format's file. push-parts.ts puts them together. */
function importInputs(session: Session, { source, other, state }: PushFile, options: PushOptions): ImportFileInput[] {
  const same = options.includeSame === true && !isSourceLocale(session, source.locale);
  if (same && other) throw new Error(`--include-same works with JSON files. ${path(source.path)} is another format: push it without the option, then save those texts in Lefine.`);
  const inputs = other ? [other] : [];
  for (const [namespace, value] of Object.entries(source.messages)) {
    // The name of an import that holds many: as a namespace of its own it would be split again and again.
    if (namespace === EVERY_NAMESPACE) throw new Error(`${path(source.path)}: "${EVERY_NAMESPACE}" cannot be the name of a namespace.`);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(`${path(source.path)}: "${namespace}" must be an object of keys (the file is { namespace: { key: text } }).`);
    }
    inputs.push({
      appId: session.appId,
      locale: source.locale,
      namespace,
      fileName: `${namespace}.json`,
      content: JSON.stringify(value),
      ...(state && !isSourceLocale(session, source.locale) ? { state } : {}),
      ...(same ? { includeSame: true as const } : {}),
    });
  }
  return inputs;
}

const partsOf = (session: Session, inputs: ImportFileInput[], options: PushOptions): Part[] => (options.yes && !session.oneByOne ? parts(inputs) : apart(inputs));

/** An old i18n config can name another language than the app: then a source file goes in as a translation. */
const readAs = (session: Session, locale: string, options: PushOptions, state?: string): string =>
  options.locale || options.all !== undefined || state ? "" : ` The file was read as ${s(locale)}. Is it in ${s(session.app.sourceLocale)}, the app's source language? Then add --locale ${s(session.app.sourceLocale)}.`;

/**
 * With `--yes` nobody looks at the texts, so it does not write over a translation: it says so before anything is written,
 * for all files of the command. `--overwrite` is the yes to that. The source language is left out: Lefine itself keeps a
 * changed source text for a person, and CI pushes those. pushOne looks again at each preview it applies.
 */
export async function refuseToReplace(session: Session, files: PushFile[], options: PushOptions): Promise<void> {
  if (!options.yes || options.overwrite !== undefined) return;
  const inputs = files.map((f) => importInputs(session, f, options));
  // One part: pushOne looks at it before it writes anything.
  if (inputs.flat().length < 2) return;
  const total: Replaced = { texts: 0, byPeople: 0 };
  const previews: ImportPreview[] = [];
  const locales = new Set<string>();
  for (const [i, file] of files.entries()) {
    if (isSourceLocale(session, file.source.locale)) continue;
    const todo = partsOf(session, inputs[i]!, options);
    for (let part = todo.shift(); part; part = todo.shift()) {
      const { input } = part;
      const preview = together(part) ? await previewTogether(session.ops, part, false) : await session.ops.callOp<ImportPreview>("strings.import.preview", input);
      if (!preview) {
        session.oneByOne = true;
        todo.unshift(...apart(part.single));
        continue;
      }
      const r = await replacedExactly(session.ops, input, preview);
      if (r.texts === 0 && !r.atLeast) continue;
      previews.push(preview);
      locales.add(input.locale);
      total.texts += r.texts;
      if (r.atLeast) total.atLeast = true;
      if (r.byPeople === undefined) delete total.byPeople;
      else if (total.byPeople !== undefined) total.byPeople += r.byPeople;
    }
  }
  if (previews.length === 0) return;
  const [first] = files;
  throw new Error(`Nothing was pushed. In ${[...locales].map(s).join(", ")}: ${refusal(total, replacedKeys(previews), Boolean(first?.state))}${readAs(session, [...locales][0]!, options, first?.state)}`);
}

/** Waits for an import Lefine still works on (a very big file goes to a queue). After ten minutes the run is given back as it is. */
async function runEnd(session: Session, run: Run): Promise<Run> {
  const until = Date.now() + 10 * 60_000;
  let pause = 250;
  while (run.status === "running" || run.status === "waiting") {
    run = await session.ops.callOp<Run>("strings.runs.get", { appId: session.appId, runId: run.id });
    if ((run.status !== "running" && run.status !== "waiting") || Date.now() > until) break;
    await realSleep(pause);
    pause = Math.min(2000, pause * 2);
  }
  return run;
}

/**
 * One language file, in the parts push-parts.ts makes of it: each is previewed, shown, asked and applied before the next one is
 * looked at. An apply
 * takes the digest of the preview that was shown and no other: every import makes older digests stale, and when anything
 * in the app changed meanwhile the server refuses it (CONFLICT, nothing is written) and the push stops there.
 * Prints its own lines; the caller prints the --json result.
 */
export async function pushOne(session: Session, source: PushSource, other: ImportFileInput | null, options: PushOptions, ask: Ask, state?: "reviewed" | "approved"): Promise<PushResult> {
  const isSource = isSourceLocale(session, source.locale);
  const todo = partsOf(session, importInputs(session, { source, other, state }, options), options);
  const kept = { texts: 0, keys: [] as string[] };
  const copies: SourceCopies = { texts: 0, missing: 0, keys: [] };
  const previews: ImportPreview[] = [];
  const runs: Run[] = [];
  const sent: string[] = [];
  const total = { created: 0, updated: 0, skipped: 0, dropped: 0 };
  let warned = false;
  const waits = () => runs.map(waitingDetail).filter((d): d is string => d !== null);
  const result = (applied: boolean): PushResult => ({
    locale: source.locale,
    applied,
    tally: total,
    ...(warned ? { replaces: replacedBy(previews) } : {}),
    ...(kept.texts > 0 ? { kept: { ...kept, keys: kept.keys.slice(0, 20) } } : {}),
    ...(copies.texts > 0 ? { sourceCopies: { ...copies, keys: copies.keys.slice(0, 20) } } : {}),
    runs,
    bad: runs.filter((r) => r.status !== "succeeded" && waitingDetail(r) === null),
    ...(waits().length ? { waiting: true as const, detail: waits().join("\n") } : {}),
  });
  const where = (from: number) => {
    const left = namesIn(todo.slice(from));
    return `${sent.length > 0 ? ` Pushed before it: ${sent.map(s).join(", ")}.` : ""}${left.length > 0 ? ` Not tried: ${left.map(s).join(", ")}.` : ""}`;
  };

  if (!options.json) {
    console.log();
    console.log(`  ${bold(s(appLabel(session)))} ${isSource ? "" : `${bold(s(source.locale))} `}${dim(`from ${s(source.path)}`)}`);
  }
  // `todo` changes on the way: a part the server does not take together is put back as smaller ones.
  for (let i = 0; i < todo.length; i++) {
    const part = todo[i]!;
    const whole = part.input;
    const many = together(part);
    let input = whole;
    let preview: ImportPreview;
    let left = { texts: 0, keys: [] as string[] };
    if (many) {
      const found = await previewTogether(session.ops, part, options.overwrite === false);
      if (!found) session.oneByOne = true;
      const instead = found ? withoutAlone(part, found) : apart(part.single);
      if (!found || instead) {
        todo.splice(i--, 1, ...instead!);
        continue;
      }
      preview = found;
      if (options.overwrite === false) input = { ...whole, overwrite: false };
      left = found.kept ?? left;
    } else if (options.overwrite === false) {
      const rest = await previewKeeping(session.ops, whole);
      left = { texts: rest.kept.length, keys: rest.kept };
      total.skipped += rest.same + left.texts;
      [input, preview] = [rest.input, rest.preview ?? NOTHING_LEFT];
    } else preview = await session.ops.callOp<ImportPreview>("strings.import.preview", whole);
    kept.texts += num(left.texts);
    kept.keys.push(...left.keys);
    previews.push(preview);
    for (const k of Object.keys(total) as Array<keyof typeof total>) total[k] += num(preview.tally[k]);
    copies.texts += num(preview.sourceCopies?.texts);
    copies.missing += num(preview.sourceCopies?.missing);
    // A String Catalog holds every language and a part many namespaces: their names say which one already.
    copies.keys.push(...(preview.sourceCopies?.keys ?? []).map((k) => (many || whole.fileName.endsWith(".xcstrings") ? k : `${whole.namespace}.${k}`)));
    const nothing = num(preview.tally.created) + num(preview.tally.updated) === 0;
    const warning = nothing ? null : replaceWarning(replacedBy([preview]), isSource);
    if (warning) warned = true;
    if (!options.json) show(whole.namespace, preview, source.locale, isSource, left);
    const notPushed = many ? `The ${s(source.locale)} texts of ${plural(part.single.length, "namespace")} were not pushed` : `"${s(whole.namespace)}" (${s(source.locale)}) was not pushed`;
    if (warning) {
      if (options.json) console.error(warning);
      else console.log(yellow(`  ${warning}`));
    }
    if (nothing) continue;

    if (!isSource && options.overwrite === undefined && (options.yes || !canAsk(options))) {
      const r = await replacedExactly(session.ops, input, preview);
      if (r.texts > 0 || r.atLeast) {
        throw new Error(`${sent.length === 0 ? "Nothing was pushed." : `${notPushed}.${where(i + 1)}`} ${refusal(r, replacedKeys([preview]), Boolean(state))}${readAs(session, source.locale, options, state)}`);
      }
    }
    const which = todo.length > 1 ? ` to ${s(part.single.length === 1 ? part.single[0]!.namespace : whole.namespace)} (${i + 1} of ${todo.length})` : "";
    if (!(await confirmOrExplain(isSource ? `Apply these changes${which}?` : `Apply the ${s(source.locale)} changes${which}?`, options, ask))) {
      if (!options.json) console.log(sent.length === 0 ? "  Cancelled. Nothing was changed." : `  Cancelled.${where(todo.length)}`);
      return result(false);
    }

    let run: Run;
    try {
      run = (await session.ops.callOp<RunOutput>("strings.import.apply", { ...input, digest: preview.digest })).run;
    } catch (err) {
      if (!(err instanceof LefineError)) throw err;
      if (err.code === "CONFLICT") throw new LefineError("CONFLICT", `${notPushed}, because what was shown is not what is in Lefine now.${where(i + 1)}`);
      if (sent.length > 0 && !options.json) console.error(yellow(`  ${notPushed}.${where(i + 1)}`));
      throw err;
    }
    run = await runEnd(session, run);
    runs.push(run);
    // "partial" goes on: a changed source text that waits for a person's yes does not hold up the other namespaces.
    if (run.status !== "succeeded" && run.status !== "partial") {
      if (!options.json && i + 1 < todo.length) console.log(yellow(`  ${notPushed}.${where(i + 1)}`));
      break;
    }
    sent.push(...namesIn([part]));
  }

  const done = result(false);
  done.applied = runs.length > 0 && done.bad.length === 0;
  if (options.json) return done;
  console.log();
  if (runs.length === 0 && copies.texts > 0) console.log("  Nothing was pushed.");
  else if (runs.length === 0) console.log(`  Nothing to push. Lefine already has ${kept.texts > 0 ? "a text for each of these keys" : "these texts"}.`);
  else if (done.bad.length === 0) console.log(`  ${green("✓")} Pushed ${plural(total.created + total.updated, "text")}${isSource ? "" : ` in ${s(source.locale)}`}.`);
  if (copies.texts > 0) for (const line of leftOutLines(copies, source.locale, session.app.sourceLocale, options)) console.log(yellow(`  ${line}`));
  if (done.bad.length === 0 && done.waiting) for (const line of done.detail!.split("\n")) console.log(yellow(`  Waiting for a person: ${s(line)}`));
  if (done.bad.length > 0) {
    console.log(red(`  ${plural(done.bad.length, "import")} did not finish cleanly:`));
    for (const r of done.bad) for (const step of r.steps) console.log(`    ${s(step.name)}: ${s(step.status)} ${dim(s(step.detail))}`);
    if (done.bad[0]?.failure) console.log(red(`  ${s(done.bad[0].failure.reason)} ${s(done.bad[0].failure.fixAction)}`));
  }
  return done;
}

const path = (p: string) => s(p);

/** What was left out as a copy of the source, by name, and what to do about it. */
function leftOutLines(copies: SourceCopies, locale: string, sourceLocale: string, options: StringsOptions): string[] {
  const [one, names] = [copies.texts === 1, copies.keys.slice(0, 5)];
  const lines = [`Left out ${plural(copies.texts, "text")} in ${s(locale)}: ${one ? "it is" : "they are"} the same as the ${s(sourceLocale)} text (${names.map(s).join(", ")}${copies.texts > names.length ? ` and ${copies.texts - names.length} more` : ""}).`];
  if (copies.missing === 0) return [...lines, `Lefine keeps the ${one ? "translation" : "translations"} it has.`];
  const it = copies.missing === 1 ? "it" : "them";
  lines.push(`${s(locale)} still misses ${one ? "it" : `${copies.missing} of them`}. Translate ${it} in the file or let Lefine draft ${it}. To keep the ${s(sourceLocale)} words, push again with --include-same.`);
  if (options.yes || !canAsk(options)) lines.push("Until then this command ends with exit code 1.");
  return lines;
}

/** What one namespace's preview would change, for a person to read. */
function show(namespace: string, preview: ImportPreview, locale: string, isSource: boolean, kept: { texts: number; keys: string[] }): void {
  const t = preview.tally;
  const sample = preview.changes.locales.filter((l) => l.locale === locale).flatMap((l) => l.items);
  if (preview.namespaces) {
    for (const n of preview.namespaces) {
      line(n.name, { ...n, same: num(n.skipped) - num(n.leftOut) - num(n.kept) });
      showSample(sample.filter((i) => i.namespace === n.name), num(n.created) + num(n.updated));
    }
  } else {
    const leftOut = num(preview.sourceCopies?.texts);
    line(namespace, { ...t, isNew: preview.newNamespace, leftOut, same: num(t.skipped) - leftOut });
  }
  for (const d of preview.dropped.slice(0, 5)) console.log(`      ${red("-")} ${s(d.key)}: ${s(d.reason)}`);
  if (preview.namespaces && num(t.dropped) > 5) console.log(dim(`      ...and ${num(t.dropped) - 5} more that could not be imported`));
  if (preview.alreadyImported) console.log(dim(`      This exact file was already imported at ${s(preview.alreadyImported.at)}.`));
  if (!preview.namespaces) showSample(sample, sample.length);
  // A language file makes the keys it names, like the source does, but they have no source text yet.
  if (!isSource && num(t.created) > 0) {
    console.log(yellow(`  ${plural(num(t.created), "key")} in this file ${num(t.created) === 1 ? "is" : "are"} not in Lefine yet: ${num(t.created) === 1 ? "it" : "they"} would be added with only the ${s(locale)} text.`));
  }
  if (kept.texts > 0) {
    console.log(`  Kept ${plural(kept.texts, "text that is", "texts that are")} in Lefine already: ${kept.keys.slice(0, 5).map(s).join(", ")}${kept.texts > 5 ? ` and ${kept.texts - 5} more` : ""}.`);
  }
}

/** "home: 3 new, 1 changed, 12 same" */
function line(namespace: string, n: { created: number; updated: number; same: number; leftOut: number; dropped: number; isNew: boolean }): void {
  console.log(
    `    ${cyan(s(namespace))}${n.isNew ? dim(" (new)") : ""}: ${green(`${num(n.created)} new`)}, ${yellow(`${num(n.updated)} changed`)}, ${dim(`${n.same} same`)}${num(n.leftOut) ? `, ${yellow(`${num(n.leftOut)} left out`)}` : ""}${num(n.dropped) ? `, ${red(`${num(n.dropped)} dropped`)}` : ""}`,
  );
}

/** The first texts that change, before and after. `total`: how many there are. */
function showSample(items: ChangeItem[], total: number): void {
  for (const item of items.slice(0, 5)) {
    console.log(`      ${cyan(s(`${item.namespace}.${item.key}`))} ${dim(s(item.kind))}`);
    if (item.before !== null) console.log(`        ${red("-")} ${s(item.before)}`);
    if (item.after !== null) console.log(`        ${green("+")} ${s(item.after)}`);
  }
  const more = total - Math.min(5, items.length);
  if (more > 0) console.log(dim(`      ...and ${more} more`));
}

// ── check ──────────────────────────────────────────────────────────────

export async function loadAnalyzer(command = "lefine strings check") {
  try {
    const [{ collectFiles }, { analyzeFile }] = await Promise.all([import("../analyzer/file-collector.js"), import("../analyzer/index.js")]);
    return { collectFiles, analyzeFile };
  } catch (err) {
    if (String(err).includes("typescript")) throw new Error(`\`${command}\` reads your code with TypeScript. Add it: npm i -D typescript`);
    throw err;
  }
}

export interface CheckStringsOptions extends StringsOptions, SourceFileOptions {
  verbose?: boolean;
}

interface Problem {
  key: string;
  source: "server" | "code";
  locale?: string;
  message: string;
}

export async function stringsCheckCommand(options: CheckStringsOptions): Promise<void> {
  try {
    const target = await resolveTarget(options);
    const session = await openSession(options, target);
    const problems: Problem[] = [];

    // A big app is checked page by page.
    let cursor: string | undefined;
    do {
      const page = await session.ops.callOp<CheckPage>("strings.check", { appId: session.appId, ...(cursor ? { cursor } : {}) });
      for (const p of page.problems) {
        problems.push({ key: `${p.namespace}/${p.key}`, source: "server", locale: p.locale, message: p.message });
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor);

    // Local scan: keys the code uses that the source file does not have. Loaded here, not at start:
    // it needs TypeScript, which the lefine package only has as an optional peer.
    const { collectFiles, analyzeFile } = await loadAnalyzer();
    const unread: string[] = [];
    const files = await collectFiles({
      rootDir: target.rootDir,
      include: target.context?.lint?.include,
      exclude: target.context?.lint?.exclude,
      onUnread: (path) => unread.push(unreadAt(target.rootDir, path)),
    });
    const issues: Issue[] = [];
    for (const file of files) {
      try {
        const { issues: found, syntaxError } = await analyzeFile(file, target.context?.lint, false);
        if (syntaxError) unread.push(syntaxErrorAt(target.rootDir, file, syntaxError));
        issues.push(...found.filter((i) => i.type === "string-variable" && i.severity === "info"));
      } catch {
        unread.push(unreadAt(target.rootDir, file)); // not a string problem: said, and the exit code stays
      }
    }
    const source = readSource(target, options);
    // `{ label: "Acme" }` is a plain text as often as a key: not a problem that fails a build. `lefine doctor` names those.
    const metrics = getSummary(issues.filter((i) => !i.fromData), source.messages, false);
    for (const [ns, entries] of Object.entries(metrics.missing)) {
      for (const entry of entries) {
        problems.push({
          key: entry.key,
          source: "code",
          message: `used in code but missing from ${source.path}${ns ? ` (${ns})` : ""}`,
        });
      }
    }

    const byKey = new Map<string, Problem[]>();
    for (const p of problems) byKey.set(p.key, [...(byKey.get(p.key) ?? []), p]);

    out(options.json, { problems, ok: problems.length === 0, unread }, () => {
      console.log();
      if (unread.length > 0) console.log(yellow(`  This check can miss something: ${s(unreadMessage(unread))}.`));
      if (problems.length === 0) {
        console.log(`  ${green("✓")} No problems. Checked ${plural(files.length, "file")} and the server rules.`);
      } else {
        for (const [key, list] of byKey) {
          console.log(`  ${cyan(s(key))}`);
          for (const p of list) {
            console.log(`    ${red("-")} ${p.locale ? `[${s(p.locale)}] ` : ""}${s(p.message)} ${dim(`(${p.source})`)}`);
          }
        }
        console.log();
        console.log(red(`  ${plural(problems.length, "problem")} in ${plural(byKey.size, "key")}.`));
      }
      console.log();
    });
    if (problems.length > 0) process.exit(1);
  } catch (err) {
    fail(err, options.json);
  }
}

// ── publish ────────────────────────────────────────────────────────────

export interface PublishDeps {
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  ask?: Ask;
  /** How long to wait for the CDN, ms. */
  verifyTimeoutMs?: number;
  /** Opens the approval page; replaceable so tests do not open a browser. */
  openBrowser?: (url: string) => void;
  /** How long to wait for the person's approval in Lefine, ms. */
  approvalWaitMs?: number;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Checks of the release this publish made: not the previous live one, and all `ok`. */
function judge(delivery: DeliveryChecks, priorVersion: string | null): "verified" | "failed" | "pending" {
  if (delivery.checks.length === 0 || delivery.version === priorVersion) return "pending";
  return delivery.checks.every((c) => c.status === "ok") ? "verified" : "failed";
}

export async function stringsPublishCommand(options: StringsOptions & { approval?: string }, deps: PublishDeps = {}): Promise<void> {
  const sleep = deps.sleep ?? realSleep;
  const now = deps.now ?? Date.now;
  try {
    const target = await resolveTarget(options);
    const session = await openSession(options, target);
    const { ops, appId } = session;

    const preview = await ops.callOp<ReleasePreview>("strings.releases.preview", { appId });
    const changed = preview.locales.reduce((n, l) => n + num(l.added) + num(l.edited) + num(l.removed), 0);
    if (!options.json) {
      console.log();
      console.log(`  ${bold(s(appLabel(session)))}`);
      for (const l of preview.locales) {
        console.log(
          `    ${bold(s(l.locale).padEnd(6))} ${green(`+${num(l.added)}`)} ${yellow(`~${num(l.edited)}`)} ${red(`-${num(l.removed)}`)} ${dim(`serves ${num(l.willServe)}${num(l.draftsExcluded) ? `, ${num(l.draftsExcluded)} AI drafts held back` : ""}`)}`,
        );
      }
      console.log();
    }
    // The server decides if there is something to release: one can be real and change no file. Without a blocker, a
    // change or a digest, there is nothing to say yes to.
    if (preview.blocker?.startsWith(NOTHING_TO_PUBLISH) || (!preview.blocker && changed === 0 && !preview.digest)) {
      // The moment a person thinks the app is finished: say what still misses.
      const gaps = notLiveLines(preview, session.app);
      out(options.json, { published: false, reason: "nothing to publish", ...notLiveJson(preview) }, () => {
        console.log(`  Nothing to publish: every ${gaps.length > 0 ? "text that is ready" : "language"} is already live.`);
        for (const line of gaps) console.log(line);
        console.log();
      });
      return;
    }
    if (preview.blocker) throw new Error(`Publishing is blocked: ${s(preview.blocker)}`);

    if (!options.json && releasesWithoutChanges(preview)) console.log("  No file changes, and there is still a release to make: a translation that is the same as its source text, or a live file to put back.\n");

    if (!(await confirmOrExplain("Publish these changes to the CDN?", options, deps.ask))) {
      out(options.json, { published: false }, () => console.log("  Cancelled. Nothing was published."));
      return;
    }

    // It goes live at once, unless the key's person turned asking on in Lefine: then a person approves it there (the key
    // cannot, #55), the browser opens and the CLI waits for the yes. --yes only skips the question above.
    // No requestId: an approval is for the exact input, so a random one would tie the yes to this process. An approval
    // runs one publish, and without one the CLI sends one call.
    const answer = await callWithApproval<RunOutput>(
      ops,
      "strings.releases.publish",
      { appId },
      {
        sleep,
        now,
        openBrowser: deps.openBrowser ?? openInBrowser,
        ...(deps.approvalWaitMs !== undefined ? { waitMs: deps.approvalWaitMs } : {}),
        say: (line) => (options.json ? console.error(line) : console.log(line)),
        rerun: rerunWith(["strings", "publish"], { "--project": options.project, "--dir": options.dir, "--yes": true, "--api-url": options.apiUrl, "--json": options.json }),
        ...(options.approval ? { approval: options.approval } : {}),
      },
    );

    const { run } = answer;

    // Exit 0 only when every locale was read back from the CDN: `run.status === "succeeded"`.
    // A run still going is followed through the delivery checks of the new version.
    let outcome: "verified" | "failed" | "pending" =
      run.status === "succeeded" ? "verified" : run.status === "running" || run.status === "waiting" ? "pending" : "failed";
    let delivery: DeliveryChecks = { version: null, checks: [] };
    // A failed run is not live: Lefine puts the previous release back when the CDN check fails (its reason says so).
    const failed = run.status === "failed";
    if (!options.json) console.log(failed ? `  ${red("✗")} The publish failed.` : `  ${green("✓")} Published.${outcome === "pending" ? " Waiting for the CDN..." : ""}`);
    const deadline = now() + (deps.verifyTimeoutMs ?? 120_000);
    while (outcome === "pending") {
      if (now() >= deadline) break;
      await sleep(2000);
      delivery = await ops.callOp<DeliveryChecks>("strings.delivery.checks", { appId });
      outcome = judge(delivery, preview.liveVersion);
    }
    if (!options.json) {
      for (const c of delivery.checks) console.log(`    ${c.status === "ok" ? green("✓") : red("✗")} ${s(c.locale)} ${dim(`${num(c.servedKeys)}/${num(c.expectedKeys)} keys`)}`);
    }

    const verified = outcome === "verified";
    out(options.json, { published: !failed, verified, run, version: delivery.version, checks: delivery.checks, ...notLiveJson(answer) }, () => {
      console.log();
      if (verified) console.log(`  ${green("✓")} Verified on the CDN.`);
      else {
        if (!failed) console.log(red("  Published, but not every locale is verified on the CDN. Run `lefine strings status` later."));
        for (const step of run.steps) if (step.status !== "succeeded") console.log(red(`    ${s(step.name)}: ${s(step.detail)}`));
        if (run.failure) console.log(red(`    ${s(run.failure.reason)} ${s(run.failure.fixAction)}`));
      }
      // A missing translation is not a failed publish: said, and the exit code stays. A failed one is not live at all.
      if (!failed) for (const line of notLiveLines(answer, session.app)) console.log(line);
      console.log();
    });
    if (!verified) process.exit(1);
  } catch (err) {
    fail(err, options.json);
  }
}

// ── status ─────────────────────────────────────────────────────────────

export async function stringsStatusCommand(options: StringsOptions): Promise<void> {
  try {
    const target = await resolveTarget(options);
    const session = await openSession(options, target);
    const { ops, appId } = session;
    const [preview, delivery] = await Promise.all([
      ops.callOp<ReleasePreview>("strings.releases.preview", { appId }),
      ops.callOp<DeliveryChecks>("strings.delivery.checks", { appId }),
    ]);
    const checks = delivery.checks;
    const pending = preview.locales.reduce((n, l) => n + num(l.added) + num(l.edited) + num(l.removed), 0);
    out(options.json, { app: target.app, liveVersion: preview.liveVersion, pending, preview, checks }, () => {
      console.log();
      console.log(`  ${bold(s(`${session.app.name} (${appId})`))}`);
      console.log(`  Live: ${preview.liveVersion ? s(preview.liveVersion) : "nothing published yet"}`);
      console.log(`  Pending: ${releasesWithoutChanges(preview) ? "a release that changes no file" : pending === 0 ? "no changes" : plural(pending, "change")}`);
      const bad = checks.filter((c) => c.status !== "ok");
      console.log(
        `  CDN: ${checks.length === 0 ? "no check yet" : bad.length === 0 ? green("all locales verified") : red(`${bad.map((c) => s(c.locale)).join(", ")} not verified`)}`,
      );
      for (const line of notLiveLines(preview, session.app)) console.log(line);
      console.log();
    });
  } catch (err) {
    fail(err, options.json);
  }
}

// ── types ──────────────────────────────────────────────────────────────

export interface StringsTypesOptions extends StringsOptions {
  /** File to write; default `lefine-strings.d.ts` next to lefine.ts (src/ when init put it there). */
  output?: string;
  /** Whose types to extend: next-intl, use-intl, lefine/strings, none; default from package.json. */
  binding?: string;
}

const BINDINGS: readonly TypesBinding[] = ["next-intl", "use-intl", "lefine/strings", "none"];

/**
 * Where the types file goes by default: beside lefine.ts. init writes src/lefine.ts in a Vite or TanStack Start app, whose
 * tsconfig includes only src/ (Vite's tsconfig.app.json: "include": ["src"]): a file at the root was never read, and
 * every key compiled (DX walk 2026-10-29, create-vite react-ts).
 */
export function defaultTypesFile(rootDir: string): string {
  const inSrc = !existsSync(join(rootDir, "lefine.ts")) && existsSync(join(rootDir, "src", "lefine.ts"));
  return join(rootDir, inSrc ? "src" : "", "lefine-strings.d.ts");
}

export async function stringsTypesCommand(options: StringsTypesOptions): Promise<void> {
  try {
    if (options.binding && !BINDINGS.includes(options.binding as TypesBinding)) {
      throw new Error(`--binding must be one of ${BINDINGS.join(", ")}.`);
    }
    const target = await resolveTarget(options);
    const session = await openSession(options, target);
    const keys = await fetchSourceKeys(session.ops, session.appId, session.app.sourceLocale);
    const binding = (options.binding as TypesBinding | undefined) ?? detectBinding(target.rootDir);
    const rendered = renderStringsTypes({ workspace: target.workspace, app: session.app, keys, binding });
    const file = options.output ? resolve(target.rootDir, options.output) : defaultTypesFile(target.rootDir);
    if (!file.endsWith(".d.ts")) throw new Error(`${file} must end in .d.ts: it holds types only.`);
    writeFileSync(file, rendered.text);
    out(options.json, { file, keys: rendered.keyCount, binding, conflicts: rendered.conflicts }, () => {
      console.log(`  ${green("✓")} Wrote ${file}: ${plural(rendered.keyCount, "key")} from ${s(appLabel(session))}.`);
      console.log(
        dim(
          binding === "none"
            ? "    No next-intl or use-intl in package.json: the file exports LefineMessages and LefineKey only. Pass --binding to register them."
            : binding === "lefine/strings"
              ? "    useStrings (lefine/react), getStrings (lefine/next) and createTranslator (lefine/strings) now check namespaces and keys. Make sure tsconfig includes the file."
              : `    useTranslations from ${binding} now checks keys and arguments. Make sure tsconfig includes the file.`,
        ),
      );
      if (rendered.conflicts.length > 0) {
        console.log(yellow(`    Left out ${plural(rendered.conflicts.length, "key")} that is both a text and a group: ${rendered.conflicts.slice(0, 5).map(s).join(", ")}`));
      }
    });
  } catch (err) {
    fail(err, options.json);
  }
}
