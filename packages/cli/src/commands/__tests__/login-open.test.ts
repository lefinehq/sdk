/**
 * `login` opens the browser through utils/safe-exec and starts no program itself. The opener has its own tests in
 * safe-exec.test.ts; the whole command runs in started-programs.test.ts.
 */
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("login", () => {
  it("does not import child_process or start cmd", () => {
    const text = readFileSync(join(import.meta.dir, "..", "login.ts"), "utf-8");
    expect(/child_process|execFile|execSync|\bspawn\(|["']cmd["']/.test(text)).toBe(false);
    expect(text).toContain("openBrowser(");
  });
});
