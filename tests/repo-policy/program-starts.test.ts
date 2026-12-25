/**
 * How the repo's own scripts, the benchmark, the GitHub Action and the Lefine packages start other programs: by a full
 * path, looked up in PATH (scripts/program.ts, findProgram in github-action/run.mjs), and never through a shell.
 * The CLI's own files have the same rule in packages/cli/src/lefine/__tests__/safe-start.test.ts.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { program } from "../../scripts/program";

const REPO = resolve(__dirname, "../..");
const PLACES = ["scripts", "bench", "github-action", "packages/lefine", "packages/lefine-cli", "packages/lefine-mcp"];

const files = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...PLACES], { cwd: REPO, encoding: "utf8" })
  .stdout.split("\0")
  .filter((f) => /\.(ts|tsx|js|mjs|cjs)$/.test(f) && !/(^|\/)__tests__\/|\.test\.|(^|\/)test\//.test(f));

/** What is wrong with a file's program starts: a name in quotes that is no full path, a shell, or a command line. */
export function badStarts(code: string): string[] {
  if (!/["'](?:node:)?child_process["']|Bun\.spawn/.test(code)) return [];
  const rules = [/\b(?:spawn|spawnSync|execFile|execFileSync)\(\s*\[?\s*["'`](?!\/)[^"'`]*["'`]/g, /\bexecSync\(/g, /import\s*\{[^}]*\bexec\b[^}]*\}\s*from\s*["'](?:node:)?child_process["']/g, /\bshell:\s*(?!false)\w+/g];
  return rules.flatMap((rule) => code.match(rule) ?? []);
}

describe("programs are started by full path", () => {
  it("no script, benchmark, action or Lefine package starts one by its bare name or through a shell", () => {
    expect(files).toEqual(expect.arrayContaining(["scripts/release.ts", "scripts/smoke/dev-path.ts", "bench/run.mjs", "github-action/run.mjs"]));
    expect(files.flatMap((f) => badStarts(readFileSync(join(REPO, f), "utf8")).map((bad) => `${f}: ${bad}`))).toEqual([]);
  });

  it("the check sees each kind", () => {
    const code = (line: string) => `import { spawn } from "node:child_process";\n${line}`;
    for (const line of ['spawn("npx", [])', "execFileSync('git', [])", "Bun.spawn(['npm'])", 'import { exec } from "node:child_process"', "execSync(`npm i`)", 'spawnSync(file, [], { shell: true })', 'spawn(file, [], { shell: process.platform === "win32" })']) {
      expect(badStarts(code(line)), line).toHaveLength(1);
    }
    for (const line of ['spawn(program("npx"), [])', 'spawnSync("/bin/sh", [])', "spawn(process.execPath, [])", "spawn(file, [], { shell: false })"]) {
      expect(badStarts(code(line)), line).toEqual([]);
    }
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
  it("fails when the program is only in the repository", () => {
    expect(() => program("npm", { env: { PATH: `:.:${repo}:${own}` }, cwd: repo, home: join(root, "home") })).toThrow("npm was not found in PATH");
  });
});
