/**
 * The commands the CLI prints for a person to run next, run as they are printed: the real CLI in child processes, a
 * shell, a stand-in `npx`, a temporary HOME and a stand-in server that keeps the approval rules of the real one
 * (an approval is for one key, one action and exactly one input, and is good once).
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { rerunCommand } from "../rerun.js";

const CLI = join(import.meta.dir, "..", "..", "lefine.ts");
const TOKEN = "lfn_stand_in_token";
const APP = { id: "app_0123456789abcdef0123456789abcdef", slug: "my-app", name: "My app", sourceLocale: "en", targetLocales: ["tr"], keyCount: 0 };

let root: string;
let folder: string;
let server: ReturnType<typeof Bun.serve>;
let apps: Array<typeof APP>;
const ASKS = new Set(["strings.apps.create", "strings.releases.publish", "content.entries.publish", "content.collections.update", "strings.keys.delete"]);
let approvals: Map<string, { call: string; status: "pending" | "approved" | "used" }>;
/** The actions that ran with a person's yes. */
let done: string[];
/** The name of the app that was made. */
let created: string;
/** Every request the server got. */
let requests: string[];
const PROJECT = { id: "prj_1", slug: "blog", name: "Blog", sourceLocale: "en", targetLocales: ["de"], collectionCount: 2, entryCount: 1 };
/** Two content types whose names the file changes. */
let types: Record<string, string>;

function answer(name: string, input: any): unknown {
  const live = done.includes("strings.releases.publish");
  switch (name) {
    case "strings.apps.list":
      return { items: apps };
    case "strings.apps.create":
      apps = [APP];
      created = input.name;
      return APP;
    case "strings.releases.preview":
      return { appId: APP.id, cdnEnabled: true, liveVersion: live ? "v2" : "v1", locales: [{ locale: "en", willServe: 2, draftsExcluded: 0, added: live ? 0 : 1, edited: 0, removed: 0 }], keysAdded: 0, keysChanged: 0, keysRemoved: 0, blocker: live ? "Nothing to publish: every language is already live." : null };
    case "strings.releases.publish":
      return { run: { id: "run_1", status: "succeeded", steps: [], counts: { source: 2, pushed: 2, live: 2 }, tally: { created: 0, updated: 0, skipped: 0, dropped: 0 } }, replayed: false };
    case "strings.keys.list":
      return { items: [{ id: `key_${input.search}`, key: input.search, namespace: input.namespace, translations: {} }], nextCursor: null };
    case "strings.keys.delete":
      return { deleted: input.keyIds.length };
    case "content.projects.list":
      return { items: [PROJECT] };
    case "content.entries.get":
      return { id: "ent_hello", collectionId: "col_post", slug: "hello", title: "Hello", headVersionNo: 3, updatedAt: "x", locales: [], data: {} };
    case "content.entries.publish":
      return { id: "ent_hello", headVersionNo: 3, locales: [] };
    case "content.collections.list":
      return { items: Object.keys(types).map((slug) => ({ id: `col_${slug}`, slug, kind: "collection" })) };
    case "content.collections.get":
      return { labels: { singular: types[input.collectionId.slice(4)], plural: "Many" }, schemaVersion: 1, useAsTitle: null };
    case "content.collections.previewChange":
      return { class: "safe", changes: [] };
    case "content.collections.update":
      types[input.collectionId.slice(4)] = input.labels.singular;
      return {};
  }
  return null;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "lefine-rerun-"));
  folder = join(root, "work");
  mkdirSync(join(folder, "it's my shop"), { recursive: true });
  mkdirSync(join(root, "bin"));
  writeFileSync(join(folder, "it's my shop", "package.json"), JSON.stringify({ name: "shop", private: true, dependencies: { next: "16.5.3", lefine: "*" } }));
  // `npx lefine ...` runs the CLI of this repository.
  writeFileSync(join(root, "bin", "npx"), `#!/bin/sh\n[ "$1" = lefine ] || exit 9\nshift\nexec "${process.execPath}" --no-env-file "${CLI}" "$@"\n`);
  chmodSync(join(root, "bin", "npx"), 0o755);
  apps = [];
  approvals = new Map();
  done = [];
  requests = [];
  types = { post: "Old post", author: "Old author" };
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      // Not the CLI, which never sends HEAD: some terminals probe every new local port.
      if (req.method === "HEAD") return new Response(null);
      const { pathname } = new URL(req.url);
      requests.push(pathname);
      const asked = approvals.get(pathname.split("/v1/approvals/")[1] ?? "");
      if (asked) return Response.json({ ok: true, data: { status: asked.status } });
      const name = pathname.split("/v1/ops/")[1];
      if (!name) return new Response("{}", { status: 404 });
      const { input, approval } = (await req.json()) as { input: any; approval?: string };
      const refuse = (code: string, message: string, link?: object) => Response.json({ ok: false, error: { code, message }, ...(link ? { approval: link } : {}) }, { status: 409 });
      if (ASKS.has(name)) {
        const call = JSON.stringify([name, input]);
        if (!approval) {
          const id = `apr_${String(approvals.size + 1).padStart(32, "0")}`;
          approvals.set(id, { call, status: "pending" });
          return refuse("APPROVAL_REQUIRED", "A person must approve this", { id, url: `http://127.0.0.1:${server.port}/approvals/${id}`, expiresAt: "2030-01-01T00:00:00.000Z" });
        }
        const found = approvals.get(approval);
        if (found?.call !== call) return refuse("APPROVAL_REFUSED", `There is no approval "${approval}" for this exact action and input from this key.`);
        if (found.status === "pending") return refuse("APPROVAL_PENDING", "Nobody has approved it yet", { id: approval, url: `http://127.0.0.1:${server.port}/approvals/${approval}`, expiresAt: "2030-01-01T00:00:00.000Z" });
        if (found.status !== "approved") return refuse("APPROVAL_REFUSED", "That approval was used already; one approval runs one call.");
        found.status = "used";
        done.push(name);
      }
      const data = answer(name, input);
      return data ? Response.json({ ok: true, data }) : refuse("NOT_FOUND", name);
    },
  });
});
afterEach(() => {
  server.stop(true);
  rmSync(root, { recursive: true, force: true });
});

const env = () => ({ HOME: join(root, "home"), USERPROFILE: join(root, "home"), LEFINE_HOME: join(root, "home", ".lefine"), PATH: `${join(root, "bin")}:${dirname(process.execPath)}:/usr/bin:/bin`, LEFINE_TOKEN: TOKEN, LEFINE_API_URL: `http://127.0.0.1:${server.port}`, LEFINE_CDN_URL: `http://127.0.0.1:${server.port}`, LEFINE_NO_BROWSER: "1", CI: "1" });
const start = (command: string) => Bun.spawn(["/bin/sh", "-c", command], { cwd: folder, stdin: "ignore", stdout: "pipe", stderr: "pipe", env: env() });
async function sh(command: string) {
  const proc = start(command);
  // A command that waits for a person here is a fault: it ends with no exit code instead of holding the test.
  const late = setTimeout(() => proc.kill("SIGKILL"), 4000);
  void proc.exited.then(() => clearTimeout(late));
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  expect(out + err).not.toContain(TOKEN);
  return { out, err, code };
}

describe("rerunCommand", () => {
  it("quotes what a shell would read, and leaves out what was not used", () => {
    expect(rerunCommand(["init"], { "--app": "app_1", "--dir": undefined, "--force": false, "--json": true })).toBe("npx lefine init --app app_1 --json");
    if (process.platform !== "win32") expect(rerunCommand(["init"], { "--create": "It's $HOME; rm" })).toBe(`npx lefine init --create 'It'\\''s $HOME; rm'`);
  });
});

describe("values and words that start with a dash", () => {
  it("rerunCommand gives them so that the CLI reads them back", () => {
    expect(rerunCommand(["init"], { "--create": "--force", "--dir": "-x", "--json": true })).toBe("npx lefine init --create=--force --dir=-x --json");
    expect(rerunCommand(["strings", "keys", "delete", "nav.home", "-nav.old"], { "--yes": true })).toBe("npx lefine strings keys delete nav.home --yes -- -nav.old");
  });

  it("an app named like a flag: the wait prints a command that makes that app", async () => {
    // `--create=--json` with --json is a name, not a missing one.
    for (const name of ["--force", "--json"]) {
      apps = [];
      done = [];
      const first = await killedWhileWaiting(`npx lefine init --create=${name} -d "it's my shop" --no-install --force --json`);
      expect(first.rerun).toContain(`--create=${name} `);
      approve(first.id);
      const second = await sh(first.rerun);
      expect([second.code, second.err]).toEqual([0, ""]);
      expect(done).toEqual(["strings.apps.create"]);
      expect(created).toBe(name);
    }
  }, 30_000);

  it("a key that starts with a dash", async () => {
    apps = [APP];
    const first = await killedWhileWaiting(`npx lefine strings keys delete --project ${APP.id} --yes --json -- nav.home -nav.old`);
    approve(first.id);
    const second = await sh(first.rerun);
    expect([second.code, second.err]).toEqual([0, ""]);
    expect(JSON.parse(second.out)).toMatchObject({ ok: true, deleted: 2 });
    expect(done).toEqual(["strings.keys.delete"]);
  }, 30_000);
});

describe("lefine run: the input is not repeated", () => {
  it("inline input: a placeholder, and the words that say what goes there", async () => {
    const waiting = start(`npx lefine run content.entries.publish --input '{"note":"a private note"}' --json`);
    setTimeout(() => waiting.kill("SIGKILL"), 1200);
    const said = (await new Response(waiting.stdout).text()) + (await new Response(waiting.stderr).text());
    expect(said).toContain("Waiting for the answer");
    expect(said).toContain("npx lefine run content.entries.publish --input '<the same --input>' --json --approval apr_");
    expect(said).toContain("the same --input");
    expect(said).not.toContain("private note");
  }, 30_000);

  it("a file is named as it was", async () => {
    writeFileSync(join(folder, "in.json"), '{"note":"a private note"}');
    const first = await killedWhileWaiting("npx lefine run content.entries.publish --input @in.json --json");
    approve(first.id);
    const second = await sh(first.rerun);
    expect([second.code, second.err]).toEqual([0, ""]);
    expect(done).toEqual(["content.entries.publish"]);
  }, 30_000);
});

describe("init --create when the workspace has an app with that name", () => {
  const printed = (text: string) => /`(npx lefine init .*?)`/.exec(text)![1]!;

  it("the command it prints works as printed, with every option that was used", async () => {
    apps = [APP];
    const first = await sh(`npx lefine init --create "my app" --dir "it's my shop" -o "lib/my lefine.ts" --force --json`);
    expect(first.code).toBe(1);
    const command = printed(JSON.parse(first.out).error);
    expect(command).toContain(`--app ${APP.id}`);
    expect(command).not.toContain("--create");
    const second = await sh(command);
    expect(second.err).toBe("");
    expect(second.code).toBe(0);
    expect(JSON.parse(second.out)).toMatchObject({ ok: true, app: APP.id });
    expect(readFileSync(join(folder, "it's my shop", "lib", "my lefine.ts"), "utf-8")).toContain(APP.id);
    expect(existsSync(join(folder, "lefine.ts"))).toBe(false);
  });

  it("without options it stays short, and --force only comes back when it was used", async () => {
    apps = [APP];
    const first = await sh(`cd "it's my shop" && npx lefine init --create "My app" --no-install`);
    expect(printed(first.err)).toBe(`npx lefine init --app ${APP.id} --no-install`);
  });
});

/** Runs a command that asks a person, kills it while it waits, and returns the command it printed for later. */
async function killedWhileWaiting(command: string): Promise<{ id: string; rerun: string; out: string }> {
  const proc = start(command);
  const out = new Response(proc.stdout).text();
  let said = "";
  // With --json the waiting lines are on stderr, so that is what is read here.
  const reader = proc.stderr.getReader();
  const words = new TextDecoder();
  const printed = () => /^\s*(npx lefine .* --approval (apr_\d+).*?)\s*$/m.exec(said);
  const late = setTimeout(() => proc.kill("SIGKILL"), 5000);
  while (!printed()) {
    const { value, done: end } = await reader.read();
    if (end) break;
    said += words.decode(value);
  }
  clearTimeout(late);
  proc.kill("SIGKILL");
  await proc.exited;
  const found = printed();
  if (!found) throw new Error(`No command for later while it waits. It said:\n${said}`);
  return { id: found[2]!, rerun: found[1]!, out: await out };
}
const approve = (id: string) => void (approvals.get(id)!.status = "approved");

describe("a wait that ends early: the command it printed does the same thing once", () => {
  it("strings publish", async () => {
    apps = [APP];
    const first = await killedWhileWaiting(`npx lefine strings publish --project ${APP.id} -d "it's my shop" --yes --json`);
    expect(first.out).toBe("");
    expect(done).toEqual([]);

    // Before the yes: nothing is published, and the same command is named again.
    const early = await sh(first.rerun);
    expect(early.code).toBe(1);
    expect(JSON.parse(early.out)).toMatchObject({ ok: false, code: "APPROVAL_PENDING" });
    expect(JSON.parse(early.out).error).toContain(first.rerun);

    approve(first.id);
    const second = await sh(first.rerun);
    expect([second.code, second.err]).toEqual([0, ""]);
    expect(JSON.parse(second.out)).toMatchObject({ ok: true, published: true, verified: true });
    const third = await sh(first.rerun);
    expect(JSON.parse(third.out)).toMatchObject({ ok: true, published: false });
    expect(done).toEqual(["strings.releases.publish"]);
    expect(approvals.size).toBe(1);
  }, 30_000);

  it("without --json the command is there too, and has no --json", async () => {
    apps = [APP];
    const proc = start(`npx lefine strings publish --project ${APP.id} --yes`);
    let said = "";
    const words = new TextDecoder();
    const reader = proc.stdout.getReader();
    const late = setTimeout(() => proc.kill("SIGKILL"), 5000);
    while (!said.includes("Waiting for the answer")) {
      const { value, done: end } = await reader.read();
      if (end) break;
      said += words.decode(value);
    }
    clearTimeout(late);
    proc.kill("SIGKILL");
    await proc.exited;
    expect(said).toContain(`npx lefine strings publish --project ${APP.id} --yes --approval apr_`);
    expect(said).not.toContain("--json");
  }, 30_000);

  it("init --create", async () => {
    const first = await killedWhileWaiting(`npx lefine init --create "Ali's shop" --languages "tr, de" -d "it's my shop" --no-install --json`);
    approve(first.id);
    const second = await sh(first.rerun);
    expect([second.code, second.err]).toEqual([0, ""]);
    expect(JSON.parse(second.out)).toMatchObject({ ok: true, app: APP.id });
    expect(existsSync(join(folder, "it's my shop", "lefine.ts"))).toBe(true);
    expect(done).toEqual(["strings.apps.create"]);
    // A run of it once more makes no second app.
    expect((await sh(first.rerun)).code).toBe(1);
    expect(done).toEqual(["strings.apps.create"]);
  }, 30_000);

  it("content publish", async () => {
    const first = await killedWhileWaiting("npx lefine content publish ent_hello --yes --json");
    approve(first.id);
    const second = await sh(first.rerun);
    expect([second.code, second.err]).toEqual([0, ""]);
    expect(JSON.parse(second.out)).toMatchObject({ ok: true, published: true });
    expect(done).toEqual(["content.entries.publish"]);
  }, 30_000);

  it("content push: the approval goes to the type that waited, and the next type asks for its own", async () => {
    const label = (slug: string) => ({ slug, labels: { singular: `New ${slug}`, plural: "Many" }, fields: [{ name: "title", type: "text" }] });
    writeFileSync(join(folder, "types.json"), JSON.stringify({ types: [label("post"), label("author")] }));
    const first = await killedWhileWaiting("npx lefine content push -c types.json --yes --json");
    approve(first.id);
    const second = await killedWhileWaiting(first.rerun);
    expect(types).toEqual({ post: "New post", author: "Old author" });
    expect(second.id).not.toBe(first.id);
    approve(second.id);
    const third = await sh(second.rerun);
    expect([third.code, third.err]).toEqual([0, ""]);
    expect(JSON.parse(third.out)).toMatchObject({ ok: true, applied: ["author"] });
    expect(types).toEqual({ post: "New post", author: "New author" });
    expect(done).toEqual(["content.collections.update", "content.collections.update"]);
  }, 30_000);
});

describe("--approval with an id that cannot be one", () => {
  const commands = [
    "strings publish --project app_0123456789abcdef0123456789abcdef --yes",
    "strings unused --project app_0123456789abcdef0123456789abcdef --delete --yes",
    "strings keys delete nav.home --yes",
    "strings languages add de",
    "strings languages remove de --yes",
    "init --create Shop --no-install",
    "content publish ent_hello --yes",
    "content push --yes",
    "run strings.releases.publish",
    "ci trust add acme/web",
  ];
  for (const command of commands)
    it(`${command}: refused before any call`, async () => {
      apps = [APP];
      for (const id of ['""', '" "', "apr_1", `apr_${"A".repeat(32)}`, `"apr_${"a".repeat(32)} "`]) {
        const plain = await sh(`npx lefine ${command} --approval ${id}`);
        expect([plain.code, plain.out]).toEqual([1, ""]);
        expect(plain.err).toContain("--approval needs the id of an approval");
      }
      const json = await sh(`npx lefine ${command} --json --approval=`);
      expect(json.code).toBe(1);
      expect(JSON.parse(json.out)).toMatchObject({ ok: false, code: "ERROR" });
      expect(requests).toEqual([]);
    }, 30_000);

  it("every command with --approval is in the list above", () => {
    const source = readFileSync(CLI, "utf-8");
    expect(source.match(/"--approval <id>"/g)).toHaveLength(commands.length);
  });
});
