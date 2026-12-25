/**
 * Starting other programs safely, on every OS: no shell, no lookup in the current folder, a clean environment.
 *
 * Why. This CLI is run inside repositories it does not trust. On Windows a program started by bare name (`git`, `gh`,
 * `rundll32`, `claude`, `npm`) is looked for in the current folder first (libuv, and cmd.exe), and the current folder is the
 * repository: a `git.exe` or `npm.cmd` committed there would run. `shell: true` and `cmd /c start <url>` also hand the text of
 * a URL or an argument to cmd.exe, where `&`, `|`, `^`, `%VAR%` and a quote are commands. So here:
 *
 * - A program is looked up in PATH only, by absolute directory, on every OS. Empty and relative entries (an empty entry
 *   means the current folder on POSIX), entries inside the project folder, and any `node_modules/.bin` are dropped.
 * - It is started by its absolute path with `shell: false`. cmd.exe is never started and `COMSPEC` is never read.
 * - On Windows an npm `.cmd` shim cannot be started without cmd.exe (Node refuses it), and the shim itself runs `node` by bare
 *   name. So the shim is only READ: the program it points at (`%dp0%\node_modules\...\cli.js`, or an `.exe`) is started
 *   directly, a `.js` entry with the node that runs us (or the `node.exe` next to the shim). A shim in another shape is not run.
 * - Every child gets the same environment: the caller's, with PATH cleaned the same way and, on Windows, every case variant of
 *   `NoDefaultCurrentDirectoryInExePath` replaced by one set to `1`, so what the child starts is not taken from the current folder either.
 * - The browser is opened by absolute path: `/usr/bin/open`, `%SystemRoot%\System32\rundll32.exe`, or `xdg-open` from PATH,
 *   for an http(s) URL only.
 *
 * Platform, environment, file checks and the spawn functions are injectable, so the Windows paths are tested on every OS.
 * They were NOT run on a real Windows machine.
 */
import { spawn, spawnSync, type ChildProcess, type SpawnOptions, type SpawnSyncOptions, type SpawnSyncReturns } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { fromEnvFiles } from "./load-env.js";

type SpawnFn = (file: string, args: string[], options: SpawnOptions) => ChildProcess;
type SpawnSyncFn = (file: string, args: string[], options: SpawnSyncOptions) => SpawnSyncReturns<Buffer | string>;

export interface ExecDeps {
  platform?: NodeJS.Platform;
  /** The environment to look in and to give to children (default: the process's). Never changed. */
  env?: NodeJS.ProcessEnv;
  /** The project folder: PATH entries inside it, or inside the repository it belongs to, are not trusted (default: the process's current folder). */
  cwd?: string;
  /** A second project folder: the one the program starts in, when that is another one (`init --dir`). */
  folder?: string;
  /** Whether a path exists: finds the `.git` that marks the top of a repository. */
  exists?: (path: string) => boolean;
  /** The user's home folder, which is never taken for a project (default: the real one). */
  home?: string;
  /** Whether `file` is a runnable file (default: a regular file, and on POSIX executable). */
  isFile?: (file: string) => boolean;
  /** The text of a small file, or undefined (default: the first 16 KiB, utf-8). Used to read an npm shim. */
  readText?: (file: string) => string | undefined;
  /** The node that runs this CLI, for a `.js` entry behind a Windows shim (default: process.execPath). */
  nodePath?: string;
  spawn?: SpawnFn;
  spawnSync?: SpawnSyncFn;
  timeoutMs?: number;
}

const BARE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const KNOWN_EXT = [".com", ".exe", ".bat", ".cmd"];
const NO_CWD_LOOKUP = "NoDefaultCurrentDirectoryInExePath";

const pathApi = (platform: NodeJS.Platform) => (platform === "win32" ? win32 : posix);

const defaultIsFile =
  (platform: NodeJS.Platform) =>
  (file: string): boolean => {
    try {
      if (!statSync(file).isFile()) return false;
      if (platform !== "win32") accessSync(file, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };

const defaultReadText = (file: string): string | undefined => {
  try {
    return readFileSync(file, "utf-8").slice(0, 16 * 1024);
  } catch {
    return undefined;
  }
};

/** `inner` is `outer` or below it. Case-insensitive on Windows. */
function isInside(outer: string, inner: string, platform: NodeJS.Platform): boolean {
  const p = pathApi(platform);
  const rel = p.relative(outer, inner);
  return rel === "" || (!rel.startsWith("..") && !p.isAbsolute(rel));
}

/**
 * The folders a repository can write: the project folder and the one the program starts in, each up to the top of its git
 * repository. The home folder and what is above it are never one: the folders under it are the user's.
 */
function projectFolders(deps: ExecDeps): string[] {
  const platform = deps.platform ?? process.platform;
  const p = pathApi(platform);
  const home = deps.home ?? homedir();
  const exists = deps.exists ?? existsSync;
  const isUsers = (dir: string) => isInside(dir, home, platform);
  const top = (start: string): string => {
    for (let at = start; !isUsers(at); at = p.dirname(at)) {
      if (exists(p.join(at, ".git"))) return at;
      if (p.dirname(at) === at) break;
    }
    return start;
  };
  return [deps.cwd ?? process.cwd(), ...(deps.folder ? [deps.folder] : [])].filter((dir) => !isUsers(dir)).map(top);
}

/** A folder inside the project (projectFolders), or a node_modules/.bin. */
function isProjectDir(dir: string, deps: ExecDeps, projects = projectFolders(deps)): boolean {
  const platform = deps.platform ?? process.platform;
  const p = pathApi(platform);
  const segments = p.normalize(dir).split(/[\\/]+/).map((s) => (platform === "win32" ? s.toLowerCase() : s));
  const at = segments.lastIndexOf("node_modules");
  if (at >= 0 && segments[at + 1] === ".bin") return true;
  return projects.some((project) => isInside(project, dir, platform));
}

/** The PATH entries that can be trusted: absolute, not empty, not inside the project, not a node_modules/.bin. */
export function trustedPathDirs(deps: ExecDeps = {}): string[] {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const win = platform === "win32";
  const p = pathApi(platform);
  const raw = Object.keys(env)
    .filter((k) => (win ? k.toLowerCase() === "path" : k === "PATH"))
    .map((k) => env[k] ?? "");
  const projects = projectFolders(deps);
  const out: string[] = [];
  for (const value of raw) {
    for (const entry of value.split(win ? ";" : ":")) {
      const dir = win ? entry.replace(/^"(.*)"$/, "$1") : entry;
      if (dir === "" || !p.isAbsolute(dir) || /[\0\r\n]/.test(dir)) continue;
      if (isProjectDir(dir, deps, projects) || out.includes(dir)) continue;
      out.push(dir);
    }
  }
  return out;
}

/**
 * The environment every child gets: the caller's, with PATH rebuilt from the trusted entries (one key, whatever case
 * variants there were) and, on Windows, NoDefaultCurrentDirectoryInExePath set to "1" (one key, every other case variant removed).
 * What the project's .env files added is for this CLI, not for the programs it starts.
 */
export function trustedEnv(deps: ExecDeps = {}): NodeJS.ProcessEnv {
  const platform = deps.platform ?? process.platform;
  const win = platform === "win32";
  const base = deps.env ?? process.env;
  const out: NodeJS.ProcessEnv = {};
  let pathKey: string | undefined;
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined || (!deps.env && fromEnvFiles.has(key))) continue;
    const lower = key.toLowerCase();
    if (win && lower === NO_CWD_LOOKUP.toLowerCase()) continue;
    if (win ? lower === "path" : key === "PATH") {
      pathKey ??= key;
      continue;
    }
    out[key] = value;
  }
  out[pathKey ?? (win ? "Path" : "PATH")] = trustedPathDirs(deps).join(win ? ";" : ":");
  if (win) out[NO_CWD_LOOKUP] = "1";
  return out;
}

/** The file a bare program name resolves to: trusted PATH entries only, PATHEXT order on Windows. Undefined when it is not there. */
export function resolveExecutable(name: string, deps: ExecDeps = {}): string | undefined {
  const platform = deps.platform ?? process.platform;
  const win = platform === "win32";
  if (!BARE_NAME.test(name)) return undefined;
  const p = pathApi(platform);
  const env = deps.env ?? process.env;
  let exts = [""];
  if (win) {
    const key = Object.keys(env).find((k) => k.toUpperCase() === "PATHEXT");
    const listed = ((key && env[key]) || KNOWN_EXT.join(";")).split(";").map((e) => e.toLowerCase());
    exts = listed.filter((e) => KNOWN_EXT.includes(e));
    if (KNOWN_EXT.some((e) => name.toLowerCase().endsWith(e))) exts = ["", ...exts];
  }
  const isFile = deps.isFile ?? defaultIsFile(platform);
  for (const dir of trustedPathDirs(deps)) {
    for (const ext of exts) {
      const file = p.join(dir, name + ext);
      if (isFile(file)) return file;
    }
  }
  return undefined;
}

export type Plan = { file: string; args: string[] } | { refuse: string };

/**
 * The folder-relative program a `.cmd` start file runs, or undefined when the file has another shape. It is the last line
 * that ends in `%*`, in the three shapes the package managers write:
 *   npm's shim for a global package    "%_prog%"  "%dp0%\node_modules\...\cli.js" %*
 *   corepack's and pnpm's shims        node  "%~dp0\node_modules\corepack\dist\pnpm.js" %*
 *   the npm.cmd that comes with Node   "%NODE_EXE%" "%NPM_CLI_JS%" %*   (NPM_CLI_JS is set above it)
 * That npm.cmd also looks for a newer npm in the global prefix; here the npm next to Node runs, which installs the same.
 */
function shimTarget(text: string): string | undefined {
  const lines = text.split(/\r?\n/);
  const line = [...lines].reverse().find((l) => /%\*\s*$/.test(l));
  if (!line) return undefined;
  if (/^\s*"%NODE_EXE%"\s+"%NPM_CLI_JS%"\s+%\*\s*$/.test(line)) {
    return lines.map((l) => /^\s*SET "NPM_CLI_JS=%~dp0\\([^"%]+)"\s*$/i.exec(l)?.[1]).find((t) => t !== undefined);
  }
  return /"%(?:dp0%|~dp0)\\([^"%]+)"\s+%\*\s*$/.exec(line)?.[1];
}

/**
 * The program behind an npm, pnpm or corepack `.cmd` start file, read from the file (never run). A `.js`/`.cjs`/`.mjs`
 * entry runs with node, an `.exe` runs as it is. Anything else (another shape, `..` in the path, a missing file) is not run.
 */
function planShim(shim: string, args: string[], deps: ExecDeps): Plan {
  const p = win32;
  const text = (deps.readText ?? defaultReadText)(shim);
  if (text === undefined) return { refuse: `${shim} could not be read, so it was not run` };
  const rel = shimTarget(text);
  if (rel === undefined) return { refuse: `${shim} is not an npm shim this CLI knows how to start without cmd.exe` };
  const parts = rel.split("\\");
  if (parts.some((s) => s === ".." || s === "." || s === "") || /[:/]/.test(rel)) return { refuse: `${shim} points outside its folder, so it was not run` };
  const dir = p.dirname(shim);
  const target = p.join(dir, ...parts);
  if (!isInside(dir, target, "win32")) return { refuse: `${shim} points outside its folder, so it was not run` };
  const isFile = deps.isFile ?? defaultIsFile("win32");
  if (!isFile(target)) return { refuse: `${shim} points at ${target}, which is not there, so it was not run` };
  const ext = p.extname(target).toLowerCase();
  if (ext === ".exe" || ext === ".com") return { file: target, args };
  if (ext === ".js" || ext === ".cjs" || ext === ".mjs") {
    const beside = p.join(dir, "node.exe");
    const node = isFile(beside) ? beside : (deps.nodePath ?? process.execPath);
    if (!p.isAbsolute(node)) return { refuse: "the node that runs this CLI has no absolute path, so nothing was started" };
    return { file: node, args: [target, ...args] };
  }
  return { refuse: `${shim} starts ${target}, which is not a program this CLI starts without cmd.exe` };
}

/** How a command would be started, or why it is refused. Nothing is started here. */
export function planCommand(cmd: string, args: string[], deps: ExecDeps = {}): Plan {
  const platform = deps.platform ?? process.platform;
  if (!BARE_NAME.test(cmd)) return { refuse: `"${cmd.replace(/[^\x20-\x7e]/g, "?")}" is not a plain program name, so it was not run` };
  if (args.some((a) => typeof a !== "string" || a.includes("\0"))) return { refuse: "an argument holds a NUL character, so the command was not run" };
  const file = resolveExecutable(cmd, deps);
  if (!file) return { refuse: `${cmd} was not found in PATH (the current folder is not searched)` };
  if (platform !== "win32") return { file, args };
  const ext = win32.extname(file).toLowerCase();
  if (ext === ".exe" || ext === ".com") return { file, args };
  if (ext === ".cmd" || ext === ".bat") return planShim(file, args, deps);
  return { refuse: `${file} is not a program this CLI starts` };
}

const baseOptions = { shell: false, windowsHide: true } as const;

/** Output of a finished program, or null when it was refused or could not start (nothing ran). */
export interface Captured {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs a program and collects its output. Never a shell. `refused` says why nothing was started. */
export function capture(
  cmd: string,
  args: string[],
  deps: ExecDeps & { spawnCwd?: string } = {},
): Promise<Captured & { refused?: string }> {
  return new Promise((resolve) => {
    const plan = planCommand(cmd, args, deps);
    if ("refuse" in plan) return resolve({ code: 127, stdout: "", stderr: "", refused: plan.refuse });
    const run = deps.spawn ?? spawn;
    const timeout = deps.timeoutMs ?? 60_000;
    let out = "";
    let err = "";
    let finished = false;
    const done = (code: number, note = "") => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({ code, stdout: out, stderr: err + (note && !err ? note : "") });
    };
    let child: ChildProcess;
    try {
      child = run(plan.file, plan.args, { ...baseOptions, env: trustedEnv(deps), ...(deps.spawnCwd ? { cwd: deps.spawnCwd } : {}), stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      return resolve({ code: 127, stdout: "", stderr: "", refused: `${cmd} could not be started: ${(e as Error).message}` });
    }
    const timer = setTimeout(() => {
      child.kill();
      done(1, `${cmd} did not answer in ${Math.round(timeout / 1000)} s`);
    }, timeout);
    child.stdout?.on("data", (d) => (out += d));
    child.stderr?.on("data", (d) => (err += d));
    child.on("error", (e) => done((e as { code?: unknown }).code === "ENOENT" ? 127 : 1, (e as Error).message));
    child.on("close", (code) => done(code ?? 1));
  });
}

export interface RunResult {
  code: number;
  output: string;
}
export type Runner = (cmd: string, args: string[]) => Promise<RunResult>;

/** A runner for programs whose output the caller reads. Code 127: refused or not found. `spawnCwd` is the folder they start in. */
export function makeRunner(deps: ExecDeps & { spawnCwd?: string } = {}): Runner {
  return async (cmd, args) => {
    const r = await capture(cmd, args, deps);
    if (r.refused) return { code: r.code, output: r.refused };
    return { code: r.code, output: `${r.stdout}\n${r.stderr}`.trim() };
  };
}

export const realRunner: Runner = makeRunner();

/** Runs a program in this terminal (it may open a browser and wait): its own output is shown. Exit code; 127 when refused. */
export function runInherit(cmd: string, args: string[], deps: ExecDeps & { spawnCwd?: string } = {}): Promise<number> {
  return new Promise((resolve) => {
    const plan = planCommand(cmd, args, deps);
    if ("refuse" in plan) return resolve(127);
    try {
      const child = (deps.spawn ?? spawn)(plan.file, plan.args, {
        ...baseOptions,
        env: trustedEnv(deps),
        ...(deps.spawnCwd ? { cwd: deps.spawnCwd } : {}),
        stdio: "inherit",
      });
      child.on("error", () => resolve(1));
      child.on("close", (code) => resolve(code ?? 1));
    } catch {
      resolve(127);
    }
  });
}

/** Synchronous, in a folder that is not ours (`npm install` in the project). `stdout` 2: its output goes to stderr. Exit status; null when refused or not started. */
export function runSyncInherit(cmd: string, args: string[], cwd: string, deps: ExecDeps = {}, stdout: "inherit" | 2 = "inherit"): number | null {
  const at = { ...deps, folder: cwd };
  const plan = planCommand(cmd, args, at);
  if ("refuse" in plan) return null;
  try {
    return (deps.spawnSync ?? (spawnSync as SpawnSyncFn))(plan.file, plan.args, { ...baseOptions, env: trustedEnv(at), cwd, stdio: ["inherit", stdout, "inherit"] }).status;
  } catch {
    return null;
  }
}

/** Synchronous, output captured as text, in `cwd`. Null when refused, not started, or it failed. */
export function runSyncText(cmd: string, args: string[], cwd: string | undefined, deps: ExecDeps = {}): string | null {
  const at = { ...deps, folder: cwd };
  const plan = planCommand(cmd, args, at);
  if ("refuse" in plan) return null;
  try {
    const r = (deps.spawnSync ?? (spawnSync as SpawnSyncFn))(plan.file, plan.args, {
      ...baseOptions,
      env: trustedEnv(at),
      ...(cwd ? { cwd } : {}),
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return r.status === 0 && typeof r.stdout === "string" ? r.stdout : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------------------------------------ the browser

/** `C:\Windows`-shaped folder from SystemRoot / windir, or the usual one: never a folder inside the project. */
export function systemRoot(deps: ExecDeps = {}): string {
  const env = deps.env ?? process.env;
  const shaped = /^[A-Za-z]:\\[A-Za-z0-9 ._()-]+(?:\\[A-Za-z0-9 ._()-]+)*$/;
  for (const name of ["systemroot", "windir"]) {
    const key = Object.keys(env).find((k) => k.toLowerCase() === name);
    const value = key ? env[key] : undefined;
    if (value && shaped.test(value) && !value.split("\\").slice(1).some((seg) => /^\.+$/.test(seg) || /[. ]$/.test(seg)) && !isProjectDir(value, { ...deps, platform: "win32" })) return value;
  }
  return "C:\\Windows";
}

/** The program and arguments that open `raw` in a browser, or null when it is not an http(s) URL. Nothing is started here. */
export function browserCommand(raw: string, deps: ExecDeps = {}): { file: string; args: string[] } | null {
  const platform = deps.platform ?? process.platform;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (platform === "darwin") return { file: "/usr/bin/open", args: [url.href] };
  if (platform === "win32") return { file: `${systemRoot(deps)}\\System32\\rundll32.exe`, args: ["url.dll,FileProtocolHandler", url.href] };
  const file = resolveExecutable("xdg-open", deps);
  return file ? { file, args: [url.href] } : null;
}

/** Opens an http(s) URL in the browser without a shell. False when it could not be started (the caller prints the URL anyway). */
export function openBrowser(raw: string, deps: ExecDeps = {}): boolean {
  const command = browserCommand(raw, deps);
  if (!command) return false;
  try {
    const child = (deps.spawn ?? spawn)(command.file, command.args, { ...baseOptions, env: trustedEnv(deps), stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}
