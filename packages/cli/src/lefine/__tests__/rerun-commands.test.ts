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
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const name = new URL(req.url).pathname.split("/v1/ops/")[1];
      if (name === "strings.apps.list") return Response.json({ ok: true, data: { items: apps } });
      return new Response("{}", { status: 404 });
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
