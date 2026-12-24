/**
 * From nothing to live texts, as an AI agent runs it: the real CLI (src/lefine.ts) in a child process with --json, a
 * temporary HOME and a stand-in server. The test approves the sign-in only after it read the code from stderr.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const CLI = join(import.meta.dir, "..", "..", "lefine.ts");
const TOKEN = "lfn_stand_in_token";
const CODE = "ABCD-EFGH";
const APP = { id: "app_0123456789abcdef0123456789abcdef", slug: "my-app", name: "My app", sourceLocale: "en", targetLocales: ["tr"], keyCount: 0 };
const GAP = { locale: "tr", missing: 1, of: 2, keys: ["cart.giftWrap"] };

let root: string;
let home: string;
let app: string;
let server: ReturnType<typeof Bun.serve>;
let origin: string;
let approved = false;
let apps: Array<typeof APP> = [];
let pushed = false;
let live = false;
const calls: string[] = [];
const unauthorized: string[] = [];

const change = (n: number) => [
  { locale: "en", willServe: 2, draftsExcluded: 0, added: n, edited: 0, removed: 0 },
  { locale: "tr", willServe: 1, draftsExcluded: 0, added: 0, edited: 0, removed: 0 },
];

function answer(name: string): unknown {
  const waiting = pushed && !live;
  switch (name) {
    case "strings.apps.list":
      return { items: apps };
    case "strings.apps.create":
      apps = [APP];
      return APP;
    case "strings.import.preview":
      return { digest: "a".repeat(64), source: 2, tally: { created: 2, updated: 0, skipped: 0, dropped: 0 }, dropped: [], newNamespace: true, alreadyImported: null, changes: { locales: [] } };
    case "strings.import.apply":
      pushed = true;
      return { run: run("run_import"), replayed: false };
    case "strings.releases.preview":
      return { appId: APP.id, cdnEnabled: true, liveVersion: live ? "v1" : null, locales: change(waiting ? 2 : 0), keysAdded: 0, keysChanged: 0, keysRemoved: 0, blocker: waiting ? null : "Nothing to publish: every language is already live.", incomplete: [GAP] };
    case "strings.releases.publish":
      live = true;
      return { run: run("run_publish"), replayed: false, incomplete: [GAP] };
    case "strings.delivery.checks":
      return { version: "v1", checks: [{ locale: "en", version: "v1", expectedKeys: 2, servedKeys: 2, status: "ok" }] };
  }
  return null;
}
const run = (id: string) => ({ id, status: "succeeded", steps: [], counts: { source: 2, pushed: 2, live: 2 }, tally: { created: 2, updated: 0, skipped: 0, dropped: 0 } });

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "lefine-agent-"));
  home = join(root, "home");
  app = join(root, "app");
  mkdirSync(join(app, "locales"), { recursive: true });
  mkdirSync(join(home, "bin"), { recursive: true });
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: "shop", private: true, dependencies: { next: "16.5.3" } }));
  writeFileSync(join(app, "locales", "en.json"), JSON.stringify({ cart: { title: "Your cart", giftWrap: "Gift wrap" } }));
  // A package manager that installs nothing and is loud on stdout, as npm is.
  const npm = join(home, "bin", "npm");
  writeFileSync(npm, "#!/bin/sh\necho 'added 1 package in 1s'\n");
  chmodSync(npm, 0o755);

  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname === "/v1/device/code") {
        return Response.json({ device_code: "dev123", user_code: CODE, verification_uri: `${origin}/device`, verification_uri_complete: `${origin}/device?code=${CODE}`, expires_in: 60, interval: 1 });
      }
      if (pathname === "/v1/device/token") {
        if (!approved) return Response.json({ error: "authorization_pending" }, { status: 400 });
        return Response.json({ access_token: TOKEN, token_type: "bearer", workspace: { id: "ws_1", slug: "acme", name: "Acme" }, scopes: ["strings:read", "strings:write", "strings:publish"] });
      }
      const name = pathname.split("/v1/ops/")[1];
      if (!name) return new Response("{}", { status: 404 }); // the CDN: nothing is read there
      if (req.headers.get("authorization") !== `Bearer ${TOKEN}`) unauthorized.push(name);
      calls.push(name);
      const data = answer(name);
      return data ? Response.json({ ok: true, data }) : Response.json({ ok: false, error: { code: "NOT_FOUND", message: name } }, { status: 404 });
    },
  });
  origin = `http://127.0.0.1:${server.port}`;
});
afterAll(() => {
  server.stop(true);
  rmSync(root, { recursive: true, force: true });
});

/** Only what is listed here: no key, profile or CI sign-in of the machine reaches the CLI. */
function lefine(args: string[], onStderr: (text: string) => void = () => {}): Promise<{ code: number | null; out: string; err: string; json: any }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd: app,
      stdio: ["ignore", "pipe", "pipe"],
      env: { HOME: home, USERPROFILE: home, LEFINE_HOME: join(home, ".lefine"), PATH: `${join(home, "bin")}:${dirname(process.execPath)}:/usr/bin:/bin`, LEFINE_API_URL: origin, LEFINE_CDN_URL: origin, LEFINE_NO_BROWSER: "1", CI: "1" },
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => onStderr((err += d)));
    child.on("close", (code) => {
      expect(out + err).not.toContain(TOKEN);
      // Exactly one JSON object: anything else on stdout does not parse.
      resolve({ code, out, err, json: JSON.parse(out) });
    });
  });
}

test("init --create, push, publish, publish again, status: one JSON object each, and the code on stderr", async () => {
  // 1. No key: the code is on stderr, and only then somebody can approve it.
  const init = await lefine(["init", "--create", "My app", "--languages", "tr", "--json"], (err) => {
    if (err.includes(CODE)) approved = true;
  });
  expect(init.code).toBe(0);
  expect(init.err).toContain(`${origin}/device`);
  expect(init.err).toContain("added 1 package"); // the package manager's own words
  expect(init.json).toMatchObject({ ok: true, app: APP.id, framework: "next", installed: true });
  expect(readFileSync(join(app, "lefine.ts"), "utf-8")).toContain(APP.id);
  expect(existsSync(join(home, ".lefine", "credentials.json"))).toBe(true);
  expect(calls).toEqual(["strings.apps.list", "strings.apps.create"]);

  // 2. The app and the key are found from here on.
  const push = await lefine(["strings", "push", "--file", "locales/en.json", "--yes", "--json"]);
  expect([push.code, push.err]).toEqual([0, ""]);
  expect(push.json).toMatchObject({ ok: true, applied: true, tally: { created: 2 } });

  // 3. Live, and it says what is not.
  const publish = await lefine(["strings", "publish", "--yes", "--json"]);
  expect([publish.code, publish.err]).toEqual([0, ""]);
  expect(publish.json).toMatchObject({ ok: true, published: true, verified: true, incomplete: [GAP] });

  // 4. Nothing new is not an error.
  const again = await lefine(["strings", "publish", "--yes", "--json"]);
  expect([again.code, again.err]).toEqual([0, ""]);
  expect(again.json).toMatchObject({ ok: true, published: false, reason: "nothing to publish", incomplete: [GAP] });
  expect(calls.filter((c) => c === "strings.releases.publish")).toHaveLength(1);

  // 5. Status.
  const status = await lefine(["strings", "status", "--json"]);
  expect([status.code, status.err]).toEqual([0, ""]);
  expect(status.json).toMatchObject({ ok: true, liveVersion: "v1", pending: 0, preview: { incomplete: [GAP] } });

  // The same create in another folder stops: no second app.
  const other = join(root, "other");
  mkdirSync(other);
  const twice = await lefine(["init", "--create", "my app", "--json", "-d", other]);
  expect(twice.code).toBe(1);
  expect(twice.json).toMatchObject({ ok: false });
  expect(twice.json.error).toContain(APP.id);
  expect(calls.filter((c) => c === "strings.apps.create")).toHaveLength(1);

  expect(unauthorized).toEqual([]);
}, 60_000);
