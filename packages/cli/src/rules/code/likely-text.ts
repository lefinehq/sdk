/**
 * Likely text detection rule
 *
 * Texts people read that the other rules do not look at:
 *   - a string or a template in JSX, also in a condition: {inStock ? "Add to cart" : `${n} left`}
 *   - title and description in `export const metadata` and in what `generateMetadata` returns
 *   - a string given to a state setter: setError("Enter your name")
 *   - a string in an object named `errors`, or in one that a set…Errors call takes
 *
 * A guess, so it is always "info": it is shown and it never lowers a score.
 */

import ts from "typescript";
import type { Issue, RuleContext } from "../../analyzer/types.js";
import { generateKeyFromContext, truncate } from "../../utils/text.js";
import { CHECK_ATTRIBUTES } from "./jsx-attribute.js";
import { isUserFacingText } from "./string-variable.js";
import { checkTernaryLocale } from "./ternary-locale.js";

const SETTER = /^set[A-Z]/;
/** Setters of values nobody reads. */
const TECHNICAL_SETTER = /(Headers?|Cookies?|Attributes?|Item|Storage|Params?|Query|Property|Token|Class|ClassName|Styles?|Url|Href|Src|Path|Route|Id|Key|Type|Color|Icon|Theme|Locale|Timeout|Interval)$/;
const ERROR_SETTER = /^set\w*?(Errors?|Messages?)$/;
const ERRORS_NAME = /^(errors|errorMessages)$|Errors$/;

type TextNode = ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | ts.TemplateExpression;

export const isTextNode = (node: ts.Node): node is TextNode => ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node);

const calledName = (call: ts.CallExpression): string => (ts.isIdentifier(call.expression) ? call.expression.text : "");

/** The objects this file hands to a set…Errors call, by name: `found` in `setErrors(found)`. */
export function errorObjectNames(sourceFile: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ERROR_SETTER.test(calledName(node))) {
      const arg = node.arguments[0];
      if (arg && ts.isIdentifier(arg)) names.add(arg.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return names;
}

/** The text as written, and as the filters read it: a value in a template counts as "0". Null when it has no word. */
function textOf(node: TextNode): { text: string; sample: string } | null {
  if (!ts.isTemplateExpression(node)) return { text: node.text, sample: node.text.trim() };
  const fixed = [node.head.text, ...node.templateSpans.map((span) => span.literal.text)];
  if (!fixed.some((part) => /\p{L}{2,}/u.test(part))) return null;
  return { text: node.getText().slice(1, -1), sample: fixed.join("0").trim() };
}

const isWrapper = (node: ts.Node): boolean => ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node);

const unwrapUp = (node: ts.Node): ts.Node => {
  let top = node;
  while (isWrapper(top.parent)) top = top.parent;
  return top;
};

/** From a string to the whole value it is one outcome of: up through conditions, &&, || and ??. */
function wholeValue(node: TextNode, ctx: RuleContext): { top: ts.Node; chosen: boolean } | null {
  let top: ts.Node = node;
  let chosen = false;
  for (;;) {
    const parent = top.parent;
    if (isWrapper(parent)) {
      top = parent;
      continue;
    }
    if (ts.isConditionalExpression(parent) && parent.condition !== top) {
      if (checkTernaryLocale(parent, ctx)) return null; // reported there
    } else if (ts.isBinaryExpression(parent)) {
      const op = parent.operatorToken.kind;
      const outcome = op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken || (op === ts.SyntaxKind.AmpersandAmpersandToken && parent.right === top);
      if (!outcome) return { top, chosen };
    } else return { top, chosen };
    chosen = true;
    top = parent;
  }
}

/** The function a returned value belongs to: `return x` or an arrow's own body. */
function returnedFrom(value: ts.Node): ts.Node | null {
  if (ts.isArrowFunction(value.parent) && value.parent.body === value) return value.parent;
  if (!ts.isReturnStatement(value.parent)) return null;
  let node: ts.Node = value.parent;
  while (node && !ts.isFunctionLike(node)) node = node.parent;
  return node ?? null;
}

function functionName(fn: ts.Node): string {
  if (ts.isFunctionDeclaration(fn)) return fn.name?.text ?? "";
  const holder = unwrapUp(fn).parent;
  return ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name) ? holder.name.text : "";
}

const isExported = (declaration: ts.VariableDeclaration): boolean => {
  const statement = declaration.parent.parent;
  return ts.isVariableStatement(statement) && (statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false);
};

const propertyName = (name: ts.PropertyName): string => (ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : "");

/** Whether the path (innermost name first) is a page's title or description. */
const isPageText = (path: string[]): boolean => path[0] === "title" || path[0] === "description" || ((path[0] === "default" || path[0] === "absolute") && path[1] === "title");

/** A property's value: page metadata, or an error message. */
function isKnownProperty(property: ts.PropertyAssignment, errorObjects: ReadonlySet<string>): boolean {
  const path = [propertyName(property.name)];
  let object = unwrapUp(property.parent);
  while (ts.isPropertyAssignment(object.parent)) {
    path.push(propertyName(object.parent.name));
    object = unwrapUp(object.parent.parent);
  }
  if (path.slice(1).some((name) => ERRORS_NAME.test(name))) return true;

  const holder = object.parent;
  if (ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name)) {
    const name = holder.name.text;
    return ERRORS_NAME.test(name) || errorObjects.has(name) || (name === "metadata" && isExported(holder) && isPageText(path));
  }
  if (ts.isCallExpression(holder)) return ERROR_SETTER.test(calledName(holder));
  const fn = returnedFrom(object);
  if (!fn) return false;
  if (functionName(fn) === "generateMetadata") return isPageText(path);
  // setErrors((before) => ({ ...before, name: "Enter your name" }))
  return ts.isCallExpression(fn.parent) && ERROR_SETTER.test(calledName(fn.parent));
}

/** `errors.name = "…"`, `errors["name"] = "…"`, `state.errors.name = "…"`. */
function isErrorTarget(target: ts.Expression, errorObjects: ReadonlySet<string>): boolean {
  if (!ts.isPropertyAccessExpression(target) && !ts.isElementAccessExpression(target)) return false;
  const object = target.expression;
  if (ts.isIdentifier(object)) return ERRORS_NAME.test(object.text) || errorObjects.has(object.text);
  return ts.isPropertyAccessExpression(object) && ERRORS_NAME.test(object.name.text);
}

function isShown(node: TextNode, top: ts.Node, chosen: boolean, errorObjects: ReadonlySet<string>): boolean {
  const parent = top.parent;
  if (ts.isJsxExpression(parent)) {
    const holder = parent.parent;
    if (ts.isJsxElement(holder) || ts.isJsxFragment(holder)) return true;
    // title={"…"} is the jsx-attribute rule's.
    return ts.isJsxAttribute(holder) && CHECK_ATTRIBUTES.has(holder.name.getText()) && (chosen || !ts.isStringLiteral(node));
  }
  if (ts.isCallExpression(parent)) {
    const name = calledName(parent);
    // A state setter takes one value. With two, the first is a name: setHeader("Content-Type", type).
    return parent.arguments.length === 1 && parent.arguments[0] === top && SETTER.test(name) && !TECHNICAL_SETTER.test(name);
  }
  if (ts.isPropertyAssignment(parent)) return parent.initializer === top && isKnownProperty(parent, errorObjects);
  if (ts.isBinaryExpression(parent)) return parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.right === top && isErrorTarget(parent.left, errorObjects);
  return false;
}

/**
 * Check a string or template for text people read. `errorObjects`: errorObjectNames of the same file.
 */
export function checkLikelyText(node: TextNode, ctx: RuleContext, errorObjects: ReadonlySet<string>): Issue | null {
  const words = textOf(node);
  if (!words || !isUserFacingText(words.sample)) return null;
  const value = wholeValue(node, ctx);
  if (!value || !isShown(node, value.top, value.chosen, errorObjects)) return null;

  const pos = ctx.sourceFile.getLineAndCharacterOfPosition(node.getStart());
  return {
    file: ctx.filePath,
    line: pos.line + 1,
    column: pos.character + 1,
    text: words.text,
    type: "likely-text",
    severity: "info",
    message: `Likely text: "${truncate(words.text, 60)}"`,
    suggestedKey: generateKeyFromContext(words.text, ctx.filePath),
  };
}
