import { SDK_VERSION } from "./version.js";

export function manifestUrl(base: string, runtime: string, revision?: number): string {
  return `${base}/manifest.json?sdk=${runtime}/${SDK_VERSION}${Number.isInteger(revision) ? `&rev=${revision}` : ""}`;
}

export function sdkRuntime(): "js" | "react-native" {
  return globalThis.navigator?.product === "ReactNative" ? "react-native" : "js";
}
