/**
 * Makes Node believe it runs on Windows, for planted-programs.test.ts: `node --import ./fake-windows.mjs <cli.js> ...`.
 * It is a model, not Windows: no program is ever started. Every start is answered here and written to FAKE_LOG as one
 * JSON line with the file Windows would have run.
 *
 * The model, as documented for CreateProcess, libuv and cmd.exe:
 *   - a bare name is looked up in the child's current folder first, then in PATH;
 *   - without a shell only .com and .exe are tried, and a .cmd file is refused (Node, EINVAL);
 *   - with a shell cmd.exe tries .com, .exe, .bat and .cmd, in the same order of folders;
 *   - a full path is that file.
 * `C:\...` is the folder FAKE_DRIVE on this machine. The current folder keeps its real path.
 */
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path, { join, resolve } from "node:path";
import { Readable } from "node:stream";

const DRIVE = process.env.FAKE_DRIVE;
const LOG = process.env.FAKE_LOG;
Object.defineProperty(process, "platform", { value: "win32" });
path.delimiter = ";";

const { appendFileSync, existsSync } = fs;
const real = (file) => (typeof file === "string" && /^[A-Za-z]:\\/.test(file) ? join(DRIVE, ...file.slice(3).split("\\")) : file);
for (const name of ["existsSync", "statSync", "readFileSync"]) {
  const original = fs[name];
  fs[name] = (file, ...rest) => original(real(file), ...rest);
}
fs.accessSync = (file) => void fs.statSync(file); // Windows has no execute bit

function find(name, cwd, shell, env) {
  const exts = /\.(com|exe|bat|cmd)$/i.test(name) ? [""] : shell ? [".com", ".exe", ".bat", ".cmd"] : [".com", ".exe"];
  if (/^[A-Za-z]:\\/.test(name) || name.startsWith("/")) return existsSync(real(name)) ? real(name) : undefined;
  const searched = Object.entries(env).find(([key]) => key.toLowerCase() === "path")?.[1] ?? "";
  for (const dir of [cwd, ...searched.split(";").map((d) => (d === "" ? cwd : resolve(cwd, real(d))))]) {
    for (const ext of exts) if (existsSync(join(dir, name + ext))) return join(dir, name + ext);
  }
  return undefined;
}

/** What Windows would run for this start, logged; and the answer the CLI gets. */
function start(how, command, args, options = {}) {
  const shell = Boolean(options.shell);
  const words = shell ? [...command.split(" "), ...args] : [command, ...args];
  const cwd = resolve(options.cwd ? String(options.cwd) : process.cwd());
  const file = find(words[0], cwd, shell, options.env ?? process.env);
  const refused = file !== undefined && !shell && /\.(cmd|bat)$/i.test(file);
  appendFileSync(LOG, `${JSON.stringify({ how, asked: words[0], file: refused ? null : (file ?? null), args: words.slice(1), cwd })}\n`);
  if (file === undefined || refused) return { error: Object.assign(new Error(`spawn ${words[0]} ${refused ? "EINVAL" : "ENOENT"}`), { code: refused ? "EINVAL" : "ENOENT" }) };
  return { stdout: "41\n" };
}

function child(result, options = {}) {
  const c = new EventEmitter();
  const piped = options.stdio !== "inherit" && options.stdio !== "ignore";
  c.stdout = piped ? Readable.from([result.stdout ?? ""]) : null;
  c.stderr = piped ? Readable.from([""]) : null;
  c.kill = () => true;
  c.unref = () => {};
  setTimeout(() => (result.error ? c.emit("error", result.error) : c.emit("close", 0)), 20);
  return c;
}
const split = (args, options) => (Array.isArray(args) ? [args, options ?? {}] : [[], args ?? {}]);

childProcess.spawn = (command, a, o) => {
  const [args, options] = split(a, o);
  return child(start("spawn", command, args, options), options);
};
childProcess.spawnSync = (command, a, o) => {
  const [args, options] = split(a, o);
  const r = start("spawnSync", command, args, options);
  return { pid: 0, output: [], signal: null, status: r.error ? null : 0, stdout: r.stdout ?? "", stderr: "", ...(r.error ? { error: r.error } : {}) };
};
const callback = (how, command, args, options, done) => {
  const r = start(how, command, args, options);
  setTimeout(() => done?.(r.error ?? null, r.stdout ?? "", ""), 20);
  return child(r, options);
};
childProcess.execFile = (command, ...rest) => {
  const done = rest.findLast((x) => typeof x === "function");
  const [args, options] = split(...rest.filter((x) => typeof x !== "function"));
  return callback("execFile", command, args, options, done);
};
childProcess.exec = (command, ...rest) => {
  const done = rest.findLast((x) => typeof x === "function");
  return callback("exec", command, [], { ...rest.find((x) => x && typeof x === "object"), shell: true }, done);
};
const orThrow = (r) => {
  if (r.error) throw r.error;
  return r.stdout;
};
childProcess.execFileSync = (command, a, o) => {
  const [args, options] = split(a, o);
  return orThrow(start("execFileSync", command, args, options));
};
childProcess.execSync = (command, options) => orThrow(start("execSync", command, [], { ...options, shell: true }));
syncBuiltinESMExports();
