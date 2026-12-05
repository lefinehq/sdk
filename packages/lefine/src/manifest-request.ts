import { SDK_VERSION } from "./version.js";

/** The platform fields a manifest request may carry (os, app version, device class, device language). Absent when the app opted out. */
export interface ManifestPlatform {
  os?: string;
  appVersion?: string;
  device?: string;
  locale?: string;
}

export function manifestUrl(base: string, runtime: string, revision?: number, platform?: ManifestPlatform): string {
  const extra = platform
    ? [["os", platform.os], ["app", platform.appVersion], ["dev", platform.device], ["loc", platform.locale]]
        .flatMap(([name, value]) => (value ? [`&${name}=${encodeURIComponent(value.slice(0, 64))}`] : []))
        .join("")
    : "";
  return `${base}/manifest.json?sdk=${runtime}/${SDK_VERSION}&env=${sdkEnvironment()}${Number.isInteger(revision) ? `&rev=${revision}` : ""}${extra}`;
}

// Globals read through globalThis, so a missing one is undefined instead of a ReferenceError.
const g = globalThis as { navigator?: { product?: string; userAgent?: string }; document?: unknown; Bun?: unknown; Deno?: unknown; EdgeRuntime?: unknown };

export function sdkRuntime(): "js" | "react-native" {
  try {
    if (g.navigator?.product === "ReactNative") return "react-native";
  } catch {
    // A host can throw when a global is read.
  }
  return "js";
}

/** Where the SDK runs, for the edge's request counts (#178). Bun and Node are "server"; never throws. */
export function sdkEnvironment(): "browser" | "rn" | "edge" | "server" {
  try {
    if (g.navigator?.product === "ReactNative") return "rn";
    if (g.document) return "browser";
    if (!g.Bun && (g.EdgeRuntime || g.Deno || g.navigator?.userAgent === "Cloudflare-Workers" || (typeof process !== "undefined" && process.env?.NEXT_RUNTIME === "edge"))) return "edge";
  } catch {
    // A host can block reading globals: the default.
  }
  return "server";
}

export async function isUnpublished(status: number, readJson: () => unknown): Promise<boolean> {
  if (status !== 404) return false;
  try {
    const body = await readJson() as { error?: unknown } | null;
    return body?.error === "unpublished";
  } catch {
    return false;
  }
}
