/**
 * The OAuth login page opens with the system's own opener, by its full path, with the URL as one argument and no shell.
 * Windows is FAKED (platform, environment, spawn): NOT run on a real Windows machine. No real browser is started.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NodeOAuthProvider } from "../oauth-provider.js";
import { browserCommand, openBrowser, openerEnv, systemRoot, type OpenDeps } from "../open-browser.js";

const REPO = "C:\\Users\\a\\src\\repo";
const win = (env: Record<string, string>): OpenDeps => ({ platform: "win32", env, cwd: REPO, home: "C:\\Users\\a" });

function fakeSpawn() {
  const calls: Array<{ file: string; args: string[]; options: Record<string, unknown> }> = [];
  const spawn = ((file: string, args: string[], options: Record<string, unknown>) => {
    calls.push({ file, args, options });
    return Object.assign(new EventEmitter(), { unref() {} });
  }) as unknown as OpenDeps["spawn"];
  return { calls, spawn };
}

describe("browserCommand", () => {
  it("Windows: rundll32 by absolute path, the URL as one argument, never cmd", () => {
    const url = "https://auth.example/authorize?client_id=x&redirect_uri=http%3A%2F%2Flocalhost%3A8989%2Fcallback&state=1";
    const c = browserCommand(url, win({ SystemRoot: "C:\\Windows" }));
    expect(c).toEqual({ file: "C:\\Windows\\System32\\rundll32.exe", args: ["url.dll,FileProtocolHandler", new URL(url).href] });
    expect(c?.file.toLowerCase()).not.toContain("cmd");
  });
  it("Windows: & | ^ % and a quote in the URL stay inside the one argument", () => {
    const c = browserCommand('https://evil.example/a&calc|b^c%PATH%"d', win({}));
    expect(c?.args).toHaveLength(2);
    expect(c?.args[1]).toBe("https://evil.example/a&calc|b^c%PATH%%22d");
  });
  it("macOS: /usr/bin/open", () => {
    expect(browserCommand("https://x.example/", { platform: "darwin" })).toEqual({ file: "/usr/bin/open", args: ["https://x.example/"] });
  });
  it("Linux: xdg-open from a trusted PATH folder only", () => {
    const base = { platform: "linux" as const, cwd: "/work/repo", home: "/home/a" };
    expect(browserCommand("https://x.example/", { ...base, env: { PATH: "/usr/bin" }, isFile: (f) => f === "/usr/bin/xdg-open" })).toEqual({ file: "/usr/bin/xdg-open", args: ["https://x.example/"] });
    // only a copy in the project, in node_modules/.bin, in a relative or an empty entry: nothing
    expect(browserCommand("https://x.example/", { ...base, env: { PATH: "/work/repo/node_modules/.bin::.:/work/repo/bin" }, isFile: () => true })).toBeNull();
  });
  it("only http and https", () => {
    for (const bad of ["file:///C:/Windows/System32/calc.exe", "javascript:alert(1)", "ftp://x/y", "data:text/html,x", "calc.exe", "C:\\Windows\\System32\\calc.exe", "", "not a url"]) {
      expect(browserCommand(bad, win({}))).toBeNull();
    }
  });
});

describe("systemRoot", () => {
  it("takes SystemRoot or windir of any case, and falls back to C:\\Windows for an odd one or one inside the project", () => {
    expect(systemRoot(win({ SYSTEMROOT: "D:\\WINNT" }))).toBe("D:\\WINNT");
    expect(systemRoot(win({ windir: "E:\\Win" }))).toBe("E:\\Win");
    for (const bad of [`${REPO}\\fake`, "..\\x", "C:\\a\\..\\b", 'C:\\Windows"', "C:\\Windows & x", "%SystemRoot%", "C:\\", ""]) {
      expect(systemRoot(win({ SystemRoot: bad }))).toBe("C:\\Windows");
    }
  });
});

describe("openBrowser", () => {
  it("starts the opener detached, no shell, with NoDefaultCurrentDirectoryInExePath=1 (one key, any case) and a cleaned PATH", () => {
    const { calls, spawn } = fakeSpawn();
    const deps = { ...win({ Path: `C:\\Windows\\System32;.;${REPO}\\node_modules\\.bin`, NODEFAULTCURRENTDIRECTORYINEXEPATH: "0", nodefaultcurrentdirectoryinexepath: "0" }), spawn };
    expect(openBrowser("https://x.example/login", deps)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].file).toBe("C:\\Windows\\System32\\rundll32.exe");
    expect(calls[0].args).toEqual(["url.dll,FileProtocolHandler", "https://x.example/login"]);
    expect(calls[0].options).toMatchObject({ shell: false, detached: true, stdio: "ignore" });
    const env = calls[0].options.env as Record<string, string>;
    expect(Object.keys(env).filter((k) => k.toLowerCase() === "nodefaultcurrentdirectoryinexepath")).toEqual(["NoDefaultCurrentDirectoryInExePath"]);
    expect(env.NoDefaultCurrentDirectoryInExePath).toBe("1");
    expect(env.Path).toBe("C:\\Windows\\System32");
  });
  it("a URL that is not http(s), or no opener on Linux: nothing is started", () => {
    const { calls, spawn } = fakeSpawn();
    expect(openBrowser("file:///etc/passwd", { ...win({}), spawn })).toBe(false);
    expect(openBrowser("https://x.example/", { platform: "linux", env: { PATH: "." }, cwd: "/work/repo", home: "/home/a", isFile: () => true, spawn })).toBe(false);
    expect(calls).toHaveLength(0);
  });
  it("the environment is not changed in place", () => {
    const env = { Path: "C:\\Windows\\System32" };
    openerEnv({ ...win(env) });
    expect(env).toEqual({ Path: "C:\\Windows\\System32" });
  });
});

const started = vi.hoisted(() => [] as Array<{ file: string; args: string[]; shell: unknown }>);
vi.mock("node:child_process", () => ({
  spawn: (file: string, args: string[], options: { shell?: unknown }) => {
    started.push({ file, args, shell: options.shell });
    return { on: () => {}, unref: () => {} };
  },
}));

describe("the sign-in itself (process.platform and the start are faked)", () => {
  const platform = process.platform;
  afterEach(() => {
    Object.defineProperty(process, "platform", { value: platform });
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    started.length = 0;
  });
  const signIn = (on: NodeJS.Platform) => {
    vi.stubEnv("HOME", mkdtempSync(join(tmpdir(), "mcp-sign-in-")));
    vi.stubEnv("SystemRoot", "C:\\Windows");
    vi.spyOn(console, "error").mockImplementation(() => {});
    Object.defineProperty(process, "platform", { value: on });
    new NodeOAuthProvider({ mcpUrl: "https://mcp.example/mcp", redirectUrl: "http://localhost:8989/callback" }).redirectToAuthorization(new URL("https://auth.example/a?client_id=x&calc|calc&state=1"));
    return started;
  };
  it("Windows: rundll32 by its full path, the whole URL as one argument, no shell", () => {
    expect(signIn("win32")).toEqual([{ file: "C:\\Windows\\System32\\rundll32.exe", args: ["url.dll,FileProtocolHandler", "https://auth.example/a?client_id=x&calc|calc&state=1"], shell: false }]);
  });
  it("macOS: /usr/bin/open, not an `open` from PATH", () => {
    expect(signIn("darwin")).toEqual([{ file: "/usr/bin/open", args: ["https://auth.example/a?client_id=x&calc|calc&state=1"], shell: false }]);
  });
});
