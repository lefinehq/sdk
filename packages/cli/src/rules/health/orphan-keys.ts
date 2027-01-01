/**
 * Orphan Keys Rule
 *
 * Detects translation keys that exist in remote translation files but
 * are never referenced in code. These "orphan" keys increase bundle size
 * and maintenance burden without providing value.
 *
 * Uses smart matching from the sync pipeline:
 * - Dynamic pattern matching (e.g., `plans.${x}.name` matches `plans.free.name`)
 * - Bound namespace expansion (e.g., `useTranslations("pricing")` covers all children)
 * - Container access detection (keys accessing namespace objects)
 * - A translator whose namespace the scan cannot see (`useStrings(namespace)`): t("title") reads `<any>.title`
 *
 * What it is not sure about it does not call unused: a key whose name stands in quotes somewhere in the project, and
 * every key once the code asks for one by a name it works out at run time (`t(item.key)`) or a part of the code could
 * not be read. That is one info line.
 *
 * When sync analysis is available (CDN connected), this rule is skipped
 * because `unused-remote-key` from getSummary() does the same job more accurately.
 *
 * Category: Performance
 * Default Severity: warning
 */

import { relative } from "node:path";
import { matchDynamicPattern } from "../../analyzer/dynamic-matcher.js";
import { unreadAt } from "../../analyzer/unread.js";
import { endsWithName, isMentioned, NOT_SURE_HELP, notReadMessage, notSureMessage, quotedTextsIn } from "../../utils/key-mentions.js";
import { RULE_CATEGORY_MAP, RULE_HELP_MAP } from "../categories.js";
import type {
  HealthRule,
  HealthRuleContext,
  I18nDiagnostic,
} from "../registry.js";

const RULE_ID = "orphan-keys";

export const orphanKeysRule: HealthRule = {
  id: RULE_ID,
  defaultSeverity: "warning",
  description:
    "Detect translation keys not referenced in code (dead translations)",

  run(context: HealthRuleContext): I18nDiagnostic[] {
    const { sourceLocale, translations, codeKeys, localeFilePaths, allIssues, syncAvailable } = context;

    // Skip when sync analysis is available — unused-remote-key handles this better
    if (syncAvailable) return [];

    // If no code keys were collected, skip — we can't determine orphans
    // without knowing what code actually uses.
    if (codeKeys.size === 0) return [];

    const sourceKeys = translations[sourceLocale];
    if (!sourceKeys) return [];

    const boundNamespaces = new Set<string>(); // useTranslations("pricing")
    const dynamicPatterns: string[] = [];
    const looseNames = new Set<string>(); // t("title") through a translator whose namespace is not in the code
    let anyKey: string | undefined; // the first t(item.key) that can read every key
    for (const issue of allIssues ?? []) {
      const bound = issue.bindingType === "bound-scoped" && !!issue.namespace;
      if (bound) boundNamespaces.add(issue.namespace!);
      if (issue.anyKey) {
        if (!bound) anyKey ??= `${relative(context.rootDir, issue.file)}:${issue.line} ${issue.text}`;
      } else if (issue.isDynamic && issue.pattern) {
        dynamicPatterns.push(issue.pattern);
        if (issue.bindingType === "unknown-scoped") dynamicPatterns.push(`\${any}.${issue.pattern}`);
      } else if (issue.key && (issue.bindingType === "unknown-scoped" || issue.bindingType === "unbound")) looseNames.add(issue.key);
    }

    // Pre-compute: all source keys as array for dynamic matching
    const sourceKeyList = Object.keys(sourceKeys);

    // Pre-compute dynamic pattern regexes and their matched keys
    const dynamicMatchedKeys = new Set<string>();
    for (const pattern of dynamicPatterns) {
      for (const m of matchDynamicPattern(pattern, sourceKeyList)) dynamicMatchedKeys.add(m);
    }

    const diagnostics: I18nDiagnostic[] = [];

    const unused: string[] = [];

    for (const key of sourceKeyList) {
      // 1. Direct match — key is used in code
      if (codeKeys.has(key)) continue;

      // 2. Bound namespace match — key is under a namespace accessed via useTranslations("ns")
      let coveredByNamespace = false;
      for (const ns of boundNamespaces) {
        if (key === ns || key.startsWith(ns + ".")) {
          coveredByNamespace = true;
          break;
        }
      }
      if (coveredByNamespace) continue;

      // 3. Dynamic pattern match — key matches a template literal pattern like `plans.${x}.name`
      if (dynamicMatchedKeys.has(key)) continue;

      // 4. t("title") under a namespace the scan does not know
      if (endsWithName(key, looseNames)) continue;

      unused.push(key);
    }
    if (unused.length === 0) return [];

    const unread = new Set(context.unread);
    const quoted = quotedTextsIn(context.rootDir, (path) => unread.add(unreadAt(context.rootDir, path)));
    const named = (key: string) => quoted.has(key) || isMentioned(quoted, key.split(".")[0]!, key.slice(key.indexOf(".") + 1));
    const orphans = anyKey || unread.size > 0 ? [] : unused.filter((key) => !named(key));
    const notSure = unused.length - orphans.length;
    const at = { filePath: localeFilePaths?.[sourceLocale] ?? `${sourceLocale}.json`, line: 0, column: 0, rule: RULE_ID, category: RULE_CATEGORY_MAP[RULE_ID] || ("Performance" as const) };

    for (const key of orphans) {
      diagnostics.push({
        ...at,
        severity: this.defaultSeverity,
        message: `Key "${key}" exists in translations but is not used in code`,
        help: RULE_HELP_MAP[RULE_ID] || "",
        key,
        namespace: key.split(".")[0] || "default",
      });
    }
    if (notSure > 0) diagnostics.push({ ...at, severity: "info", message: unread.size > 0 ? notReadMessage(notSure, [...unread]) : notSureMessage(notSure, anyKey), help: NOT_SURE_HELP });

    return diagnostics;
  },
};
