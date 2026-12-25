/**
 * The action runs in a checked-out repository, so a file there named like git, gh or npx must never be what it starts.
 * Linux and macOS: real files. Windows is FAKED (platform, files and the start are given): no Windows runner ran this.
 */
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs without types: the action runs without a build step
import { defaultExec, findProgram } from "../run.mjs";

describe("programs of the action, real files", () => {
  const root = mkdtempSync(join(tmpdir(), "lefine-gha-programs-"));
  const repo = join(root, "repo");
  const bin = join(root, "bin");
  const put = (dir: string, says: string) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "gh"), `#!/bin/sh\necho ${says} "$@"\n`);
    chmodSync(join(dir, "gh"), 0o755);
  };
  put(repo, "planted");
  put(join(repo, "node_modules/.bin"), "planted");
  put(bin, "installed");

  it("starts the installed program, also when the repository comes first in PATH", () => {
    const env = { PATH: ["", ".", repo, join(repo, "node_modules/.bin"), "node_modules/.bin", bin].join(":") };
    expect(defaultExec("gh", ["pr", "a b"], { cwd: repo, env })).toEqual({ status: 0, stdout: "installed pr a b\n", stderr: "" });
  });
  it("a program it starts does not find the repository's files either", () => {
    writeFileSync(join(bin, "npx"), "#!/bin/sh\ngh from npx\n");
    chmodSync(join(bin, "npx"), 0o755);
    const env = { PATH: ["", ".", repo, bin].join(":"), KEPT: "1" };
    expect(defaultExec("npx", [], { cwd: repo, env }).stdout).toBe("installed from npx\n");
  });
  it("starts nothing when the program is only in the repository", () => {
    expect(() => defaultExec("gh", [], { cwd: repo, env: { PATH: `:.:${repo}` } })).toThrow("gh was not found in PATH");
  });
  it("runs in a subfolder of the repository: a folder elsewhere in that repository does not count", () => {
    const mono = join(root, "mono");
    put(join(mono, "tools"), "planted");
    mkdirSync(join(mono, ".git"));
    mkdirSync(join(mono, "apps/web"), { recursive: true });
    const machine = { cwd: join(mono, "apps/web"), home: join(root, "home") };
    expect(findProgram("gh", { env: { PATH: `${join(mono, "tools")}:${bin}` }, ...machine })).toBe(join(bin, "gh"));
    expect(() => findProgram("gh", { env: { PATH: join(mono, "tools") }, ...machine })).toThrow("was not found in PATH");
  });
  it("runs from a folder that holds the home folder: its programs still count", () => {
    expect(findProgram("gh", { env: { PATH: bin }, cwd: root, home: join(root, "home") })).toBe(join(bin, "gh"));
  });
});

describe("programs of the action, Windows faked", () => {
  const REPO = "D:\\a\\web\\web";
  const GIT = "C:\\Program Files\\Git\\cmd";
  const run = (command: string, files: string[]) => {
    const calls: Array<{ file: string; shell?: boolean; env: Record<string, string> }> = [];
    const spawn = (file: string, _args: string[], options: { shell?: boolean; env: Record<string, string> }) => (calls.push({ file, shell: options.shell, env: options.env }), { status: 0, stdout: "", stderr: "" });
    const start = () => defaultExec(command, [], { cwd: REPO, env: { Path: `.;;${REPO};${GIT}`, TOKEN: "t" } }, { spawn, platform: "win32", home: "C:\\Users\\runneradmin", isFile: (f: string) => files.includes(f) });
    return { calls, start };
  };
  it("git.exe in the repository is not started; the installed one is, by its full path and with no shell", () => {
    const { calls, start } = run("git", [`${REPO}\\git.exe`, `${GIT}\\git.exe`]);
    start();
    expect(calls).toEqual([{ file: `${GIT}\\git.exe`, shell: undefined, env: { TOKEN: "t", PATH: GIT, NoDefaultCurrentDirectoryInExePath: "1" } }]);
  });
  it("npx.exe, npx.cmd and gh.exe that are only in the repository: nothing starts", () => {
    for (const name of ["npx", "gh"]) {
      const { calls, start } = run(name, [`${REPO}\\npx.exe`, `${REPO}\\npx.cmd`, `${REPO}\\gh.exe`]);
      expect(start).toThrow("was not found in PATH");
      expect(calls).toEqual([]);
    }
  });
});
