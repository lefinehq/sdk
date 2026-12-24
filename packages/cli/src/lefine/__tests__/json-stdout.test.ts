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

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "lefine-json-"));
  mkdirSync(join(root, "app", "src"), { recursive: true });
  writeFileSync(join(root, "app", "src", "page.tsx"), 'import { useTranslations } from "next-intl";\nconst LABELS = { title: "Your cart" };\nexport function Page() {\n  const t = useTranslations("cart");\n  return <h1 title={LABELS.title}>{t("title")} Hello there</h1>;\n}\n');
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const name = new URL(req.url).pathname.split("/v1/ops/")[1] ?? "";
      calls.push(name);
      const data = {
        "strings.apps.list": { items: [APP] },
        "strings.check": { keys: 2, checked: 2, problems: [], nextCursor: null },
        "strings.keys.usage": { keys: 2, used: 2, unusedTotal: 0, unused: [], missingTotal: 0, missing: [] },
        "strings.releases.preview": { appId: APP.id, cdnEnabled: true, liveVersion: "v1", locales: [], keysAdded: 0, keysChanged: 0, keysRemoved: 0, blocker: null, incomplete: [] },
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
