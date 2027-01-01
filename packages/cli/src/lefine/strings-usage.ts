/**
 * `lefine strings unused` and `lefine strings missing` (#30, Better's check:unused and check:missing). The code scan is
 * the one `strings check` uses; the comparison is the server's (`strings.keys.usage`), so it is against the app's keys
 * in Lefine, not a local file. `unused --delete` deletes through `strings.keys.delete`, which a person approves.
 */

import { relative } from "node:path";
import { matchDynamicPattern } from "../analyzer/dynamic-matcher.js";
import type { Issue } from "../analyzer/types.js";
import { NO_CODE, syntaxErrorAt, unreadAt } from "../analyzer/unread.js";
import { bold, cyan, dim, green, red, yellow } from "../utils/colors.js";
import { fail, openInBrowser, out } from "./auth-commands.js";
import { callWithApproval, type OpClient } from "./client.js";
import { endsWithName, isMentioned, MAYBE_MISSING_HELP, maybeMissingMessage, NOT_SURE_HELP, notReadMessage, notSureMessage, quotedTextsIn, unreadMessage } from "../utils/key-mentions.js";
import { confirmOrExplain, loadAnalyzer, openSession, resolveTarget, type Ask, type StringsOptions } from "./strings-commands.js";
import { rerunWith } from "./rerun.js";
import { safeText as s } from "./safe-text.js";

/** The API's limits (strings.keys.usage). */
export const USAGE_LIMITS = { codeKeys: 20_000, patterns: 2_000, prefixes: 500, patternChars: 200, patternStars: 5 } as const;
const DELETE_CHUNK = 200;

export interface UsageQuery {
  codeKeys: string[];
  patterns: string[];
  prefixes: string[];
  /** Names whose start the scan does not know: t("title") with `useStrings(namespace)`, or with a t that came in as a prop. */
  loose: string[];
  /** The loose names of `useStrings(namespace)`: never reported as missing, their full name is a guess. */
  guesses: string[];
  /** Calls that can read any key: t(item.key), or a pattern over the limits. While there is one, no key is surely unused. */
  skipped: string[];
  /** Names from `{ label: "Acme" }` that no t("...") says, with the text that stands there: a key or a plain text. */
  labels: Array<{ name: string; text: string }>;
  /** The names worked out at run time as the code has them, `plans.${id}.name`: here the run-time part can hold dots. */
  wide: string[];
  /** The first call that could read such a name: t(item.label), also under a known namespace. None: the labels are plain texts. */
  reader?: string;
}

export interface KeyUsage {
  keys: number;
  used: number;
  unusedTotal: number;
  unused: Array<{ keyId: string; namespace: string; key: string }>;
  missingTotal: number;
  missing: string[];
}

/** The server's answer after the checks only this side can make. `unused` holds only keys nothing in the project names. */
export interface SettledUsage extends KeyUsage {
  notSureTotal: number;
  notSure: KeyUsage["unused"];
  /** Texts like `{ label: "acme" }` with no key in Lefine: plain texts, or keys that are missing. Not in `missing`. */
  maybeMissing: string[];
  /** What the scan could not read or only read in part. While there is one, no key is surely unused. */
  unread: string[];
}

/** `plans.${id}.name` → `plans.*.name`; null when nothing but `*` and dots is left (it would match every key). */
export function toPattern(raw: string): string | null {
  const p = raw.replace(/\$\{[^}]*\}/g, "*").replace(/\*{2,}/g, "*").trim();
  if (!p.includes("*") || /^[*.]*$/.test(p)) return null;
  return p;
}

/**
 * What the scan found, as the server takes it. A `*` never crosses a dot there, so a run-time part at the end
 * (`plans.${path}`) also goes as `plans.*.*` and `plans.*.*.*`, and a pattern under an unknown namespace as `*.<pattern>`.
 */
export function usageQuery(issues: Issue[], rootDir?: string): UsageQuery {
  const codeKeys = new Set<string>();
  const patterns = new Set<string>();
  const prefixes = new Set<string>();
  const loose = new Set<string>();
  const guesses = new Set<string>();
  const skipped = new Set<string>();
  const labels = new Map<string, string>();
  const wide = new Set<string>();
  let reader: string | undefined;
  const fits = (p: string) => p.length <= USAGE_LIMITS.patternChars && (p.match(/\*/g) ?? []).length <= USAGE_LIMITS.patternStars;
  for (const issue of issues) {
    const bound = issue.bindingType === "bound-scoped" && !!issue.namespace;
    if (bound) prefixes.add(issue.namespace!);
    if (issue.anyKey) {
      const where = `${rootDir ? relative(rootDir, issue.file) : issue.file}:${issue.line} ${issue.text}`;
      reader ??= where;
      if (!bound) skipped.add(where);
      continue;
    }
    if (issue.isDynamic) {
      const raw = issue.pattern ?? issue.key ?? "";
      const p = toPattern(raw);
      if (p && fits(p)) {
        // A bound translator reads its own namespace only, and that one is a prefix already.
        if (!bound) wide.add(raw);
        if (issue.bindingType === "unknown-scoped") wide.add(`\${any}.${raw}`);
        const starts = issue.bindingType === "unknown-scoped" ? ["", "*."] : [""];
        const ends = p.endsWith("*") ? ["", ".*", ".*.*"] : [""];
        for (const start of starts) for (const end of ends) if (fits(start + p + end)) patterns.add(start + p + end);
      } else if (raw && !bound) skipped.add(raw);
      continue;
    }
    if (!issue.key) continue;
    if (issue.fromData) labels.set(issue.key, issue.text);
    else if (issue.bindingType === "unknown-scoped") guesses.add(issue.key);
    else codeKeys.add(issue.key);
    if (issue.bindingType === "unknown-scoped" || issue.bindingType === "unbound") loose.add(issue.key);
  }
  for (const name of codeKeys) guesses.delete(name);
  for (const name of [...codeKeys, ...guesses]) labels.delete(name);
  // The guesses and the labels go as names too: the server finds `title` in every namespace without a pattern per name.
  return { codeKeys: [...codeKeys, ...guesses, ...labels.keys()], patterns: [...patterns], prefixes: [...prefixes], loose: [...loose], guesses: [...guesses], skipped: [...skipped], labels: [...labels].map(([name, text]) => ({ name, text })), wide: [...wide], ...(reader ? { reader } : {}) };
}

function checkLimits(q: UsageQuery): void {
  for (const field of ["codeKeys", "patterns", "prefixes"] as const) {
    if (q[field].length > USAGE_LIMITS[field]) {
      throw new Error(`The scan found ${q[field].length} ${field}, over the API's ${USAGE_LIMITS[field]}. Check one namespace at a time with --namespace.`);
    }
  }
}

/**
 * The server's comparison, plus one fix-up the old local check had: code that reads an object (`t.raw("nav")`)
 * names a key that is not a leaf. Such a name comes back as missing and its children as unused, so the names that
 * came back missing are asked again as prefixes: a missing name that covers some unused key reads an object, it is
 * not missing, and what it covers is used.
 */
async function compared(ops: OpClient, appId: string, q: UsageQuery, namespace?: string): Promise<KeyUsage> {
  checkLimits(q);
  const ask = (prefixes: string[]) =>
    ops.callOp<KeyUsage>("strings.keys.usage", { appId, ...(namespace ? { namespace } : {}), codeKeys: q.codeKeys, patterns: q.patterns, prefixes });
  const first = await ask(q.prefixes);
  const extra = first.missing.filter((m) => !q.prefixes.includes(m));
  if (extra.length === 0 || first.unused.length === 0 || q.prefixes.length + extra.length > USAGE_LIMITS.prefixes) return first;
  const second = await ask([...q.prefixes, ...extra]);
  const nowUsed = first.unused.filter((u) => !second.unused.some((v) => v.keyId === u.keyId));
  const covers = (name: string) => nowUsed.some((u) => u.namespace === name || `${u.namespace}.${u.key}`.startsWith(`${name}.`) || u.key.startsWith(`${name}.`));
  const objects = new Set(extra.filter(covers));
  if (objects.size === 0) return first;
  const missing = first.missing.filter((m) => !objects.has(m));
  return { ...second, missing, missingTotal: first.missingTotal - (first.missing.length - missing.length) };
}

/**
 * The comparison, and then what the server cannot know: a loose name ends some key's full name, the run-time part of a
 * name holds dots (the server's `*` never does), a key's name stands in quotes in a file the scan does not read, the code
 * reads a key by a name it works out, or a part of the code could not be read. Those keys are used or "not sure", never
 * unused: a person deletes what this calls unused.
 */
export async function keyUsage(ops: OpClient, appId: string, q: UsageQuery, rootDir: string, namespace?: string, notScanned: readonly string[] = []): Promise<SettledUsage> {
  const found = await compared(ops, appId, q, namespace);
  const labels = new Map(q.labels.map((l) => [l.name, l.text]));
  const guesses = new Set([...q.guesses, ...labels.keys()]);
  const missing = found.missing.filter((m) => !guesses.has(m));
  // Without a call that reads a name from data they are plain texts, and so is one no key is called ("Better I18N", an address).
  const maybeMissing = q.reader ? found.missing.filter((m) => /^[\w-]+(?:[.:][\w-]+)*$/.test(labels.get(m) ?? "")) : [];
  const loose = new Set(q.loose);
  const byPattern = (u: { namespace: string; key: string }) => q.wide.some((p) => matchDynamicPattern(p, [u.key, `${u.namespace}.${u.key}`, `${u.namespace}:${u.key}`]).length > 0);
  const left = found.unused.filter((u) => !endsWithName(`${u.namespace}.${u.key}`, loose) && !byPattern(u));
  const read = found.unused.length - left.length;
  const unread = new Set(notScanned);
  const quoted = left.length > 0 ? quotedTextsIn(rootDir, (path) => unread.add(unreadAt(rootDir, path))) : new Set<string>();
  const settled = { ...found, unread: [...unread], used: found.used + read, missing, maybeMissing, missingTotal: found.missingTotal - (found.missing.length - missing.length) };
  if (q.skipped.length > 0 || unread.size > 0) return { ...settled, unused: [], unusedTotal: 0, notSure: left, notSureTotal: found.unusedTotal - read };
  const notSure = left.filter((u) => isMentioned(quoted, u.namespace, u.key));
  const unused = left.filter((u) => !notSure.includes(u));
  return { ...settled, unused, unusedTotal: found.unusedTotal - read - notSure.length, notSure, notSureTotal: notSure.length };
}

/** Why the rest is not sure. What was not read comes first: a person can fix that. */
export const notSureReason = (usage: SettledUsage, q: UsageQuery): string =>
  usage.unread.length > 0 ? notReadMessage(usage.notSureTotal, usage.unread) : notSureMessage(usage.notSureTotal, q.skipped[0]);

export interface UsageOptions extends StringsOptions {
  namespace?: string;
  ci?: boolean;
  delete?: boolean;
  /** The approval id a person gave for the first delete, to run it without waiting again. */
  approval?: string;
  verbose?: boolean;
}

export interface UsageDeps {
  ask?: Ask;
  openBrowser?: (url: string) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  approvalWaitMs?: number;
  /** The scan, replaceable in tests: issues of the app's code. */
  scan?: (rootDir: string, lint: Parameters<typeof scanCode>[1]) => Promise<Scan>;
}

interface Scan {
  issues: Issue[];
  files: number;
  /** Files and folders the scan could not read, or only in part. */
  unread?: string[];
}

/** The names the code reads. A file that is not read whole is in `unread`: the calls in it are not known. */
export async function scanCode(rootDir: string, lint?: { include?: string[]; exclude?: string[] }, command = "lefine strings unused"): Promise<Scan & { unread: string[] }> {
  const { collectFiles, analyzeFile } = await loadAnalyzer(command);
  const unread: string[] = [];
  const files = await collectFiles({ rootDir, include: lint?.include, exclude: lint?.exclude, onUnread: (path) => unread.push(unreadAt(rootDir, path)) });
  const issues: Issue[] = [];
  for (const file of files) {
    try {
      const { issues: found, syntaxError } = await analyzeFile(file, lint as never, false);
      if (syntaxError) unread.push(syntaxErrorAt(rootDir, file, syntaxError));
      issues.push(...found.filter((i) => i.type === "string-variable" && i.severity === "info"));
    } catch {
      unread.push(unreadAt(rootDir, file));
    }
  }
  if (files.length === 0 && unread.length === 0) unread.push(NO_CODE);
  return { issues, files: files.length, unread };
}

async function run(kind: "unused" | "missing", options: UsageOptions, deps: UsageDeps) {
  const target = await resolveTarget(options);
  const session = await openSession(options, target);
  const scan = deps.scan ?? ((dir, lint) => scanCode(dir, lint, `lefine strings ${kind}`));
  const { issues, files, unread } = await scan(target.rootDir, target.context?.lint);
  const q = usageQuery(issues, target.rootDir);
  const usage = await keyUsage(session.ops, session.appId, q, target.rootDir, options.namespace, unread);
  return { target, session, usage, q, files };
}

const listedNote = (shown: number, total: number) => (total > shown ? dim(` (first ${shown} of ${total} listed)`) : "");

export async function stringsUnusedCommand(options: UsageOptions, deps: UsageDeps = {}): Promise<void> {
  try {
    const { session, usage, q, files } = await run("unused", options, deps);
    const say = (line: string) => (options.json ? console.error(line) : console.log(line));
    let deleted = 0;

    if (!options.json) {
      console.log();
      if (usage.unusedTotal > 0) {
        console.log(`  ${bold(String(usage.unusedTotal))} of ${usage.keys} keys are not used in the code${listedNote(usage.unused.length, usage.unusedTotal)}:`);
        for (const u of usage.unused) console.log(`    ${cyan(s(u.namespace))}${dim(".")}${s(u.key)}`);
      } else if (usage.notSureTotal === 0) console.log(`  ${green("✓")} Every key of ${bold(s(session.app.name))} is used (${usage.keys} keys, ${files} files).`);
      if (usage.notSureTotal > 0) {
        console.log(yellow(`  ${s(notSureReason(usage, q))}. ${NOT_SURE_HELP}${options.delete ? ", so --delete leaves them" : ""}:`));
        for (const u of usage.notSure.slice(0, 20)) console.log(dim(`    ${s(u.namespace)}.${s(u.key)}`));
        if (usage.notSureTotal > 20) console.log(dim(`    and ${usage.notSureTotal - 20} more (--json lists them)`));
      }
      console.log();
    }

    if (options.delete && usage.unused.length > 0) {
      // Only what nothing in the project names: a key we are not sure about is never in this list.
      if (!(await confirmOrExplain(`Delete ${usage.unused.length} keys and all their translations? Lefine cannot undo it.`, options, deps.ask))) {
        out(options.json, { ...usage, deleted: 0 }, () => console.log("  Cancelled. Nothing was deleted.\n"));
        return;
      }
      const ids = usage.unused.map((u) => u.keyId);
      for (let i = 0; i < ids.length; i += DELETE_CHUNK) {
        const input = { appId: session.appId, keyIds: ids.slice(i, i + DELETE_CHUNK) };
        const done = await callWithApproval<{ deleted: number }>(session.ops, "strings.keys.delete", input, {
          why: "Deleting keys cannot be undone",
          openBrowser: deps.openBrowser ?? openInBrowser,
          say,
          rerun: rerunWith(["strings", "unused"], { "--delete": true, "--namespace": options.namespace, "--ci": options.ci, "--yes": true, "--project": options.project, "--dir": options.dir, "--api-url": options.apiUrl, "--json": options.json }),
          ...(i === 0 && options.approval ? { approval: options.approval } : {}),
          ...(deps.sleep ? { sleep: deps.sleep } : {}),
          ...(deps.now ? { now: deps.now } : {}),
          ...(deps.approvalWaitMs !== undefined ? { waitMs: deps.approvalWaitMs } : {}),
        }).catch((err: unknown) => {
          if (deleted > 0) say(`  ${deleted} deleted so far.`);
          throw err;
        });
        deleted += Number(done.deleted) || 0;
      }
      if (!options.json) {
        console.log(`  ${green("✓")} Deleted ${deleted} keys. The next publish takes them off the CDN.`);
        if (usage.unusedTotal > usage.unused.length) console.log(dim(`    ${usage.unusedTotal - usage.unused.length} more: run it again.`));
        console.log();
      }
    }

    out(options.json, { ...usage, skipped: q.skipped, ...(options.delete ? { deleted } : {}) }, () => {});
    if (options.ci && usage.unusedTotal - deleted > 0) process.exit(1);
  } catch (err) {
    fail(err, options.json);
  }
}

export async function stringsMissingCommand(options: UsageOptions, deps: UsageDeps = {}): Promise<void> {
  try {
    const { session, usage, q, files } = await run("missing", options, deps);
    out(options.json, { missingTotal: usage.missingTotal, missing: usage.missing, notSure: usage.maybeMissing, keys: usage.keys, unread: usage.unread }, () => {
      console.log();
      if (usage.missingTotal === 0 && usage.unread.length > 0) console.log(`  No missing key in the code the scan could read (${files} files).`);
      else if (usage.missingTotal === 0) console.log(`  ${green("✓")} Every key the code names exists in ${bold(s(session.app.name))} (${files} files).`);
      else {
        console.log(`  ${bold(String(usage.missingTotal))} names in the code have no key in Lefine, so users see the raw name${listedNote(usage.missing.length, usage.missingTotal)}:`);
        for (const m of usage.missing) console.log(`    ${red("-")} ${s(m)}`);
        console.log(dim("    Add them with `lefine strings push`, or in Lefine."));
      }
      if (usage.unread.length > 0) console.log(yellow(`  This list can be incomplete: ${s(unreadMessage(usage.unread))}.`));
      if (usage.maybeMissing.length > 0) console.log(yellow(`  ${s(maybeMissingMessage(usage.maybeMissing, q.reader))}. ${MAYBE_MISSING_HELP}`));
      console.log();
    });
    if (usage.missingTotal > 0) process.exit(1);
  } catch (err) {
    fail(err, options.json);
  }
}
