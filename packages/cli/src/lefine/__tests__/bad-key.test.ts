/**
 * A key that cannot go in a header (a line break in the middle of a paste) must not be printed: fetch puts the whole
 * header value in its error text. Child processes, so stdout and stderr are what a person or a CI log gets.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createOpClient, getMe } from "../client.js";
import { findActions } from "../actions-commands.js";
import { forgetTradedKeys, githubActionsAuth } from "../github-oidc.js";

const SRC = join(import.meta.dir, "..", "..");
const HEAD = "lfn_standinhead";
const TAIL = "standintail99";
const BROKEN = `${HEAD}\n${TAIL}`;
const GOOD = "lfn_standin_good_key";

let root: string;
let server: ReturnType<typeof Bun.serve>;
let origin: string;
const seen: Array<string | null> = [];

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "lefine-bad-key-"));
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      // Not the CLI, which never sends HEAD: some terminals probe every new local port.
      if (req.method === "HEAD") return new Response(null);
      seen.push(req.headers.get("authorization"));
      return Response.json({ user: { email: "a@example.com" }, workspace: { id: "w", slug: "acme", name: "Acme" }, scopes: [], apps: null });
    },
  });
  origin = `http://127.0.0.1:${server.port}`;
});
afterAll(() => {
  server.stop(true);
  rmSync(root, { recursive: true, force: true });
});

let n = 0;
async function cli(args: string[], opts: { env?: Record<string, string>; saved?: string; entry?: string } = {}) {
  const home = join(root, `home-${n++}`);
  mkdirSync(join(home, ".lefine"), { recursive: true });
  if (opts.saved) writeFileSync(join(home, ".lefine", "credentials.json"), JSON.stringify({ token: opts.saved, apiUrl: origin, workspace: { id: "w", slug: "acme", name: "Acme" }, scopes: [], savedAt: "2026-01-01T00:00:00.000Z" }));
  const proc = Bun.spawn([process.execPath, "--no-env-file", join(SRC, opts.entry ?? "lefine.ts"), ...args], {
    cwd: home,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: { HOME: home, USERPROFILE: home, LEFINE_HOME: join(home, ".lefine"), PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, LEFINE_API_URL: origin, LEFINE_CDN_URL: origin, LEFINE_NO_BROWSER: "1", CI: "1", ...opts.env },
  });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { out, err, code };
}

const noKey = (r: { out: string; err: string }) => {
  for (const text of [r.out, r.err]) {
    expect(text).not.toContain(HEAD);
    expect(text).not.toContain(TAIL);
  }
};

describe("a key a header cannot hold is refused before any call, and never printed", () => {
  const commands = [["whoami"], ["apps"], ["init"], ["strings", "publish", "--project", "app_0123456789abcdef0123456789abcdef", "--yes"], ["content", "projects"], ["content", "publish", "entry_1", "--yes"], ["actions", "publish"], ["run", "strings.apps.list"]];
  for (const args of commands)
    for (const json of [false, true])
      it(`${args.join(" ")}${json ? " --json" : ""}`, async () => {
        const before = seen.length;
        const r = await cli([...args, ...(json ? ["--json"] : [])], { env: { LEFINE_TOKEN: BROKEN } });
        noKey(r);
        expect(r.code).toBe(1);
        expect(seen.length).toBe(before);
        const said = json ? JSON.parse(r.out).error : r.err;
        expect(said).toContain("LEFINE_TOKEN");
        expect(said).toContain("line break");
        if (json) expect(JSON.parse(r.out).ok).toBe(false);
      });

  it("login --token, and a saved key", async () => {
    const before = seen.length;
    for (const json of [[], ["--json"]]) {
      const typed = await cli(["login", "--token", BROKEN, ...json]);
      noKey(typed);
      expect(typed.code).toBe(1);
      expect(typed.out + typed.err).toContain("--token");
      const saved = await cli(["whoami", ...json], { saved: BROKEN });
      noKey(saved);
      expect(saved.code).toBe(1);
      expect(saved.out + saved.err).toContain("lefine login");
    }
    expect(seen.length).toBe(before);
  });

  it("the MCP servers", async () => {
    for (const [entry, args] of [["lefine.ts", ["mcp"]], ["lefine-mcp.ts", []]] as const) {
      const r = await cli([...args], { entry, env: { LEFINE_TOKEN: BROKEN } });
      noKey(r);
      expect(r.out).toBe("");
      expect(r.err).toContain("LEFINE_TOKEN");
      expect(r.err).not.toContain("credentials.ts");
    }
  });

  it("other characters: a control character, a letter outside ASCII, a space, only spaces", async () => {
    // (no NUL: an environment variable cannot hold one)
    for (const bad of [`${HEAD}\u0007${TAIL}`, `${HEAD}€${TAIL}`, `${HEAD} ${TAIL}`, "  "]) {
      const r = await cli(["whoami", "--json"], { env: { LEFINE_TOKEN: bad } });
      noKey(r);
      expect(r.code).toBe(1);
      expect(JSON.parse(r.out).error).toContain("LEFINE_TOKEN");
    }
  });

  it("spaces and line breaks around a good key are taken off", async () => {
    const env = await cli(["whoami", "--json"], { env: { LEFINE_TOKEN: `  ${GOOD}\r\n` } });
    expect(env.code).toBe(0);
    expect(seen.at(-1)).toBe(`Bearer ${GOOD}`);
    const login = await cli(["login", "--token", `${GOOD}\n`, "--json"]);
    expect(login.code).toBe(0);
    expect(seen.at(-1)).toBe(`Bearer ${GOOD}`);
  });
});

describe("a network error never carries the key", () => {
  // What Node, Bun and an HTTP proxy put in their messages.
  const errors = [`Headers.append: "Bearer ${BROKEN}" is an invalid header value.`, `Header '14' has invalid value: 'Bearer ${BROKEN}'`, `proxy refused (sent authorization: bearer ${BROKEN})`];
  const real = globalThis.fetch;
  const failing = (message: string) => (async () => Promise.reject(new TypeError(message))) as unknown as typeof fetch;
  const messageOf = (p: Promise<unknown>) => p.then(() => "no error", (e: Error) => e.message);

  for (const message of errors)
    it(message.slice(0, 24), async () => {
      globalThis.fetch = failing(message);
      try {
        const ops = createOpClient("http://api.example", BROKEN);
        const texts = [
          await messageOf(ops.callOp("strings.apps.list")),
          await messageOf(ops.approvalStatus("apr_1")),
          await messageOf(getMe("http://api.example", BROKEN)),
          await messageOf(findActions({ token: BROKEN, apiUrl: "http://api.example" }, {}, failing(message))),
        ];
        for (const text of texts) {
          expect(text).not.toBe("no error");
          expect(text).not.toContain(HEAD);
          expect(text).not.toContain(TAIL);
        }
      } finally {
        globalThis.fetch = real;
      }
    });

  it("an ordinary network error keeps its words", async () => {
    globalThis.fetch = failing("connect ECONNREFUSED 127.0.0.1:9");
    try {
      expect(await messageOf(getMe("http://api.example", GOOD))).toBe("connect ECONNREFUSED 127.0.0.1:9");
    } finally {
      globalThis.fetch = real;
    }
  });

  it("GitHub sign-in: neither GitHub's request token nor the token for Lefine", async () => {
    forgetTradedKeys();
    const env = { GITHUB_ACTIONS: "true", ACTIONS_ID_TOKEN_REQUEST_URL: "https://github.example/token", ACTIONS_ID_TOKEN_REQUEST_TOKEN: BROKEN } as NodeJS.ProcessEnv;
    const first = await messageOf(githubActionsAuth("app_x", {}, { env, fetch: failing(errors[0]!) }));
    expect(first).toContain("id-token: write");
    let call = 0;
    const second = await messageOf(githubActionsAuth("app_x", {}, { env, fetch: async () => (call++ === 0 ? Response.json({ value: BROKEN }) : Promise.reject(new Error(`could not send ${BROKEN}`))) }));
    const traded = await messageOf(githubActionsAuth("app_x", {}, { env, fetch: async (url) => Response.json(url.includes("/oidc/") ? { access_token: BROKEN, expires_in: 900 } : { value: "jwt" }) }));
    expect(traded).not.toBe("no error");
    for (const text of [first, second, traded]) {
      expect(text).not.toContain(HEAD);
      expect(text).not.toContain(TAIL);
    }
  });
});
