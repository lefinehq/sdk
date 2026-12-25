/**
 * Translation function detection rule
 *
 * Detects t() function calls to extract translation keys used in code
 */

import ts from "typescript";
import type { Issue, RuleContext } from "../../analyzer/types.js";

/**
 * Translation function names to detect
 */
const TRANSLATION_FUNCTIONS = new Set(["t", "useTranslation", "useTranslations", "useT", "useScopedT"]);

/**
 * Hook calls whose first argument is a NAMESPACE, not a translation key.
 * They create bindings (handled by the namespace pre-scan) — extracting a
 * key from the hook call itself produces phantom keys like "common".
 */
const NAMESPACE_HOOKS = new Set(["useTranslation", "useTranslations", "useT", "useScopedT"]);

/**
 * Check if identifier looks like a translator variable
 * Common patterns: t, tUser, tAuth, tCommon, etc.
 */
function looksLikeTranslator(name: string): boolean {
  // Single 't' or starts with 't' followed by uppercase (tUser, tAuth, etc.)
  return name === "t" || /^t[A-Z]/.test(name);
}

/** What one argument of t() can name: whole keys, keys with a run-time part, or (anyKey) nothing the code says. */
interface NamedKeys {
  literals: ts.StringLiteralLike[];
  patterns: { node: ts.Expression; pattern: string }[];
  anyKey: ts.Expression[];
}

/** Both sides of `a ? "x" : "y"` and `a ?? "x"` are keys; `"plans." + id` is a pattern. */
function namedKeys(expr: ts.Expression, out: NamedKeys): void {
  if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isNonNullExpression(expr) || ts.isSatisfiesExpression(expr)) {
    return namedKeys(expr.expression, out);
  }
  if (ts.isStringLiteralLike(expr)) {
    out.literals.push(expr);
  } else if (ts.isTemplateExpression(expr)) {
    out.patterns.push({ node: expr, pattern: extractTemplatePattern(expr) });
  } else if (ts.isConditionalExpression(expr)) {
    namedKeys(expr.whenTrue, out);
    namedKeys(expr.whenFalse, out);
  } else if (ts.isBinaryExpression(expr)) {
    const op = expr.operatorToken.kind;
    if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) {
      namedKeys(expr.left, out);
      namedKeys(expr.right, out);
    } else if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
      namedKeys(expr.right, out);
    } else if (op === ts.SyntaxKind.PlusToken) {
      const pattern = concatPattern(expr);
      if (pattern.replace(/\$\{[^}]*\}/g, "") === "") out.anyKey.push(expr);
      else out.patterns.push({ node: expr, pattern });
    }
  } else if (
    ts.isIdentifier(expr) ? expr.text !== "undefined" : ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr) || ts.isCallExpression(expr) || ts.isAwaitExpression(expr)
  ) {
    out.anyKey.push(expr);
  }
  // A number, an object or a function is not a key: this is some other t().
}

function concatPattern(expr: ts.Expression): string {
  if (ts.isParenthesizedExpression(expr)) return concatPattern(expr.expression);
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) return concatPattern(expr.left) + concatPattern(expr.right);
  if (ts.isStringLiteralLike(expr)) return expr.text;
  if (ts.isTemplateExpression(expr)) return extractTemplatePattern(expr);
  return "${x}";
}

/** A function this file writes itself under the translator's name (`const t = (x) => ...`) is not a translator. */
function isOwnFunction(sourceFile: ts.SourceFile, name: string): boolean {
  let own = false;
  const look = (node: ts.Node): void => {
    if (own) return;
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) own = true;
    else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) own = true;
    else ts.forEachChild(node, look);
  };
  look(sourceFile);
  return own;
}

/**
 * Check for translation function calls: every key one call can name.
 */
export function checkTranslationFunction(
  node: ts.CallExpression,
  ctx: RuleContext,
): Issue[] {
  const bindingId = getBindingIdentifier(node);
  if (!bindingId) return [];

  // Namespace hooks bind a namespace — their argument is never a key
  if (NAMESPACE_HOOKS.has(bindingId)) return [];

  // Check if this identifier is bound to a translation namespace
  let binding = ctx.namespaceMap?.[bindingId];
  const known = binding !== undefined;

  // Fast path: skip non-translation calls entirely (useState, useEffect, etc.)
  if (!binding && !TRANSLATION_FUNCTIONS.has(bindingId) && !looksLikeTranslator(bindingId)) {
    return [];
  }

  if (!binding && !TRANSLATION_FUNCTIONS.has(bindingId)) {
    // looksLikeTranslator matched — create a synthetic binding
    if (ctx.verbose) {
      const pos = ctx.sourceFile.getLineAndCharacterOfPosition(node.getStart());
      console.log(
        `[VERBOSE] Accepting translator by pattern: ${bindingId} at ${ctx.filePath}:${pos.line + 1}`,
      );
    }
    binding = { type: "unknown-scoped", dynamic: false };
  }

  // Get the first argument (translation key)
  const firstArg = node.arguments[0];
  if (!firstArg) return [];
  const named: NamedKeys = { literals: [], patterns: [], anyKey: [] };
  namedKeys(firstArg, named);

  const prefix = binding?.type === "bound-scoped" ? binding.namespace : undefined;
  // Apply namespace prefix if bound to a specific namespace
  const full = (name: string) => (prefix && !name.startsWith(`${prefix}.`) ? `${prefix}.${name}` : name);
  const at = (arg: ts.Node) => {
    const pos = ctx.sourceFile.getLineAndCharacterOfPosition(arg.getStart());
    return {
      file: ctx.filePath,
      line: pos.line + 1,
      column: pos.character + 1,
      type: "string-variable" as const,
      severity: "info" as const,
      bindingType: binding?.type || ("unbound" as const),
      namespace: binding?.namespace,
    };
  };

  // t("auth.login")
  const issues: Issue[] = named.literals.map((arg) => {
    const key = full(arg.text);
    return { ...at(arg), text: arg.text, message: `Translation key: "${key}"`, key };
  });

  // t(`plans.${planKey}.name`)
  for (const { node: arg, pattern } of named.patterns) {
    const fullPattern = full(pattern);
    if (ctx.stats) ctx.stats.dynamicKeys++;
    issues.push({ ...at(arg), text: pattern, message: `Dynamic translation key pattern: "${fullPattern}"`, key: fullPattern, pattern: fullPattern, isDynamic: true });
  }

  // t(item.key): no name to report, but a check for unused keys has to know that this call can read any of them
  if (named.anyKey.length > 0 && (known || !isOwnFunction(ctx.sourceFile, bindingId))) {
    if (ctx.stats) ctx.stats.dynamicKeys++;
    const text = node.getText().replace(/\s+/g, " ").slice(0, 80);
    issues.push({ ...at(firstArg), text, message: `Translation key worked out at run time: ${text}`, anyKey: true });
  }
  return issues;
}

/**
 * Extract pattern from template literal
 */
function extractTemplatePattern(node: ts.TemplateExpression): string {
  let pattern = node.head.text;

  for (const span of node.templateSpans) {
    const expr = span.expression;
    let placeholder = "${x}";

    if (ts.isIdentifier(expr)) {
      placeholder = `\${${expr.text}}`;
    } else if (ts.isPropertyAccessExpression(expr)) {
      placeholder = `\${${expr.getText()}}`;
    }

    pattern += placeholder + span.literal.text;
  }

  return pattern;
}

/**
 * Extract the binding identifier from a call expression.
 * Handles: t(), t.raw(), t.rich(), t.has()
 */
function getBindingIdentifier(node: ts.CallExpression): string | null {
  const expr = node.expression;

  // Simple identifier: t()
  if (ts.isIdentifier(expr)) {
    return expr.text;
  }

  // Property access: t.raw(), t.rich(), t.has()
  if (
    ts.isPropertyAccessExpression(expr) &&
    ts.isIdentifier(expr.expression)
  ) {
    const propName = expr.name.text;
    if (["raw", "rich", "has"].includes(propName)) {
      return expr.expression.text;
    }
  }

  return null;
}
