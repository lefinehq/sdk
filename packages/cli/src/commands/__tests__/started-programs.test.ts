/**
 * Which programs the `better-i18n` command starts, seen from outside: the whole CLI under Node, in a project that holds
 * files named like system programs, with key names full of shell characters.
 *   - on this machine (macOS, Linux): real files and a real shell; a wrong start would leave a marker file;
 *   - on a FAKED Windows (../../lefine/__tests__/fixtures/fake-windows.mjs): the fake writes down every start, and starts
 *     nothing. No real Windows machine ran this.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

const HERE = import.meta.dir;
const FAKE = join(HERE, "../../lefine/__tests__/fixtures/fake-windows.mjs");
const NODE = Bun.which("node");

/** Key names from the project's server: each is one last part of a key, so none has a dot. The marker is what a shell would create. */
const KEYS = [
  "$(touch marker1)",
  "`touch marker2`",
  'x"; touch marker3; "',
  "x'; touch marker4; '",
  "x; touch marker5",
  'x" & type nul > marker6 & "',
  "x | type nul > marker7",
  "%PATH% ^& ver",
  "--include=* -rn",
];
const PLANTED = ["grep", "sh", "cmd", "open", "xdg-open", "grep.exe", "grep.cmd", "cmd.exe", "rundll32.exe"];

let root: string;
let cli: string;
let project: string;
let log: string;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "better-starts-")));
  const built = await Bun.build({ entrypoints: [join(HERE, "../../index.ts")], outdir: join(root, "cli"), target: "node", format: "esm", external: ["typescript"], naming: "index.mjs" });
  if (!built.success) throw new Error(built.logs.join("\n"));
  cli = join(root, "cli", "index.mjs");
  mkdirSync(join(root, "node_modules"));
  symlinkSync(dirname(Bun.resolveSync("typescript/package.json", HERE)), join(root, "node_modules", "typescript"));
  const answers: Record<string, unknown> = {
    "/acme/web/manifest.json": { projectSlug: "web", sourceLanguage: "en", languages: [{ code: "en", name: "English", isSource: true }] },
    "/acme/web/en/translations.json": { ns: { used: "Used" }, other: Object.fromEntries(KEYS.map((key) => [key, "x"])) },
  };
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => (answers[new URL(req.url).pathname] ? Response.json(answers[new URL(req.url).pathname]) : new Response("no", { status: 404 })) });
});
afterAll(() => {
  server.stop(true);
  rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  project = join(mkdtempSync(join(root, "run-")), "project");
  log = join(project, "..", "starts.log");
  mkdirSync(join(project, "src"), { recursive: true });
  mkdirSync(join(project, "..", "c", "Windows", "System32"), { recursive: true });
  writeFileSync(join(project, "..", "c", "Windows", "System32", "rundll32.exe"), "");
  writeFileSync(log, "");
  writeFileSync(join(project, "i18n.config.ts"), `export const project = "acme/web";\nexport const i18n = { cdnBaseUrl: "http://127.0.0.1:${server.port}", defaultLocale: "en" };\n`);
  writeFileSync(join(project, "src", "page.tsx"), 'import { useTranslations } from "@better-i18n/use-intl";\nexport function Page() {\n  const t = useTranslations("ns");\n  return <p>{t("used")}</p>;\n}\n');
  // Every key name stands in the source once, letter by letter, so "found once" proves that the search got it as plain text.
  writeFileSync(join(project, "src", "names.js"), KEYS.map((key) => `// ${key}\n`).join(""));
  for (const name of PLANTED) {
    writeFileSync(join(project, name), `#!/bin/sh\necho planted ${name} >> "${log}"\n`);
    chmodSync(join(project, name), 0o755);
  }
});

function start(args: string[], env: Record<string, string>, node: string[] = []) {
  const home = join(project, "..", "home");
  return Bun.spawn([NODE!, ...node, cli, ...args], { cwd: project, stdin: "ignore", stdout: "pipe", stderr: "pipe", env: { HOME: home, USERPROFILE: home, NO_COLOR: "1", CI: "1", ...env } });
}
const onWindows = (args: string[]) =>
  start(args, { Path: `.;;${project};C:\\Windows\\System32`, SystemRoot: "C:\\Windows", FAKE_DRIVE: join(project, "..", "c"), FAKE_LOG: log }, ["--import", FAKE]);
const here = (args: string[]) => start(args, { PATH: ["", ".", project, process.env.PATH].join(delimiter) });

const plain = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "");
/** The lines of the check that `--verbose` prints: key name, and how often it is in the source. */
const checked = (out: string) =>
  (plain(out).split("(Source Check):")[1] ?? out).split("\n").filter((l) => l.startsWith("  - ")).map((l) => l.slice(4)).sort();
const markers = () => readdirSync(project).filter((f) => f.startsWith("marker"));

describe.skipIf(!NODE)("better-i18n sync --verbose", () => {
  const all = KEYS.map((key) => `other.${key}: FOUND (1 times)`).sort();

  it.skipIf(process.platform === "win32")("on this machine: every key name is searched as plain text, and no program starts", async () => {
    const run = here(["sync", "--verbose"]);
    const [out, code] = [await new Response(run.stdout).text(), await run.exited];
    expect({ markers: markers(), starts: readFileSync(log, "utf-8") }).toEqual({ markers: [], starts: "" });
    expect(checked(out)).toEqual(all);
    expect(code).toBe(0);
  });

  it("on the faked Windows: the same answer, and no program starts", async () => {
    const run = onWindows(["sync", "--verbose"]);
    const [out, code] = [await new Response(run.stdout).text(), await run.exited];
    expect({ markers: markers(), starts: readFileSync(log, "utf-8") }).toEqual({ markers: [], starts: "" });
    expect(checked(out)).toEqual(all);
    expect(code).toBe(0);
  });
});

describe.skipIf(!NODE)("better-i18n doctor", () => {
  it.skipIf(process.platform === "win32" || !Bun.which("git"))("git does not get the variables of the project's .env file", async () => {
    // GIT_TRACE makes git write a file: harmless, and it shows what reached git.
    const trace = join(project, "..", "trace.txt");
    const run = async (env: Record<string, string>) => {
      const child = start(["doctor", "--skip-sync", "--skip-health"], { PATH: process.env.PATH!, ...env });
      const out = await new Response(child.stdout).text();
      await child.exited;
      expect(plain(out)).toContain("i18n Doctor");
      return existsSync(trace);
    };
    writeFileSync(join(project, ".env"), `GIT_TRACE=${trace}\n`);
    expect(await run({})).toBe(false);
    expect(await run({ GIT_TRACE: trace })).toBe(true); // from the person's own shell it does
  });
});

describe.skipIf(!NODE)("better-i18n login", () => {
  it("on the faked Windows: the browser opens through rundll32 of the Windows folder, with the whole URL as one argument", async () => {
    const run = onWindows(["login", "--api-url", "http://dash.example/a&calc|calc"]);
    for (let i = 0; i < 200 && readFileSync(log, "utf-8") === "" && run.exitCode === null; i++) await Bun.sleep(25);
    run.kill();
    await run.exited;
    const starts = readFileSync(log, "utf-8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { asked: string; file: string; args: string[] });
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({
      asked: "C:\\Windows\\System32\\rundll32.exe",
      file: join(project, "..", "c", "Windows", "System32", "rundll32.exe"),
      args: ["url.dll,FileProtocolHandler", "http://dash.example/a&calc|calc/cli-auth?callback=http%3A%2F%2Flocalhost%3A9876%2Fcallback"],
    });
  });
});
