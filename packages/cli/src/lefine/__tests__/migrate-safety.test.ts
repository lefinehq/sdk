import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { migrateCommand } from "../migrate.js";
import { migrateSource } from "../migrate-source.js";

/** Syntax errors and names that mean nothing (2304, 18004) or two things (2300, 2440) in a file. */
function problems(text: string): string[] {
  const sourceFile = ts.createSourceFile("/a.tsx", `${text}\nexport {};\n`, ts.ScriptTarget.Latest, true);
  const globals = ts.createSourceFile("/g.d.ts", "declare const params: any, Promise: any, cards: any, vi: any, show: any; declare namespace JSX { interface IntrinsicElements { [k: string]: any } }", ts.ScriptTarget.Latest, true);
  const program = ts.createProgram({
    rootNames: ["/a.tsx", "/g.d.ts"],
    options: { noLib: true, noResolve: true, jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, types: [] },
    host: {
      ...ts.createCompilerHost({}),
      getSourceFile: (f) => (f === "/a.tsx" ? sourceFile : f === "/g.d.ts" ? globals : undefined),
      fileExists: (f) => f === "/a.tsx" || f === "/g.d.ts",
    },
  });
  const names = program.getSemanticDiagnostics(sourceFile).filter((d) => [2300, 2304, 2440, 2451, 2552, 18004].includes(d.code));
  return [...program.getSyntacticDiagnostics(sourceFile), ...names].map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
}

/** Migrates, and checks what every result must be: names that exist, and nothing left for a second run. */
function migrate(source: string, lefineImport?: string): { text: string; todo: string[] } {
  expect(problems(source)).toEqual([]);
  const result = migrateSource(source, lefineImport);
  expect(problems(result.text)).toEqual([]);
  expect(migrateSource(result.text, lefineImport).text).toBe(result.text);
  return result;
}

describe("lefine migrate keeps existing bindings valid", () => {
  it("rewrites namespace-first options", () => {
    const { text } = migrateSource(`import { getTranslations } from "next-intl/server";
const t = await getTranslations({ namespace: "home", locale });
`);
    expect(text).toBe(`import { lefine } from "@/lefine";
const t = await lefine.getStrings(locale, "home");
`);
  });

  it("keeps useFormatter in use-intl without adding a next-intl dependency", () => {
    const { text, todo } = migrate(`import { useTranslations, useFormatter } from "use-intl";
const t = useTranslations("home");
const formatter = useFormatter();
`);
    expect(text).toBe(`import { useStrings } from "lefine/react";
import { useFormatter } from "use-intl"; // TODO lefine
const t = useStrings("home");
const formatter = useFormatter();
`);
    expect(todo).toEqual(["line 1: useFormatter from use-intl has no lefine equivalent, so it stays on use-intl."]);
  });

  it("leaves the app's own hook alone when only useLocale comes from next-intl", () => {
    const source = `import { useTranslations } from "./my-hook";
import { useLocale } from "next-intl";
const t = useTranslations(useLocale());
`;
    expect(migrate(source).text).toBe(source);
  });

  it("follows an alias", () => {
    expect(migrate(`import { useTranslations as useT } from "use-intl";\nconst t = useT("home");\n`).text).toBe(`import { useStrings } from "lefine/react";\nconst t = useStrings("home");\n`);
    expect(migrate(`import { getTranslations as load } from "next-intl/server";\nconst t = await load({ locale: params.locale });\n`).text).toBe(
      `import { lefine } from "@/lefine";\nconst t = await lefine.getStrings(params.locale);\n`,
    );
  });

  it("does not touch a shadowed name, a property, a text or a comment", () => {
    const { text } = migrate(`import { useTranslations } from "use-intl";
// useTranslations("old") was here
function A(useTranslations: any) { return useTranslations("inner"); }
const b = show.useTranslations("x") + "useTranslations(";
const t = useTranslations("home");
`);
    expect(text).toBe(`import { useStrings } from "lefine/react";
// useTranslations("old") was here
function A(useTranslations: any) { return useTranslations("inner"); }
const b = show.useTranslations("x") + "useTranslations(";
const t = useStrings("home");
`);
  });

  it("keeps a call whose t uses raw, markup or formats, with its import, and moves the others", () => {
    const { text, todo } = migrate(`import { useTranslations } from "use-intl";
function A() { const t = useTranslations("a"); return t.raw("html"); }
function B() { const t = useTranslations("b"); return t("x", {}, {}); }
function C() { const t = useTranslations("c"); return t.rich("x", { b: show }) && t.has("y") && t("z", { n: 1 }); }
`);
    expect(text).toBe(`import { useStrings } from "lefine/react";
import { useTranslations } from "use-intl";
function A() { const t = useTranslations("a"); return t.raw("html"); }
function B() { const t = useTranslations("b"); return t("x", {}, {}); }
function C() { const t = useStrings("c"); return t.rich("x", { b: show }) && t.has("y") && t("z", { n: 1 }); }
`);
    expect(todo).toContain("line 2: useTranslations is kept: t.raw (line 2) is not in lefine.");
    expect(todo).toContain("line 3: useTranslations is kept: lefine's t has no third argument (line 3); formats go in lefine.ts.");
  });

  it("finds t behind Promise.all, and keeps the calls when a raw cannot be followed", () => {
    const load = (rest: string): string => `import { getTranslations } from "next-intl/server";
const [t, card] = await Promise.all([getTranslations({ locale: "en", namespace: "a" }), getTranslations({ locale: "en", namespace: "b" })]);
${rest}
`;
    expect(migrate(load(`show(card.raw("x"));`)).text).toBe(`import { lefine } from "@/lefine";
import { getTranslations } from "next-intl/server";
const [t, card] = await Promise.all([lefine.getStrings("en", "a"), getTranslations({ locale: "en", namespace: "b" })]);
show(card.raw("x"));
`);
    const lost = `import { getTranslations } from "next-intl/server";\nconst later = show(getTranslations({ locale: "en" }));\nshow(later.raw("x"));\n`;
    expect(migrate(lost).text).toBe(lost);
  });

  it("without a locale: uses the one that is there, or keeps the call and says what to write", () => {
    expect(migrate(`import { getTranslations } from "next-intl/server";\nasync function A({ locale }: any) { const t = await getTranslations("a"); }\n`).text).toBe(
      `import { lefine } from "@/lefine";\nasync function A({ locale }: any) { const t = await lefine.getStrings(locale, "a"); }\n`,
    );
    for (const body of [`const t = await getTranslations("a");`, `const t = await getTranslations("a"); const { locale } = await params;`]) {
      const source = `import { getTranslations } from "next-intl/server";\nasync function A() { ${body} }\n`;
      const { text, todo } = migrate(source);
      expect(text).toBe(source);
      expect(todo).toEqual(['line 2: getTranslations is kept: lefine needs the locale, and there is no `locale` here. Write getTranslations({ locale, namespace: "a" }), then run migrate again.']);
    }
  });

  it("keeps getTranslations when its options are not only a locale and a namespace, or hold a comment", () => {
    for (const arg of ["{ locale: 'en', ...show }", "{ locale: 'en', namespace: 'a', onError: show }", "show", "{ locale: 'en', /* main */ namespace: 'a' }"]) {
      const source = `import { getTranslations } from "next-intl/server";\nconst t = await getTranslations(${arg});\n`;
      const { text, todo } = migrate(source);
      expect(text).toBe(source);
      expect(todo.join("\n")).toContain("line 2: getTranslations is kept:");
    }
  });

  it("does not take a name the app already uses", () => {
    const top = `import { getTranslations } from "next-intl/server";\nconst lefine = show();\nconst t = await getTranslations({ locale: "en" });\n`;
    expect(migrate(top).text).toBe(top);
    const inner = `import { useTranslations } from "use-intl";\nfunction A(useStrings: any) { return useTranslations("a"); }\n`;
    expect(migrate(inner).text).toBe(inner);
  });

  it("uses an import of lefine that is already there", () => {
    expect(migrate(`import { useStrings as useS } from "lefine/react";\nimport { useTranslations } from "use-intl";\nconst a = useS("a"), b = useTranslations("b");\n`).text).toBe(
      `import { useStrings as useS } from "lefine/react";\nconst a = useS("a"), b = useS("b");\n`,
    );
    expect(migrate(`import { lefine } from "../lefine";\nimport { getTranslations, getLocale } from "next-intl/server";\nconst t = await getTranslations({ locale: await getLocale() });\n`).text).toBe(
      `import { lefine } from "../lefine";\nimport { getLocale } from "next-intl/server"; // TODO lefine\nconst t = await lefine.getStrings(await getLocale());\n`,
    );
  });

  it("keeps quotes, types, aliases and comments of the import", () => {
    expect(
      migrate(`import {
  useTranslations, // for texts
  useLocale as useLang, // for links
  type Locale,
} from 'use-intl'
const t = useTranslations('a')
`).text,
    ).toBe(`import { useStrings } from 'lefine/react'
import {
   // for texts
  useLocale as useLang, // for links
  type Locale,
} from 'use-intl' // TODO lefine
const t = useStrings('a')
`);
    expect(migrate(`import { useLocale, /* texts */ useTranslations, } from "use-intl"; const t = useTranslations("a");\n`).text).toBe(
      `import { useStrings } from "lefine/react";\nimport { useLocale, /* texts */  } from "use-intl"; const t = useStrings("a");\n`,
    );
  });

  it("keeps uses that are not calls, and lists other ways to load next-intl", () => {
    const source = `import { useTranslations } from "use-intl";
import * as intl from "next-intl";
export { useTranslations };
vi.mock("next-intl", () => ({ useTranslations }));
const t = intl.useTranslations("a");
`;
    const { text, todo } = migrate(source);
    expect(text).toBe(source);
    expect(todo).toEqual([
      'line 2: import * as intl from "next-intl": import the functions by name, then run migrate again.',
      "lines 3, 4: useTranslations is kept: it is not called here, so it has to be changed by hand.",
      'line 4: "next-intl" is used here in a way migrate does not change.',
    ]);
  });

  it("moves the type of t together with its calls, or not at all", () => {
    const code = (body: string): string => `import { useTranslations } from "use-intl";\ntype T = typeof useTranslations;\nconst t = useTranslations("a");\n${body}`;
    expect(migrate(code("")).text).toBe(`import { useStrings } from "lefine/react";\ntype T = typeof useStrings;\nconst t = useStrings("a");\n`);
    expect(migrate(code(`t.raw("x");\n`)).text).toBe(code(`t.raw("x");\n`));
  });

  it("says when useStrings may be in a Server Component", () => {
    const source = `import { useTranslations } from "next-intl";\nconst t = useTranslations("a");\n`;
    expect(migrate(source).todo.join("\n")).toContain("line 2: useStrings works in Client Components only.");
    expect(migrate(`"use client";\n${source}`).todo).toEqual([]);
  });

  it("keeps useTranslations in a Next page or layout, which the server renders", () => {
    const source = `import { useTranslations } from "next-intl";\nexport default function Page() { const t = useTranslations("a"); }\n`;
    for (const file of ["/x/src/app/[locale]/page.tsx", "app/layout.jsx"]) {
      const { text, todo } = migrateSource(source, undefined, file);
      expect(text).toBe(source);
      expect(todo.join("\n")).toContain("line 2: useTranslations is kept: this is a Server Component");
      expect(migrateSource(`"use client";\n${source}`, undefined, file).text).toContain('useStrings("a")');
    }
    expect(migrateSource(source, undefined, "/x/src/components/page.tsx").text).toContain('useStrings("a")');
  });

  it("leaves a file with a syntax error as it is", () => {
    const source = `import { useTranslations } from "next-intl";\nconst t = useTranslations("a";\n`;
    expect(migrateSource(source)).toEqual({ text: source, todo: ["line 2: syntax error, so this file is left as it is."] });
  });

  it("reads a .ts file as TypeScript, not as JSX", () => {
    expect(migrateSource(`import { useTranslations } from "use-intl";\nconst t = <any>useTranslations("a");\n`, undefined, "a.ts").text).toBe(`import { useStrings } from "lefine/react";\nconst t = <any>useStrings("a");\n`);
  });
});

describe("lefine migrate on a folder", () => {
  let dir: string;
  let log: ReturnType<typeof spyOn>;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lefine-migrate-"));
    log = spyOn(console, "log").mockImplementation(() => undefined);
  });
  afterEach(() => {
    log.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  });

  it("changes nothing without --write, and nothing on a second --write", async () => {
    const file = join(dir, "a.tsx");
    const source = `"use client";\r\nimport { useTranslations, useLocale } from "next-intl";\r\nconst t = useTranslations("a");\r\n`;
    writeFileSync(file, source);
    await migrateCommand(dir, {});
    expect(readFileSync(file, "utf-8")).toBe(source);
    await migrateCommand(dir, { write: true });
    const once = readFileSync(file, "utf-8");
    expect(once).toBe(`"use client";\r\nimport { useStrings } from "lefine/react";\r\nimport { useLocale } from "next-intl"; // TODO lefine\r\nconst t = useStrings("a");\r\n`);
    await migrateCommand(dir, { write: true });
    expect(readFileSync(file, "utf-8")).toBe(once);
  });

  it("never writes a file that is not UTF-8", async () => {
    const file = join(dir, "a.js");
    const bytes = Buffer.concat([Buffer.from(`import { useTranslations } from "use-intl";\nconst t = useTranslations("a"); // caf`), Buffer.from([0xe9, 0x0a])]);
    writeFileSync(file, bytes);
    await migrateCommand(dir, { write: true });
    expect(readFileSync(file).equals(bytes)).toBe(true);
  });
});
