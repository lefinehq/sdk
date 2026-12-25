/**
 * `--no-overwrite` and the warning before a push replaces texts. The server here keeps texts and a marker as Lefine does:
 * every write moves the marker, and an apply whose digest is from an older marker is a CONFLICT and writes nothing.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importCommand } from "../import-command.js";
import { stringsPushCommand } from "../strings-commands.js";

const real = { fetch: globalThis.fetch, exit: process.exit, log: console.log, err: console.error };
const APP = { id: "app_web1", slug: "web", name: "Web", sourceLocale: "en", targetLocales: ["de", "zh-Hans"], keyCount: 1 };

let dir: string;
let out: string[];
let err: string[];
let calls: Array<{ name: string; input: any }>;
/** `texts["common.hello"].de`; a key with no text in a language has none there. */
let texts: Record<string, Record<string, string>>;
let marker: number;
/** What a person does right after this call. */
let after: (name: string, nth: number) => void;
/** The server says how many texts a file replaces (newer servers). */
let counts: boolean;
/** The most changes a preview lists. */
let cap: number;

function flat(node: any, path = ""): Array<[string, string]> {
  return Object.entries(node).flatMap(([k, v]) => (v && typeof v === "object" ? flat(v, path ? `${path}.${k}` : k) : [[path ? `${path}.${k}` : k, v as string] as [string, string]]));
}

function preview(input: any) {
  const yaml = input.fileName.endsWith(".yaml");
  const entries = yaml ? input.content.trim().split("\n").map((l: string) => l.split(": ")) : flat(JSON.parse(input.content));
  const rows = entries.map(([key, text]: [string, string]) => ({ key, text, known: texts[`${input.namespace}.${key}`], before: texts[`${input.namespace}.${key}`]?.[input.locale] ?? null }));
  const created = rows.filter((r: any) => !r.known);
  const updated = rows.filter((r: any) => r.known && r.before !== r.text);
  const items = [...created, ...updated].map((r: any) => ({ namespace: input.namespace, key: r.key, kind: r.before === null ? "added" : "edited", before: r.before, after: r.text, author: null }));
  const replaced = updated.filter((r: any) => r.before);
  return {
    digest: `d${marker}`.padEnd(64, "0"),
    source: rows.length,
    tally: { created: created.length, updated: updated.length, skipped: rows.length - created.length - updated.length, dropped: 0 },
    dropped: [],
    newNamespace: false,
    alreadyImported: null,
    ...(counts ? { replaces: { texts: replaced.length, byPeople: Math.min(1, replaced.length) } } : {}),
    changes: { locales: items.length ? [{ locale: input.locale, added: 0, edited: 0, removed: 0, items: items.slice(0, cap), truncated: items.length > cap }] : [] },
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lefine-keep-"));
  mkdirSync(join(dir, "locales"));
  process.env.LEFINE_HOME = join(dir, "home");
  process.env.LEFINE_TOKEN = "lfn_test_token_value";
  process.env.LEFINE_API_URL = "http://api.test";
  [out, err, calls, texts, marker, after, counts, cap] = [[], [], [], {}, 1, () => {}, true, 200];
  console.log = (...a: unknown[]) => void out.push(a.join(" "));
  console.error = (...a: unknown[]) => void err.push(a.join(" "));
  process.exit = ((code?: number) => {
    throw new Error(`exit:${code ?? 0}`);
  }) as typeof process.exit;
  const nth: Record<string, number> = {};
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const name = String(url).split("/v1/ops/")[1]!;
    const { input } = JSON.parse(String(init?.body));
    calls.push({ name, input });
    nth[name] = (nth[name] ?? 0) + 1;
    const answer = (): unknown => {
      if (name === "strings.apps.list") return { items: [APP] };
      if (name === "strings.import.preview") return preview(input);
      if (name === "strings.keys.list") {
        const all = Object.entries(texts).filter(([k]) => k.startsWith(`${input.namespace}.`));
        const at = Number(input.cursor ?? 0);
        // Two keys a page, so a reader that stops at the first page is caught.
        const items = all.slice(at, at + 2).map(([k, t]) => ({ id: k, namespace: input.namespace, key: k.slice(input.namespace.length + 1), translations: Object.fromEntries(Object.entries(t).map(([l, text]) => [l, { text, state: "approved" }])) }));
        return { items, nextCursor: at + 2 < all.length ? String(at + 2) : null };
      }
      if (name === "strings.import.apply") {
        if (input.digest !== `d${marker}`.padEnd(64, "0")) return null;
        for (const i of preview(input).changes.locales[0]?.items ?? []) (texts[`${i.namespace}.${i.key}`] ??= {})[input.locale] = i.after;
        marker++;
        return { run: { id: "run_1", status: "succeeded", steps: [], counts: {}, tally: {} }, replayed: false };
      }
      throw new Error(name);
    };
    const data = answer();
    after(name, nth[name]!);
    return data === null
      ? Response.json({ ok: false, error: { code: "CONFLICT", message: "The app changed since this preview" } }, { status: 409 })
      : Response.json({ ok: true, data });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = real.fetch;
  process.exit = real.exit;
  console.log = real.log;
  console.error = real.err;
  for (const k of ["LEFINE_HOME", "LEFINE_TOKEN", "LEFINE_API_URL"]) delete process.env[k];
  rmSync(dir, { recursive: true, force: true });
});

const file = (locale: string, content: unknown) => writeFileSync(join(dir, "locales", `${locale}.json`), JSON.stringify(content));
const push = (extra: object = {}) => stringsPushCommand({ project: "app_web1", dir, locale: "de", yes: true, ...extra });
const applied = () => calls.filter((c) => c.name === "strings.import.apply").map((c) => c.input);
const person = (key: string, text: string) => {
  (texts[key] ??= {}).de = text;
  marker++;
};

for (const server of ["counts what a file replaces", "is older and does not count"]) {
  describe(`--no-overwrite, a server that ${server}`, () => {
    beforeEach(() => {
      counts = server.startsWith("counts");
    });

    it("pushes what is new or empty and leaves the texts Lefine has", async () => {
      texts = { "common.hello": { en: "Hello", de: "Moin" }, "common.nav.home": { en: "Home", de: "Start" }, "common.bye": { en: "Bye" } };
      file("de", { common: { hello: "Hallo", nav: { home: "Start", back: "Zurück" }, bye: "Tschüss" } });
      await push({ overwrite: false });
      expect(applied().map((i) => JSON.parse(i.content))).toEqual([{ nav: { back: "Zurück" }, bye: "Tschüss" }]);
      expect(texts["common.hello"]!.de).toBe("Moin");
      expect(texts["common.bye"]!.de).toBe("Tschüss");
      expect(out.join("\n")).toContain("Kept 1 text that is in Lefine already: common.hello");
      expect(out.join("\n")).toContain("Pushed 2 texts");
    });

    it("sends nothing when Lefine has a text for every key", async () => {
      texts = { "common.hello": { de: "Moin" } };
      file("de", { common: { hello: "Hallo" } });
      await push({ overwrite: false, json: true });
      expect(calls.map((c) => c.name)).toEqual(["strings.apps.list", "strings.keys.list"]);
      expect(JSON.parse(out.join(""))).toMatchObject({ ok: true, applied: false, kept: { texts: 1, keys: ["common.hello"] } });
    });

    it("a text a person saves while the push looks is not replaced", async () => {
      texts = { "common.hello": { en: "Hello" } };
      file("de", { common: { hello: "Hallo" } });
      // Between the read of the texts and the preview.
      after = (name, nth) => void (name === "strings.keys.list" && nth === 1 && person("common.hello", "Moin"));
      await expect(push({ overwrite: false })).rejects.toThrow("exit:1");
      expect(applied()).toEqual([]);
      expect(texts["common.hello"]!.de).toBe("Moin");
      expect(err.join("\n")).toContain("--no-overwrite");
    });

    it("a text a person saves after the preview is not replaced", async () => {
      texts = { "common.hello": { en: "Hello" } };
      file("de", { common: { hello: "Hallo" } });
      after = (name) => void (name === "strings.import.preview" && person("common.hello", "Moin"));
      await expect(push({ overwrite: false })).rejects.toThrow("exit:1");
      expect(texts["common.hello"]!.de).toBe("Moin");
    });

    it("a second namespace is looked at again before it is sent", async () => {
      texts = { "a.x": { en: "X" }, "b.y": { en: "Y" } };
      file("de", { a: { x: "Ix" }, b: { y: "Ypsilon" } });
      after = (name) => void (name === "strings.import.apply" && person("b.y", "Von Hand"));
      await expect(push({ overwrite: false })).rejects.toThrow("exit:1");
      expect(applied().map((i) => i.namespace)).toEqual(["a"]);
      expect(texts["b.y"]!.de).toBe("Von Hand");
    });
  });
}

describe("--no-overwrite", () => {
  it("finds the language whatever its case, and reads every page of the keys", async () => {
    texts = { "common.a": { "zh-Hans": "一" }, "common.b": { "zh-Hans": "二" }, "common.c": { "zh-Hans": "三" }, "common.d": { "ZH-hans": "四" } };
    file("zh-hans", { common: { a: "1", b: "2", c: "3", d: "4" } });
    await push({ overwrite: false, locale: "zh-hans" });
    expect(applied()).toEqual([]);
  });

  it("i18next plural forms are kept together with the plural Lefine made of them", async () => {
    texts = { "common.items": { de: "{count, plural, other {# Artikel}}" }, "common.day_one": { de: "Tag" } };
    file("de", { common: { items_one: "x", items_other: "y", day_one: "Ein Tag", day_other: "Tage", ok: "Gut" } });
    await push({ overwrite: false });
    // day_other alone would become a new plural "day" beside the day_one that is there.
    expect(applied().map((i) => JSON.parse(i.content))).toEqual([{ ok: "Gut" }]);
  });

  it("a file it cannot take texts out of is refused when it would replace one, and pushed when it would not", async () => {
    texts = { "nav.home": { de: "Start" } };
    writeFileSync(join(dir, "nav.yaml"), "home: Zuhause\n");
    await expect(push({ overwrite: false, file: join(dir, "nav.yaml") })).rejects.toThrow("exit:1");
    expect(err.join("\n")).toContain("nav.yaml");
    expect(applied()).toEqual([]);
    writeFileSync(join(dir, "nav.yaml"), "back: Zurück\n");
    await push({ overwrite: false, file: join(dir, "nav.yaml") });
    expect(applied()).toHaveLength(1);
  });

  it("such a file is refused when an older server lists only a part of its changes", async () => {
    [counts, cap] = [false, 1];
    writeFileSync(join(dir, "nav.yaml"), "a: A\nb: B\n");
    await expect(push({ overwrite: false, file: join(dir, "nav.yaml") })).rejects.toThrow("exit:1");
    expect(applied()).toEqual([]);
  });

  it("works for lefine import too, also for a text that would only change its state", async () => {
    texts = { "common.hello": { de: "Moin" }, "common.same": { de: "Gleich" } };
    writeFileSync(join(dir, "de.json"), JSON.stringify({ common: { hello: "Hallo", same: "Gleich", bye: "Tschüss" } }));
    await importCommand(join(dir, "de.json"), { from: "crowdin", locale: "de", project: "app_web1", dir, yes: true, state: "approved", overwrite: false });
    expect(applied().map((i) => JSON.parse(i.content))).toEqual([{ bye: "Tschüss" }]);
  });
});

describe("the warning before texts are replaced", () => {
  beforeEach(() => {
    texts = { "common.hello": { en: "Hello", de: "Moin" }, "common.bye": { en: "Bye" } };
    file("de", { common: { hello: "Hallo", bye: "Tschüss" } });
  });

  it("says how many, how many by a person, and how to keep them; the push still goes on with --yes", async () => {
    await push();
    const text = out.join("\n");
    expect(text).toContain("This replaces 1 text that is in Lefine now, 1 of them written or approved by a person.");
    expect(text).toContain("--no-overwrite");
    expect(text.indexOf("This replaces")).toBeLessThan(text.indexOf("Pushed"));
    expect(applied()).toHaveLength(1);
  });

  it("comes before the refusal in CI without --yes", async () => {
    await expect(push({ yes: false })).rejects.toThrow("exit:1");
    expect(out.join("\n")).toContain("This replaces 1 text");
    expect(applied()).toEqual([]);
  });

  it("--json: the warning is on stderr, the count in the result, stdout one JSON object", async () => {
    await push({ json: true });
    expect(err.join("\n")).toContain("This replaces 1 text");
    expect(JSON.parse(out.join("\n"))).toMatchObject({ applied: true, replaces: { texts: 1, byPeople: 1 } });
  });

  it("an older server: counted from the changes it lists, and 'at least' when the list is cut", async () => {
    counts = false;
    await push();
    expect(out.join("\n")).toContain("This replaces 1 text that is in Lefine now. ");
    texts = { "common.hello": { de: "Moin" }, "common.bye": { de: "Ade" } };
    [cap, out] = [1, []];
    await push();
    expect(out.join("\n")).toContain("This replaces at least 1 text that is in Lefine now. ");
  });

  it("the source language: says that changed source texts can wait for a person", async () => {
    file("en", { common: { hello: "Hi" } });
    await push({ locale: "en" });
    expect(out.join("\n")).toContain("1 source text differs from the one in Lefine");
    expect(out.join("\n")).toContain("waits for a person's yes");
  });

  it("says nothing when only empty texts are filled", async () => {
    file("de", { common: { bye: "Tschüss" } });
    await push();
    expect(out.join("\n")).not.toContain("replaces");
  });
});
