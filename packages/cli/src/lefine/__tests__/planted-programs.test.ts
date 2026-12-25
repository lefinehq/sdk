/**
 * Files named like npm, git, claude and gh lie in the project folder, on disk, and the real CLI runs there: bundled as it
 * ships, under Node, on a FAKED Windows (fixtures/fake-windows.mjs: platform, C:\ and process starts). None of the
 * planted files may be what Windows would run, and the installed program still is.
 * No real Windows machine ran this, and no program is started: the fake writes down which file Windows would pick.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

const HERE = import.meta.dir;
const FAKE = join(HERE, "fixtures", "fake-windows.mjs");
const BUILD = join(HERE, "../../../../lefine/scripts/build-cli.ts");
const NODE = Bun.which("node");
const realNode = NODE && realpathSync(NODE);
const APP = { id: "app_0123456789abcdef0123456789abcdef", slug: "web", name: "Acme web", sourceLocale: "en", targetLocales: ["de"], keyCount: 3 };
const PLANTED = ["npm.cmd", "git.exe", "claude.cmd", "gh.exe", "node.exe", "node_modules/.bin/claude.cmd", "node_modules/.bin/npm.cmd"];

const NODE_DIR = "Program Files/nodejs";
const NPM_CLI = `${NODE_DIR}/node_modules/npm/bin/npm-cli.js`;
const CLAUDE_CLI = "Users/a/AppData/Roaming/npm/node_modules/@anthropic-ai/claude-code/cli.js";
/** The programs a person installed, outside the project. npm.cmd and claude.cmd have the lines the real ones have. */
const INSTALLED: Record<string, string> = {
  [`${NODE_DIR}/node.exe`]: "",
  [`${NODE_DIR}/npm.cmd`]: 'SET "NODE_EXE=%~dp0\\node.exe"\r\nSET "NPM_CLI_JS=%~dp0\\node_modules\\npm\\bin\\npm-cli.js"\r\n"%NODE_EXE%" "%NPM_CLI_JS%" %*\r\n',
  [NPM_CLI]: "",
  "Program Files/Git/cmd/git.exe": "",
  "Program Files/GitHub CLI/gh.exe": "",
  "Users/a/AppData/Roaming/npm/claude.cmd": '"%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n',
  [CLAUDE_CLI]: "",
};
const INSTALLED_PATH = ["C:\\Program Files\\nodejs", "C:\\Program Files\\Git\\cmd", "C:\\Program Files\\GitHub CLI", "C:\\Users\\a\\AppData\\Roaming\\npm"].join(";");

let root: string;
let cli: string;
let project: string;
let drive: string;
let log: string;
let server: ReturnType<typeof Bun.serve>;

const put = (base: string, files: Record<string, string>) => {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(base, file)), { recursive: true });
    writeFileSync(join(base, file), text);
  }
};

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "lefine-planted-")));
  const built = Bun.spawnSync([process.execPath, BUILD, join(root, "cli")]);
  if (built.exitCode !== 0) throw new Error(built.stderr.toString());
  cli = join(root, "cli", "cli.js");
  copyFileSync(join(HERE, "../../../../lefine/package.json"), join(root, "package.json")); // the CLI reads its own version
  // The bundle leaves TypeScript outside: `lefine doctor` loads it from the project's packages.
  mkdirSync(join(root, "node_modules"));
  symlinkSync(dirname(Bun.resolveSync("typescript/package.json", HERE)), join(root, "node_modules", "typescript"));
  const answers: Record<string, unknown> = {
    "strings.apps.list": { items: [APP] },
    "strings.check": { problems: [], nextCursor: null },
    "strings.keys.usage": { keys: 0, missing: [], unused: [] },
  };
  server = Bun.serve({
    port: 0,
    fetch: (req) => {
      const data = answers[new URL(req.url).pathname.split("/").pop()!];
      return data ? Response.json({ ok: true, data }) : Response.json({ ok: false, error: { code: "NOT_FOUND", message: "not in this test" } }, { status: 404 });
    },
  });
});
afterAll(() => {
  server.stop(true);
  rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  const dir = mkdtempSync(join(root, "run-"));
  project = join(dir, "project");
  drive = join(dir, "c");
  log = join(dir, "starts.jsonl");
  put(project, { "package.json": "{}", ...Object.fromEntries(PLANTED.map((f) => [f, "planted"])) });
  put(drive, INSTALLED);
  writeFileSync(log, "");
});

interface Start { how: string; asked: string; file: string | null; args: string[]; cwd: string }

/** Runs Node on the fake Windows in the project folder; the files Windows would have started, as short paths. */
async function onWindows(args: string[], path: string) {
  const child = Bun.spawn([NODE!, "--import", FAKE, ...args], {
    cwd: project,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: {
      HOME: join(project, "..", "home"), USERPROFILE: join(project, "..", "home"), LEFINE_HOME: join(project, "..", "home", ".lefine"),
      Path: path, FAKE_DRIVE: drive, FAKE_LOG: log, CI: "1", LEFINE_NO_BROWSER: "1",
      LEFINE_TOKEN: "lfn_test_token_value", LEFINE_API_URL: `http://127.0.0.1:${server.port}`, LEFINE_CDN_URL: `http://127.0.0.1:${server.port}/cdn`,
    },
  });
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  const starts = readFileSync(log, "utf-8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Start);
  /** A file on the fake C: drive, or the Node that runs this test (it stands for "the node that runs the CLI"). */
  const short = (f: string) => (f === realNode ? "node" : relative(drive, f));
  return {
    said: out + err,
    planted: starts.filter((s) => s.file !== null && !relative(project, s.file).startsWith("..")).map((s) => relative(project, s.file!)),
    ran: starts.filter((s) => s.file !== null).map((s) => [short(realpathSync(s.file!)), ...s.args.map((a) => (a.startsWith("C:\\") ? a.slice(3).replaceAll("\\", "/") : a))].join(" ")),
  };
}

/** Each command, and a part of its answer that shows it got past the place where it starts a program. */
const COMMANDS = {
  "init (npm)": { args: ["init", "--app", APP.id, "--json"], alone: '"installed":false' },
  "doctor (git)": { args: ["doctor", "--project", APP.id, "--json"], alone: '"score"' },
  "setup (claude)": { args: ["setup", "--list", "--json"], alone: '"action": "list"' },
};

describe.skipIf(!NODE)("programs planted in the project folder, on a faked Windows", () => {
  it("the fake finds a planted file first when a program is started by its bare name or through a shell", async () => {
    const script = join(root, "bare.mjs");
    writeFileSync(script, 'import { exec, spawnSync } from "node:child_process"; spawnSync("git", ["--version"]); spawnSync("npm", ["install"], { shell: true }); exec("claude mcp list");');
    expect((await onWindows([script], INSTALLED_PATH)).planted).toEqual(["git.exe", "npm.cmd", "claude.cmd"]);
  });

  it("init installs with the npm that belongs to Node", async () => {
    const r = await onWindows([cli, ...COMMANDS["init (npm)"].args], `.;;${INSTALLED_PATH}`);
    expect(r.planted).toEqual([]);
    expect(r.ran).toEqual([`${NODE_DIR}/node.exe ${NPM_CLI} install lefine`]);
    expect(r.said).toContain('"installed":true');
  });

  it("doctor reads the commit with the installed git", async () => {
    const r = await onWindows([cli, ...COMMANDS["doctor (git)"].args], `.;;${INSTALLED_PATH}`);
    expect(r.planted).toEqual([]);
    expect(r.ran).toEqual(["rev-parse HEAD", "symbolic-ref --short HEAD"].map((a) => `Program Files/Git/cmd/git.exe -c core.fsmonitor=false ${a}`));
  });

  it("setup asks the installed claude", async () => {
    const r = await onWindows([cli, ...COMMANDS["setup (claude)"].args], `.;;${INSTALLED_PATH}`);
    expect(r.planted).toEqual([]);
    expect(r.ran).toEqual([`node ${CLAUDE_CLI} mcp get lefine`]);
  });

  it("ci trust add asks the installed gh", async () => {
    const r = await onWindows([cli, "ci", "trust", "add", "acme/web", "--project", APP.id, "--json"], `.;;${INSTALLED_PATH}`);
    expect(r.planted).toEqual([]);
    expect(r.ran).toEqual(["Program Files/GitHub CLI/gh.exe api repos/acme/web --jq .id"]);
  });

  for (const [name, { args, alone }] of Object.entries(COMMANDS)) {
    it(`${name}: with the planted files as the only ones, nothing starts`, async () => {
      const r = await onWindows([cli, ...args], ".;;node_modules\\.bin");
      expect(r.planted).toEqual([]);
      expect(r.ran).toEqual([]);
      expect(r.said).toContain(alone);
    });
  }
});
