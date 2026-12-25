import { createHash } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clientInfoHeaders } from "../../client-info.js";

const INFO = clientInfoHeaders();

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  usePathname: () => "/de/pricing",
}));
/** Next's cache in memory, keyed like unstable_cache (key parts + arguments); records each cache's options. */
const caches: Array<{ keyParts: string[]; options: { tags?: string[]; revalidate?: number | false } }> = [];
const store = new Map<string, unknown>();
vi.mock("next/cache", () => ({
  revalidateTag: () => store.clear(),
  unstable_cache: (fn: (...a: unknown[]) => Promise<unknown>, keyParts: string[], options: { tags?: string[]; revalidate?: number | false }) => {
    caches.push({ keyParts, options });
    return async (...args: unknown[]) => {
      const key = JSON.stringify([keyParts, args]);
      if (!store.has(key)) store.set(key, await fn(...args)); // a thrown error is not kept, as in Next
      return store.get(key);
    };
  },
}));
const { createLefine } = await import("../index.js");
const { createNextFetch } = await import("../fetch.js");
const { compileMessages } = await import("../../strings/compile.js");
const { flightRender } = await import("./flight.js");

const APP = "app_0123456789abcdef0123456789abcdef";
const V = "mh3k2lc0-a1b2c3d4";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const TEXTS: Record<string, string> = {
  en: JSON.stringify({ home: { title: "Hello {name}" }, nav: { pricing: "Pricing" }, admin: { secret: "x" } }),
  de: JSON.stringify({ home: { title: "Hallo {name}" }, nav: { pricing: "Preise" }, admin: { secret: "x" } }),
};

let n = 0;
/** A Lefine edge for one app id; `ir` serves messages.ir.json too. Records each request's Next cache options. */
function edge(ir = false, extra: Partial<Parameters<typeof createLefine>[0]> = {}) {
  const app = `${APP.slice(0, -2)}${String(++n).padStart(2, "0")}`; // a fresh app per test: the loader caches per app
  let manifestError: string | undefined;
  const seen: Array<{ path: string; sdk: string | null; env: string | null; rev: string | null; next: unknown; headers?: Record<string, string> }> = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit & { next?: unknown }) => {
    const { pathname: path, searchParams } = new URL(String(input));
    seen.push({ path, sdk: searchParams.get("sdk"), env: searchParams.get("env"), rev: searchParams.get("rev"), next: init?.next, headers: init?.headers as Record<string, string> });
    if (path === `/${app}/manifest.json`) {
      if (manifestError) return new Response(manifestError, { status: 404 });
      if (new Headers(init?.headers).get("If-None-Match") === '"m1"') return new Response(null, { status: 304 });
      const files = Object.fromEntries(Object.entries(TEXTS).map(([lc, body]) => [lc, { version: V, sha256: sha(body), keyCount: 3, ...(ir ? { ir: true } : {}) }]));
      return Response.json({ schema: 2, revision: 1, languages: [{ code: "en" }, { code: "de" }], files }, { headers: { etag: '"m1"' } });
    }
    const m = /\/v\/[^/]+\/([^/]+)\/(translations|messages\.ir)\.json$/.exec(path);
    if (m && m[2] === "translations") return new Response(TEXTS[m[1]!]);
    if (m && ir) return Response.json({ format: 1, sha256: sha(TEXTS[m[1]!]!), messages: { ...compileMessages(JSON.parse(TEXTS[m[1]!]!)), home: { title: "from IR" } } });
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { lefine: createLefine({ project: app, locales: ["en", "de"], defaultLocale: "en", cdn: "https://cdn.test", ...extra }), seen, setManifestError: (body?: string) => { manifestError = body; } };
}

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("createLefine", () => {
  it("getStrings reads the app id path, compiles on the server, and tags every fetch for the webhook", async () => {
    const { lefine, seen } = edge();
    const t = await lefine.getStrings("de", "home");
    expect(t("title", { name: "Ada" })).toBe("Hallo Ada");
    // The manifest, then the texts; no compiled file is asked for, since this manifest lists none.
    expect(seen.map((s) => s.path.split("/").pop())).toEqual(["manifest.json", "translations.json"]);
    // Through unstable_cache (Cache Components ignore fetch's own cache options): the manifest kept 60 s, a
    // versioned file until a webhook, both tagged for it.
    expect(seen[0]?.sdk).toMatch(/^next\//);
    expect(seen[1]?.sdk).toBeNull();
    expect(seen.map((s) => s.env)).toEqual(["server", null]);
    expect(caches.map((c) => c.options)).toEqual([
      { tags: ["lefine-strings"], revalidate: false },
      { tags: ["lefine-strings"], revalidate: 60 },
      { tags: ["lefine-strings"], revalidate: 60 },
    ]);
    for (const s of seen) expect(s.next).toBeUndefined();
  });

  it("revalidates after Next cache expiry and reuses the body on 304", async () => {
    const { lefine, seen } = edge();
    await lefine.getStrings("de", "home");
    await lefine.getStrings("de", "home");
    const manifests = seen.filter((s) => s.path.endsWith("/manifest.json"));
    expect(manifests.length).toBe(1);
    expect(manifests[0]?.headers).toEqual(INFO);

    store.clear();
    const t = await lefine.getStrings("de", "home");
    expect(t("title", { name: "Ada" })).toBe("Hallo Ada");
    const refreshed = seen.filter((s) => s.path.endsWith("/manifest.json"));
    expect(refreshed).toHaveLength(2);
    expect(refreshed.map((s) => s.env)).toEqual(["server", "server"]);
    expect(refreshed[1]?.headers).toEqual({ ...INFO, "If-None-Match": '"m1"' });
    expect(refreshed[1]?.rev).toBe("1");
  });

  it("shares the Next manifest cache across revisions in the same environment", async () => {
    const fetch = vi.fn(async () => Response.json({ revision: 7 }));
    globalThis.fetch = fetch;
    const cachedFetch = createNextFetch("test", "manifest-cache-env");
    const url = "https://cdn.test/app/manifest.json?sdk=next%2F0.12.0&env=server";

    await cachedFetch(`${url}&rev=6`);
    await cachedFetch(`${url}&rev=7`);

    expect(fetch).toHaveBeenCalledExactlyOnceWith(`${url}&rev=6`, { headers: INFO });
  });

  it("clears the conditional entry on unpublish and falls back to the key", async () => {
    const { lefine, seen, setManifestError } = edge();
    expect((await lefine.getStrings("de", "home"))("title", { name: "Ada" })).toBe("Hallo Ada");
    setManifestError('{"error":"unpublished","revision":2}');
    store.clear();
    expect((await lefine.getStrings("de", "home"))("title")).toBe("home.title");

    setManifestError();
    store.clear();
    expect((await lefine.getStrings("de", "home"))("title", { name: "Ada" })).toBe("Hallo Ada");
    const manifests = seen.filter((s) => s.path.endsWith("/manifest.json"));
    expect(manifests[2]?.headers).toEqual(INFO);
    expect(manifests[2]?.rev).toBeNull();
  });

  it("downloads each language once, even when the edge lists a compiled file: the texts are compiled here", async () => {
    const { lefine, seen } = edge(true);
    expect((await lefine.getStrings("en", "home"))("title", { name: "Ada" })).toBe("Hello Ada");
    expect(seen.map((r) => r.path).filter((path) => path.includes("/v/"))).toEqual([`/${seen[0]!.path.split("/")[1]}/v/${V}/en/translations.json`]);
  });

  it("an unknown locale is a 404 page", async () => {
    const { lefine } = edge();
    await expect(lefine.getStrings("fr")).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("Provider sends only the namespaces it names; Link keeps or switches the locale", async () => {
    const { lefine } = edge();
    const { useStrings } = await import("../../react/index.js");
    const { Link } = await import("../link.js");
    const { createElement: h } = await import("react");
    function Nav() {
      const t = useStrings("nav");
      return h("nav", null, h(Link, { href: "/pricing" }, t("pricing")), h(Link, { locale: "en" }, "English"));
    }
    const element = await lefine.Provider({ locale: "de", namespaces: ["nav"], children: h(Nav) });
    expect(Object.keys((element.props as { messages: object }).messages)).toEqual(["nav"]);
    expect(renderToStaticMarkup(element)).toBe('<nav><a href="/de/pricing">Preise</a><a hrefLang="en" href="/en/pricing">English</a></nav>');
  });

  it("what Provider hands the Client Component survives React Flight, on the compile path and the IR path (audit #2)", async () => {
    for (const ir of [false, true]) {
      const { lefine } = edge(ir);
      const element = await lefine.Provider({ locale: "de", namespaces: ["home", "nav"] });
      const { children: _none, ...props } = element.props as Record<string, unknown>;
      expect((await flightRender(props)).errors).toEqual([]);
    }
  });

  it("timeZone, formats and onError reach getStrings; Provider sends timeZone and formats to the client (audit #7)", async () => {
    const errors: string[] = [];
    const { lefine } = edge(false, {
      timeZone: "Asia/Tokyo",
      formats: { number: { money: { style: "currency", currency: "EUR" } } },
      onError: (e) => void errors.push(`${e.code}:${e.name}`),
    });
    const t = await lefine.getStrings("en", "home");
    expect(t("missing" as never)).toBe("home.missing");
    expect(errors).toEqual(["MISSING_MESSAGE:home.missing"]);
    const element = await lefine.Provider({ locale: "en", namespaces: ["nav"] });
    expect(element.props).toMatchObject({ timeZone: "Asia/Tokyo", formats: { number: { money: { style: "currency", currency: "EUR" } } } });
    expect(() => createLefine({ project: APP, locales: ["en"], defaultLocale: "en", timeZone: "Mars/Base" })).toThrow('timeZone "Mars/Base"');
  });

  it("outside production a missing key says once what to do (Do next 7, dev-time hook)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { lefine } = edge();
    const t = await lefine.getStrings("de", "home");
    t("nope" as never);
    t("nope" as never);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('no text for "home.nope" in de. Add the key in Lefine');
    warn.mockRestore();
  });

  it("t.rich keys its elements on the server and in nested tags, so React does not warn (audit #8)", async () => {
    const { createElement: h } = await import("react");
    const { createTranslator } = await import("../../strings/translator.js");
    const { keyed } = await import("../../react/keyed.js");
    const rich = keyed(createTranslator({ locale: "en", messages: compileMessages({ a: { x: "<b>one <i>two</i> three</b> and <i>four</i>" } }) }));
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    const html = renderToStaticMarkup(h("p", null, rich.rich("a.x", { b: (c: unknown) => h("b", null, c as never), i: (c: unknown) => h("i", null, c as never) }) as never));
    expect(html).toBe("<p><b>one <i>two</i> three</b> and <i>four</i></p>");
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("alternates: canonical, every locale and x-default", () => {
    const { lefine } = edge();
    expect(lefine.alternates("de", "/pricing")).toEqual({ canonical: "/de/pricing", languages: { en: "/en/pricing", de: "/de/pricing", "x-default": "/en/pricing" } });
  });

  it("refuses a name for project and a defaultLocale outside locales, saying what to do", () => {
    expect(() => createLefine({ project: "acme/web", locales: ["en"], defaultLocale: "en" })).toThrow("App id");
    expect(() => createLefine({ project: APP, locales: ["en"], defaultLocale: "de" })).toThrow('defaultLocale "de" is not in locales');
  });
});

describe("createLefine with the edge down (next build with the CDN away)", () => {
  it("serves the snapshot with one warning; without one, fails with the one error that says what to do", async () => {
    const { createSnapshot } = await import("../../server/index.js");
    edge();
    const app = `${APP.slice(0, -2)}${String(n).padStart(2, "0")}`; // the app id edge() just served
    const snapshot = await createSnapshot({ project: app, cdn: "https://cdn.test" });
    store.clear();
    globalThis.fetch = (async () => {
      throw new TypeError("fetch failed", { cause: Object.assign(new Error("getaddrinfo ENOTFOUND cdn.test"), { code: "ENOTFOUND" }) });
    }) as typeof fetch;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const withSnapshot = createLefine({ project: app, locales: ["en", "de"], defaultLocale: "en", cdn: "https://cdn.test", snapshot });
      for (const locale of ["de", "en", "de"]) expect((await withSnapshot.getStrings(locale, "nav"))("pricing")).toBe(locale === "de" ? "Preise" : "Pricing");
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toContain("ENOTFOUND");

      store.clear();
      const bare = createLefine({ project: app, locales: ["en", "de"], defaultLocale: "en", cdn: "https://cdn.test" });
      await expect(bare.getStrings("de", "nav")).rejects.toThrow(/cannot get the manifest .*ENOTFOUND.*npx lefine strings snapshot/);
    } finally {
      warn.mockRestore();
    }
  });
});
