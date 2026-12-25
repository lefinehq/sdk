/**
 * Opens the OAuth login page in the browser: http(s) only, the opener by its full path, the URL as one argument, no shell.
 *
 * macOS `/usr/bin/open`; Windows `%SystemRoot%\System32\rundll32.exe`; Linux `xdg-open` from PATH. The rules are the ones of
 * packages/cli/src/utils/safe-exec.ts. This package ships on its own, so the few lines are repeated;
 * tests/repo-policy/program-starts.test.ts holds the two together. Platform, environment and spawn are injectable:
 * the Windows branch is tested with fakes and was NOT run on a real Windows machine.
 */
import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";

export interface OpenDeps {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  home?: string;
  /** Whether a path exists: finds the `.git` that marks the top of a repository. */
  exists?: (path: string) => boolean;
  isFile?: (file: string) => boolean;
  spawn?: (file: string, args: string[], options: SpawnOptions) => ChildProcess;
}

const isInside = (outer: string, inner: string, p: typeof posix | typeof win32): boolean => {
  const rel = p.relative(outer, inner);
  return rel === "" || (!rel.startsWith("..") && !p.isAbsolute(rel));
};

/** The folder a repository can write: the current one, up to the top of its git repository. None for the home folder and what is above it. */
function projectFolder(p: typeof posix | typeof win32, d: OpenDeps): string | undefined {
  const start = d.cwd ?? process.cwd();
  const home = d.home ?? homedir();
  if (isInside(start, home, p)) return undefined; // run from the home folder: what is under it is the user's
  for (let at = start; !isInside(at, home, p); at = p.dirname(at)) {
    if ((d.exists ?? existsSync)(p.join(at, ".git"))) return at;
    if (p.dirname(at) === at) break;
  }
  return start;
}

function isProjectDir(dir: string, platform: NodeJS.Platform, d: OpenDeps): boolean {
  const p = platform === "win32" ? win32 : posix;
  const segments = p.normalize(dir).split(/[\\/]+/).map((s) => (platform === "win32" ? s.toLowerCase() : s));
  const at = segments.lastIndexOf("node_modules");
  if (at >= 0 && segments[at + 1] === ".bin") return true;
  const project = projectFolder(p, d);
  return project !== undefined && isInside(project, dir, p);
}

const defaultIsFile = (file: string): boolean => {
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** The PATH entries that can be trusted: absolute, not empty, not inside the project, not a node_modules/.bin. */
function trustedPath(platform: NodeJS.Platform, d: OpenDeps): string[] {
  const win = platform === "win32";
  const env = d.env ?? process.env;
  const p = win ? win32 : posix;
  const out: string[] = [];
  for (const key of Object.keys(env).filter((k) => (win ? k.toLowerCase() === "path" : k === "PATH"))) {
    for (const entry of (env[key] ?? "").split(win ? ";" : ":")) {
      const dir = win ? entry.replace(/^"(.*)"$/, "$1") : entry;
      if (dir === "" || !p.isAbsolute(dir) || /[\0\r\n]/.test(dir) || isProjectDir(dir, platform, d) || out.includes(dir)) continue;
      out.push(dir);
    }
  }
  return out;
}

/** A SystemRoot / windir that looks like a Windows folder and is not inside the project; else C:\Windows. */
export function systemRoot(d: OpenDeps = {}): string {
  const env = d.env ?? process.env;
  const shaped = /^[A-Za-z]:\\[A-Za-z0-9 ._()-]+(?:\\[A-Za-z0-9 ._()-]+)*$/;
  for (const name of ["systemroot", "windir"]) {
    const key = Object.keys(env).find((k) => k.toLowerCase() === name);
    const value = key ? env[key] : undefined;
    if (value && shaped.test(value) && !value.split("\\").slice(1).some((seg) => /^\.+$/.test(seg) || /[. ]$/.test(seg)) && !isProjectDir(value, "win32", d)) return value;
  }
  return "C:\\Windows";
}

/** The program and arguments that open `raw`, or null when it is not an http(s) URL or there is no opener. Nothing is started here. */
export function browserCommand(raw: string, d: OpenDeps = {}): { file: string; args: string[] } | null {
  const platform = d.platform ?? process.platform;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (platform === "darwin") return { file: "/usr/bin/open", args: [url.href] };
  if (platform === "win32") return { file: `${systemRoot(d)}\\System32\\rundll32.exe`, args: ["url.dll,FileProtocolHandler", url.href] };
  const isFile = d.isFile ?? defaultIsFile;
  for (const dir of trustedPath(platform, d)) {
    const file = posix.join(dir, "xdg-open");
    if (isFile(file)) return { file, args: [url.href] };
  }
  return null;
}

/** The environment of the opener: the caller's, with PATH cleaned, and on Windows one NoDefaultCurrentDirectoryInExePath=1. */
export function openerEnv(d: OpenDeps = {}): NodeJS.ProcessEnv {
  const platform = d.platform ?? process.platform;
  const win = platform === "win32";
  const out: NodeJS.ProcessEnv = {};
  let pathKey: string | undefined;
  for (const [key, value] of Object.entries(d.env ?? process.env)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (win && lower === "nodefaultcurrentdirectoryinexepath") continue;
    if (win ? lower === "path" : key === "PATH") {
      pathKey ??= key;
      continue;
    }
    out[key] = value;
  }
  out[pathKey ?? (win ? "Path" : "PATH")] = trustedPath(platform, d).join(win ? ";" : ":");
  if (win) out.NoDefaultCurrentDirectoryInExePath = "1";
  return out;
}

/** Opens an http(s) URL. False when nothing could be started: the caller prints the URL anyway. */
export function openBrowser(raw: string, d: OpenDeps = {}): boolean {
  const command = browserCommand(raw, d);
  if (!command) return false;
  try {
    const child = (d.spawn ?? spawn)(command.file, command.args, { shell: false, windowsHide: true, stdio: "ignore", detached: true, env: openerEnv(d) });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false; // headless / no opener: the URL is also printed to stderr
  }
}
