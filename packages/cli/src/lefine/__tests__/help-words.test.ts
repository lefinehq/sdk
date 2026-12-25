/**
 * What `--help` says about approval. With a login, an API key or a GitHub sign-in a publish goes live at once, unless the
 * person turned asking on in Lefine. Deletes, removals and trusting a repository always ask, and say so.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLI = join(import.meta.dir, "..", "..", "lefine.ts");
const ASKS_ALWAYS = /a person (still )?approves/;
let home: string;
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "lefine-help-"));
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

/** The help as one line: commander wraps it. */
function help(...command: string[]): string {
  const run = spawnSync(process.execPath, [CLI, ...command, "--help"], { cwd: home, encoding: "utf-8", env: { ...process.env, HOME: home, LEFINE_HOME: join(home, ".lefine") } });
  expect(run.status).toBe(0);
  return run.stdout.replace(/\s+/g, " ");
}

describe("the help about approval", () => {
  test.each([["strings", "publish"], ["content", "publish"]])("%s %s goes live at once, unless asking is on", (...command) => {
    const text = help(...command);
    expect(text).not.toMatch(ASKS_ALWAYS);
    expect(text).toContain("at once");
    expect(text).toContain("unless you turned asking on");
  });

  test.each([["init"], ["strings", "languages", "add"], ["content", "push"]])("%s %s asks only if asking is on", (...command) => {
    const text = help(...command);
    expect(text).not.toMatch(ASKS_ALWAYS);
    expect(text).toContain("if asking is on");
  });

  test("ci trust add always asks; a publish from a trusted run follows the switch", () => {
    const text = help("ci", "trust", "add");
    expect(text).toMatch(ASKS_ALWAYS);
    expect(text).not.toContain("a publish still asks a person");
    expect(text).toContain("a publish goes live at once");
  });

  test.each([["strings", "unused"], ["strings", "keys", "delete"], ["strings", "languages", "remove"]])("%s %s %s still says a person approves", (...command) => {
    expect(help(...command)).toMatch(ASKS_ALWAYS);
  });
});

describe("the help about texts that are there already", () => {
  test.each([["strings", "push"], ["import"]])("%s %s has --no-overwrite", (...command) => {
    const text = help(...command.filter(Boolean));
    expect(text).toContain("--no-overwrite Never replace a text that is in Lefine");
    expect(text).toContain("--overwrite With --yes: also replace translations");
    expect(text).toContain("It does not replace a translation");
  });
});
