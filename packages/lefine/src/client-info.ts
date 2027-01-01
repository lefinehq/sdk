import { SDK_VERSION } from "./version.js";

/** Where the SDK runs, as the label in `X-Client-Info`. Finer than `sdkEnvironment()`: it names the runtime, not the class. */
export type ClientRuntime = "react-native" | "browser" | "bun" | "deno" | "workers" | "edge" | "node" | "unknown";

type Globals = {
  navigator?: { product?: string; userAgent?: string };
  document?: unknown;
  Bun?: unknown;
  Deno?: unknown;
  EdgeRuntime?: unknown;
};

export function clientRuntime(): ClientRuntime {
  const g = globalThis as Globals;
  try {
    if (g.navigator?.product === "ReactNative") return "react-native";
    if (g.document) return "browser";
    if (g.Bun) return "bun";
    if (g.Deno) return "deno";
    if (g.navigator?.userAgent === "Cloudflare-Workers") return "workers";
    if (g.EdgeRuntime || (typeof process !== "undefined" && process.env?.NEXT_RUNTIME === "edge")) return "edge";
    if (typeof process !== "undefined" && process.versions?.node) return "node";
  } catch {
    // A host can throw when a global is read.
  }
  return "unknown";
}

/** `lefine/0.12.0 (node)`. The version comes from version.ts, which the build writes from package.json. */
export function clientInfo(): string {
  return `lefine/${SDK_VERSION} (${clientRuntime()})`;
}

/**
 * Headers that say which SDK is calling. A browser sends none: a custom header on a cross-origin request needs a CORS
 * preflight (one extra round trip before the first text), and the manifest already carries `?sdk=`. Servers, edge
 * runtimes and React Native have no CORS, so they send the header on every request.
 */
export function clientInfoHeaders(): Record<string, string> {
  return clientRuntime() === "browser" ? {} : { "X-Client-Info": clientInfo() };
}
