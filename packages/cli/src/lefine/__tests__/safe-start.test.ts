/**
 * The programs `lefine` starts (claude and codex in setup, gh, the package manager in init, the browser) are started
 * by utils/safe-exec: no shell, PATH only, never the current folder, a cleaned environment. These tests check the exact
 * file, arguments, folder and environment each caller hands to spawn, and that a program that is missing, or only in the
 * current folder, starts NOTHING. Windows is FAKED (platform, PATH, file checks, spawn): NOT run on a real Windows machine.
 * No real claude, codex, gh, npm, git or browser is started, no keychain is read and the real HOME is not used.
 */
import { describe, expect, it } from "bun:test";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { ExecDeps } from "../../utils/safe-exec.js";
import { ghRepoId, repositoryIdOf } from "../ci-commands.js";
import { runInstallWith } from "../init-command.js";
import { detectClients, setupRunner, signInRunner, type SetupEnv } from "../setup-command.js";
import type { ClientOps } from "../setup-clients.js";

const REPO = "C:\\Users\\a\\src\\repo";
const HOME = "C:\\Users\\a";
const NODE = "C:\\Program Files\\nodejs\\node.exe";
const SYS = "C:\\Windows\\System32";
const NPM = "C:\\Users\\a\\AppData\\Roaming\\npm";

const shim = (target: string, viaNode: boolean) =>
  [
    "@ECHO off",
    "SETLOCAL",
    'IF EXIST "%dp0%\\node.exe" ( SET "_prog=%dp0%\\node.exe" ) ELSE ( SET "_prog=node" )',
    viaNode ? `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*` : `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%dp0%\\${target}" %*`,
    "",
  ].join("\r\n");

const CLAUDE_JS = "node_modules\\@anthropic-ai\\claude-code\\cli.js";
const NPM_JS = "node_modules\\npm\\bin\\npm-cli.js";

type Call = { file: string; args: string[]; options: Record<string, unknown> };
function machine(files: Record<string, string | true>, env: Record<string, string>) {
  const table = new Map(Object.entries(files).map(([k, v]) => [k.toLowerCase(), v]));
  const calls: Call[] = [];
  const syncCalls: Call[] = [];
  const deps: ExecDeps = {
    isFile: (f) => table.has(f.toLowerCase()),
    readText: (f) => {
      const v = table.get(f.toLowerCase());
      return typeof v === "string" ? v : undefined;
    },
    nodePath: NODE,
    spawn: ((file: string, args: string[], options: Record<string, unknown>) => {
      calls.push({ file, args, options });
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => void };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => {};
      setImmediate(() => {
        child.stdout.emit("data", "41\n");
        child.emit("close", 0);
      });
      return child;
    }) as never,
    spawnSync: ((file: string, args: string[], options: Record<string, unknown>) => {
      syncCalls.push({ file, args, options });
      return { status: 0 };
    }) as never,
  };
  const e: SetupEnv = { home: HOME, platform: "win32", env, cwd: REPO };
  return { deps, e, calls, syncCalls };
}

const files = {
  [`${NPM}\\claude.cmd`]: shim(CLAUDE_JS, true),
  [`${NPM}\\${CLAUDE_JS}`]: true,
  [`${NPM}\\codex.cmd`]: shim("node_modules\\@openai\\codex\\bin\\codex.exe", false),
  [`${NPM}\\node_modules\\@openai\\codex\\bin\\codex.exe`]: true,
  [`${SYS}\\gh.exe`]: true,
  [`C:\\Program Files\\nodejs\\npm.cmd`]: shim(NPM_JS, true),
  [`C:\\Program Files\\nodejs\\${NPM_JS}`]: true,
  // decoys in the repository, the current folder
  [`${REPO}\\claude.cmd`]: shim(CLAUDE_JS, true),
  [`${REPO}\\claude.exe`]: true,
  [`${REPO}\\codex.exe`]: true,
  [`${REPO}\\gh.exe`]: true,
  [`${REPO}\\npm.cmd`]: shim(NPM_JS, true),
  [`${REPO}\\node_modules\\.bin\\claude.cmd`]: shim(CLAUDE_JS, true),
  [`${REPO}\\rundll32.exe`]: true,
};
const PATH = `${SYS};C:\\Program Files\\nodejs;${NPM};.;${REPO};${REPO}\\node_modules\\.bin`;

describe("setup: claude", () => {
  it("runs claude through its npm shim target, in the project folder, with a cleaned environment and no shell", async () => {
    const m = machine(files, { Path: PATH, NODEFAULTCURRENTDIRECTORYINEXEPATH: "0", COMSPEC: `${REPO}\\cmd.exe` });
    const run = setupRunner(m.e, m.deps);
    expect((await run("claude", ["mcp", "get", "lefine"])).code).toBe(0);
    expect(m.calls).toHaveLength(1);
    expect(m.calls[0].file).toBe(NODE);
    expect(m.calls[0].args).toEqual([`${NPM}\\${CLAUDE_JS}`, "mcp", "get", "lefine"]);
    expect(m.calls[0].options.cwd).toBe(REPO);
    expect(m.calls[0].options.shell).toBe(false);
    const env = m.calls[0].options.env as Record<string, string>;
    expect(env.NoDefaultCurrentDirectoryInExePath).toBe("1");
    expect(Object.keys(env).filter((k) => k.toLowerCase() === "nodefaultcurrentdirectoryinexepath")).toHaveLength(1);
    expect(env.Path).toBe(`${SYS};C:\\Program Files\\nodejs;${NPM}`);
  });

  it("passes every argument as it is: nothing reads them as shell syntax", async () => {
    const m = machine(files, { Path: PATH });
    const nasty = ["add", 'x"y', "a&b", "%PATH%", "a|b", "^x", "x\ny", "!v!", "`t`", "$(t)", "--", "-rn"];
    await setupRunner(m.e, m.deps)("claude", nasty);
    expect(m.calls[0].args).toEqual([`${NPM}\\${CLAUDE_JS}`, ...nasty]);
  });

  it("claude only in the repository (claude.cmd, claude.exe, node_modules\\.bin): nothing starts, code 127", async () => {
    const m = machine(files, { Path: `.;${REPO};${REPO}\\node_modules\\.bin;${SYS}` });
    const r = await setupRunner(m.e, m.deps)("claude", ["mcp", "get", "lefine"]);
    expect(r.code).toBe(127);
    expect(r.output).toContain("not found in PATH");
    expect(m.calls).toHaveLength(0);
  });

  it("claude missing altogether: nothing starts", async () => {
    const m = machine({}, { Path: SYS });
    expect((await setupRunner(m.e, m.deps)("claude", ["mcp", "list"])).code).toBe(127);
    expect(m.calls).toHaveLength(0);
  });

  it("detectClients: a claude in the repository is not an installed Claude Code", async () => {
    const ops: ClientOps = { load: async () => {}, detect: async () => [], list: async () => [], add: async () => {}, remove: async () => {} } as never;
    const only = machine(files, { Path: `.;${REPO};${REPO}\\node_modules\\.bin` });
    expect(await detectClients(only.e, ops)).toEqual([]);
  });

  it("a shim in a shape this CLI cannot read is refused, with a reason, and nothing starts", async () => {
    const m = machine({ [`${NPM}\\claude.cmd`]: "@echo off\r\nnode x.js %*\r\n" }, { Path: NPM });
    const r = await setupRunner(m.e, m.deps)("claude", ["mcp", "get", "lefine"]);
    expect(r.code).toBe(127);
    expect(r.output).toContain("not an npm shim");
    expect(m.calls).toHaveLength(0);
  });
});

describe("setup: codex sign-in", () => {
  it("runs codex in the home folder, not the repository, with the terminal attached", async () => {
    const m = machine(files, { Path: PATH });
    expect(await signInRunner(m.e, m.deps)("codex", ["mcp", "login", "lefine"])).toBe(0);
    expect(m.calls[0].file).toBe(`${NPM}\\node_modules\\@openai\\codex\\bin\\codex.exe`);
    expect(m.calls[0].args).toEqual(["mcp", "login", "lefine"]);
    expect(m.calls[0].options).toMatchObject({ cwd: HOME, shell: false, stdio: "inherit" });
    expect((m.calls[0].options.env as Record<string, string>).NoDefaultCurrentDirectoryInExePath).toBe("1");
  });
  it("a codex only in the repository: 127 and nothing starts", async () => {
    const m = machine(files, { Path: `.;${REPO}` });
    expect(await signInRunner(m.e, m.deps)("codex", ["mcp", "login", "lefine"])).toBe(127);
    expect(m.calls).toHaveLength(0);
  });
});

describe("init: the package manager", () => {
  it("runs npm from the node folder by the .js behind its shim, in the project folder, no shell", () => {
    const m = machine(files, { Path: PATH });
    expect(runInstallWith({ ...m.deps, env: m.e.env, platform: "win32", cwd: REPO, home: HOME })(["npm", "install", "lefine"], REPO)).toBe(true);
    expect(m.syncCalls).toHaveLength(1);
    expect(m.syncCalls[0].file).toBe(NODE);
    expect(m.syncCalls[0].args).toEqual([`C:\\Program Files\\nodejs\\${NPM_JS}`, "install", "lefine"]);
    expect(m.syncCalls[0].options).toMatchObject({ shell: false, cwd: REPO, stdio: ["inherit", "inherit", "inherit"] });
  });
  it("with --json the install's own output goes to stderr, so stdout holds one JSON answer", () => {
    const m = machine(files, { Path: PATH });
    expect(runInstallWith({ ...m.deps, env: m.e.env, platform: "win32", cwd: REPO, home: HOME })(["npm", "install", "lefine"], REPO, true)).toBe(true);
    expect(m.syncCalls[0].options.stdio).toEqual(["inherit", 2, "inherit"]);
  });
  it("an npm.cmd that is only in the repository is never run: false, nothing started", () => {
    const m = machine(files, { Path: `.;${REPO}` });
    expect(runInstallWith({ ...m.deps, env: m.e.env, platform: "win32", cwd: REPO, home: HOME })(["npm", "install", "lefine"], REPO)).toBe(false);
    expect(m.syncCalls).toHaveLength(0);
  });
});

describe("ci trust: gh", () => {
  it("runs gh found in PATH, with the repository as ONE argument, in the home folder", async () => {
    const m = machine(files, { Path: PATH });
    const id = await ghRepoId("acme/web", { ...m.deps, env: m.e.env, platform: "win32", cwd: REPO, home: HOME });
    expect(id).toBe("41");
    expect(m.calls[0]).toMatchObject({ file: `${SYS}\\gh.exe`, args: ["api", "repos/acme/web", "--jq", ".id"] });
    expect(m.calls[0].options).toMatchObject({ cwd: HOME, shell: false });
  });
  it("gh missing, or only in the current folder: nothing starts and the answer is null", async () => {
    for (const pathValue of [`.;${REPO}`, "C:\\nowhere"]) {
      const m = machine({ [`${REPO}\\gh.exe`]: true }, { Path: pathValue });
      expect(await ghRepoId("acme/web", { ...m.deps, env: m.e.env, platform: "win32", cwd: REPO, home: HOME })).toBeNull();
      expect(m.calls).toHaveLength(0);
    }
  });
  it("with no gh, GitHub's API answers (the existing fallback)", async () => {
    const api = async () => new Response(JSON.stringify({ id: 777 }), { status: 200 });
    expect(await repositoryIdOf("acme/web", undefined, { gh: async () => null, fetch: api, env: {} })).toBe("777");
  });
});

// ------------------------------------------------------------------------------------------------ policy

describe("no program is started any other way", () => {
  const src = join(import.meta.dir, "..", "..");
  // What this package ships: every file lefine.ts reaches through its imports.
  const files: string[] = [];
  const follow = (file: string) => {
    if (files.includes(file)) return;
    files.push(file);
    for (const [, path] of readFileSync(file, "utf-8").matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)\.js["']/g)) follow(join(dirname(file), `${path}.ts`));
  };
  follow(join(src, "lefine.ts"));
  const rel = (f: string) => relative(src, f).replaceAll("\\", "/");

  it("only utils/safe-exec.ts imports child_process", () => {
    expect(files.map(rel)).toEqual(expect.arrayContaining(["lefine/setup-command.ts", "lefine/init-command.ts", "doctor/index.ts", "commands/pull.ts", "analyzer/index.ts"]));
    const users = files.filter((f) => /["'](?:node:)?child_process["']/.test(readFileSync(f, "utf-8"))).map(rel);
    expect(users).toEqual(["utils/safe-exec.ts"]);
  });
  it("no shell option, no exec of a command string, no cmd /c, no bare-name fallback for a program", () => {
    const code = (f: string) => readFileSync(f, "utf-8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const bad = [
      /shell:\s*(true|process\.platform)/,
      /\bexecSync\(|\bexecFileSync\(|[^.\w]exec\(/,
      /["']cmd(\.exe)?["']\s*,\s*\[?\s*["']\/c/,
      /\?\?\s*["'](gh|git|claude|codex|npm|npx|node|bun|pnpm|yarn|rundll32|open|xdg-open)["']/,
    ];
    const hits = files.flatMap((f) => bad.filter((re) => re.test(code(f))).map((re) => `${rel(f)}: ${re}`));
    expect(hits).toEqual([]);
  });
});
