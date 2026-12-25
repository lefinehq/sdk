/** `lefine doctor` on translations and likely texts: what it says when the server names languages that miss texts, and when it does not. */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lefineDoctorCommand } from "../doctor-command.js";

const realFetch = globalThis.fetch;
const realExit = process.exit;
const realLog = console.log;
const realErr = console.error;
const APP = { id: "app_web1", slug: "web", name: "Web", sourceLocale: "en", targetLocales: ["de", "tr"], keyCount: 47 };
const PREVIEW = { appId: APP.id, cdnEnabled: true, liveVersion: "v1", locales: [], keysAdded: 0, keysChanged: 0, keysRemoved: 0, blocker: null };
const TR = { locale: "tr", missing: 1, of: 47, keys: ["cart.giftWrap"] };
let dir: string;
let logs: string[];
/** What strings.releases.preview answers; null: an error. */
let preview: object | null;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lefine-doctor-"));
  mkdirSync(join(dir, "src"));
  process.env.LEFINE_HOME = join(dir, "home");
  process.env.LEFINE_TOKEN = "lfn_test_token_value";
  process.env.LEFINE_API_URL = "http://api.test";
  logs = [];
  preview = PREVIEW;
  console.log = (...a: unknown[]) => void logs.push(a.join(" "));
  console.error = (...a: unknown[]) => void logs.push(a.join(" "));
  process.exit = ((code?: number) => {
    throw new Error(`exit:${code ?? 0}`);
  }) as typeof process.exit;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const name = String(input).split("/v1/ops/")[1];
    const data =
      name === "strings.apps.list" ? { items: [APP] }
      : name === "strings.check" ? { keys: 47, checked: 47, problems: [], nextCursor: null }
      : name === "strings.keys.usage" ? { keys: 47, used: 47, unusedTotal: 0, unused: [], missingTotal: 0, missing: [] }
      : name === "strings.releases.preview" ? preview
      : null;
    return data ? Response.json({ ok: true, data }) : Response.json({ ok: false, error: { code: "INTERNAL", message: "no" } }, { status: 500 });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  process.exit = realExit;
  console.log = realLog;
  console.error = realErr;
  delete process.env.LEFINE_HOME;
  delete process.env.LEFINE_TOKEN;
  delete process.env.LEFINE_API_URL;
  rmSync(dir, { recursive: true, force: true });
});

const text = () => logs.join("\n");
const row = (name: string) => text().split("\n").find((l) => l.includes(`│ ${name} `)) ?? "";
const report = async (options: object = {}) => {
  logs.length = 0;
  await lefineDoctorCommand({ project: APP.id, dir, json: true, ...options });
  return JSON.parse(logs[0]!);
};

describe("lefine doctor: translations", () => {
  it("an app that misses one Turkish text is not clean, is under 100, and says which text", async () => {
    preview = { ...PREVIEW, incomplete: [TR] };
    await lefineDoctorCommand({ project: APP.id, dir });
    expect(row("Coverage")).toContain("1 issues");
    expect(text()).toContain("tr misses 1 text of 47: cart.giftWrap");
    const json = await report();
    expect(json.score.total).toBeLessThan(100);
    expect(json.score.categories.Coverage).toBeLessThan(100);
    expect(json.score.passed).toBe(true); // the default threshold still passes
    expect(json.translationsChecked).toBe(true);
    expect(json.diagnostics).toMatchObject([{ rule: "incomplete-language", category: "Coverage", severity: "warning", language: "tr" }]);
  });

  it("one warning per language, each one shown", async () => {
    preview = { ...PREVIEW, incomplete: [{ locale: "de", missing: 47, of: 47, keys: ["a.b"] }, TR] };
    await lefineDoctorCommand({ project: APP.id, dir });
    expect(text()).toContain("de misses all 47 texts");
    expect(text()).toContain("tr misses 1 text of 47: cart.giftWrap");
    expect((await report()).summary.warnings).toBe(2);
  });

  it("a server that does not say: not called clean, and the score stays 100", async () => {
    await lefineDoctorCommand({ project: APP.id, dir });
    expect(row("Coverage")).toContain("no missing keys, translations not checked");
    expect(row("Quality")).toContain("clean");
    const json = await report();
    expect(json.score.total).toBe(100);
    expect(json.translationsChecked).toBe(false);
  });

  it("a server that says no language misses a text: clean", async () => {
    preview = { ...PREVIEW, incomplete: [] };
    await lefineDoctorCommand({ project: APP.id, dir });
    expect(row("Coverage")).toContain("clean");
    expect(row("Coverage")).not.toContain("not checked");
    const json = await report({ threshold: "100" }); // no exit: 100 passes 100
    expect(json.score).toMatchObject({ total: 100, passed: true });
    expect(json.score.categories.Coverage).toBe(100);
    expect(json).toMatchObject({ translationsChecked: true, diagnostics: [] });
  });

  it("a preview that fails does not fail the doctor", async () => {
    preview = null;
    await lefineDoctorCommand({ project: APP.id, dir });
    expect(row("Coverage")).toContain("translations not checked");
  });
});

describe("lefine doctor: likely texts", () => {
  it("lists them apart, and the score stays as it was", async () => {
    writeFileSync(join(dir, "src", "button.tsx"), 'export const Button = ({ added }) => <button>{added ? "Added to cart" : "Add to cart"}</button>;\n');
    await lefineDoctorCommand({ project: APP.id, dir });
    expect(text()).toContain("Look at these too");
    expect(text()).toContain('src/button.tsx:1  "Add to cart"');
    expect(row("Code")).toContain("2 to look at");
    expect(row("Code")).not.toContain("issues");
    const json = await report({ threshold: "100" });
    expect(json.score.total).toBe(100);
    expect(json.score.categories.Code).toBe(100);
    expect(json.diagnostics.map((d: { rule: string; severity: string }) => [d.rule, d.severity])).toEqual([["likely-text", "info"], ["likely-text", "info"]]);
  });

  it("no likely text: no list", async () => {
    await lefineDoctorCommand({ project: APP.id, dir });
    expect(text()).not.toContain("Look at these too");
  });
});
