/** With --json, stdout is one JSON object, also for a wrong command line and with --verbose. The real CLI in child processes. */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const CLI = join(import.meta.dir, "..", "..", "lefine.ts");
const APP = { id: "app_0123456789abcdef0123456789abcdef", slug: "web", name: "Web", sourceLocale: "en", targetLocales: ["tr"], keyCount: 2 };
let root: string;
let server: ReturnType<typeof Bun.serve>;
const calls: string[] = [];
/** What the server says about missing translations; undefined: an older server, which says nothing. */
let incomplete: object[] | undefined = [];

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "lefine-json-"));
  mkdirSync(join(root, "app", "src"), { recursive: true });
  writeFileSync(join(root, "app", "src", "page.tsx"), 'import { useTranslations } from "next-intl";\nconst LABELS = { title: "Your cart" };\nexport function Page() {\n  const t = useTranslations("cart");\n  return <h1 title={LABELS.title}>{t("title")} Hello there</h1>;\n}\n');
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      // Not the CLI, which never sends HEAD: some terminals probe every new local port.
      if (req.method === "HEAD") return new Response(null);
      const name = new URL(req.url).pathname.split("/v1/ops/")[1] ?? "";
      calls.push(name);
      const data = {
        "strings.apps.list": { items: [APP] },
        "strings.check": { keys: 2, checked: 2, problems: [], nextCursor: null },
        "strings.keys.usage": { keys: 2, used: 2, unusedTotal: 0, unused: [], missingTotal: 0, missing: [] },
        "strings.releases.preview": { appId: APP.id, cdnEnabled: true, liveVersion: "v1", locales: [], keysAdded: 0, keysChanged: 0, keysRemoved: 0, blocker: null, ...(incomplete ? { incomplete } : {}) },
      }[name];
      return data ? Response.json({ ok: true, data }) : Response.json({ ok: false, error: { code: "NOT_FOUND", message: name } }, { status: 404 });
    },
  });
});
afterAll(() => {
  server.stop(true);
  rmSync(root, { recursive: true, force: true });
});

async function cli(...args: string[]) {
  const home = join(root, "home");
  const proc = Bun.spawn([process.execPath, "--no-env-file", CLI, ...args], {
    cwd: join(root, "app"),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: { HOME: home, USERPROFILE: home, LEFINE_HOME: join(home, ".lefine"), PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, LEFINE_TOKEN: "lfn_stand_in_token", LEFINE_API_URL: `http://127.0.0.1:${server.port}`, LEFINE_NO_BROWSER: "1", CI: "1" },
  });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { out, err, code };
}

it("doctor --json --verbose: the analyzer's log is not on stdout", async () => {
  const loud = await cli("doctor", "--project", APP.id, "--verbose");
  expect(loud.out).toContain("[VERBOSE]"); // without --json it is there, as before
  const r = await cli("doctor", "--project", APP.id, "--verbose", "--json");
  const json = JSON.parse(r.out);
  expect(json.app).toBe(APP.id);
  expect(json.diagnostics.length).toBeGreaterThan(0);
  expect(r.code).toBe(0);
});

describe("doctor --threshold: the exit code of the real process", () => {
  const TR = { locale: "tr", missing: 1, of: 47, keys: ["cart.giftWrap"] };
  const doctor = async (gaps: object[] | undefined, ...args: string[]) => {
    incomplete = gaps;
    mkdirSync(join(root, "app", "clean"), { recursive: true });
    const r = await cli("doctor", "--project", APP.id, "--dir", "clean", "--json", ...args);
    incomplete = [];
    return { code: r.code, total: JSON.parse(r.out).score.total };
  };

  it("100 fails when a translation is missing, and passes when none is or the server does not say", async () => {
    expect(await doctor([TR], "--threshold", "100")).toEqual({ code: 1, total: 99 });
    expect(await doctor([], "--threshold", "100")).toEqual({ code: 0, total: 100 });
    expect(await doctor(undefined, "--threshold", "100")).toEqual({ code: 0, total: 100 });
  });

  it("99 and the default pass with one missing translation", async () => {
    expect(await doctor([TR], "--threshold", "99")).toEqual({ code: 0, total: 99 });
    expect(await doctor([TR])).toEqual({ code: 0, total: 99 });
  });

  it("the help says so", async () => {
    const help = (await cli("doctor", "--help")).out.replace(/\s+/g, " ");
    expect(help).toContain("With 100, a missing translation fails it");
  });
});

describe("a key after an option that lost its value", () => {
  // One a Lefine key looks like, one it does not, and a broken paste.
  const keys = ["lfn_typed_here_123", "typed-here-123", "lfn_ty/typed-here-123", "lfn_ty\ntyped here-123"];
  const commands = [
    ["strings", "publish", "--project"],
    ["strings", "pull", "--project"],
    ["strings", "pull", "--project", APP.id, "--since"],
    ["strings", "pull", "--project", APP.id, "--locales"],
    ["strings", "keys", "create", "--text"],
    ["init", "--create"],
    ["init", "--app"],
    ["content", "pages", "--project"],
    ["run"],
    ["actions"],
  ];
  for (const command of commands)
    it(`${command.join(" ")} --token=<key>`, async () => {
      const before = calls.length;
      for (const key of keys)
        for (const json of [[], ["--json"]]) {
          const r = await cli(...command, `--token=${key}`, ...json);
          for (const part of ["here_123", "here-123", "lfn_ty"]) expect(r.out + r.err).not.toContain(part);
          expect(r.code).toBe(1);
          if (json.length > 0) expect(JSON.parse(r.out).ok).toBe(false);
        }
      expect(calls.length).toBe(before);
    }, 30_000);

  it("--token <key> as two words: the key lands where a name goes, and is not repeated", async () => {
    for (const json of [[], ["--json"]]) {
      const r = await cli("strings", "keys", "create", "--text", "--token", "typed-here-123", ...json);
      expect(r.out + r.err).not.toContain("here-123");
      expect(r.code).toBe(1);
    }
  });
});

describe("a wrong command line", () => {
  const wrong: Array<[string[], string]> = [
    [["init", "--json", "--create"], "--create"],
    [["init", "--create", "--json"], "--create"],
    [["init", "--create", "--languages", "tr", "--json"], "--create"],
    [["strings", "publish", "--nope", "--json"], "--nope"],
    [["strings", "nope", "--json"], "nope"],
    [["nope", "--json"], "nope"],
    [["content", "publish", "--json"], "id"],
    [["import", "x.json", "--json"], "--from"],
    [["ci", "trust", "remove", "--json"], "id"],
  ];
  for (const [args, names] of wrong)
    it(`${args.join(" ")}: one JSON object, exit 1`, async () => {
      const before = calls.length;
      const r = await cli(...args);
      const json = JSON.parse(r.out);
      expect(json).toMatchObject({ ok: false, code: "ERROR" });
      expect(json.error).toContain(names);
      expect(json.error).not.toStartWith("error:");
      expect(r.code).toBe(1);
      expect(calls.length).toBe(before);
    });

  it("without --json: plain text on stderr, as before", async () => {
    const r = await cli("strings", "publish", "--nope");
    expect(r).toEqual({ out: "", err: "error: unknown option '--nope'\n", code: 1 });
  });

  it("help and version stay text", async () => {
    const help = await cli("strings", "publish", "--help", "--json");
    expect(help.code).toBe(0);
    expect(help.out).toStartWith("Usage: lefine strings publish");
    const version = await cli("--version");
    expect(version.code).toBe(0);
    expect(version.out).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("a key typed at the wrong place is not repeated", async () => {
    for (const args of [["strings", "publish", "--token=lfn_typed_here_123"], ["lfn_typed_here_123"], ["strings", "publish", "--token=lfn_typed\nhere_123"]])
      for (const json of [[], ["--json"]]) {
        const r = await cli(...args, ...json);
        expect(r.out + r.err).not.toContain("here_123");
        expect(r.code).toBe(1);
      }
  });
});
