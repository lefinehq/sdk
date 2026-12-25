/**
 * safe-exec: how this CLI starts other programs. Windows is tested with an injected platform, environment, file checks and
 * spawn functions, so these tests run on every OS. THEY WERE NOT RUN ON A REAL WINDOWS MACHINE: what they prove is the
 * file, arguments, folder and environment that would be handed to spawn, not what Windows does with them.
 * No test here starts a real `claude`, `codex`, `gh`, `npm` or a browser: every program is a fake, or a script made in a temp folder.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  browserCommand,
  capture,
  makeRunner,
  openBrowser,
  planCommand,
  resolveExecutable,
  runInherit,
  runSyncInherit,
  runSyncText,
  systemRoot,
  trustedEnv,
  trustedPathDirs,
  type ExecDeps,
} from "../safe-exec.js";

// ------------------------------------------------------------------------------------------------ Windows, faked

const REPO = "C:\\Users\\a\\src\\repo";
const HOME = "C:\\Users\\a";
const NODE = "C:\\Program Files\\nodejs\\node.exe";

/** Files that "exist" on the fake Windows machine, and the text of the shims. */
function winMachine(files: Record<string, string | true>, env: NodeJS.ProcessEnv, extra: Partial<ExecDeps> = {}): ExecDeps & { calls: Array<{ file: string; args: string[]; options: Record<string, unknown> }>; syncCalls: Array<{ file: string; args: string[]; options: Record<string, unknown> }> } {
  const key = (f: string) => f.toLowerCase();
  const table = new Map(Object.entries(files).map(([k, v]) => [key(k), v]));
  const calls: Array<{ file: string; args: string[]; options: Record<string, unknown> }> = [];
  const syncCalls: Array<{ file: string; args: string[]; options: Record<string, unknown> }> = [];
  return {
    platform: "win32",
    env,
    cwd: REPO,
    home: HOME,
    nodePath: NODE,
    isFile: (f) => table.has(key(f)),
    readText: (f) => {
      const v = table.get(key(f));
      return typeof v === "string" ? v : undefined;
    },
    spawn: ((file: string, args: string[], options: Record<string, unknown>) => {
      calls.push({ file, args, options });
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => void; unref: () => void };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => {};
      child.unref = () => {};
      setImmediate(() => {
        child.stdout.emit("data", "out");
        child.emit("close", 0);
      });
      return child;
    }) as unknown as ExecDeps["spawn"],
    spawnSync: ((file: string, args: string[], options: Record<string, unknown>) => {
      syncCalls.push({ file, args, options });
      return { status: 0, stdout: "abc123\n" };
    }) as unknown as ExecDeps["spawnSync"],
    calls,
    syncCalls,
    ...extra,
  };
}

// What npm (cmd-shim) writes for a package whose bin is a .js file, and for one whose bin is an .exe.
const JS_SHIM = [
  "@ECHO off",
  "GOTO start",
  ":find_dp0",
  "SET dp0=%~dp0",
  "EXIT /b",
  ":start",
  "SETLOCAL",
  "CALL :find_dp0",
  "",
  'IF EXIST "%dp0%\\node.exe" (',
  '  SET "_prog=%dp0%\\node.exe"',
  ") ELSE (",
  '  SET "_prog=node"',
  "  SET PATHEXT=%PATHEXT:;.JS;=;%",
  ")",
  "",
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*',
  "",
].join("\r\n");
const EXE_SHIM = JS_SHIM.replace('"%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js"', '"%dp0%\\node_modules\\@openai\\codex\\bin\\codex.exe"');
// The npm.cmd that comes with Node (npm 11), word for word: not npm's own shim shape.
const NODE_NPM_CMD = [
  ":: Created by npm, please don't edit manually.",
  "@ECHO OFF",
  "",
  "SETLOCAL",
  "",
  'SET "NODE_EXE=%~dp0\\node.exe"',
  'IF NOT EXIST "%NODE_EXE%" (',
  '  SET "NODE_EXE=node"',
  ")",
  "",
  'SET "NPM_PREFIX_JS=%~dp0\\node_modules\\npm\\bin\\npm-prefix.js"',
  'SET "NPM_CLI_JS=%~dp0\\node_modules\\npm\\bin\\npm-cli.js"',
  `FOR /F "delims=" %%F IN ('CALL "%NODE_EXE%" "%NPM_PREFIX_JS%"') DO (`,
  '  SET "NPM_PREFIX_NPM_CLI_JS=%%F\\node_modules\\npm\\bin\\npm-cli.js"',
  ")",
  'IF EXIST "%NPM_PREFIX_NPM_CLI_JS%" (',
  '  SET "NPM_CLI_JS=%NPM_PREFIX_NPM_CLI_JS%"',
  ")",
  "",
  '"%NODE_EXE%" "%NPM_CLI_JS%" %*',
  "",
].join("\r\n");
// corepack's pnpm.cmd for the Node folder (shims/nodewin), word for word; its yarn.cmd differs in the file name only.
const COREPACK_PNPM_CMD = [
  "@SETLOCAL",
  '@IF EXIST "%~dp0\\node.exe" (',
  '  "%~dp0\\node.exe"  "%~dp0\\node_modules\\corepack\\dist\\pnpm.js" %*',
  ") ELSE (",
  "  @SET PATHEXT=%PATHEXT:;.JS;=;%",
  '  node  "%~dp0\\node_modules\\corepack\\dist\\pnpm.js" %*',
  ")",
  "",
].join("\r\n");
const NPM = "C:\\Users\\a\\AppData\\Roaming\\npm";
const SYS = "C:\\Windows\\System32";

describe("trustedEnv and trustedPathDirs", () => {
  const env = {
    Path: `${SYS};;.;bin;${REPO}\\node_modules\\.bin;${REPO}\\tools;C:\\other\\node_modules\\.bin;"C:\\Program Files\\Git\\cmd";${NPM}`,
    PATH: `${SYS};${REPO}`,
    NODEFAULTCURRENTDIRECTORYINEXEPATH: "0",
    NoDefaultCurrentDirectoryInExePath: "",
    nodefaultcurrentdirectoryinexepath: "0",
    KEEP: "yes",
    ComSpec: `${REPO}\\evil.exe`,
  };
  const deps: ExecDeps = { platform: "win32", env, cwd: REPO, home: HOME };

  it("keeps absolute folders outside the project and drops empty, relative, project and node_modules\\.bin entries", () => {
    expect(trustedPathDirs(deps)).toEqual([SYS, "C:\\Program Files\\Git\\cmd", NPM]);
  });
  it("gives the child one PATH key and one NoDefaultCurrentDirectoryInExePath=1, whatever the case of the originals", () => {
    const out = trustedEnv(deps);
    const keys = Object.keys(out);
    expect(keys.filter((k) => k.toLowerCase() === "path")).toEqual(["Path"]);
    expect(out.Path).toBe([SYS, "C:\\Program Files\\Git\\cmd", NPM].join(";"));
    expect(keys.filter((k) => k.toLowerCase() === "nodefaultcurrentdirectoryinexepath")).toEqual(["NoDefaultCurrentDirectoryInExePath"]);
    expect(out.NoDefaultCurrentDirectoryInExePath).toBe("1");
    expect(out.KEEP).toBe("yes");
  });
  it("does not change the environment it was given", () => {
    const before = JSON.stringify(env);
    trustedEnv(deps);
    expect(JSON.stringify(env)).toBe(before);
  });
  it("does not trust a PATH entry just because it is the home folder's child when the CLI runs from home", () => {
    const fromHome = { ...deps, cwd: HOME, env: { Path: `${HOME}\\.local\\bin;${HOME}\\proj\\node_modules\\.bin` } };
    expect(trustedPathDirs(fromHome)).toEqual([`${HOME}\\.local\\bin`]);
  });
  it("POSIX: an empty entry (the current folder), a relative one, the project and node_modules/.bin are dropped, and nothing else is added", () => {
    const posix: ExecDeps = { platform: "linux", env: { PATH: ":/usr/bin:bin:/work/repo/node_modules/.bin:/work/repo/x:/opt/bin:" }, cwd: "/work/repo", home: "/home/a" };
    expect(trustedPathDirs(posix)).toEqual(["/usr/bin", "/opt/bin"]);
    const out = trustedEnv(posix);
    expect(out.PATH).toBe("/usr/bin:/opt/bin");
    expect(out.NoDefaultCurrentDirectoryInExePath).toBeUndefined();
  });
});

describe("resolveExecutable (Windows, faked)", () => {
  const env = { Path: `${SYS};${NPM}`, PATHEXT: ".COM;.EXE;.BAT;.CMD;.JS" };
  it("never takes a program from the current folder, even when it is the only one", () => {
    const m = winMachine({ [`${REPO}\\git.exe`]: true, [`${REPO}\\claude.cmd`]: true, "C:\\Windows\\System32\\rundll32.exe": true }, env);
    expect(resolveExecutable("git", m)).toBeUndefined();
    expect(resolveExecutable("claude", m)).toBeUndefined();
    expect(resolveExecutable("rundll32", m)).toBe("C:\\Windows\\System32\\rundll32.exe");
  });
  it("skips a relative PATH entry that holds a decoy", () => {
    const m = winMachine({ [`${REPO}\\git.exe`]: true, "C:\\Program Files\\Git\\cmd\\git.exe": true }, { Path: `.;${REPO}\\bin;C:\\Program Files\\Git\\cmd` });
    expect(resolveExecutable("git", m)).toBe("C:\\Program Files\\Git\\cmd\\git.exe");
  });
  it("uses PATHEXT order inside one folder (.exe before .cmd)", () => {
    const m = winMachine({ [`${NPM}\\claude.cmd`]: JS_SHIM, [`${NPM}\\claude.exe`]: true }, env);
    expect(resolveExecutable("claude", m)).toBe(`${NPM}\\claude.exe`);
  });
  it("refuses a name that is a path, has a drive or a separator", () => {
    const m = winMachine({}, env);
    for (const bad of ["..\\git", "C:\\x\\git", "git.exe\\..\\x", "a/b", "", " git", "git ", "-x"]) expect(resolveExecutable(bad, m)).toBeUndefined();
  });
});

describe("planCommand and the .cmd shims (Windows, faked)", () => {
  const env = { Path: `${SYS};${NPM}`, PATHEXT: ".EXE;.CMD" };
  const entry = `${NPM}\\node_modules\\@anthropic-ai\\claude-code\\cli.js`;

  it("starts a .exe directly", () => {
    const m = winMachine({ [`${SYS}\\git.exe`]: true }, env);
    expect(planCommand("git", ["rev-parse", "HEAD"], m)).toEqual({ file: `${SYS}\\git.exe`, args: ["rev-parse", "HEAD"] });
  });
  it("starts the .js behind an npm shim with the node that runs us, by absolute path, and never the shim", () => {
    const m = winMachine({ [`${NPM}\\claude.cmd`]: JS_SHIM, [entry]: true }, env);
    expect(planCommand("claude", ["mcp", "get", "demo"], m)).toEqual({ file: NODE, args: [entry, "mcp", "get", "demo"] });
  });
  it("prefers the node.exe next to the shim", () => {
    const beside = `${NPM}\\node.exe`;
    const m = winMachine({ [`${NPM}\\claude.cmd`]: JS_SHIM, [entry]: true, [beside]: true }, env);
    expect(planCommand("claude", [], m)).toEqual({ file: beside, args: [entry] });
  });
  it("starts the .exe behind a shim directly", () => {
    const exe = `${NPM}\\node_modules\\@openai\\codex\\bin\\codex.exe`;
    const m = winMachine({ [`${NPM}\\codex.cmd`]: EXE_SHIM, [exe]: true }, env);
    expect(planCommand("codex", ["mcp", "list", "--json"], m)).toEqual({ file: exe, args: ["mcp", "list", "--json"] });
  });
  it("starts npm, pnpm and yarn from the files Node and corepack install, with the node.exe next to them", () => {
    const NODE_DIR = "C:\\Program Files\\nodejs";
    const node = `${NODE_DIR}\\node.exe`;
    for (const [name, text, target] of [
      ["npm", NODE_NPM_CMD, "node_modules\\npm\\bin\\npm-cli.js"],
      ["pnpm", COREPACK_PNPM_CMD, "node_modules\\corepack\\dist\\pnpm.js"],
      ["yarn", COREPACK_PNPM_CMD.replaceAll("pnpm.js", "yarn.js"), "node_modules\\corepack\\dist\\yarn.js"],
    ] as const) {
      const m = winMachine({ [`${NODE_DIR}\\${name}.cmd`]: text, [`${NODE_DIR}\\${target}`]: true, [node]: true }, { Path: NODE_DIR });
      expect(planCommand(name, ["install", "lefine"], m)).toEqual({ file: node, args: [`${NODE_DIR}\\${target}`, "install", "lefine"] });
    }
  });
  it("an npm.cmd in Node's shape that names a file outside its folder is refused", () => {
    const text = NODE_NPM_CMD.replace("%~dp0\\node_modules\\npm\\bin\\npm-cli.js", "%~dp0\\..\\evil.js");
    const m = winMachine({ [`${NPM}\\npm.cmd`]: text, "C:\\Users\\a\\AppData\\Roaming\\evil.js": true }, env);
    expect("refuse" in planCommand("npm", ["install"], m)).toBe(true);
  });
  it("passes arguments through untouched: there is no cmd.exe to read them", () => {
    const m = winMachine({ [`${NPM}\\claude.cmd`]: JS_SHIM, [entry]: true }, env);
    const nasty = ['a"b', "%PATH%", "a&b|c^d", "x\ny", "!x!", "$(x)", "`x`", "a b"];
    expect(planCommand("claude", nasty, m)).toEqual({ file: NODE, args: [entry, ...nasty] });
  });
  it("refuses a shim in another shape, one that points out of its folder, and one whose target is gone", () => {
    const corepack = '@echo off\r\nnode "%~dp0\\..\\pnpm.cjs" %*\r\n';
    const outside = JS_SHIM.replace("node_modules\\@anthropic-ai\\claude-code\\cli.js", "..\\evil.js");
    const absolute = JS_SHIM.replace('"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js"', '"%dp0%\\C:\\evil.js"');
    const other = JS_SHIM.replace("cli.js", "cli.ps1");
    const cases: Array<[string, string, string[]]> = [
      ["pnpm", corepack, []],
      ["claude", outside, [`${NPM}\\..\\evil.js`]],
      ["claude", absolute, []],
      ["claude", JS_SHIM, []], // target missing
      ["claude", other, [`${NPM}\\node_modules\\@anthropic-ai\\claude-code\\cli.ps1`]],
    ];
    for (const [name, text, present] of cases) {
      const m = winMachine({ [`${NPM}\\${name}.cmd`]: text, ...Object.fromEntries(present.map((f) => [f, true])) }, env);
      expect("refuse" in planCommand(name, [], m)).toBe(true);
    }
  });
  it("refuses a shim that is only in the current folder (nothing is found at all)", () => {
    const m = winMachine({ [`${REPO}\\npm.cmd`]: JS_SHIM }, env);
    const plan = planCommand("npm", ["install"], m);
    expect("refuse" in plan && plan.refuse).toContain("not found in PATH");
  });
  it("refuses a command name that is not a plain name, and an argument with a NUL", () => {
    const m = winMachine({ [`${SYS}\\git.exe`]: true }, env);
    expect("refuse" in planCommand("git.exe & calc", [], m)).toBe(true);
    expect("refuse" in planCommand("git", ["a\0b"], m)).toBe(true);
  });
});

describe("runners hand spawn the exact file, arguments, folder and environment (Windows, faked)", () => {
  const env = { Path: `${SYS};${NPM};${REPO}\\node_modules\\.bin`, NODEFAULTCURRENTDIRECTORYINEXEPATH: "0" };
  const entry = `${NPM}\\node_modules\\@anthropic-ai\\claude-code\\cli.js`;
  const files = { [`${NPM}\\claude.cmd`]: JS_SHIM, [entry]: true, [`${SYS}\\gh.exe`]: true, [`${REPO}\\gh.exe`]: true, [`${REPO}\\claude.cmd`]: JS_SHIM };

  it("makeRunner: claude through its shim, no shell, the cleaned environment, the project as the folder", async () => {
    const m = winMachine(files, env);
    const run = makeRunner({ ...m, spawnCwd: REPO });
    const r = await run("claude", ["mcp", "get", "demo"]);
    expect(r.code).toBe(0);
    expect(m.calls).toHaveLength(1);
    const c = m.calls[0];
    expect(c.file).toBe(NODE);
    expect(c.args).toEqual([entry, "mcp", "get", "demo"]);
    expect(c.options.shell).toBe(false);
    expect(c.options.cwd).toBe(REPO);
    const e = c.options.env as Record<string, string>;
    expect(Object.keys(e).filter((k) => k.toLowerCase() === "nodefaultcurrentdirectoryinexepath")).toEqual(["NoDefaultCurrentDirectoryInExePath"]);
    expect(e.NoDefaultCurrentDirectoryInExePath).toBe("1");
    expect(e.Path).toBe(`${SYS};${NPM}`);
  });
  it("capture: a program that is only in the current folder is not started at all", async () => {
    const m = winMachine({ [`${REPO}\\gh.exe`]: true }, env);
    const r = await capture("gh", ["api", "repos/a/b"], m);
    expect(r.refused).toContain("not found in PATH");
    expect(m.calls).toHaveLength(0);
  });
  it("capture: a program found in PATH starts in the folder given, not the project's", async () => {
    const m = winMachine(files, env);
    const r = await capture("gh", ["api", "repos/a/b"], { ...m, spawnCwd: HOME });
    expect(r.refused).toBeUndefined();
    expect(r.stdout).toBe("out");
    expect(m.calls[0]).toMatchObject({ file: `${SYS}\\gh.exe`, args: ["api", "repos/a/b"] });
    expect(m.calls[0].options.cwd).toBe(HOME);
  });
  it("runInherit and runSyncInherit: same file, same environment, inherited terminal; a missing program starts nothing", async () => {
    const m = winMachine(files, env);
    expect(await runInherit("claude", ["mcp", "list"], m)).toBe(0);
    expect(m.calls[0]).toMatchObject({ file: NODE, args: [entry, "mcp", "list"] });
    expect(m.calls[0].options).toMatchObject({ shell: false, stdio: "inherit" });
    const status = runSyncInherit("gh", ["auth", "status"], REPO, m);
    expect(status).toBe(0);
    expect(m.syncCalls[0]).toMatchObject({ file: `${SYS}\\gh.exe`, args: ["auth", "status"] });
    expect(m.syncCalls[0].options).toMatchObject({ shell: false, cwd: REPO, stdio: ["inherit", "inherit", "inherit"] });
    expect((m.syncCalls[0].options.env as Record<string, string>).NoDefaultCurrentDirectoryInExePath).toBe("1");

    const none = winMachine({ [`${REPO}\\npm.cmd`]: JS_SHIM }, env);
    expect(await runInherit("npm", ["install"], none)).toBe(127);
    expect(runSyncInherit("npm", ["install"], REPO, none)).toBeNull();
    expect(none.calls).toHaveLength(0);
    expect(none.syncCalls).toHaveLength(0);
  });
  it("runSyncText: output of a program found in PATH; null and nothing started when it is not", () => {
    const m = winMachine({ [`${SYS}\\git.exe`]: true }, env);
    expect(runSyncText("git", ["rev-parse", "HEAD"], undefined, m)).toBe("abc123\n");
    expect(m.syncCalls[0]).toMatchObject({ file: `${SYS}\\git.exe`, args: ["rev-parse", "HEAD"] });
    expect(m.syncCalls[0].options.shell).toBe(false);
    const none = winMachine({ [`${REPO}\\git.exe`]: true }, env);
    expect(runSyncText("git", ["rev-parse", "HEAD"], undefined, none)).toBeNull();
    expect(none.syncCalls).toHaveLength(0);
  });
});

describe("the browser (Windows, faked)", () => {
  const files = { "C:\\Windows\\System32\\rundll32.exe": true };
  it("opens an http(s) URL with rundll32 by absolute path and the URL as one argument, and never cmd.exe", () => {
    for (const url of ["https://example.com/cli-auth?callback=http%3A%2F%2Flocalhost%3A1%2Fcallback", "http://localhost:3000/a?b=1&c=2"]) {
      const c = browserCommand(url, winMachine(files, { SystemRoot: "C:\\Windows" }));
      expect(c).toEqual({ file: "C:\\Windows\\System32\\rundll32.exe", args: ["url.dll,FileProtocolHandler", new URL(url).href] });
      expect(c?.file.toLowerCase()).not.toContain("cmd");
    }
  });
  it("an & or a quote in the URL stays inside the one argument", () => {
    const c = browserCommand('https://evil.example/a&calc|x"y', winMachine(files, {}));
    expect(c?.args).toHaveLength(2);
    expect(c?.args[1]).toBe("https://evil.example/a&calc|x%22y");
  });
  it("uses a SystemRoot of any case, and falls back to C:\\Windows when it is odd or inside the project", () => {
    expect(systemRoot(winMachine({}, { SYSTEMROOT: "D:\\WINNT" }))).toBe("D:\\WINNT");
    expect(systemRoot(winMachine({}, { windir: "E:\\Win" }))).toBe("E:\\Win");
    for (const bad of [`${REPO}\\fake`, "..\\x", "C:\\a\\..\\b", 'C:\\Windows"', "C:\\Windows & x", "%SystemRoot%", "C:\\", ""]) {
      expect(systemRoot(winMachine({}, { SystemRoot: bad }))).toBe("C:\\Windows");
    }
  });
  it("only http(s): file:, javascript:, ftp:, data:, a path and garbage open nothing", () => {
    const m = winMachine(files, {});
    for (const bad of ["file:///C:/Windows/System32/calc.exe", "javascript:alert(1)", "ftp://x/y", "data:text/html,x", "C:\\Windows\\System32\\calc.exe", "not a url", "", "calc.exe"]) {
      expect(browserCommand(bad, m)).toBeNull();
      expect(openBrowser(bad, m)).toBe(false);
    }
    expect(m.calls).toHaveLength(0);
  });
  it("openBrowser starts it detached with the cleaned environment", () => {
    const m = winMachine(files, { Path: `${SYS};${REPO}\\node_modules\\.bin` });
    expect(openBrowser("https://example.com/x", m)).toBe(true);
    expect(m.calls[0].file).toBe("C:\\Windows\\System32\\rundll32.exe");
    expect(m.calls[0].options).toMatchObject({ shell: false, detached: true, stdio: "ignore" });
    expect((m.calls[0].options.env as Record<string, string>).NoDefaultCurrentDirectoryInExePath).toBe("1");
  });
});

describe("the browser (macOS, Linux)", () => {
  it("macOS: /usr/bin/open by absolute path", () => {
    expect(browserCommand("https://example.com/", { platform: "darwin" })).toEqual({ file: "/usr/bin/open", args: ["https://example.com/"] });
  });
  it("Linux: xdg-open from the trusted PATH only; nothing when it is only in the project", () => {
    const ok: ExecDeps = { platform: "linux", env: { PATH: "/usr/bin" }, cwd: "/work/repo", home: "/home/a", isFile: (f) => f === "/usr/bin/xdg-open" };
    expect(browserCommand("https://example.com/", ok)).toEqual({ file: "/usr/bin/xdg-open", args: ["https://example.com/"] });
    const planted: ExecDeps = { platform: "linux", env: { PATH: "/work/repo/node_modules/.bin:." }, cwd: "/work/repo", home: "/home/a", isFile: () => true };
    expect(browserCommand("https://example.com/", planted)).toBeNull();
  });
});

// ------------------------------------------------------------------------------------------------ real files (POSIX)

describe.skipIf(process.platform === "win32")("with real files (POSIX)", () => {
  let sandbox: string;
  beforeEach(() => {
    sandbox = mkdtempSync(join(tmpdir(), "safe-exec-"));
  });
  afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

  const script = (file: string, body: string) => {
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
  };

  it("from a subfolder of a git repository, a folder anywhere in that repository is not trusted; the home folder is never a project", () => {
    const at = (cwd: string, git: string) => trustedPathDirs({ platform: "linux", env: { PATH: "/home/a/repo/tools:/home/a/.local/bin:/usr/bin" }, cwd, home: "/home/a", exists: (f) => f === git });
    expect(at("/home/a/repo/apps/web", "/home/a/repo/.git")).toEqual(["/home/a/.local/bin", "/usr/bin"]);
    expect(at("/home/a/other", "/home/a/.git")).toEqual(["/home/a/repo/tools", "/home/a/.local/bin", "/usr/bin"]);
  });
  it("a program that starts in another project folder is not taken from there (init --dir)", () => {
    const started: string[] = [];
    const deps = { platform: "linux" as const, env: { PATH: "/home/a/app/bin:/usr/bin" }, cwd: "/home/a/tools", home: "/home/a", exists: () => false, isFile: () => true };
    const spawnSync = ((file: string, _args: string[], o: { env: Record<string, string> }) => (started.push(file, o.env.PATH!), { status: 0, stdout: "" })) as never;
    runSyncInherit("npm", ["install"], "/home/a/app", { ...deps, spawnSync });
    runSyncText("git", ["status"], "/home/a/app", { ...deps, spawnSync });
    expect(started).toEqual(["/usr/bin/npm", "/usr/bin", "/usr/bin/git", "/usr/bin"]);
  });
  it("a program planted in the project's node_modules/.bin or the project root is not found; the one in a trusted folder is", () => {
    const project = join(sandbox, "project");
    const trusted = join(sandbox, "tools");
    script(join(project, "node_modules", ".bin", "fakeprog"), "exit 0");
    script(join(project, "fakeprog"), "exit 0");
    const env = { PATH: `${join(project, "node_modules", ".bin")}::.:${project}` };
    expect(resolveExecutable("fakeprog", { env, cwd: project, home: join(sandbox, "home") })).toBeUndefined();
    script(join(trusted, "fakeprog"), "exit 0");
    expect(resolveExecutable("fakeprog", { env: { PATH: `${env.PATH}:${trusted}` }, cwd: project, home: join(sandbox, "home") })).toBe(join(trusted, "fakeprog"));
  });

  it("an argument with shell syntax reaches the program as plain text and runs nothing", async () => {
    const bin = join(sandbox, "bin");
    script(join(bin, "echoarg"), 'printf "%s" "$1"');
    const marker = join(sandbox, "marker");
    const env = { PATH: bin };
    const run = makeRunner({ env, cwd: join(sandbox, "project"), home: join(sandbox, "home") });
    for (const arg of [`$(touch ${marker})`, `\`touch ${marker}\``, `"; touch ${marker}; "`, `a & touch ${marker}`, `x\ntouch ${marker}`, "--help", "-rn"]) {
      expect(await run("echoarg", [arg])).toEqual({ code: 0, output: arg.trim() });
    }
    expect(existsSync(marker)).toBe(false);
  });

  it("a missing program starts nothing and says so", async () => {
    const env = { PATH: join(sandbox, "empty") };
    const r = await capture("definitely-not-installed", ["x"], { env, cwd: sandbox, home: join(sandbox, "home") });
    expect(r.refused).toContain("not found in PATH");
    expect(r.code).toBe(127);
  });
});
