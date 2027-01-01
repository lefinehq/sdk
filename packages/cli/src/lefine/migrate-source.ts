/**
 * What `lefine migrate` does to one file. Only migrate.ts loads this, when it runs: it needs TypeScript, which the
 * lefine package only has as an optional peer.
 *
 * It rewrites the calls that map one to one: useTranslations -> useStrings, getTranslations -> lefine.getStrings.
 * TypeScript says which import a name belongs to, so an app's own hook, a shadowed name or a comment is never touched.
 * A call that cannot be moved safely stays as it is, with its import, and is listed with its line: the file keeps
 * working, and a second run changes nothing. What needs a person (a provider, t.raw) is listed, never guessed.
 */

import ts from "typescript";

const CLIENT = new Set(["next-intl", "use-intl", "@better-i18n/use-intl"]);
const SERVER = "next-intl/server";
/** Next renders these on the server when they have no "use client"; useTranslations works there, a client hook throws. */
const SERVER_FILE = /(^|[\\/])app[\\/](.*[\\/])?(page|layout|template|default|loading|not-found)\.[jt]sx?$/;

interface Edit {
  start: number;
  end: number;
  text: string;
}

/** What one old function becomes: `name` is imported from `from`, and a call is `callee(...)`. */
interface Move {
  old: string;
  name: string;
  from: string;
  isNew: (module: string) => boolean;
  member: string;
}

/** One file's text, rewritten. `lefineImport` is where the app's lefine.ts is imported from; `file` gives the language. */
export function migrateSource(source: string, lefineImport = "@/lefine", file = "file.tsx"): { text: string; todo: string[] } {
  const { sourceFile, checker } = bind(source, file);
  const notes = new Map<string, Set<number>>();
  const lineOf = (pos: number): number => sourceFile.getLineAndCharacterOfPosition(pos).line + 1;
  const note = (at: number, message: string): void => {
    notes.set(message, (notes.get(message) ?? new Set()).add(lineOf(at)));
  };
  const todo = (): string[] =>
    [...notes]
      .map(([message, lines]) => ({ message, lines: [...lines].sort((a, b) => a - b) }))
      .sort((a, b) => a.lines[0]! - b.lines[0]!)
      .map(({ message, lines }) => `${lines.length > 1 ? "lines" : "line"} ${lines.join(", ")}: ${message}`);

  // `parseDiagnostics` is on every source file, but not in TypeScript's public types.
  const broken = (sourceFile as unknown as { parseDiagnostics?: ts.DiagnosticWithLocation[] }).parseDiagnostics?.[0];
  if (broken) {
    note(broken.start, "syntax error, so this file is left as it is.");
    return { text: source, todo: todo() };
  }

  const nodes: ts.Node[] = [];
  const collect = (node: ts.Node): void => {
    nodes.push(node);
    ts.forEachChild(node, collect);
  };
  collect(sourceFile);

  const edits: Edit[] = [];
  const imports = sourceFile.statements.filter(ts.isImportDeclaration);
  const client: Move = { old: "useTranslations", name: "useStrings", from: "lefine/react", isNew: (m) => m === "lefine/react", member: "" };
  const server: Move = { old: "getTranslations", name: "lefine", from: lefineImport, isNew: (m) => m === lefineImport || /\/lefine(\.[jt]sx?)?$/.test(m), member: ".getStrings" };
  const isClientFile = sourceFile.statements.some((s) => ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression) && s.expression.text === "use client");
  const added = new Set<Move>();

  for (const decl of imports) {
    const module = (decl.moduleSpecifier as ts.StringLiteral).text;
    const move = CLIENT.has(module) ? client : module === SERVER ? server : undefined;
    const bindings = decl.importClause?.namedBindings;
    if (!move || !bindings || decl.importClause?.isTypeOnly) continue;
    if (ts.isNamespaceImport(bindings)) {
      note(decl.getStart(), `import * as ${bindings.name.text} from "${module}": import the functions by name, then run migrate again.`);
      continue;
    }
    for (const spec of bindings.elements) {
      const name = importedName(spec);
      if (!spec.isTypeOnly && name !== move.old && name !== "NextIntlClientProvider") note(spec.getStart(), `${name} from ${module} has no lefine equivalent, so it stays on ${module}.`);
    }
    const spec = bindings.elements.find((e) => !e.isTypeOnly && importedName(e) === move.old);
    if (spec) moveImport(decl, bindings, spec, module, move);
  }

  for (const node of nodes) {
    if (ts.isIdentifier(node) && node.text === "NextIntlClientProvider" && !ts.isJsxClosingElement(node.parent)) {
      note(node.getStart(), "NextIntlClientProvider: replace with <lefine.Provider locale={locale} namespaces={[...]}> in app/[locale]/layout.tsx.");
    } else if (ts.isPropertyAccessExpression(node) && node.name.text === "raw" && ts.isIdentifier(node.expression) && node.expression.text === "t") {
      note(node.getStart(), "t.raw is not supported: keep long or HTML text in lefine/content, or split it into keys.");
    } else if (ts.isStringLiteral(node) && node.text === "@better-i18n/next") {
      note(node.getStart(), "@better-i18n/next (createI18n, middleware, request config): replace with lefine.ts from `npx lefine init` and proxy.ts.");
    } else if (ts.isStringLiteral(node) && (CLIENT.has(node.text) || node.text === SERVER) && !ts.isImportDeclaration(node.parent)) {
      note(node.getStart(), `"${node.text}" is used here in a way migrate does not change.`);
    }
  }
  return { text: apply(source, edits), todo: todo() };

  /** Every use of one imported function, then the import itself: it goes only when nothing needs it any more. */
  function moveImport(decl: ts.ImportDeclaration, bindings: ts.NamedImports, spec: ts.ImportSpecifier, module: string, move: Move): void {
    const existing = imports
      .filter((d) => d !== decl && !d.importClause?.isTypeOnly && move.isNew((d.moduleSpecifier as ts.StringLiteral).text))
      .flatMap((d) => (d.importClause?.namedBindings && ts.isNamedImports(d.importClause.namedBindings) ? [...d.importClause.namedBindings.elements] : []))
      .find((e) => !e.isTypeOnly && importedName(e) === move.name);
    const target = existing?.name.text ?? move.name;
    const allowed = existing && checker.getSymbolAtLocation(existing.name);
    /** The new name must mean the new import at this place, not something the app already calls that. */
    const taken = (at: ts.Node): boolean => {
      const found = inScope(at, target);
      return found !== undefined && found !== allowed;
    };
    if (taken(sourceFile)) {
      note(spec.getStart(), `${move.old} is kept: this file already uses the name ${target} for something else.`);
      return;
    }

    const symbol = checker.getSymbolAtLocation(spec.name);
    const uses = nodes.filter((n): n is ts.Identifier => ts.isIdentifier(n) && n !== spec.name && n.text === spec.name.text && n.parent !== spec && meaning(n) === symbol);
    const results = uses.filter((u) => ts.isCallExpression(u.parent) && u.parent.expression === u).map((u) => translatorOf(u.parent as ts.CallExpression));
    const traced = new Set(results.filter((r) => typeof r === "object"));
    let kept = 0;
    let moved = 0;
    const keep = (at: ts.Node, why: string): void => {
      kept++;
      note(at.getStart(), `${move.old} is kept: ${why}`);
    };

    const types: ts.Identifier[] = [];
    for (const use of uses) {
      if (ts.isTypeQueryNode(use.parent)) {
        types.push(use);
        continue;
      }
      const call = use.parent;
      if (!ts.isCallExpression(call) || call.expression !== use || call.questionDotToken) {
        keep(use, "it is not called here, so it has to be changed by hand.");
        continue;
      }
      if (taken(use)) {
        keep(use, `${target} means something else here.`);
        continue;
      }
      const problem = call.typeArguments ? "its type argument has to be changed by hand." : translatorProblem(call, traced);
      if (problem) {
        keep(use, problem);
        continue;
      }
      if (move === client) {
        if (call.arguments.length > 1 || call.arguments.some(ts.isSpreadElement)) {
          keep(use, "lefine takes one namespace.");
          continue;
        }
        if (module === "next-intl" && !isClientFile && SERVER_FILE.test(file)) {
          keep(use, "this is a Server Component, and useStrings is for Client Components. Make it async with `const t = await getTranslations({ locale, namespace })`, then run migrate again.");
          continue;
        }
        edits.push({ start: use.getStart(), end: use.getEnd(), text: target });
        if (module === "next-intl" && !isClientFile) note(use.getStart(), 'useStrings works in Client Components only. If a Server Component renders this one, add "use client" or use `await lefine.getStrings(locale, ...)`.');
      } else {
        const args = serverArguments(call, uses);
        if ("problem" in args) {
          keep(use, args.problem);
          continue;
        }
        edits.push({ start: use.getStart(), end: call.getEnd(), text: `${target}${move.member}(${args.text})` });
        if (args.guessed) note(use.getStart(), "getTranslations() without a locale became lefine.getStrings(locale, ...): make sure `locale` is the [locale] param there.");
      }
      moved++;
    }
    // `ReturnType<typeof useTranslations>` describes the t of the calls above, so it moves only together with all of them.
    for (const use of types) {
      if (kept > 0 || taken(use) || strayProblem(traced)) {
        keep(use, "this type has to match the calls that stay.");
        continue;
      }
      edits.push({ start: use.getStart(), end: use.getEnd(), text: `${target}${move.member}` });
      moved++;
    }
    if (kept > 0 && moved === 0) return;

    const literal = decl.moduleSpecifier;
    const quote = literal.getText()[0]!;
    const from = quoted(move.from, quote);
    const isThere = existing !== undefined || added.has(move);
    added.add(move);
    const others = bindings.elements.filter((e) => e !== spec);
    if (kept === 0 && others.length === 0 && !decl.importClause?.name) {
      if (isThere) {
        edits.push({ start: decl.getStart(), end: lineEnd(decl.getEnd(), true), text: "" });
      } else {
        edits.push({ start: spec.getStart(), end: spec.getEnd(), text: move.name }, { start: literal.getStart(), end: literal.getEnd(), text: from });
      }
      return;
    }
    if (!isThere) {
      const newline = source.includes("\r\n") ? "\r\n" : "\n";
      edits.push({ start: decl.getStart(), end: decl.getStart(), text: `import { ${move.name} } from ${from}${decl.getText().endsWith(";") ? ";" : ""}${newline}` });
    }
    if (kept > 0) return;
    edits.push(withoutSpecifier(bindings, spec));
    // Only at the end of a line: a comment would hide code that follows the import.
    if (lineEnd(decl.getEnd(), false) > -1) edits.push({ start: decl.getEnd(), end: decl.getEnd(), text: " // TODO lefine" });
  }

  /** What an identifier refers to; `{ useTranslations }` and `export { useTranslations }` also name the import. */
  function meaning(id: ts.Identifier): ts.Symbol | undefined {
    if (ts.isShorthandPropertyAssignment(id.parent)) return checker.getShorthandAssignmentValueSymbol(id.parent);
    if (ts.isExportSpecifier(id.parent)) return checker.getExportSpecifierLocalTargetSymbol(id.parent);
    return checker.getSymbolAtLocation(id);
  }

  function inScope(at: ts.Node, name: string): ts.Symbol | undefined {
    const any = ts.SymbolFlags.Value | ts.SymbolFlags.Type | ts.SymbolFlags.Namespace | ts.SymbolFlags.Alias;
    return checker.getSymbolsInScope(at, any).find((s) => s.name === name);
  }

  /** The variable that holds t. "direct" when t is used on the spot, "unknown" when it goes somewhere we cannot follow. */
  function translatorOf(call: ts.CallExpression): ts.Symbol | "direct" | "unknown" {
    const value = outermost(call);
    const parent = value.parent;
    if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return checker.getSymbolAtLocation(parent.name) ?? "unknown";
    if ((ts.isCallExpression(parent) || ts.isPropertyAccessExpression(parent)) && parent.expression === value) return "direct";
    // const [t, tNav] = await Promise.all([getTranslations("home"), getTranslations("nav")])
    if (ts.isArrayLiteralExpression(parent) && ts.isCallExpression(parent.parent) && parent.parent.expression.getText() === "Promise.all") {
      const all = outermost(parent.parent).parent;
      const element = ts.isVariableDeclaration(all) && ts.isArrayBindingPattern(all.name) ? all.name.elements[parent.elements.indexOf(value)] : undefined;
      if (element && ts.isBindingElement(element) && ts.isIdentifier(element.name)) return checker.getSymbolAtLocation(element.name) ?? "unknown";
    }
    return "unknown";
  }

  /** Why the t of this call cannot become lefine's t: it has t(key, values), t.rich and t.has, nothing else. */
  function translatorProblem(call: ts.CallExpression, traced: Set<ts.Symbol | string>): string | undefined {
    const t = translatorOf(call);
    if (t === "unknown") return strayProblem(traced);
    if (t === "direct") return useProblem(outermost(call));
    for (const id of nodes) {
      if (!ts.isIdentifier(id) || id.text !== t.name || meaning(id) !== t || id === (t.valueDeclaration as ts.NamedDeclaration | undefined)?.name) continue;
      const problem = useProblem(id);
      if (problem) return problem;
      const at = id.parent;
      if ((ts.isCallExpression(at) && at.expression !== id) || ts.isJsxExpression(at) || ts.isReturnStatement(at) || ts.isShorthandPropertyAssignment(at) || ts.isPropertyAssignment(at)) {
        note(id.getStart(), `${id.text} goes to other code here: check that it takes lefine's t (no raw, no markup).`);
      }
    }
    return undefined;
  }

  function useProblem(t: ts.Expression): string | undefined {
    const at = t.parent;
    if (ts.isPropertyAccessExpression(at) && at.expression === t && at.name.text !== "rich" && at.name.text !== "has") return `${t.getText()}.${at.name.text} (line ${lineOf(at.name.getStart())}) is not in lefine.`;
    if (ts.isElementAccessExpression(at) && at.expression === t) return `${at.getText()} (line ${lineOf(at.getStart())}) has to be changed by hand.`;
    if (ts.isVariableDeclaration(at) && !ts.isIdentifier(at.name)) return "its result is taken apart.";
    const call = ts.isPropertyAccessExpression(at) ? at.parent : at;
    if (ts.isCallExpression(call) && (call.expression === t || call.expression === at) && call.arguments.length > 2) return `lefine's t has no third argument (line ${lineOf(call.getStart())}); formats go in lefine.ts.`;
    return undefined;
  }

  /** A raw or markup call on something that is not one of the variables we followed: it can be the t we lost. */
  function strayProblem(traced: Set<ts.Symbol | string>): string | undefined {
    const stray = nodes.find((n) => ts.isPropertyAccessExpression(n) && /^(raw|markup)$/.test(n.name.text) && !(ts.isIdentifier(n.expression) && traced.has(meaning(n.expression) ?? "")));
    return stray && `.${(stray as ts.PropertyAccessExpression).name.text} (line ${lineOf(stray.getStart())}) is not in lefine, and it can be this t.`;
  }

  /** getTranslations(), ("ns") and ({ locale, namespace }) in any order, as lefine's (locale, namespace). */
  function serverArguments(call: ts.CallExpression, uses: ts.Identifier[]): { text: string; guessed: boolean } | { problem: string } {
    const [arg] = call.arguments;
    if (call.arguments.length > 1) return { problem: "it has more than one argument." };
    let locale: string | undefined;
    let namespace: string | undefined;
    if (arg && ts.isObjectLiteralExpression(arg)) {
      const parts: ts.Node[] = [];
      for (const p of arg.properties) {
        const name = p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : undefined;
        const value = ts.isShorthandPropertyAssignment(p) ? p.name : ts.isPropertyAssignment(p) ? p.initializer : undefined;
        if (!value || (name !== "locale" && name !== "namespace")) return { problem: "its options are more than a locale and a namespace." };
        if (name === "locale") locale = value.getText();
        else namespace = value.getText();
        parts.push(value);
      }
      if (uses.some((u) => u.getStart() > arg.getStart() && u.getEnd() < arg.getEnd())) return { problem: "its options call it again." };
      if (hasComment(arg, parts)) return { problem: "there is a comment in its options that would be lost." };
    } else if (arg) {
      if (!ts.isStringLiteralLike(arg)) return { problem: "its argument is not a plain namespace, so it can also be an object of options." };
      if (hasComment(call, [call.expression, arg])) return { problem: "there is a comment in it that would be lost." };
      namespace = arg.getText();
    } else if (hasComment(call, [call.expression])) {
      return { problem: "there is a comment in it that would be lost." };
    }
    const guessed = locale === undefined;
    if (guessed) {
      const found = inScope(call, "locale")?.declarations?.[0];
      if (!found || found.getStart() > call.getStart()) {
        return { problem: `lefine needs the locale, and there is no \`locale\` here. Write getTranslations({ locale${namespace ? `, namespace: ${namespace}` : ""} }), then run migrate again.` };
      }
    }
    return { text: [locale ?? "locale", ...(namespace === undefined ? [] : [namespace])].join(", "), guessed };
  }

  /** True when there is a comment inside `node` but outside the parts that are copied. */
  function hasComment(node: ts.Node, parts: ts.Node[]): boolean {
    let rest = "";
    let pos = node.getStart();
    for (const p of [...parts].sort((a, b) => a.pos - b.pos)) {
      rest += `${source.slice(pos, p.getStart())} `;
      pos = p.getEnd();
    }
    return /\/[/*]/.test(rest + source.slice(pos, node.getEnd()));
  }

  /** The end of the line when only blanks follow `pos` (with its line break if asked), or -1 / `pos` when code follows. */
  function lineEnd(pos: number, withBreak: boolean): number {
    const blank = /^[ \t]*(\r?\n|$)/.exec(source.slice(pos));
    return blank ? pos + (withBreak ? blank[0].length : 0) : withBreak ? pos : -1;
  }

  /** The list without one name; the other names, their aliases and comments stay. */
  function withoutSpecifier(bindings: ts.NamedImports, spec: ts.ImportSpecifier): Edit {
    const i = bindings.elements.indexOf(spec);
    const next = bindings.elements[i + 1];
    if (next) {
      const between = source.slice(spec.getEnd(), next.getStart());
      const end = /\/[/*]/.test(between) ? spec.getEnd() + between.indexOf(",") + 1 : next.getStart();
      return { start: spec.getStart(), end, text: "" };
    }
    const before = bindings.elements[i - 1]!;
    const start = /\/[/*]/.test(source.slice(before.getEnd(), spec.getStart())) ? spec.getStart() : before.getEnd();
    // A comma after the last name would be the second one in a row when the comma before it has to stay.
    const comma = start === spec.getStart() ? /^\s*,/.exec(source.slice(spec.getEnd())) : null;
    return { start, end: spec.getEnd() + (comma ? comma[0].length : 0), text: "" };
  }
}

/** The file with its names resolved. Only this file: no lib and no imports are read, so it takes milliseconds. */
function bind(source: string, file: string): { sourceFile: ts.SourceFile; checker: ts.TypeChecker } {
  const name = `/${file.replace(/\\/g, "/").split("/").pop()!}`;
  const sourceFile = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
  const program = ts.createProgram({
    rootNames: [name],
    options: { noLib: true, noResolve: true, allowJs: true, target: ts.ScriptTarget.Latest, jsx: ts.JsxEmit.Preserve, types: [] },
    host: {
      getSourceFile: (f) => (f === name ? sourceFile : undefined),
      fileExists: (f) => f === name,
      readFile: () => undefined,
      writeFile: () => undefined,
      getDefaultLibFileName: () => "lib.d.ts",
      getCurrentDirectory: () => "/",
      getCanonicalFileName: (f) => f,
      useCaseSensitiveFileNames: () => true,
      getNewLine: () => "\n",
    },
  });
  return { sourceFile, checker: program.getTypeChecker() };
}

function importedName(spec: ts.ImportSpecifier): string {
  return (spec.propertyName ?? spec.name).text;
}

/** The expression with the `await`, brackets and casts around it. */
function outermost(node: ts.Expression): ts.Expression {
  let value = node;
  while (ts.isAwaitExpression(value.parent) || ts.isParenthesizedExpression(value.parent) || ts.isAsExpression(value.parent) || ts.isNonNullExpression(value.parent) || ts.isSatisfiesExpression(value.parent)) value = value.parent;
  return value;
}

function quoted(text: string, quote: string): string {
  return quote + text.replace(/[\\"'\n\r]/g, (c) => (c === "\n" ? "\\n" : c === "\r" ? "\\r" : c === "\\" || c === quote ? `\\${c}` : c)) + quote;
}

function apply(source: string, edits: Edit[]): string {
  let text = source;
  // From the end, so the places of the earlier edits stay right; edits at one place keep their order.
  for (const { edit } of edits.map((edit, i) => ({ edit, i })).sort((a, b) => b.edit.start - a.edit.start || b.i - a.i)) text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
  return text;
}
