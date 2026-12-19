import { createHash } from "node:crypto";
import { createElement as h } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StringsProvider, useStrings } from "../../react/index.js";
import { compileMessages } from "../../strings/compile.js";
import { createTranslator } from "../../strings/translator.js";
import { createStrings } from "../index.js";

// The fallback order (README, "When a text is missing"): the language asked for, then the language it is a variant of when
// that is published (de-ch -> de), then the app's source language. Never the key, unless no language has the text.
const V = "mh3k2lc0-a1b2c3d4";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const leaves = (o: unknown): number => (typeof o === "string" ? 1 : Object.values(o as object).reduce((n: number, v) => n + leaves(v), 0));
const TEXTS: Record<string, string> = {
  en: JSON.stringify({ home: { title: "Hello {name}!", only: "Only in English", items: "{n, plural, one {# item} other {# items}}", both: "English both" } }),
  de: JSON.stringify({ home: { title: "Hallo {name}!", both: "Deutsch beide" } }),
  "de-ch": JSON.stringify({ home: { title: "Grüezi {name}!" } }),
};

let n = 0;
function edge(texts: Record<string, string> = TEXTS, source = "en") {
  const app = `app_fb${String(++n).padStart(28, "0")}`;
  const seen: string[] = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input)).pathname;
    seen.push(path);
    if (path === `/${app}/manifest.json`) {
      const files = Object.fromEntries(Object.entries(texts).map(([lc, body]) => [lc, { version: V, sha256: sha(body), keyCount: leaves(JSON.parse(body)) }]));
      return Response.json({ schema: 2, revision: 1, sourceLanguage: source, languages: Object.keys(texts).map((code) => ({ code, ...(code === source ? { isSource: true } : {}) })), files });
    }
    const m = /\/v\/[^/]+\/([^/]+)\/translations\.json$/.exec(path);
    return m && texts[m[1]!] ? new Response(texts[m[1]!]) : new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { app, seen };
}

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("a text missing in a language falls back, never shows its key", () => {
  it("createTranslator: a missing key reads from the fallback, formatted in the fallback's language, and is still reported missing", () => {
    const onMissing = vi.fn();
    const onError = vi.fn();
    const t = createTranslator({
      locale: "de",
      namespace: "home",
      messages: compileMessages({ home: { title: "Hallo" } }),
      fallback: [{ locale: "en", messages: compileMessages({ home: { items: "{n, plural, one {# item} other {# items}}" } }) }],
      onMissing,
      onError,
    });
    expect(t("title")).toBe("Hallo");
    expect(t("items", { n: 1 })).toBe("1 item");
    expect(t.has("items")).toBe(true);
    // the dashboard still learns that German lacks it
    expect(onMissing).toHaveBeenCalledWith("home", "items");
    expect(onError).toHaveBeenCalledWith({ code: "MISSING_MESSAGE", name: "home.items" });
    // nowhere at all: the key, as before
    expect(t("nope")).toBe("home.nope");
  });

  it("getStrings: de falls back to en; de-ch to de, then en", async () => {
    const { app } = edge();
    const strings = createStrings({ project: app, cdn: "https://cdn.test" });
    const de = await strings.getStrings("de", "home");
    expect(de("title", { name: "Ada" })).toBe("Hallo Ada!");
    expect(de("only")).toBe("Only in English");
    expect(de("items", { n: 2 })).toBe("2 items");
    expect(de("nope")).toBe("home.nope");
    const ch = await strings.getStrings("de-CH", "home");
    expect(ch("title", { name: "Ada" })).toBe("Grüezi Ada!");
    expect(ch("both")).toBe("Deutsch beide");
    expect(ch("only")).toBe("Only in English");
    const en = await strings.getStrings("en", "home");
    expect(en("only")).toBe("Only in English");
  });

  it("the source language is the manifest's, not always English", async () => {
    const { app } = edge({ tr: JSON.stringify({ a: { x: "Türkçe x", y: "Türkçe y" } }), en: JSON.stringify({ a: { x: "English x" } }) }, "tr");
    const strings = createStrings({ project: app, cdn: "https://cdn.test" });
    const en = await strings.getStrings("en", "a");
    expect(en("x")).toBe("English x");
    expect(en("y")).toBe("Türkçe y");
  });

  it("load: the browser gets only the fallback texts its language lacks, and useStrings shows them", async () => {
    const { app } = edge();
    const strings = createStrings({ project: app, cdn: "https://cdn.test" });
    const props = await strings.load("de", ["home"]);
    expect(props.fallback).toEqual([{ locale: "en", messages: compileMessages({ home: { only: "Only in English", items: "{n, plural, one {# item} other {# items}}" } }) }]);
    function Page() {
      const t = useStrings("home");
      return h("p", null, `${t("title", { name: "Ada" })}|${t("only")}|${t("items", { n: 1 })}`);
    }
    // Outside production the dev overlay marks a fallback text (still missing in German) with invisible characters.
    const html = renderToString(h(StringsProvider, props, h(Page))).replace(/[\u200b-\u200d\u2060-\u2064]/g, "");
    expect(html).toContain("Hallo Ada!|Only in English|1 item");
    // nothing to fall back to: no field
    expect((await strings.load("en", ["home"])).fallback).toBeUndefined();
  });

  it("an unpublished source language leaves the key, and never throws", async () => {
    const { app } = edge({ de: JSON.stringify({ home: { title: "Hallo" } }) }, "en");
    const strings = createStrings({ project: app, cdn: "https://cdn.test" });
    const t = await strings.getStrings("de", "home");
    expect(t("title")).toBe("Hallo");
    expect(t("only")).toBe("home.only");
  });
});
