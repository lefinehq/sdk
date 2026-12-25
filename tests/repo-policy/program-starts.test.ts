/**
 * How everything in this repo starts other programs: by a full path, looked up in PATH outside the project, and never
 * through a shell. All code files count: every package, the GitHub Action, the scripts, the benchmark, the docs and the
 * examples. Only test files are left out: they do not ship.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import * as cli from "../../packages/cli/src/utils/safe-exec";
import * as mcp from "../../packages/mcp/src/open-browser";
import { program } from "../../scripts/program";

const REPO = resolve(__dirname, "../..");
const files = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: REPO, encoding: "utf8" })
  .stdout.split("\0")
  .filter((f) => /\.[cm]?[jt]sx?$/.test(f) && !/(^|\/)(__tests__|tests?)\/|\.test\./.test(f));
const read = (file: string) => readFileSync(join(REPO, file), "utf8");
const usesPrograms = (code: string) => /["'`](?:node:)?child_process["'`]|\bBun\s*\.\s*(?:spawn|spawnSync|\$)|import\s*\{[^}]*(?:\$|\bspawn(?:Sync)?\b)[^}]*\}\s*from\s*["']bun["']/.test(code);

/** What may be started: this Node, a path that begins with /, or what one of the lookups gave. */
const FULL_PATH = /^(?:process\.execPath|["']\/[^"']*["']|(?:program|findProgram)\(.*|[^?]+\? process\.execPath : (?:program|findProgram)\(.*|command === process\.execPath \? command : findProgram\(.*)$/s;
const LOOKUP = /^(?:planCommand|browserCommand)\(/;

/** The first argument of the call whose `(` is at `open`. */
function firstArgument(code: string, open: number): string {
  let depth = 0;
  for (let i = open + 1; i < code.length; i++) {
    const c = code[i]!;
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c) && depth-- === 0) return code.slice(open + 1, i).trim();
    else if (c === "," && depth === 0) return code.slice(open + 1, i).trim();
  }
  return code.slice(open + 1).trim();
}

/** What is wrong with a file's program starts: a program that is not a full path, a shell, or a command line. */
export function badStarts(text: string): string[] {
  const code = text.replace(/^[ \t]*(?:\/\/|\/?\*).*$/gm, ""); // comment lines
  if (!usesPrograms(code)) return [];
  const bad: string[] = [];
  /** What the nearest `const` before the call holds: one step back is enough for every start in the repo. */
  const value = (name: string, before: number) => [...code.slice(0, before).matchAll(new RegExp(`const ${name}(?::[^=]+)? = ([^;]+);`, "g"))].at(-1)?.[1]?.trim() ?? "";
  for (const call of code.matchAll(/\b(?:spawn|spawnSync|execFile|execFileSync|fork)\)?\(/g)) {
    const arg = firstArgument(code, call.index + call[0].length - 1).replace(/^\[\s*([^,\]]+)[\s\S]*$/, "$1");
    const [, name, file] = arg.match(/^(\w+)(\.file)?$/) ?? [];
    if (!(FULL_PATH.test(arg) || (name && (file ? LOOKUP : FULL_PATH).test(value(name, call.index))))) bad.push(`${call[0]}${arg}`);
  }
  for (const rule of [/\bexecSync\(/g, /\bBun\s*\.\s*\$|import\s*\{[^}]*\$[^}]*\}\s*from\s*["']bun["']/g, /\{[^{}]*\bexec\b[^{}]*\}\s*(?:from|=\s*(?:await\s+import|require)\()\s*["'](?:node:)?child_process["']/g, /\bshell:\s*(?!false)[^\s,}]+/g]) {
    bad.push(...(code.match(rule) ?? []));
  }
  return bad;
}

describe("programs are started by full path", () => {
  it("nothing in the repo starts one by its bare name, from an unknown value or through a shell", () => {
    expect(files).toEqual(expect.arrayContaining(["scripts/release.ts", "bench/run.mjs", "github-action/run.mjs", "packages/cli/src/commands/login.ts", "packages/cli/src/commands/sync.ts", "packages/mcp/src/oauth-provider.ts"]));
    expect(files.flatMap((f) => badStarts(read(f)).map((bad) => `${f}: ${bad}`))).toEqual([]);
  });

  it("in the packages only the two helpers start programs", () => {
    expect(files.filter((f) => f.startsWith("packages/") && usesPrograms(read(f)))).toEqual(["packages/cli/src/utils/safe-exec.ts", "packages/mcp/src/open-browser.ts"]);
  });

  it("the check sees each kind", () => {
    const code = (line: string) => `import { spawn } from "node:child_process";\n${line}`;
    for (const line of [
      'spawn("npx", [])',
      "execFileSync('git', [])",
      "Bun.spawn(['npm'])",
      'import { exec } from "node:child_process"',
      'const { exec } = await import("node:child_process")',
      "execSync(`npm i`)",
      "await Bun.$`npm i`",
      "spawnSync(process.execPath, [], { shell: true })",
      'spawn(process.execPath, [], { shell: process.platform === "win32" })',
      'const cmd = win ? "cmd" : "open"; spawn(cmd, [])',
      'const file = program("npm"); { const file = "npm"; spawn(file, []) }',
      "const plan = { file: name }; spawn(plan.file, [])",
      "cp.spawn(name, [])",
    ]) {
      expect(badStarts(code(line)), line).toHaveLength(1);
    }
    for (const line of ['spawn(program("npx"), [])', 'spawnSync("/bin/sh", [])', "spawn(process.execPath, [])", 'const npx = program("npx"); spawn(npx, [], { shell: false })', "const plan = planCommand(cmd, args); (deps.spawn ?? spawn)(plan.file, plan.args)"]) {
      expect(badStarts(code(line)), line).toEqual([]);
    }
  });
});

describe("the two helpers follow the same rules", () => {
  // @better-i18n/mcp ships without the CLI, so it has its own few lines (packages/mcp/src/open-browser.ts).
  const URL_ = "https://auth.example/a?x=1&calc|calc";
  const isFile = (file: string) => file.endsWith("xdg-open");
  const linux = { platform: "linux" as const, home: "/home/a", isFile };
  const windows = { platform: "win32" as const, home: "C:\\Users\\a", cwd: "C:\\Users\\a\\web\\apps\\site", exists: (p: string) => p === "C:\\Users\\a\\web\\.git" };
  const machines: Record<string, cli.ExecDeps & mcp.OpenDeps> = {
    macOS: { platform: "darwin", env: { PATH: "/usr/bin" }, cwd: "/work", home: "/Users/a", exists: () => false },
    "Linux, a repository folder first in PATH": { ...linux, cwd: "/home/a/web/apps/site", exists: (p) => p === "/home/a/web/.git", env: { PATH: ":.:/home/a/web/tools:/home/a/web/node_modules/.bin:/usr/bin" } },
    "Linux, only repository folders in PATH": { ...linux, cwd: "/home/a/web/apps/site", exists: (p) => p === "/home/a/web/.git", env: { PATH: "/home/a/web/tools" } },
    "Linux, from the home folder": { ...linux, cwd: "/home/a", exists: () => true, env: { PATH: "/home/a/bin" } },
    "Windows": { ...windows, env: { Path: "C:\\Users\\a\\web\\tools;.;C:\\Windows\\System32", SystemRoot: "C:\\Windows", nodefaultcurrentdirectoryinexepath: "0" } },
    "Windows, SystemRoot elsewhere in the repository": { ...windows, env: { PATH: "", SystemRoot: "C:\\Users\\a\\web\\fake" } },
  };
  for (const [name, machine] of Object.entries(machines)) {
    it(name, () => {
      expect(mcp.browserCommand(URL_, machine)).toEqual(cli.browserCommand(URL_, machine));
      expect(mcp.openerEnv(machine)).toEqual(cli.trustedEnv(machine));
      expect(mcp.systemRoot(machine)).toBe(cli.systemRoot(machine));
    });
  }
  it("a repository folder is not trusted in either of them", () => {
    expect(mcp.browserCommand(URL_, machines["Linux, only repository folders in PATH"])).toBeNull();
    expect(mcp.openerEnv(machines.Windows).Path).toBe("C:\\Windows\\System32");
    expect(mcp.systemRoot(machines["Windows, SystemRoot elsewhere in the repository"])).toBe("C:\\Windows");
  });
});

describe("scripts/program.ts", () => {
  const root = mkdtempSync(join(tmpdir(), "lefine-program-"));
  const repo = join(root, "repo");
  const put = (dir: string) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "npm"), "#!/bin/sh\n");
    chmodSync(join(dir, "npm"), 0o755);
    return dir;
  };
  put(repo);
  const own = put(join(repo, "node_modules", ".bin"));
  const bin = put(join(root, "bin"));

  it("takes the installed program, also when the repository comes first in PATH", () => {
    expect(program("npm", { env: { PATH: `:.:${repo}:${own}:${bin}` }, cwd: repo, home: join(root, "home") })).toBe(join(bin, "npm"));
  });
  it("takes a full path as it is", () => {
    expect(program(join(own, "npm"), { env: { PATH: bin }, cwd: repo, home: join(root, "home") })).toBe(join(own, "npm"));
  });
  it("fails when the program is only in the repository", () => {
    expect(() => program("npm", { env: { PATH: `:.:${repo}:${own}` }, cwd: repo, home: join(root, "home") })).toThrow("npm was not found in PATH");
  });
});
