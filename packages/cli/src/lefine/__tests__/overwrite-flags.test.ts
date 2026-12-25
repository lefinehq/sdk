/**
 * `--yes`, `--overwrite` and `--no-overwrite` through the real command line. Commander turns an option on by default when
 * only its `--no-` form was declared before it: then `--yes` alone would replace translations, and no test that calls the
 * command's function sees it.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLI = join(import.meta.dir, "..", "..", "lefine.ts");
const APP = { id: "app_web1", slug: "web", name: "Web", sourceLocale: "en", targetLocales: ["de"], keyCount: 1 };
let dir: string;
let applied: number;
let sent: Array<{ namespace: string; includeSame?: boolean }>;
let server: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "lefine-flags-"));
  writeFileSync(join(dir, "de.json"), JSON.stringify({ common: { hello: "Hallo" } }));
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (req) => {
      const name = new URL(req.url).pathname.split("/v1/ops/")[1];
      if (name === "strings.apps.list") return Response.json({ ok: true, data: { items: [APP] } });
      if (name === "strings.keys.list") return Response.json({ ok: true, data: { items: [{ id: "k", namespace: "common", key: "hello", translations: { de: { text: "Moin" } } }], nextCursor: null } });
      if (name === "strings.import.apply") {
        applied++;
        return Response.json({ ok: true, data: { run: { id: "run_1", status: "succeeded", steps: [], counts: {}, tally: {} }, replayed: false } });
      }
      const { input } = (await req.json()) as { input: (typeof sent)[number] };
      sent.push(input);
      const items = [{ namespace: "common", key: "hello", kind: "edited", before: "Moin", after: "Hallo", author: null }];
      return Response.json({
        ok: true,
        data: { digest: "d".repeat(64), source: 1, tally: { created: 0, updated: 1, skipped: 0, dropped: 0 }, dropped: [], newNamespace: false, alreadyImported: null, sourceCopies: { texts: 0, missing: 0, keys: [] }, replaces: { texts: 1, byPeople: 1 }, ...(input.namespace === "*" ? { namespaces: [{ name: "common", created: 0, updated: 1, skipped: 0, dropped: 0 }] } : {}), changes: { locales: [{ locale: "de", added: 0, edited: 1, removed: 0, items, truncated: false }] } },
      });
    },
  });
});
afterAll(async () => {
  await server.stop(true);
  rmSync(dir, { recursive: true, force: true });
});

describe.each([
  ["strings push", ["strings", "push", "--file", "de.json", "--locale", "de"]],
  ["import", ["import", "de.json", "--from", "crowdin", "--locale", "de"]],
])("lefine %s on a translation a person wrote", (_name, command) => {
  test.each([
    ["--yes alone stops", [], 1, 0],
    ["--overwrite replaces it", ["--overwrite"], 0, 1],
    ["--no-overwrite keeps it", ["--no-overwrite"], 0, 0],
    ["--include-same goes with every call, and replaces nothing by itself", ["--include-same"], 1, 0],
  ] as const)("%s", async (_what, flags, code, writes) => {
    applied = 0;
    sent = [];
    const run = Bun.spawn([process.execPath, CLI, ...command, "-p", APP.id, "--yes", ...flags], {
      cwd: dir,
      env: { PATH: process.env.PATH ?? "", HOME: dir, LEFINE_HOME: join(dir, ".lefine"), LEFINE_TOKEN: "lfn_test_token_value", LEFINE_API_URL: `http://127.0.0.1:${server.port}`, LEFINE_NO_UPDATE_CHECK: "1" },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const said = (await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text()])).join("");
    expect([await run.exited, applied], said).toEqual([code, writes]);
    const same = (flags as readonly string[]).includes("--include-same");
    if (same) expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((i) => (same ? i.includeSame === true && i.namespace === "*" : !("includeSame" in i)))).toBe(true);
  });
});
