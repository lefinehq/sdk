import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Issue } from "../../analyzer/types.js";
import { lefineDoctorCommand } from "../doctor-command.js";
import { stringsCheckCommand } from "../strings-commands.js";
import { stringsMissingCommand, stringsUnusedCommand, toPattern, usageQuery } from "../strings-usage.js";

const realFetch = globalThis.fetch;
const realExit = process.exit;
const realLog = console.log;
const realErr = console.error;
const realTty = process.stdin.isTTY;
let dir: string;
let logs: string[];
let calls: Array<{ name: string; input: any; approval?: string }>;

const ME = { user: {}, workspace: { id: "ws_1", slug: "acme", name: "Acme" }, scopes: ["strings:write"], apps: [] };
const APP = { id: "app_web1", slug: "web", name: "Web", sourceLocale: "en", targetLocales: ["tr"], keyCount: 3 };
const APPROVAL = { id: "apr_1", url: "https://dash.lefine.ai/approvals/apr_1", expiresAt: "2026-10-27T10:30:00.000Z" };
let approvalAnswers: string[];

const issue = (extra: Partial<Issue>): Issue => ({ file: "a.tsx", line: 1, column: 1, text: "", type: "string-variable", severity: "info", message: "", ...extra });

/** The server's strings.keys.usage over a fixed key list, with its matching rule (full names, * in one segment, prefixes). */
const KEYS = [
  { keyId: "key_1", namespace: "nav", key: "home" },
  { keyId: "key_2", namespace: "nav", key: "old" },
  { keyId: "key_3", namespace: "plans", key: "pro.name" },
  { keyId: "key_4", namespace: "footer", key: "links.a" },
  { keyId: "key_5", namespace: "footer", key: "links.b" },
];
/** Keys one test adds to the app. */
let more: typeof KEYS = [];
function usage(input: { codeKeys: string[]; patterns: string[]; prefixes: string[] }) {
  const all = [...KEYS, ...more];
  const full = (k: (typeof KEYS)[number]) => `${k.namespace}.${k.key}`;
  const match = (p: string, name: string) => new RegExp(`^${p.split("*").map((x) => x.replace(/[.]/g, "\\.")).join("[^.]+")}$`).test(name);
  const used = all.filter(
    (k) => input.codeKeys.some((c) => c === full(k) || c === k.key) || input.patterns.some((p) => match(p, full(k))) || input.prefixes.some((p) => full(k).startsWith(`${p}.`) || k.namespace === p),
  );
  const unused = all.filter((k) => !used.includes(k));
  const missing = input.codeKeys.filter((c) => !all.some((k) => c === full(k) || c === k.key));
  return { keys: all.length, used: used.length, unusedTotal: unused.length, unused, missingTotal: missing.length, missing };
}

function server() {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/v1/me")) return Response.json(ME);
    if (!url.startsWith("http://api.test/")) {
      calls.push({ name: `other:${url}`, input: null });
      return Response.json({}, { status: 404 });
    }
    if (url.includes("/v1/approvals/")) return Response.json({ ok: true, data: { status: approvalAnswers.shift() ?? "pending" } });
    const name = url.split("/v1/ops/")[1]!;
    const body = JSON.parse(String(init?.body));
    calls.push({ name, input: body.input, ...(body.approval ? { approval: body.approval } : {}) });
    if (name === "strings.apps.list") return Response.json({ ok: true, data: { items: [APP] } });
    if (name === "strings.keys.usage") return Response.json({ ok: true, data: usage(body.input) });
    if (name === "strings.check")
      return Response.json({ ok: true, data: { keys: 5, checked: 5, nextCursor: null, problems: [{ namespace: "nav", key: "home", locale: "tr", reason: "icu", message: "not valid ICU\u001b]8;;https://evil.test\u0007" }] } });
    if (name === "strings.keys.delete") {
      if (body.approval !== APPROVAL.id) return Response.json({ ok: false, error: { code: "APPROVAL_REQUIRED", message: "ask" }, approval: APPROVAL }, { status: 428 });
      return Response.json({ ok: true, data: { deleted: body.input.keyIds.length } });
    }
    return Response.json({ ok: false, error: { code: "NOT_FOUND", message: name } }, { status: 404 });
  }) as typeof fetch;
}

/** The code: nav.home used, plans.${id}.name dynamic, a translator bound to footer reading t.raw("links")... */
const CODE: Issue[] = [
  issue({ key: "nav.home", bindingType: "root-scoped" }),
  issue({ key: "plans.${id}.name", isDynamic: true, pattern: "plans.${id}.name" }),
  issue({ key: "footer.links", bindingType: "root-scoped" }),
  issue({ key: "nav.gone", bindingType: "root-scoped" }),
];
const scan = (issues: Issue[]) => async () => ({ issues, files: 3 });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lefine-usage-"));
  process.env.LEFINE_HOME = join(dir, "home");
  process.env.LEFINE_TOKEN = "lfn_test_token_value";
  process.env.LEFINE_API_URL = "http://api.test";
  logs = [];
  calls = [];
  more = [];
  approvalAnswers = ["approved"];
  console.log = (...a: unknown[]) => void logs.push(a.join(" ").replace(/\u001b\[[0-9;]*m/g, ""));
  console.error = (...a: unknown[]) => void logs.push(a.join(" ").replace(/\u001b\[[0-9;]*m/g, ""));
  process.exit = ((code?: number) => {
    throw new Error(`exit:${code ?? 0}`);
  }) as typeof process.exit;
  (process.stdin as { isTTY?: boolean }).isTTY = false;
  server();
});
afterEach(() => {
  globalThis.fetch = realFetch;
  process.exit = realExit;
  console.log = realLog;
  console.error = realErr;
  (process.stdin as { isTTY?: boolean }).isTTY = realTty;
  delete process.env.LEFINE_HOME;
  delete process.env.LEFINE_TOKEN;
  delete process.env.LEFINE_API_URL;
  rmSync(dir, { recursive: true, force: true });
});

/** The app, in this test's directory (read when called: dir is set in beforeEach). */
const opts = {
  project: "acme/web",
  get dir() {
    return dir;
  },
};
const text = () => logs.join("\n");
const usageCalls = () => calls.filter((c) => c.name === "strings.keys.usage");

describe("what the scan sends", () => {
  it("full keys as written, dynamic keys as patterns, bound namespaces as prefixes, names under an unknown namespace as names", () => {
    const q = usageQuery([
      ...CODE,
      issue({ key: "title", bindingType: "bound-scoped", namespace: "hero" }),
      issue({ key: "cta", bindingType: "unknown-scoped" }),
      issue({ key: "${k}", isDynamic: true, pattern: "${k}" }),
    ]);
    expect(q.codeKeys).toEqual(["nav.home", "footer.links", "nav.gone", "title", "cta"]);
    expect(q.guesses).toEqual(["cta"]);
    expect(q.patterns).toEqual(["plans.*.name"]);
    expect(q.prefixes).toEqual(["hero"]);
    // t(key) could be any key: not sent (it would match everything), and reported.
    expect(q.skipped).toEqual(["${k}"]);
  });

  it("a run-time part at the end can hold dots, and a pattern under an unknown namespace goes with one in front", () => {
    const q = usageQuery([
      issue({ key: "plans.${path}", isDynamic: true, pattern: "plans.${path}" }),
      issue({ key: "step${n}_title", isDynamic: true, pattern: "step${n}_title", bindingType: "unknown-scoped" }),
    ]);
    expect(q.patterns).toEqual(["plans.*", "plans.*.*", "plans.*.*.*", "step*_title", "*.step*_title"]);
    expect(q.skipped).toEqual([]);
  });

  it("t(item.key) says where it is; under a known namespace it uses that namespace only", () => {
    const q = usageQuery(
      [
        issue({ file: "/app/lib/menu.tsx", line: 7, text: "t(item.key)", anyKey: true, bindingType: "root-scoped" }),
        issue({ file: "/app/lib/menu.tsx", line: 9, text: "t(item.key)", anyKey: true, bindingType: "bound-scoped", namespace: "nav" }),
      ],
      "/app",
    );
    expect(q).toMatchObject({ codeKeys: [], prefixes: ["nav"], skipped: ["lib/menu.tsx:7 t(item.key)"] });
  });

  it("toPattern: one * per run-time part, and nothing that is only * and dots", () => {
    expect(toPattern("a.${x}${y}.b")).toBe("a.*.b");
    expect(toPattern("${ns}.${k}")).toBeNull();
    expect(toPattern("plain")).toBeNull();
  });
});

describe("lefine strings unused", () => {
  it("lists the keys the code never uses; an object read (t.raw) is not missing and covers its children", async () => {
    await stringsUnusedCommand(opts, { scan: scan(CODE) });
    const out = logs.join("\n");
    expect(out).toContain("1 of 5 keys are not used");
    expect(out).toContain("nav.old");
    expect(out).not.toContain("footer.links.a");
    // The second call asked the missing names as prefixes: footer.links reads an object.
    expect(usageCalls().map((c) => c.input.prefixes)).toEqual([[], ["footer.links", "nav.gone"]]);
  });

  it("--ci exits 1 when a key is unused; --json prints the server's answer", async () => {
    await expect(stringsUnusedCommand({ ...opts, ci: true, json: true }, { scan: scan(CODE) })).rejects.toThrow("exit:1");
    const json = JSON.parse(logs.find((l) => l.startsWith("{"))!);
    expect(json.unused).toEqual([{ keyId: "key_2", namespace: "nav", key: "old" }]);
    expect(json.unusedTotal).toBe(1);
  });

  it("--delete asks here (--yes in CI), then a person approves in Lefine; the CLI waits and deletes", async () => {
    await expect(stringsUnusedCommand({ ...opts, delete: true }, { scan: scan(CODE) })).rejects.toThrow("exit:1");
    expect(logs.join("\n")).toContain("needs confirmation. Run it again with --yes");
    expect(calls.some((c) => c.name === "strings.keys.delete")).toBe(false);

    logs = [];
    const opened: string[] = [];
    await stringsUnusedCommand({ ...opts, delete: true, yes: true }, { scan: scan(CODE), openBrowser: (u) => opened.push(u), sleep: async () => {} });
    // A fake id on another host than the API: printed, never opened (approvalUrlToOpen).
    expect(opened).toEqual([]);
    expect(logs.join("\n")).toContain(APPROVAL.url);
    expect(logs.join("\n")).toContain("Deleting keys cannot be undone, so a person approves it in Lefine");
    expect(calls.filter((c) => c.name === "strings.keys.delete").map((c) => [c.input.keyIds, c.approval])).toEqual([
      [["key_2"], undefined],
      [["key_2"], "apr_1"],
    ]);
    expect(logs.join("\n")).toContain("Deleted 1 keys.");
  });

  it("nobody answers in time: the error gives the link and the --approval rerun; the rerun deletes without waiting", async () => {
    approvalAnswers = [];
    let t = 0;
    await expect(
      stringsUnusedCommand({ ...opts, delete: true, yes: true }, { scan: scan(CODE), openBrowser: () => {}, sleep: async () => {}, now: () => (t += 60_000), approvalWaitMs: 100_000 }),
    ).rejects.toThrow("exit:1");
    expect(logs.join("\n")).toMatch(/run npx lefine strings unused --delete --yes .*--approval apr_1$/);

    calls = [];
    await stringsUnusedCommand({ ...opts, delete: true, yes: true, approval: "apr_1" }, { scan: scan(CODE) });
    expect(calls.filter((c) => c.name === "strings.keys.delete").map((c) => c.approval)).toEqual(["apr_1"]);
  });
});

/** Every way a used key looked unused (a test on a real site, 2026-12-25). `unused --delete` can delete what this lists. */
describe("a key the code uses is never called unused", () => {
  const file = (path: string, text: string) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const unusedJson = async (options: object = {}) => {
    logs = [];
    await stringsUnusedCommand({ ...opts, json: true, ...options });
    return JSON.parse(logs.find((l) => l.startsWith("{"))!);
  };
  const names = (list: Array<{ namespace: string; key: string }>) => list.map((k) => `${k.namespace}.${k.key}`);
  // Uses nav.home, plans.*.name and footer.links; nav.old is left.
  const REST = 'const t = useStrings();\nexport const Rest = ({ id }) => [t("nav.home"), t(`plans.${id}.name`), t.raw("footer.links")];\n';

  it("a namespace in a variable: used, and not reported as missing", async () => {
    file("src/rest.tsx", REST);
    file("src/nav.tsx", 'export function Nav({ namespace }) {\n  const t = useStrings(namespace);\n  return <a title={t("not_there")}>{t("old")}</a>;\n}\n');
    const json = await unusedJson();
    expect(json).toMatchObject({ unusedTotal: 0, notSureTotal: 0, missingTotal: 0, missing: [] });
  });

  it("both sides of a condition, and a t that came in as a prop", async () => {
    file("src/rest.tsx", REST.replace('t("nav.home")', 't(id ? "nav.home" : "nav.old")'));
    expect(await unusedJson()).toMatchObject({ unusedTotal: 0, notSureTotal: 0 });
    file("src/rest.tsx", REST);
    file("src/row.tsx", 'export const Row = ({ t }) => <b>{t("old")}</b>;\n');
    expect(await unusedJson()).toMatchObject({ unusedTotal: 0, notSureTotal: 0 });
  });

  it("t(item.key): not sure about any of the rest, says where, exit 0 in CI, and --delete deletes nothing", async () => {
    file("src/rest.tsx", REST);
    file("src/menu.tsx", 'export function Menu({ items }) {\n  const t = useStrings();\n  return items.map((item) => t(item.key));\n}\n');
    const json = await unusedJson({ ci: true });
    expect(json).toMatchObject({ unusedTotal: 0, unused: [], notSureTotal: 1, skipped: ["src/menu.tsx:3 t(item.key)"] });
    expect(names(json.notSure)).toEqual(["nav.old"]);

    logs = [];
    await stringsUnusedCommand({ ...opts, delete: true, yes: true });
    expect(text()).toContain("Not sure if 1 key is used: the code works out a key's name at run time (src/menu.tsx:3 t(item.key)). Keep them.");
    expect(text()).not.toContain("not used in the code");
    expect(calls.some((c) => c.name === "strings.keys.delete")).toBe(false);
  });

  it("a name in quotes in a file the scan does not read (lib/ next to src/, .vue): not sure", async () => {
    file("src/rest.tsx", REST);
    expect(names((await unusedJson()).unused)).toEqual(["nav.old"]);
    file("lib/menu.ts", 'export const menu = [{ label: "nav.old" }];\n');
    expect(await unusedJson()).toMatchObject({ unusedTotal: 0, notSureTotal: 1 });
    rmSync(join(dir, "lib"), { recursive: true });
    file("src/Old.vue", "<template>{{ $t('nav.old') }}</template>\n");
    expect(await unusedJson()).toMatchObject({ unusedTotal: 0, notSureTotal: 1 });
  });

  it("a locale file and node_modules name every key: they do not count", async () => {
    file("src/rest.tsx", REST);
    file("locales/en.json", '{"nav.old":"Old"}');
    file("node_modules/x/index.js", 'export default "nav.old";');
    expect(names((await unusedJson()).unused)).toEqual(["nav.old"]);
  });

  it("a run-time part in the middle of a name can hold dots: id = \"pro.us\"", async () => {
    more = [{ keyId: "key_6", namespace: "plans", key: "pro.us.name" }, { keyId: "key_7", namespace: "plans", key: "pro.us.price" }];
    file("src/rest.tsx", REST);
    const json = await unusedJson();
    expect(names(json.unused)).toEqual(["nav.old", "plans.pro.us.price"]);
    expect(json).toMatchObject({ used: 5, unusedTotal: 2, notSureTotal: 0 });
    // Under a namespace the scan does not know: `*.pro.${x}.price` too.
    file("src/price.tsx", "export function Price({ namespace, x }) {\n  const t = useStrings(namespace);\n  return t(`pro.${x}.price`);\n}\n");
    expect(names((await unusedJson()).unused)).toEqual(["nav.old"]);
  });

  /** nav.old is unused, and a part of the code is not read: nothing is offered, nothing is deleted, and it says what. */
  const refuses = async (where: string) => {
    expect(await unusedJson()).toMatchObject({ unusedTotal: 0, unused: [], notSureTotal: 1, unread: [where] });
    for (const extra of [{}, { approval: "apr_1" }]) {
      logs = [];
      calls = [];
      await stringsUnusedCommand({ ...opts, delete: true, yes: true, ...extra });
      expect(text()).toContain(`Not sure if 1 key is used: the scan could not read all of the code (${where}). Keep them.`);
      expect(text()).not.toContain("is used (");
      expect(calls.some((c) => c.name === "strings.keys.delete")).toBe(false);
    }
  };
  // root reads everything, so a file it may not read cannot be made.
  const asPerson = process.getuid?.() === 0 || process.platform === "win32" ? it.skip : it;

  asPerson("a file nobody can read: in the scan, or only in the search for quoted names", async () => {
    file("src/rest.tsx", REST);
    for (const path of ["src/menu.tsx", "lib/Menu.vue"]) {
      file(path, 't("nav.old")');
      chmodSync(join(dir, path), 0);
      await refuses(path);
      rmSync(join(dir, path));
    }
    expect(names((await unusedJson()).unused)).toEqual(["nav.old"]);
  });

  asPerson("a folder nobody can read", async () => {
    file("src/rest.tsx", REST);
    file("src/menu/menu.tsx", 't("nav.old")');
    chmodSync(join(dir, "src/menu"), 0);
    try {
      await refuses("src/menu");
    } finally {
      chmodSync(join(dir, "src/menu"), 0o755);
    }
  });

  it("a syntax error: TypeScript gives only the part it understood", async () => {
    file("src/rest.tsx", REST);
    file("src/menu.tsx", "export function Menu() {\n  const = {{{;\n}\n");
    await refuses("src/menu.tsx:2 syntax error");
  });

  it("a link to a folder outside the project is not followed, and said; one inside is read, and a circle ends", async () => {
    file("src/rest.tsx", REST);
    const outside = mkdtempSync(join(tmpdir(), "lefine-outside-"));
    try {
      symlinkSync(outside, join(dir, "src/shared"));
      await refuses("src/shared");
      rmSync(join(dir, "src/shared"));

      // A file with no code in its name's end blocks nothing; a linked text file is read.
      writeFileSync(join(outside, "AGENTS.md"), "no names");
      symlinkSync(join(outside, "AGENTS.md"), join(dir, "CLAUDE.md"));
      file("shared/menu.tsx", "export function Menu({ id }) {\n  const t = useStrings();\n  return t(id);\n}\n");
      symlinkSync(join(dir, "src"), join(dir, "src/again"));
      expect(names((await unusedJson()).unused)).toEqual(["nav.old"]);
      symlinkSync(join(dir, "shared"), join(dir, "src/shared"));
      expect(await unusedJson()).toMatchObject({ unusedTotal: 0, notSureTotal: 1, unread: [], skipped: ["src/shared/menu.tsx:3 t(id)"] });
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("a big file and a very long line name keys too", async () => {
    file("src/rest.tsx", REST);
    file("public/app.js", `${"x".repeat(1_500_000)};t("nav.old");`);
    expect(await unusedJson()).toMatchObject({ unusedTotal: 0, notSureTotal: 1, unread: [] });
  });

  it("no code at all (the wrong folder): no key is unused", async () => {
    const json = await unusedJson();
    expect(json).toMatchObject({ unusedTotal: 0, unused: [], notSureTotal: 5, unread: ["no .ts, .tsx, .js or .jsx file found"] });
  });

  it("missing, check and doctor say it too", async () => {
    file("src/rest.tsx", REST);
    file("src/menu.tsx", "export function Menu() {\n  const = {{{;\n}\n");
    file("locales/en.json", JSON.stringify({ nav: { home: "Home", old: "Old" }, plans: { pro: { name: "Pro" } }, footer: { links: { a: "A", b: "B" } } }));
    const where = ["src/menu.tsx:2 syntax error"];
    const first = () => JSON.parse(logs.find((l) => l.trimStart().startsWith("{"))!);

    await stringsMissingCommand(opts);
    expect(text()).toContain("This list can be incomplete: the scan could not read all of the code (src/menu.tsx:2 syntax error).");
    expect(text()).not.toContain("Every key the code names exists");
    logs = [];
    await stringsMissingCommand({ ...opts, json: true });
    expect(first()).toMatchObject({ missingTotal: 0, unread: where });

    logs = [];
    await stringsCheckCommand({ ...opts, json: true, file: join(dir, "locales/en.json") }).catch(() => {});
    expect(first().unread).toEqual(where);

    logs = [];
    await lefineDoctorCommand({ ...opts, json: true, threshold: "0" });
    const report = first();
    expect(report).toMatchObject({ unusedTotal: 0, notSureTotal: 1, unread: where });
    expect(report.diagnostics.filter((d: { rule: string }) => d.rule === "code-not-read")).toHaveLength(1);
    expect(JSON.stringify(report)).not.toContain("--delete");
  }, 30_000);

  it("doctor: the same answer, no points for it, and never the advice to remove what it is not sure about", async () => {
    file("src/rest.tsx", REST);
    file("locales/en.json", JSON.stringify({ nav: { home: "Home", old: "Old" }, footer: { links: { a: "A", b: "B" } } }));
    file("src/nav.tsx", 'export function Nav({ namespace }) {\n  const t = useStrings(namespace);\n  return t("old");\n}\n');
    const doctor = async () => {
      logs = [];
      await lefineDoctorCommand({ ...opts, json: true, threshold: "0" });
      const json = JSON.parse(logs.find((l) => l.trimStart().startsWith("{"))!);
      return { json, keys: json.diagnostics.filter((d: { rule: string }) => ["orphan-keys", "unused-remote-key"].includes(d.rule)) };
    };
    expect((await doctor()).keys).toEqual([]);

    file("src/nav.tsx", "export function Nav({ id }) {\n  const t = useStrings();\n  return t(id);\n}\n");
    const { json, keys } = await doctor();
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatchObject({ severity: "info", help: "Keep them. The scan cannot see every use" });
    expect(keys[0].message).toContain("Not sure if 1 key is used");
    expect(json).toMatchObject({ unusedTotal: 0, notSureTotal: 1 });
    expect(json.score.categories.Performance).toBe(100);
    expect(JSON.stringify(json)).not.toContain("--delete");
  }, 30_000);
});

describe("lefine strings missing", () => {
  it("names in the code with no key in Lefine; exit 1", async () => {
    await expect(stringsMissingCommand(opts, { scan: scan(CODE) })).rejects.toThrow("exit:1");
    const out = logs.join("\n");
    expect(out).toContain("1 names in the code have no key in Lefine");
    expect(out).toContain("nav.gone");
    expect(out).not.toContain("footer.links");
  });

  // A real site, 2026-12-25: nine product names and links in the footer were "missing keys", and `strings check` failed on them.
  const FOOTER = `export function Footer({ links }) {
  const t = useStrings("footer");
  const products = [{ label: "Acme", href: "/acme" }, { label: "Better I18N", href: "/better" }, { label: "links.a", href: "/a" }];
  return products.map((p) => <a key={p.href} title={t("links.b")}>{p.label}</a>);
}
`;
  const src = (content: string) => {
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src/footer.tsx"), content);
  };
  const missing = async () => {
    logs = [];
    await stringsMissingCommand({ ...opts, json: true });
    return JSON.parse(logs.find((l) => l.startsWith("{"))!);
  };

  it("a plain label is not a missing key: nothing reads a key's name from it", async () => {
    src(FOOTER);
    expect(await missing()).toMatchObject({ missingTotal: 0, missing: [], notSure: [] });
  });

  it("not sure when the code reads names at run time: said, not an error; text no key is called stays out", async () => {
    src(FOOTER.replace("{p.label}", "{t(p.label)}"));
    expect(await missing()).toMatchObject({ missingTotal: 0, missing: [], notSure: ["footer.Acme"] });
    logs = [];
    await stringsMissingCommand(opts);
    expect(logs.join("\n")).toContain("Not sure if 1 text is a key (footer.Acme): it stands in an object, and the code reads a key's name at run time (src/footer.tsx:4 t(p.label)). Plain texts need nothing.");
    logs = [];
    await lefineDoctorCommand({ ...opts, json: true, threshold: "0" });
    const report = JSON.parse(logs.find((l) => l.trimStart().startsWith("{"))!);
    const about = report.diagnostics.filter((d: { rule: string }) => d.rule === "missing-in-remote");
    expect(about).toHaveLength(1);
    expect(about[0]).toMatchObject({ severity: "info", help: "Plain texts need nothing. A key needs its text in Lefine" });
    expect(report.missingTotal).toBe(0);
  }, 30_000);

  it("the same name in a t() call is a key, and missing", async () => {
    src(FOOTER.replace('t("links.b")', 't("Acme")'));
    await expect(missing()).rejects.toThrow("exit:1");
    expect(JSON.parse(logs.find((l) => l.startsWith("{"))!)).toMatchObject({ missing: ["footer.Acme"], notSure: [] });
  });

  it("strings check does not fail on a plain label, and still does on a key that is not in the file", async () => {
    mkdirSync(join(dir, "locales"), { recursive: true });
    writeFileSync(join(dir, "locales/en.json"), JSON.stringify({ footer: { links: { a: "A", b: "B" } } }));
    const code = async () => {
      logs = [];
      await stringsCheckCommand({ ...opts, json: true, file: join(dir, "locales/en.json") }).catch(() => {});
      return JSON.parse(logs.find((l) => l.startsWith("{"))!).problems.filter((p: { source: string }) => p.source === "code").map((p: { key: string }) => p.key);
    };
    src(FOOTER);
    expect(await code()).toEqual([]);
    src(FOOTER.replace('t("links.b")', 't("links.gone")'));
    expect(await code()).toEqual(["footer.links.gone"]);
  });

  it("all there: exit 0", async () => {
    await stringsMissingCommand(opts, { scan: scan([issue({ key: "nav.home", bindingType: "root-scoped" })]) });
    expect(logs.join("\n")).toContain("Every key the code names exists in Web");
  });
});

describe("lefine doctor", () => {
  it("one report: hard-coded text from the code scan, the server's checks, missing and unused keys, and a score", async () => {
    mkdirSync(join(dir, "src"));
    writeFileSync(
      join(dir, "src", "page.tsx"),
      'import { useTranslations } from "next-intl";\nexport function Page() {\n  const t = useTranslations();\n  return <main><h1>{t("nav.home")}</h1><p>{t("nav.gone")}</p><p>Hard-coded welcome text</p></main>;\n}\n',
    );
    await expect(lefineDoctorCommand({ ...opts, json: true, threshold: "99" })).rejects.toThrow("exit:1");
    const report = JSON.parse(logs.find((l) => l.trimStart().startsWith("{"))!);
    const rules = new Set(report.diagnostics.map((d: { rule: string }) => d.rule));
    expect(rules).toContain("lefine-check");
    expect(rules).toContain("missing-in-remote");
    expect(rules).toContain("unused-remote-key");
    // The local code rules (Better's analyzer): the hard-coded paragraph.
    expect(report.diagnostics.some((d: { category: string; message: string }) => d.category === "Code" && /Hard-coded welcome text/.test(d.message))).toBe(true);
    expect(report.missingTotal).toBe(1);
    expect(report.score.total).toBeLessThan(100);
    expect(report.score.passThreshold).toBe(99);
  }, 30_000);

  it("prints server and code text without escape sequences, and reads no CDN a project config names", async () => {
    writeFileSync(join(dir, "i18n.config.ts"), 'export const project = "acme/web";\nexport const i18nWorkspaceConfig = { cdnBaseUrl: "http://169.254.169.254" };\n');
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "page.tsx"), 'export function Page() {\n  return <p>Plain text</p>;\n}\n');
    await lefineDoctorCommand({ ...opts, verbose: true, threshold: "0" });
    expect(text()).not.toContain("\u001b]8");
    expect(text()).toContain("not valid ICU");
    expect(calls.filter((c) => c.name.startsWith("other:"))).toEqual([]);
  }, 30_000);

  it("--threshold must be 0 to 100", async () => {
    await expect(lefineDoctorCommand({ ...opts, threshold: "abc" })).rejects.toThrow("exit:1");
    expect(logs.join("\n")).toContain("--threshold takes a whole number from 0 to 100");
  });
});
