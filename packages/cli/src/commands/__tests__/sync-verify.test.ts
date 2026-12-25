/**
 * `sync --verbose` checks a sample of "unused" keys against the project's source. The key names come from the remote
 * project, so they are only text. The payloads here are harmless: a shell would create an empty marker file in the
 * current folder, which the test moves into a temp folder. The whole command runs in started-programs.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyUnusedKeys } from "../sync.js";

let sandbox: string;
let root: string;
const realCwd = process.cwd();
const realPath = process.env.PATH;

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "sync-verify-"));
  root = join(sandbox, "project");
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src", "a.ts"), 'const a = t("present_term");\nconst b = t("present_term");\nconst c = 1;\n');
  process.chdir(sandbox); // where a started command would put its marker
});
afterEach(() => {
  process.chdir(realCwd);
  if (realPath === undefined) delete process.env.PATH;
  else process.env.PATH = realPath;
  rmSync(sandbox, { recursive: true, force: true });
});

const one = (key: string, dir = root) => verifyUnusedKeys({ ns: [key] }, dir);

describe("verifyUnusedKeys: what it finds", () => {
  it("counts the lines that hold the last part of the key", async () => {
    expect(await one("ns.present_term")).toEqual([{ key: "ns.present_term", found: true, count: 2 }]);
  });
  it("reports a term that is not in the source as not found", async () => {
    expect(await one("ns.absent_term")).toEqual([{ key: "ns.absent_term", found: false, count: 0 }]);
  });
  it("returns nothing for no unused keys, and samples at most 10", async () => {
    expect(await verifyUnusedKeys({}, root)).toEqual([]);
    const many = Array.from({ length: 25 }, (_, i) => `k${i}`);
    expect((await verifyUnusedKeys({ ns: many }, root)).length).toBe(10);
  });
  it("searches .tsx, .jsx, .ts and .js, and nothing else", async () => {
    for (const ext of ["tsx", "jsx", "js"]) writeFileSync(join(root, "src", `f.${ext}`), "only_in_ext\n");
    writeFileSync(join(root, "src", "f.md"), "only_in_markdown\n");
    expect((await one("only_in_ext"))[0].count).toBe(3);
    expect((await one("only_in_markdown"))[0].found).toBe(false);
  });
  it("works with no grep on PATH (Windows has none)", async () => {
    process.env.PATH = "";
    expect((await one("ns.present_term"))[0].found).toBe(true);
  });
});

describe("verifyUnusedKeys: a key name is only text", () => {
  // Each payload would create its own marker if a shell ever saw it: POSIX command substitution, backticks, quotes,
  // `;`, a newline, and the cmd.exe forms. A leading dash and an option name must not be taken for an option.
  const payloads: Array<[string, string]> = [
    ["command substitution", "$(touch m1)"],
    ["backticks", "`touch m2`"],
    ["double quote then ;", 'x"; touch m3; "'],
    ["single quote then ;", "x'; touch m4; '"],
    ["semicolon", "x; touch m5"],
    ["newline", "x\ntouch m6\nx"],
    ["cmd.exe ampersand", 'x" & type nul > m7 & "'],
    ["cmd.exe pipe", "x | type nul > m8"],
    ["substitution inside quotes", 'a"$(touch m9)"b'],
  ];
  for (const [name, payload] of payloads) {
    it(`${name}: nothing is run`, async () => {
      const marker = payload.match(/m[1-9]/)![0];
      const r = await one(`ns.${payload.replaceAll(".", "")}`);
      expect(existsSync(join(sandbox, marker))).toBe(false);
      expect(r[0].found).toBe(false);
    });
  }

  it("a leading dash is not an option", async () => {
    writeFileSync(join(root, "src", "dash.ts"), "--include=x and -rn\n");
    expect((await one("--include=x"))[0].count).toBe(1);
    expect((await one("-rn"))[0].count).toBe(1);
    expect((await one("--help"))[0].found).toBe(false);
  });

  it("the term is a plain string, not a pattern", async () => {
    writeFileSync(join(root, "src", "p.ts"), "xabc\n");
    expect((await one("x[a-z]+"))[0].found).toBe(false);
    expect((await one("x*"))[0].found).toBe(false);
    writeFileSync(join(root, "src", "q.ts"), "x[a-z]+ literally\n");
    expect((await one("x[a-z]+"))[0].count).toBe(1);
  });

  it("a root folder with spaces, quotes, a dollar sign and a backtick is fine", async () => {
    const odd = process.platform === "win32" ? "my project" : `my "project" 'x' $(touch m10) \`touch m11\``;
    const dir = join(sandbox, odd);
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "a.ts"), "in_odd_root\n");
    expect(await one("in_odd_root", dir)).toEqual([{ key: "in_odd_root", found: true, count: 1 }]);
    expect(existsSync(join(sandbox, "m10"))).toBe(false);
    expect(existsSync(join(sandbox, "m11"))).toBe(false);
  });
});

describe("verifyUnusedKeys: stays inside the project", () => {
  it("does not follow a link that leaves the root folder", async () => {
    const outside = join(sandbox, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "secret.ts"), "outside_term\n");
    try {
      symlinkSync(outside, join(root, "src", "linked-dir"), "dir");
      symlinkSync(join(outside, "secret.ts"), join(root, "src", "linked-file.ts"), "file");
    } catch {
      return; // no permission to make links here (Windows without developer mode)
    }
    expect((await one("outside_term"))[0].found).toBe(false);
  });
  it("skips a file over 2 MiB", async () => {
    writeFileSync(join(root, "src", "huge.ts"), `huge_term\n${"x".repeat(2 * 1024 * 1024)}\n`);
    expect((await one("huge_term"))[0].found).toBe(false);
  });
  it("does not search node_modules or other generated folders", async () => {
    for (const d of ["node_modules", "dist", ".git"]) {
      mkdirSync(join(root, d), { recursive: true });
      writeFileSync(join(root, d, "x.js"), "generated_term\n");
    }
    expect((await one("generated_term"))[0].found).toBe(false);
  });
});

describe("sync.ts starts no program", () => {
  it("does not import child_process", () => {
    const source = readFileSync(join(import.meta.dir, "..", "sync.ts"), "utf-8");
    expect(source).not.toMatch(/child_process|execSync|execFile|spawn/);
  });
});
