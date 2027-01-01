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
  if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isNonNullExpression(expr) || ts.isSatisfiesExpression(expr) || ts.isTypeAssertionExpression(expr)) {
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
    } else if (op === ts.SyntaxKind.CommaToken || op === ts.SyntaxKind.EqualsToken) {
      namedKeys(expr.right, out);
    } else if (op === ts.SyntaxKind.PlusEqualsToken || op === ts.SyntaxKind.QuestionQuestionEqualsToken || op === ts.SyntaxKind.BarBarEqualsToken || op === ts.SyntaxKind.AmpersandAmpersandEqualsToken) {
      out.anyKey.push(expr);
    }
    // Every other operator gives a number or a yes/no.
  } else if (!isNoText(expr)) {
    out.anyKey.push(expr);
  }
}

/** A number, an object or a function is not a key: this is some other t(). What is not surely one of these can be a key. */
const NO_TEXT = new Set([
  ts.SyntaxKind.NumericLiteral,
  ts.SyntaxKind.BigIntLiteral,
  ts.SyntaxKind.RegularExpressionLiteral,
  ts.SyntaxKind.ObjectLiteralExpression,
  ts.SyntaxKind.ArrayLiteralExpression,
  ts.SyntaxKind.ArrowFunction,
  ts.SyntaxKind.FunctionExpression,
  ts.SyntaxKind.ClassExpression,
  ts.SyntaxKind.NewExpression,
  ts.SyntaxKind.JsxElement,
  ts.SyntaxKind.JsxSelfClosingElement,
  ts.SyntaxKind.JsxFragment,
  ts.SyntaxKind.PrefixUnaryExpression,
  ts.SyntaxKind.PostfixUnaryExpression,
  ts.SyntaxKind.DeleteExpression,
  ts.SyntaxKind.VoidExpression,
  ts.SyntaxKind.TrueKeyword,
  ts.SyntaxKind.FalseKeyword,
  ts.SyntaxKind.NullKeyword,
]);
const isNoText = (expr: ts.Expression): boolean => NO_TEXT.has(expr.kind) || (ts.isIdentifier(expr) && expr.text === "undefined");

function concatPattern(expr: ts.Expression): string {
  if (ts.isParenthesizedExpression(expr)) return concatPattern(expr.expression);
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) return concatPattern(expr.left) + concatPattern(expr.right);
  if (ts.isStringLiteralLike(expr)) return expr.text;
  if (ts.isTemplateExpression(expr)) return extractTemplatePattern(expr);
  return "${x}";
}

/** The function `name` stands for at this call, or null: a parameter, an import, something else, or not in this file. */
function ownFunction(call: ts.Node, name: string): ts.SignatureDeclaration | null {
  const names = (binding: ts.BindingName): boolean => (ts.isIdentifier(binding) ? binding.text === name : binding.elements.some((e) => !ts.isOmittedExpression(e) && names(e.name)));
  for (let scope: ts.Node | undefined = call.parent; scope; scope = scope.parent) {
    if (ts.isFunctionLike(scope) && scope.parameters.some((p) => names(p.name))) return null;
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope) && !ts.isModuleBlock(scope) && !ts.isCaseOrDefaultClause(scope)) continue;
    for (const statement of scope.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) return statement;
      if (!ts.isVariableStatement(statement)) continue;
      const declared = statement.declarationList.declarations.find((d) => names(d.name));
      if (declared) return declared.initializer && (ts.isArrowFunction(declared.initializer) || ts.isFunctionExpression(declared.initializer)) ? declared.initializer : null;
    }
  }
  return null;
}

/**
 * A function this file writes itself under the translator's name is not a translator: `const t = (x) => x * x`. One that
 * hands what it gets to another call can be: `const t = (key) => lefine.translate(key)`.
 */
function isOwnFunction(call: ts.CallExpression, name: string): boolean {
  const own = ownFunction(call, name);
  if (!own) return false;
  let handsOn = false;
  const look = (node: ts.Node): void => {
    if (handsOn) return;
    if (ts.isCallExpression(node) && node.arguments.length > 0) handsOn = true;
    else ts.forEachChild(node, look);
  };
  look((own as ts.FunctionLikeDeclaration).body ?? own);
  return !handsOn;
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
  if (named.anyKey.length > 0 && (known || !isOwnFunction(node, bindingId))) {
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
