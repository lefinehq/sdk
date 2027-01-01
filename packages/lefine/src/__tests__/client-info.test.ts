import { afterEach, describe, expect, it, vi } from "vitest";
import { clientInfo, clientInfoHeaders, clientRuntime } from "../client-info.js";
import { SDK_VERSION } from "../version.js";
import pkg from "../../package.json" with { type: "json" };
import { createStringsLoader } from "../strings/loader.js";

afterEach(() => vi.unstubAllGlobals());

describe("client info", () => {
  it("version.ts matches package.json (the build rewrites it; the checkout must not lag)", () => {
    expect(SDK_VERSION).toBe(pkg.version);
  });

  it("names the runtime", () => {
    expect(clientRuntime()).toBe("node");
    vi.stubGlobal("document", {});
    expect(clientRuntime()).toBe("browser");
    vi.unstubAllGlobals();
    vi.stubGlobal("Bun", {});
    expect(clientRuntime()).toBe("bun");
    vi.unstubAllGlobals();
    vi.stubGlobal("Deno", {});
    expect(clientRuntime()).toBe("deno");
    vi.unstubAllGlobals();
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
    expect(clientRuntime()).toBe("workers");
    vi.stubGlobal("navigator", { product: "ReactNative" });
    expect(clientRuntime()).toBe("react-native");
    vi.unstubAllGlobals();
    vi.stubGlobal("EdgeRuntime", "edge-runtime");
    expect(clientRuntime()).toBe("edge");
  });

  it("formats lefine/<version> (<runtime>)", () => {
    expect(clientInfo()).toBe(`lefine/${SDK_VERSION} (node)`);
  });

  it("sends the header on servers, never in a browser (no CORS preflight)", () => {
    expect(clientInfoHeaders()).toEqual({ "X-Client-Info": `lefine/${SDK_VERSION} (node)` });
    vi.stubGlobal("document", {});
    expect(clientInfoHeaders()).toEqual({});
  });

  it("the strings loader carries it on its requests", async () => {
    const seen: Array<Record<string, string>> = [];
    const loader = createStringsLoader({
      project: "app_abc123",
      fetch: async (_url, init) => {
        seen.push(init?.headers as Record<string, string>);
        return new Response("{}", { status: 500 });
      },
    });
    await loader.manifest().catch(() => undefined);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]?.["X-Client-Info"]).toBe(`lefine/${SDK_VERSION} (node)`);
  });
});
