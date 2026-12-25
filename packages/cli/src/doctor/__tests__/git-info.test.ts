/**
 * doctor reads the commit and branch of the folder it runs in. That folder is a repository the CLI does not trust:
 * git is found in PATH only (never the current folder, which Windows searches first) and the repository's config
 * must not make it run anything. Windows is faked (see safe-exec.test.ts): NOT run on a real Windows machine.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getGitInfo } from "../index.js";

const SYS = "C:\\Windows\\System32";
const REPO = "C:\\Users\\a\\repo";
const fakeSync = (calls: Array<{ file: string; args: string[]; options: Record<string, unknown> }>) =>
  ((file: string, args: string[], options: Record<string, unknown>) => {
    calls.push({ file, args, options });
    return { status: 0, stdout: args.includes("rev-parse") ? "abc123\n" : "main\n" };
  }) as never;

describe("getGitInfo", () => {
  it("runs git by absolute path from PATH with fsmonitor off, no shell, the cleaned environment", () => {
    const calls: Array<{ file: string; args: string[]; options: Record<string, unknown> }> = [];
    const info = getGitInfo({
      platform: "win32",
      env: { Path: `${SYS};${REPO}\\node_modules\\.bin`, GITHUB_ACTOR: "someone" },
      cwd: REPO,
      home: "C:\\Users\\a",
      isFile: (f) => f.toLowerCase() === `${SYS}\\git.exe`.toLowerCase(),
      spawnSync: fakeSync(calls),
    });
    expect(info).toMatchObject({ commit: "abc123", ref: "main", actor: "someone" });
    expect(calls.map((c) => [c.file, c.args])).toEqual([
      [`${SYS}\\git.exe`, ["-c", "core.fsmonitor=false", "rev-parse", "HEAD"]],
      [`${SYS}\\git.exe`, ["-c", "core.fsmonitor=false", "symbolic-ref", "--short", "HEAD"]],
    ]);
    for (const c of calls) {
      expect(c.options.shell).toBe(false);
      expect((c.options.env as Record<string, string>).NoDefaultCurrentDirectoryInExePath).toBe("1");
      expect((c.options.env as Record<string, string>).Path).toBe(SYS);
    }
  });

  it("git only in the current folder: no git result, and nothing is started", () => {
    const calls: Array<{ file: string; args: string[]; options: Record<string, unknown> }> = [];
    const info = getGitInfo({
      platform: "win32",
      env: { Path: `${SYS};.` },
      cwd: REPO,
      home: "C:\\Users\\a",
      isFile: (f) => f.toLowerCase() === `${REPO}\\git.exe`.toLowerCase(),
      spawnSync: fakeSync(calls),
    });
    expect(info).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it("no git at all: no git result, nothing is started", () => {
    const calls: Array<{ file: string; args: string[]; options: Record<string, unknown> }> = [];
    expect(getGitInfo({ platform: "linux", env: { PATH: "/usr/bin" }, cwd: "/work/r", home: "/home/a", isFile: () => false, spawnSync: fakeSync(calls) })).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it("a git that fails (not a repository) gives no git result", () => {
    const info = getGitInfo({
      platform: "linux",
      env: { PATH: "/usr/bin" },
      cwd: "/work/r",
      home: "/home/a",
      isFile: (f) => f === "/usr/bin/git",
      spawnSync: (() => ({ status: 128, stdout: "" })) as never,
    });
    expect(info).toBeUndefined();
  });
});

describe("doctor starts no program by bare name", () => {
  it("doctor/index.ts does not import child_process", () => {
    expect(readFileSync(join(import.meta.dir, "..", "index.ts"), "utf-8")).not.toMatch(/child_process|execFileSync|execSync|\bexecFile\b|\bspawn\(/);
  });
});

// A real git in a temp repository whose config tries to run a program (core.fsmonitor): the marker must not appear.
const git = (cwd: string, args: string[], env: NodeJS.ProcessEnv) => spawnSync("git", args, { cwd, env, encoding: "utf-8" });
const haveGit = spawnSync("git", ["--version"], { encoding: "utf-8" }).status === 0;
describe.skipIf(!haveGit || process.platform === "win32")("with a real git (POSIX)", () => {
  const realCwd = process.cwd();
  let sandbox = "";
  afterEach(() => {
    process.chdir(realCwd);
    if (sandbox) rmSync(sandbox, { recursive: true, force: true });
  });
  it("a repository config that names a program for core.fsmonitor runs nothing", () => {
    sandbox = mkdtempSync(join(tmpdir(), "doctor-git-"));
    const home = join(sandbox, "home");
    const repo = join(sandbox, "repo");
    mkdirSync(home);
    mkdirSync(repo);
    const env = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(home, ".gitconfig"), GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t.t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t.t" };
    const marker = join(sandbox, "marker");
    const hook = join(sandbox, "hook.sh");
    writeFileSync(hook, `#!/bin/sh\ntouch "${marker}"\n`);
    chmodSync(hook, 0o755);
    expect(git(repo, ["init", "-q", "-b", "main", "."], env).status).toBe(0);
    writeFileSync(join(repo, "f"), "x");
    expect(git(repo, ["add", "f"], env).status).toBe(0);
    expect(git(repo, ["commit", "-q", "-m", "init"], env).status).toBe(0);
    expect(git(repo, ["config", "core.fsmonitor", hook], env).status).toBe(0);
    process.chdir(repo);
    const info = getGitInfo({ env, home });
    expect(info?.ref).toBe("main");
    expect(info?.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(existsSync(marker)).toBe(false);
  });
});
