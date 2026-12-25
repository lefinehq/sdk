// How lefine/next reads the edge: through Next's cache with unstable_cache, not fetch's `next` options. Cache
// Components (on in create-next-app 16.4) ignore fetch's cache options, so a `next: { revalidate }` fetch is
// "uncached data" and `next build` stops ("encountered uncached or runtime data during prerendering"). Next 16 keeps
// unstable_cache working with and without Cache Components (docs: migrating-to-cache-components, "unstable_cache:
// no change required"), and revalidateTag(TAG) empties it, so the publish webhook still works.
//
// A versioned file never changes, so a 200 is kept until a webhook; the manifest, and any answer that is not a 200,
// for 60 s (the edge's own max-age). The body is kept as text: the loader checks its sha256.

import { unstable_cache } from "next/cache";
import { clientInfoHeaders } from "../client-info.js";
import { isUnpublished } from "../manifest-request.js";
import { TAG } from "./revalidate.js";

interface Got {
  status: number;
  body: string;
  type: string | null;
  etag: string | null;
}

const VERSIONED = /\/v\/[a-z0-9]{6,12}-[a-z0-9]{4,12}\//;

const MAX_MANIFESTS = 100;
const manifests = new Map<string, Got & { etag: string; revision?: number }>();

const get = async (url: string, etag?: string): Promise<Got> => {
  const res = await fetch(url, { headers: { ...clientInfoHeaders(), ...(etag ? { "If-None-Match": etag } : {}) } });
  return { status: res.status, body: await res.text(), type: res.headers.get("content-type"), etag: res.headers.get("etag") };
};

class NotOk extends Error {
  constructor(readonly got: Got) {
    super(`HTTP ${got.status}`);
  }
}

/**
 * One Next-cached fetch per tag: strings use `lefine-strings`, content `lefine-content`, so a strings release does not
 * empty the content cache and the other way round. `name` keeps their cache keys apart.
 */
export function createNextFetch(tag: string, name: string): typeof fetch {
  // A thrown error is not cached, so a versioned file that is not there yet is asked again (through `minute`).
  const forever = unstable_cache(
    async (url: string) => {
      const got = await get(url);
      if (got.status !== 200) throw new NotOk(got);
      return got;
    },
    [`${name}-file`],
    { tags: [tag], revalidate: false },
  );
  const minute = unstable_cache((url: string) => get(url), [name], { tags: [tag], revalidate: 60 });

  async function cached(url: string): Promise<Got> {
    const manifest = new URL(url);
    if (manifest.pathname.endsWith("/manifest.json")) {
      const revision = manifest.searchParams.get("rev");
      manifest.searchParams.delete("rev");
      // The held revision is telemetry, so it must not create another Next cache entry.
      const getManifest = unstable_cache(
        async (key: string) => {
          const request = new URL(key);
          const held = manifests.get(key);
          const rev = revision ?? held?.revision;
          if (rev !== undefined) request.searchParams.set("rev", String(rev));
          let got = await get(request.href, held?.etag);
          if (got.status === 304 && held) return held;
          if (got.status === 304) got = await get(request.href);
          if (got.status === 304) throw new Error("Lefine manifest returned 304 without a cached body");
          if (got.status === 200 && got.etag && got.body) {
            let revision: number | undefined;
            try {
              const value = JSON.parse(got.body)?.revision;
              if (Number.isInteger(value)) revision = value;
            } catch {
              return got;
            }
            manifests.set(key, { ...got, etag: got.etag, revision });
            if (manifests.size > MAX_MANIFESTS) manifests.delete(manifests.keys().next().value!);
          }
          if (got.status === 404 && await isUnpublished(got.status, () => JSON.parse(got.body))) manifests.delete(key);
          return got;
        },
        [name, "manifest"],
        { tags: [tag], revalidate: 60 },
      );
      return getManifest(manifest.href);
    }
    if (!VERSIONED.test(url)) return minute(url);
    try {
      return await forever(url);
    } catch (err) {
      if (err instanceof NotOk) return minute(url);
      throw err;
    }
  }

  return (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const answer = cached(url).then(
      (got) => new Response(got.body, { status: got.status, headers: { ...(got.type ? { "content-type": got.type } : {}), ...(got.etag ? { etag: got.etag } : {}) } }),
    );
    // The loader's timeout still ends a call that waits too long, even though the cached read cannot be cancelled.
    const signal = init?.signal;
    if (!signal) return answer;
    if (signal.aborted) return Promise.reject(signal.reason);
    return Promise.race([answer, new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))]);
  };
}

/** The strings loader's fetch under Next. */
export const nextFetch: typeof fetch = createNextFetch(TAG, "lefine-edge");
