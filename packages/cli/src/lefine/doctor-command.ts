/**
 * `lefine doctor` (#30, Better's doctor): one report and a 0–100 score for the app. The local half is Better's
 * diagnose() (hard-coded JSX text, toasts, local locale files) with its score and weights unchanged; the CDN
 * comparison there is Better's, so it is off and Lefine's server does that part:
 *   - strings.check, every page: texts that break at run time (ICU, placeholders, markup) → error, Quality
 *   - strings.keys.usage: names in the code with no key → missing-in-remote (warning), keys the code never uses →
 *     unused-remote-key (info, as in Better: no points off); keys it is not sure about are one line, never a list to
 *     remove. The local orphan-keys rule is off: it knows less and took points for the same keys
 *   - strings.releases.preview: a language that misses texts → incomplete-language (warning). An older server does not
 *     say, and then the report does not call the translations clean
 * Texts that are only likely ones (likely-text) are listed apart as info: no points off.
 */

import type { Issue } from "../analyzer/types.js";
import { NO_CODE } from "../analyzer/unread.js";
import type { DoctorReport } from "../doctor/index.js";
import type { I18nDiagnostic } from "../rules/registry.js";
import { RULE_HELP_MAP } from "../rules/categories.js";
import { MAYBE_MISSING_HELP, maybeMissingMessage, NOT_SURE_HELP, unreadMessage } from "../utils/key-mentions.js";
import { fail } from "./auth-commands.js";
import { missesLine, visitorsSee } from "./not-live.js";
import { safeJson, safeText } from "./safe-text.js";
import { openSession, resolveTarget, type StringsOptions } from "./strings-commands.js";
import { keyUsage, notSureReason, usageQuery } from "./strings-usage.js";
import type { AppSummary, CheckPage, IncompleteLanguage, ReleasePreview } from "./types.js";

export interface DoctorCommandOptions extends StringsOptions {
  verbose?: boolean;
  /** Fail under this score (default 70, as Better). */
  threshold?: string;
}

const server = (rule: string, severity: I18nDiagnostic["severity"], category: I18nDiagnostic["category"], message: string, help: string, key?: string, namespace?: string): I18nDiagnostic => ({
  filePath: "(Lefine)",
  line: 0,
  column: 0,
  rule,
  category,
  severity,
  message,
  help,
  ...(key ? { key } : {}),
  ...(namespace ? { namespace } : {}),
});

/** Every page of strings.check, as diagnostics. */
async function serverChecks(ops: Parameters<typeof keyUsage>[0], appId: string): Promise<I18nDiagnostic[]> {
  const out: I18nDiagnostic[] = [];
  let cursor: string | undefined;
  do {
    const page = await ops.callOp<CheckPage>("strings.check", { appId, ...(cursor ? { cursor } : {}) });
    for (const p of page.problems) {
      out.push(server("lefine-check", "error", "Quality", `[${p.locale}] ${p.namespace}.${p.key}: ${p.message}`, "Fix the text in Lefine: a text that breaks here breaks on the page, and an invalid one blocks the publish", p.key, p.namespace));
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return out;
}

/**
 * The languages that miss texts, or null when nobody could say: an older server leaves the field out, and a preview that
 * fails must not fail a doctor that passes today.
 */
async function languagesWithGaps(ops: Parameters<typeof keyUsage>[0], appId: string): Promise<IncompleteLanguage[] | null> {
  try {
    const { incomplete } = await ops.callOp<ReleasePreview>("strings.releases.preview", { appId });
    return Array.isArray(incomplete) ? incomplete : null;
  } catch {
    return null;
  }
}

const incompleteHelp = (app: AppSummary): string => {
  const see = visitorsSee(app);
  return see.length > 0 ? `Translate the missing texts in Lefine, then publish. ${see.map((line) => line.trim()).join(" ")}` : RULE_HELP_MAP["incomplete-language"];
};

export async function lefineDoctorCommand(options: DoctorCommandOptions): Promise<void> {
  try {
    const started = performance.now();
    const target = await resolveTarget(options);
    const session = await openSession(options, target);
    let threshold = 70;
    if (options.threshold !== undefined) {
      threshold = Number(options.threshold);
      if (!Number.isInteger(threshold) || threshold < 0 || threshold > 100) throw new Error("--threshold takes a whole number from 0 to 100.");
    }

    // Loaded here: it reads code with TypeScript, an optional peer of the lefine package.
    let doctor: typeof import("../doctor/index.js");
    let score: typeof import("../doctor/score.js");
    try {
      [doctor, score] = await Promise.all([import("../doctor/index.js"), import("../doctor/score.js")]);
    } catch (err) {
      if (String(err).includes("typescript")) throw new Error("`lefine doctor` reads your code with TypeScript. Add it: npm i -D typescript");
      throw err;
    }
    let issues: Issue[] = [];
    let notScanned: string[] = [];
    // The analyzer writes its --verbose log on stdout, which is one JSON object with --json (it lists every finding anyway).
    // No CDN read at all: a cloned project's config could name any host (security review). Lefine's server
    // compares instead; diagnose() reads only local locale files.
    const local = await doctor.diagnose(target.rootDir, { skipSync: true, skipRemote: true, keysComparedElsewhere: true, likelyText: true, verbose: options.verbose && !options.json, passThreshold: threshold, onIssues: (all, unread) => ([issues, notScanned] = [all, unread]) });

    const keyIssues = issues.filter((i) => i.type === "string-variable" && i.severity === "info");
    const asked = usageQuery(keyIssues, target.rootDir);
    const [checks, usage, gaps] = await Promise.all([serverChecks(session.ops, session.appId), keyUsage(session.ops, session.appId, asked, target.rootDir, undefined, notScanned), languagesWithGaps(session.ops, session.appId)]);
    // An app with no TypeScript or JavaScript (Swift, say) has nothing to fix: its keys are "not sure", and that is all.
    const notRead = usage.unread.filter((at) => at !== NO_CODE);
    const diagnostics = [
      ...local.diagnostics,
      ...checks,
      ...usage.missing.map((m) => server("missing-in-remote", "warning", "Coverage", `"${m}" is used in the code but has no key in Lefine: users see the raw name`, "Add it with `lefine strings push` or in Lefine (`lefine strings missing` lists them)", m)),
      ...(usage.maybeMissing.length > 0 ? [server("missing-in-remote", "info", "Coverage", maybeMissingMessage(usage.maybeMissing, asked.reader), MAYBE_MISSING_HELP)] : []),
      ...(gaps ?? []).map((l) => ({ ...server("incomplete-language", "warning", "Coverage", missesLine(l), incompleteHelp(session.app)), language: l.locale })),
      ...usage.unused.map((u) => server("unused-remote-key", "info", "Performance", `${u.namespace}.${u.key} is in Lefine but the code never uses it`, "Remove it with `lefine strings unused --delete` (a person approves it in Lefine)", u.key, u.namespace)),
      ...(usage.notSureTotal > 0 ? [server("unused-remote-key", "info", "Performance", notSureReason(usage, asked), NOT_SURE_HELP)] : []),
      ...(notRead.length > 0 ? [server("code-not-read", "info", "Quality", `This report can miss something: ${unreadMessage(notRead)}`, "Fix the file or the folder's permissions, then run it again")] : []),
    ];

    const summary = { ...local.summary, total: diagnostics.length, errors: 0, warnings: 0, infos: 0, byCategory: {} as Record<string, number>, keysChecked: Math.max(local.summary.keysChecked, usage.keys) };
    for (const d of diagnostics) {
      summary.byCategory[d.category] = (summary.byCategory[d.category] ?? 0) + 1;
      if (d.severity === "error") summary.errors++;
      else if (d.severity === "warning") summary.warnings++;
      else summary.infos++;
    }
    const total = score.calculateHealthScore(diagnostics, threshold);
    // One warning is 0.15 points and rounds back to 100: an app that misses texts is never 100.
    if (gaps && gaps.length > 0) {
      total.total = Math.min(total.total, 99);
      total.categories.Coverage = Math.min(total.categories.Coverage, 99);
      total.passed = total.total >= threshold;
    }
    const report: DoctorReport = {
      ...local,
      durationMs: Math.round(performance.now() - started),
      diagnostics,
      score: total,
      summary,
    };

    if (options.json) console.log(safeJson({ app: session.appId, ...report, translationsChecked: gaps !== null, unusedTotal: usage.unusedTotal, notSureTotal: usage.notSureTotal, missingTotal: usage.missingTotal, unread: usage.unread }, 2));
    else {
      // Server text and the scanned code's text go to the terminal without escape sequences (security review).
      const shown = report.diagnostics.map((d) => ({
        ...d,
        filePath: safeText(d.filePath),
        message: safeText(d.message),
        help: safeText(d.help),
        ...(d.key !== undefined ? { key: safeText(d.key) } : {}),
        ...(d.namespace !== undefined ? { namespace: safeText(d.namespace) } : {}),
      }));
      (await import("../reporters/doctor-eslint.js")).reportEslint({ ...report, diagnostics: shown }, options.verbose, "lefine", gaps === null ? { Coverage: "no missing keys, translations not checked" } : {});
    }
    if (!report.score.passed) process.exit(1);
  } catch (err) {
    fail(err, options.json);
  }
}
