/**
 * A push of many namespaces is one import call per language. The server here keeps texts and a marker as Lefine does, and
 * takes namespace "*" or, like a server from before it, refuses that name.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parts } from "../push-parts.js";
import { stringsPushCommand } from "../strings-commands.js";

const real = { fetch: globalThis.fetch, exit: process.exit, log: console.log, err: console.error };
const APP = { id: "app_web1", slug: "web", name: "Web", sourceLocale: "en", targetLocales: ["de"], keyCount: 1 };

let dir: string;
let out: string[];
let calls: Array<{ name: string; input: any }>;
let texts: Record<string, Record<string, string>>;
let marker: number;
/** The server takes namespace "*". */
let every: boolean;
/** It honours `overwrite: false`. */
let keeps: boolean;
/** It knows `includeSame`. */
let includes: boolean;
/** Namespaces with a source text that waits for a person. */
let waiting: Set<string>;

type Row = { ns: string; key: string; text: string; before: string | null; known: boolean };
const rowsOf = (input: any): Row[] =>
  Object.entries(input.namespace === "*" ? JSON.parse(input.content) : { [input.namespace]: JSON.parse(input.content) }).flatMap(([ns, t]) =>
    Object.entries(t as Record<string, string>).map(([key, text]) => ({ ns, key, text, before: texts[`${ns}.${key}`]?.[input.locale] ?? null, known: Boolean(texts[`${ns}.${key}`]) })),
  );

function preview(input: any) {
  const rows = rowsOf(input);
  const kept = rows.filter((r) => input.overwrite === false && keeps && r.before && r.before !== r.text);
  const copies = rows.filter((r) => !(input.includeSame && includes) && input.locale !== "en" && r.text.split(" ").length >= 3 && texts[`${r.ns}.${r.key}`]?.en === r.text);
  const writes = rows.filter((r) => r.before !== r.text && !kept.includes(r) && !copies.includes(r));
  const count = (all: Row[]) => {
    const [w, n] = [all.filter((r) => writes.includes(r)), all.length];
    const created = w.filter((r) => !r.known).length;
    return { created, updated: w.length - created, skipped: n - w.length, dropped: 0 };
  };
  const names = [...new Set(rows.map((r) => r.ns))];
  const many = input.namespace === "*";
  return {
    digest: `d${marker}`.padEnd(64, "0"),
    source: rows.length,
    tally: count(rows),
    dropped: [],
    newNamespace: false,
    alreadyImported: null,
    replaces: { texts: writes.filter((r) => r.before).length, byPeople: 0 },
    sourceCopies: { texts: copies.length, missing: copies.length, keys: copies.map((r) => (many ? `${r.ns}.${r.key}` : r.key)) },
    ...(input.overwrite === false && keeps ? { kept: { texts: kept.length, keys: kept.map((r) => `${r.ns}.${r.key}`) } } : {}),
    ...(many
      ? {
          namespaces: names.map((name) => {
            const own = rows.filter((r) => r.ns === name);
            return { name, ...count(own), leftOut: own.filter((r) => copies.includes(r)).length, kept: own.filter((r) => kept.includes(r)).length, isNew: false, alone: input.locale === "en" && (waiting.has(name) || own.some((r) => writes.includes(r) && r.before)) };
          }),
        }
      : {}),
    changes: { locales: [{ locale: input.locale, added: 0, edited: 0, removed: 0, truncated: false, items: writes.map((r) => ({ namespace: r.ns, key: r.key, kind: r.before ? "edited" : "added", before: r.before, after: r.text, author: null })) }] },
    writes,
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lefine-together-"));
  mkdirSync(join(dir, "locales"));
  process.env.LEFINE_HOME = join(dir, "home");
  process.env.LEFINE_TOKEN = "lfn_test_token_value";
  process.env.LEFINE_API_URL = "http://api.test";
  [out, calls, texts, marker, every, keeps, includes, waiting] = [[], [], {}, 1, true, true, true, new Set()];
  console.log = (...a: unknown[]) => void out.push(a.join(" "));
  console.error = (...a: unknown[]) => void out.push(a.join(" "));
  process.exit = ((code?: number) => {
    throw new Error(`exit:${code ?? 0}`);
  }) as typeof process.exit;
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const name = String(url).split("/v1/ops/")[1]!;
    const { input } = JSON.parse(String(init?.body));
    calls.push({ name, input });
    const no = (code: string, message: string, status: number) => Response.json({ ok: false, error: { code, message } }, { status });
    const ok = (data: unknown) => Response.json({ ok: true, data });
    if (name === "strings.apps.list") return ok({ items: [APP] });
    if (name.startsWith("strings.import.") && input.namespace === "*" && !every) return no("BAD_INPUT", "namespace: letters, digits, dot, dash or underscore", 400);
    if (name.startsWith("strings.import.") && input.namespace !== "*" && input.includeSame) return no("BAD_INPUT", 'includeSame works with namespace "*" only', 400);
    if (name === "strings.import.preview") {
      const { writes: _, ...shown } = preview(input);
      return ok(shown);
    }
    if (name === "strings.import.apply") {
      if (input.digest !== `d${marker}`.padEnd(64, "0")) return no("CONFLICT", "The app changed since this preview", 409);
      const { writes, tally } = preview(input);
      // A key's push never replaces a source text: that one waits.
      const held = writes.filter((r) => input.locale === "en" && r.before);
      if (held.length > 0 && input.namespace === "*") return no("BAD_INPUT", "Send it in a call of its own", 400);
      for (const r of writes) if (!held.includes(r)) (texts[`${r.ns}.${r.key}`] ??= {})[input.locale] = r.text;
      marker++;
      const steps = held.length > 0 ? [{ name: "Changed source texts", status: "waiting", detail: `${held.length} waits` }] : [];
      return ok({ run: { id: `run_${marker}`, status: held.length > 0 ? "partial" : "succeeded", steps, counts: {}, tally }, replayed: false });
    }
    if (name === "strings.keys.list") return ok({ items: Object.entries(texts).filter(([k]) => k.startsWith(`${input.namespace}.`)).map(([k, t]) => ({ key: k.slice(input.namespace.length + 1), translations: Object.fromEntries(Object.entries(t).map(([l, text]) => [l, { text }])) })), nextCursor: null });
    throw new Error(name);
  }) as typeof fetch;
});
afterEach(() => {
  Object.assign(globalThis, { fetch: real.fetch });
  [process.exit, console.log, console.error] = [real.exit, real.log, real.err];
  for (const k of ["LEFINE_HOME", "LEFINE_TOKEN", "LEFINE_API_URL"]) delete process.env[k];
  rmSync(dir, { recursive: true, force: true });
});

const file = (locale: string, content: unknown) => writeFileSync(join(dir, "locales", `${locale}.json`), JSON.stringify(content));
const push = (extra: object = {}) => stringsPushCommand({ project: "app_web1", dir, all: join(dir, "locales"), yes: true, ...extra });
/** "en *" is one call for every namespace of en. */
const imports = (kind: "preview" | "apply") => calls.filter((c) => c.name === `strings.import.${kind}`).map((c) => `${c.input.locale} ${c.input.namespace}`);
const EN = { a: { x: "One" }, b: { x: "Two" }, c: { x: "Three" } };
const DE = { a: { x: "Eins" }, b: { x: "Zwei" }, c: { x: "Drei" } };

describe("many namespaces", () => {
  it("go in one import per language, with a line for each", async () => {
    file("en", EN);
    file("de", DE);
    await push();
    expect(imports("apply")).toEqual(["en *", "de *"]);
    // German is looked at once more before anything is written, so nothing is replaced without a yes.
    expect(imports("preview")).toEqual(["de *", "en *", "de *"]);
    expect(calls.some((c) => c.name === "strings.keys.list")).toBe(false);
    expect(texts).toEqual({ "a.x": { en: "One", de: "Eins" }, "b.x": { en: "Two", de: "Zwei" }, "c.x": { en: "Three", de: "Drei" } });
    const text = out.join("\n");
    for (const ns of ["a", "b", "c"]) expect(text).toContain(`${ns}: 1 new, 0 changed, 0 same`);
    expect(text).toContain("Pushed 3 texts in de.");
  });

  it("--no-overwrite reads no texts: the server leaves the ones it has, and they are named", async () => {
    texts = { "a.x": { en: "One", de: "Mia sagt eins" }, "b.x": { en: "Two" }, "c.x": { en: "Three", de: "Drei" } };
    file("en", EN);
    file("de", DE);
    await push({ overwrite: false });
    expect(imports("preview")).toEqual(["en *", "de *"]);
    expect(calls.filter((c) => c.name === "strings.import.apply").map((c) => c.input.overwrite)).toEqual([false]);
    expect(texts["a.x"]!.de).toBe("Mia sagt eins");
    expect(texts["b.x"]!.de).toBe("Zwei");
    expect(out.join("\n")).toContain("Kept 1 text that is in Lefine already: a.x.");
    expect(out.join("\n")).toContain("a: 0 new, 0 changed, 0 same");
    expect(out.join("\n")).toContain("c: 0 new, 0 changed, 1 same");
  });

  it("--no-overwrite does not rest on a server that does not say it kept them", async () => {
    keeps = false;
    texts = { "a.x": { en: "One", de: "Mia sagt eins" }, "b.x": { en: "Two" }, "c.x": { en: "Three" } };
    file("en", EN);
    file("de", DE);
    await push({ overwrite: false });
    expect(texts["a.x"]!.de).toBe("Mia sagt eins");
    expect(imports("apply")).toEqual(["de b", "de c"]);
  });

  it("--yes alone still stops before it writes when a translation would be replaced", async () => {
    texts = { "a.x": { en: "One", de: "Mia sagt eins" } };
    file("en", EN);
    file("de", DE);
    await expect(push()).rejects.toThrow("exit:1");
    expect(out.join("\n")).toContain("Nothing was pushed. In de: This push would replace 1 translation that is in Lefine now (a.x)");
    expect(imports("apply")).toEqual([]);
    await push({ overwrite: true });
    expect(texts["a.x"]!.de).toBe("Eins");
  });

  it("a namespace with a changed or waiting source text goes on its own, after the rest", async () => {
    texts = { "a.x": { en: "One" }, "b.x": { en: "Old two" }, "c.x": { en: "Three" } };
    waiting = new Set(["c"]);
    file("en", { ...EN, a: { x: "One", y: "New" }, d: { x: "Four" } });
    await push();
    expect(imports("apply")).toEqual(["en *", "en b"]);
    expect(JSON.parse(calls.find((c) => c.name === "strings.import.apply")!.input.content)).toEqual({ a: { x: "One", y: "New" }, d: { x: "Four" } });
    expect(texts["b.x"]!.en).toBe("Old two");
    expect(out.join("\n")).toContain("Waiting for a person: 1 waits");
  });

  it("names the texts that were left out once, with their namespace, and ends with exit 1", async () => {
    file("en", { ...EN, a: { x: "Talk to us today" } });
    file("de", { ...DE, a: { x: "Talk to us today" } });
    await expect(push()).rejects.toThrow("exit:1");
    expect(out.join("\n")).toContain("a: 0 new, 0 changed, 0 same, 1 left out");
    expect(out.join("\n")).toContain("Left out 1 text in de: it is the same as the en text (a.x).");
  });

  it("--include-same pushes them as the translation; the source file goes as always", async () => {
    file("en", { ...EN, a: { x: "Grand View Research" } });
    file("de", { ...DE, a: { x: "Grand View Research" } });
    await push({ includeSame: true });
    expect(texts["a.x"]).toEqual({ en: "Grand View Research", de: "Grand View Research" });
    expect(out.join("\n")).not.toContain("Left out");
    expect(calls.filter((c) => c.name === "strings.import.apply").map((c) => [c.input.locale, c.input.includeSame])).toEqual([["en", undefined], ["de", true]]);
  });

  it("--include-same with one namespace, or asked per namespace, still sends the option in a call that knows it", async () => {
    texts = { "a.x": { en: "Grand View Research" }, "b.x": { en: "Two" } };
    writeFileSync(join(dir, "one.json"), JSON.stringify({ a: { x: "Grand View Research" } }));
    await stringsPushCommand({ project: "app_web1", dir, file: join(dir, "one.json"), locale: "de", yes: true, includeSame: true });
    expect(texts["a.x"]!.de).toBe("Grand View Research");

    delete texts["a.x"]!.de;
    writeFileSync(join(dir, "two.json"), JSON.stringify({ a: { x: "Grand View Research" }, b: { x: "Zwei" } }));
    const asked: string[] = [];
    const tty = [process.stdin.isTTY, process.stdout.isTTY];
    [process.stdin.isTTY, process.stdout.isTTY] = [true, true];
    try {
      await stringsPushCommand({ project: "app_web1", dir, file: join(dir, "two.json"), locale: "de", includeSame: true }, async (q: { message: string }) => (asked.push(q.message), true));
    } finally {
      [process.stdin.isTTY, process.stdout.isTTY] = tty as [boolean, boolean];
    }
    expect(asked).toEqual(["Apply the de changes to a (1 of 2)?", "Apply the de changes to b (2 of 2)?"]);
    expect([texts["a.x"]!.de, texts["b.x"]!.de]).toEqual(["Grand View Research", "Zwei"]);
  });

  it("--include-same never goes on without it: an older server, or a file that is not JSON, is an error and writes nothing", async () => {
    file("en", { ...EN, a: { x: "Grand View Research" } });
    file("de", { ...DE, a: { x: "Grand View Research" } });
    every = false;
    await expect(push({ includeSame: true })).rejects.toThrow("exit:1");
    expect(out.join("\n")).toContain("This Lefine server did not take the texts with --include-same, and none of them was pushed.");
    expect(imports("apply")).toEqual([]);

    // One that takes "*" but not the option: German stops, and is not pushed without the text.
    [every, includes, out] = [true, false, []];
    await expect(push({ includeSame: true })).rejects.toThrow("exit:1");
    expect(out.join("\n")).toContain("did not take the texts with --include-same");
    expect(imports("apply")).toEqual(["en *"]);

    // One that does not say it keeps the texts: with one namespace too, an error and not the same call again and again.
    [includes, keeps, out] = [true, false, []];
    texts = { "a.x": { en: "Grand View Research", de: "Mia sagt eins" } };
    writeFileSync(join(dir, "one.json"), JSON.stringify({ a: { x: "Grand View Research" } }));
    await expect(stringsPushCommand({ project: "app_web1", dir, file: join(dir, "one.json"), locale: "de", yes: true, includeSame: true, overwrite: false })).rejects.toThrow("exit:1");
    expect(out.join("\n")).toContain("did not say that it keeps the texts it has");
    expect(texts["a.x"]!.de).toBe("Mia sagt eins");

    writeFileSync(join(dir, "de.yaml"), "x: Grand View Research\n");
    out = [];
    await expect(stringsPushCommand({ project: "app_web1", dir, file: join(dir, "de.yaml"), namespace: "a", locale: "de", yes: true, includeSame: true })).rejects.toThrow("exit:1");
    expect(out.join("\n")).toContain("--include-same works with JSON files.");
  });

  it("go one by one to a server that does not take them together, after one try", async () => {
    every = false;
    file("en", EN);
    file("de", DE);
    await push();
    expect(imports("apply")).toEqual(["en a", "en b", "en c", "de a", "de b", "de c"]);
    expect(imports("preview").filter((p) => p.endsWith("*"))).toHaveLength(1);
    expect(texts["c.x"]).toEqual({ en: "Three", de: "Drei" });
  });

  it('a namespace called "*" is an error, not a push without end', async () => {
    // A server that refuses the name: each round split the same part into itself.
    every = false;
    file("en", { ...EN, "*": { x: "Four" } });
    await expect(push()).rejects.toThrow("exit:1");
    expect(calls.filter((c) => c.name.startsWith("strings.import."))).toEqual([]);
  });

  it("without --yes each namespace is asked about on its own", async () => {
    file("en", EN);
    const asked: string[] = [];
    const tty = [process.stdin.isTTY, process.stdout.isTTY];
    [process.stdin.isTTY, process.stdout.isTTY] = [true, true];
    try {
      await stringsPushCommand({ project: "app_web1", dir, all: join(dir, "locales") }, async (q: { message: string }) => (asked.push(q.message), true));
    } finally {
      [process.stdin.isTTY, process.stdout.isTTY] = tty as [boolean, boolean];
    }
    expect(asked).toHaveLength(3);
    expect(imports("apply")).toEqual(["en a", "en b", "en c"]);
  });
});

describe("the parts of a file", () => {
  const input = (namespace: string, n: number, over: object = {}) => ({ appId: "app_web1", locale: "en", namespace, fileName: `${namespace}.json`, content: JSON.stringify(Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, "Text"]))), ...over });
  const names = (list: ReturnType<typeof parts>) => list.map((p) => `${p.input.namespace}: ${p.single.map((i) => i.namespace).join(" ")}`);

  it("hold up to 5,000 texts, and a bigger namespace is a call of its own", () => {
    expect(names(parts([input("a", 3000), input("b", 2000), input("c", 1), input("d", 6000), input("e", 2), input("f", 2)]))).toEqual(["*: a b", "c: c", "d: d", "*: e f"]);
  });

  it("count texts below lists and groups as the server does, and leave other formats alone", () => {
    const nested = input("a", 0, { content: JSON.stringify({ list: ["a", "b"], group: { deep: { x: "One" } }, none: null }) });
    expect(names(parts([nested, input("b", 4997)]))).toEqual(["*: a b"]);
    expect(names(parts([nested, input("b", 4998)]))).toEqual(["a: a", "b: b"]);
    expect(names(parts([input("a", 1), input("b", 1, { fileName: "b.yaml", content: "x: One" })]))).toEqual(["a: a", "b: b"]);
  });

  it("stay under the size one call may have", () => {
    const big = (ns: string) => input(ns, 0, { content: JSON.stringify({ x: "x".repeat(2_000_000) }) });
    expect(names(parts([big("a"), big("b"), big("c")]))).toEqual(["*: a b", "c: c"]);
  });
});
