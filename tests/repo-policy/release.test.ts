import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { RELEASE_GROUPS, type ReleaseGroup, digests, distTag, failedDeps, inGroup, notInstallable, NPM_WAIT, type Pkg, privateDeps, promisedFiles, publishOrder, readOptions, readPackages, release, sha256sums, staleWorkspaceRanges, type World } from "../../scripts/release.ts";

const REPO = resolve(__dirname, "../..");

describe("scripts/release.ts", () => {
  const released = (group: ReleaseGroup) => readPackages(REPO).filter((p) => inGroup(group, p)).map((p) => p.name).sort();

  it("a Lefine release has only Lefine packages, a Better release only the two that have a trusted publisher", () => {
    expect(released("lefine")).toEqual(["@lefine/cli", "@lefine/mcp", "lefine"]);
    expect(released("better")).toEqual(["@better-i18n/cli", "@better-i18n/mcp"]);
    for (const name of ["@better-i18n/core", "@better-i18n/mcp-types", "@better-i18n/mcp-content", "@better-i18n/cli-x", "lefine-evil", "@lefinex/a", "x/lefine"]) {
      for (const group of Object.keys(RELEASE_GROUPS) as ReleaseGroup[]) expect(inGroup(group, { name }), `${name} in ${group}`).toBe(false);
    }
  });

  it("releases Lefine when no group is named, and Better only by its name", () => {
    expect(readOptions([])).toEqual({ group: "lefine", dry: false });
    expect(readOptions(["--packages", "lefine", "--out", "a"])).toEqual({ group: "lefine", dry: false, out: "a" });
    expect(readOptions(["--packages", "better", "--dry-run"])).toEqual({ group: "better", dry: true });
  });

  it("stops at an option or a group it does not know, so a typo is never a real release", () => {
    for (const bad of [["--dryrun"], ["--dry-run=true"], ["--include-better"], ["better"], ["--packages"], ["--packages", ""], ["--packages", "all"], ["--packages", "toString"], ["--packages", "--dry-run"], ["--out"], ["--out", "--dry-run"]]) {
      expect(() => readOptions(bad), bad.join(" ")).toThrow();
    }
  });

  it("publishes a package after the workspace packages it depends on", () => {
    const order = publishOrder(readPackages(REPO)).map((p) => p.name);
    for (const dependent of ["@better-i18n/next", "@better-i18n/use-intl", "@better-i18n/expo", "@better-i18n/remix", "@better-i18n/server", "@better-i18n/vite"]) {
      expect(order.indexOf("@better-i18n/core"), dependent).toBeLessThan(order.indexOf(dependent));
    }
  });

  it("refuses a package that depends on a private one", () => {
    const all = readPackages(REPO, true).map((p) => (p.name === "lefine" ? { ...p, private: true } : p));
    const mcp = all.find((p) => p.name === "@lefine/mcp")!;
    expect(privateDeps(mcp, all)).toEqual(["lefine"]);
  });

  it("@better-i18n/mcp needs a package that is private here: fine while npm has a version in its range, refused when not", () => {
    const all = readPackages(REPO, true);
    const mcp = all.find((p) => p.name === "@better-i18n/mcp")!;
    expect(privateDeps(mcp, all)).toEqual(["@better-i18n/mcp-types"]);
    const range = mcp.dependencies!["@better-i18n/mcp-types"]!;
    const asked: string[] = [];
    const npm = (has: boolean) => (name: string, r: string) => (asked.push(`${name}@${r}`), has);
    expect(notInstallable(JSON.stringify(mcp), all, npm(true))).toEqual([]);
    expect(notInstallable(JSON.stringify(mcp), all, npm(false))).toEqual([`@better-i18n/mcp-types ${range}`]);
    // Only the private one is a question for npm, with the range a customer's npm would use.
    expect(new Set(asked)).toEqual(new Set([`@better-i18n/mcp-types@${range}`]));
  });

  it("lefine is public (on npm since 0.1.0, 2026-10-29), goes before @lefine/mcp, which depends on it, and its bin is checked", () => {
    const all = readPackages(REPO, true);
    expect(all.find((p) => p.name === "lefine")?.private).toBeFalsy();
    expect(privateDeps(all.find((p) => p.name === "@lefine/mcp")!, all)).toEqual([]);
    const order = publishOrder(readPackages(REPO)).map((p) => p.name);
    expect(order.indexOf("lefine")).toBeLessThan(order.indexOf("@lefine/mcp"));
    const lefine = all.find((p) => p.name === "lefine")!;
    expect(promisedFiles(lefine)).toContain("./dist/cli.js");
    expect(promisedFiles(all.find((p) => p.name === "@lefine/mcp")!)).toContain("./bin/lefine-mcp.js");
  });

  it("checks every file package.json points at", () => {
    expect(
      promisedFiles({
        dir: "",
        name: "x",
        version: "1.0.0",
        main: "dist/index.js",
        types: "./dist/index.d.ts",
        exports: { ".": { types: "./dist/index.d.ts", default: "./dist/index.js" }, "./next": "./dist/next.js", "./package.json": "./package.json", "./*": "./dist/*.js" },
      }).sort(),
    ).toEqual(["./dist/index.d.ts", "./dist/index.js", "./dist/next.js"]);
  });

  it("records the tarball's sha256 and the sha512 integrity npm reports as dist.integrity", () => {
    const file = join(mkdtempSync(join(tmpdir(), "release-test-")), "x-1.0.0.tgz");
    writeFileSync(file, "tarball bytes");
    const d = digests(file);
    expect(d.sha256).toBe(createHash("sha256").update("tarball bytes").digest("hex"));
    expect(d.integrity).toBe(`sha512-${createHash("sha512").update("tarball bytes").digest("base64")}`);
    expect(sha256sums([{ name: "x", version: "1.0.0", tarball: "x-1.0.0.tgz", ...d, result: "published" }])).toBe(`${d.sha256}  x-1.0.0.tgz\n`);
  });

  it("every published package names this repo, as npm trusted publishing requires", () => {
    for (const p of readPackages(REPO)) {
      const repo = (p as { repository?: { url?: string } }).repository;
      expect(repo?.url, p.name).toBe("git+https://github.com/lefinehq/sdk.git");
    }
  });
});

describe("scripts/release.ts: stale workspace ranges", () => {
  const all = readPackages(REPO, true);
  const mcp = all.find((p) => p.name === "@lefine/mcp")!;
  const lefine = all.find((p) => p.name === "lefine")!;
  const manifest = (range: string) => JSON.stringify({ name: mcp.name, dependencies: { lefine: range } });

  it("the source really uses workspace: for lefine", () => {
    expect(mcp.dependencies?.lefine).toMatch(/^workspace:/);
  });
  it("accepts the current version (^, ~ or exact)", () => {
    for (const r of [`^${lefine.version}`, `~${lefine.version}`, lefine.version]) expect(staleWorkspaceRanges(mcp, manifest(r), all), r).toEqual([]);
  });
  it("refuses an old range from a stale lockfile, with the package and both versions", () => {
    const bad = staleWorkspaceRanges(mcp, manifest("^0.10.0"), all);
    expect(bad).toHaveLength(1);
    expect(bad[0]).toContain("lefine ^0.10.0");
    expect(bad[0]).toContain(lefine.version);
  });
  it("refuses a dependency missing from the tarball", () => {
    expect(staleWorkspaceRanges(mcp, JSON.stringify({ name: mcp.name }), all)[0]).toContain("(missing)");
  });
  it("ignores dependencies the source did not write as workspace:", () => {
    expect(staleWorkspaceRanges({ ...mcp, dependencies: { lefine: "^0.10.0" } }, manifest("^0.10.0"), all)).toEqual([]);
  });
});

describe("scripts/release.ts: failed dependencies", () => {
  it("holds a package whose workspace dependency failed earlier in the run", () => {
    const all = readPackages(resolve(import.meta.dirname, "../.."), true);
    const mcp = all.find((p) => p.name === "@lefine/mcp")!;
    expect(failedDeps(mcp, new Set(["lefine"]))).toEqual(["lefine"]);
    expect(failedDeps(mcp, new Set(["@lefine/cli"]))).toEqual([]);
  });
});

describe("scripts/release.ts: a whole run", () => {
  const pkg = (name: string, more: Partial<Pkg> = {}): Pkg => ({ dir: "", name, version: "1.0.0", ...more });
  const MIN = 60_000;

  /** npm and git in memory. `shows`: minutes after its publish until npm shows a package (nothing: at once). */
  function world(o: { shows?: Record<string, number>; before?: Record<string, string>; tags?: string[]; exits?: Record<string, number>; missing?: string[] } = {}) {
    let now = 0;
    const npm = new Map(Object.entries(o.before ?? {}).map(([name, integrity]) => [name, { integrity, at: 0 }]));
    const tags = new Set(o.tags);
    const lines: string[] = [];
    const published: string[] = [];
    const shown = (name: string) => (npm.has(name) && npm.get(name)!.at <= now ? npm.get(name) : undefined);
    const w: World = {
      onNpm: (name) => shown(name) !== undefined,
      rangeOnNpm: (name) => shown(name) !== undefined,
      integrity: (name) => shown(name)?.integrity ?? "",
      missing: (p) => (o.missing?.includes(p.name) ? ["./dist/index.js"] : []),
      pack: (p) => ({ manifest: JSON.stringify(p), tarball: p.name, sha256: "0", integrity: `ours-${p.name}` }),
      publish: (name, args) => {
        published.push([name, ...args].join(" "));
        const code = o.exits?.[name] ?? 0;
        if (code === 0 && !args.includes("--dry-run")) npm.set(name, { integrity: `ours-${name}`, at: now + (o.shows?.[name] ?? 0) * MIN });
        return code;
      },
      hasTag: (id) => tags.has(id),
      tag: (id) => void tags.add(id),
      sleep: async (ms) => void (now += ms),
      log: (line) => void lines.push(line),
    };
    return { w, tags, lines, published, minutes: () => now / MIN };
  }
  const run = (pkgs: Pkg[], w: World, dry = false) => release(pkgs, pkgs, dry, w);

  it("waits longer than npm needed on 2026-12-25 (4 min 7 s), and tags what npm shows then", async () => {
    const t = world({ shows: { a: 4.2 } });
    expect((await run([pkg("a")], t.w)).failed).toEqual([]);
    expect([...t.tags]).toEqual(["a@1.0.0"]);
    expect((NPM_WAIT.tries * NPM_WAIT.everyMs) / MIN).toBeGreaterThanOrEqual(10);
  });

  it("looks once more at the end: a package that npm showed while the others went out is not a failure", async () => {
    const t = world({ shows: { a: 12, b: 5 } });
    const r = await run([pkg("a"), pkg("b")], t.w);
    expect(t.lines.join("\n")).toMatch(/FAILED {3}a@1\.0\.0: .*does not show it yet[\s\S]*New tag: b@1\.0\.0[\s\S]*New tag: a@1\.0\.0[\s\S]*late {5}a@1\.0\.0/);
    expect(r.failed).toEqual([]);
    expect(r.records.map((x) => x.result)).toEqual(["published", "published"]);
    expect([...t.tags].sort()).toEqual(["a@1.0.0", "b@1.0.0"]);
  });

  it("a package that npm never shows, or shows with other bytes, stays a failure and gets no tag", async () => {
    const never = world({ shows: { a: 60 } });
    expect((await run([pkg("a")], never.w)).failed).toEqual(["a@1.0.0"]);
    expect([...never.tags]).toEqual([]);
    const raced = world({ shows: { a: 1 } });
    const publish = raced.w.publish;
    raced.w.publish = (name, args) => (publish(name, args), (raced.w.integrity = () => "theirs"), 0);
    expect((await run([pkg("a")], raced.w)).failed).toEqual(["a@1.0.0"]);
    expect([...raced.tags]).toEqual([]);
  });

  it("tags a version that is on npm with our bytes and has no tag, and publishes nothing", async () => {
    const t = world({ before: { a: "ours-a" } });
    expect(await run([pkg("a")], t.w)).toMatchObject({ failed: [], records: [{ name: "a", result: "published" }] });
    expect([...t.tags]).toEqual(["a@1.0.0"]);
    expect(t.published).toEqual([]);
  });

  it("no tag for a version that npm has with other bytes, and that is no failure; with a tag it is only skipped", async () => {
    const other = world({ before: { a: "by-hand" } });
    expect(await run([pkg("a")], other.w)).toEqual({ failed: [], records: [] });
    expect([...other.tags]).toEqual([]);
    expect(other.lines).toEqual([expect.stringMatching(/^skip .*other bytes/)]);
    const tagged = world({ before: { a: "by-hand" }, tags: ["a@1.0.0"], missing: ["a"] });
    expect(await run([pkg("a")], tagged.w)).toEqual({ failed: [], records: [] });
    expect(tagged.lines).toEqual(["skip     a@1.0.0 (on npm)"]);
  });

  it("holds a package whose dependency failed, and asks npm for it only three times", async () => {
    const t = world({ exits: { a: 1 } });
    const r = await run([pkg("a"), pkg("b", { dependencies: { a: "^1.0.0" } })], t.w);
    expect(r.failed).toEqual(["a@1.0.0", "b@1.0.0"]);
    expect(t.published).toEqual(["a"]);
    expect(t.minutes()).toBeLessThan(1);
  });

  it("a dry run goes through all packages, also one that is on npm or needs one of the same run, and tags nothing", async () => {
    const t = world({ before: { c: "by-hand" } });
    const r = await run([pkg("a"), pkg("b", { version: "2.0.0-rc.1", dependencies: { a: "^1.0.0" } }), pkg("c")], t.w, true);
    expect(r.failed).toEqual([]);
    expect(r.records.map((x) => `${x.name} ${x.result}`)).toEqual(["a dry-run", "b dry-run", "c dry-run"]);
    expect(t.published).toEqual(["a --dry-run", "b --tag next --dry-run"]);
    expect([...t.tags]).toEqual([]);
  });

  it("a package that needs a private one goes out only when npm has that one", async () => {
    const types = pkg("types", { private: true });
    const mcp = pkg("mcp", { dependencies: { types: "^1.0.0" } });
    const has = world({ before: { types: "x" } });
    expect((await release([mcp], [mcp, types], false, has.w)).failed).toEqual([]);
    const not = world();
    expect((await release([mcp], [mcp, types], false, not.w)).failed).toEqual(["mcp@1.0.0"]);
    expect(not.published).toEqual([]);
    expect(not.lines.join()).toContain("needs types ^1.0.0, which is private here and not on npm");
  });
});

describe("scripts/release.ts: prereleases", () => {
  it("a prerelease is published under the next tag, a release under no tag (latest)", () => {
    expect(distTag("1.0.0-rc.0")).toEqual(["--tag", "next"]);
    expect(distTag("0.11.0")).toEqual([]);
  });
});

describe(".github/workflows/publish.yml", () => {
  const yml = readFileSync(resolve(REPO, ".github/workflows/publish.yml"), "utf-8");

  const job = (name: string) => yml.split(/\n {2}(?=[a-z-]+:\n)/).find((s) => s.startsWith(`${name}:`)) ?? "";

  it("publishes through OIDC, with no npm token", () => {
    expect(yml).not.toMatch(/secrets\.NPM_TOKEN|NODE_AUTH_TOKEN|_authToken/);
    expect(job("publish")).toContain("id-token: write");
    expect(job("publish")).toContain('run: bun scripts/release.ts --packages "$PACKAGES" --out release-artifacts');
  });

  it("the manual run asks which group goes out: the groups of release.ts, Lefine unless somebody chooses", () => {
    const input = /\n {6}packages:\n([\s\S]*?)\n {6}\S/.exec(yml)?.[1] ?? "";
    expect(input).toContain("type: choice");
    expect(/options: \[([^\]]*)\]/.exec(input)?.[1]?.split(",").map((s) => s.trim())).toEqual(Object.keys(RELEASE_GROUPS));
    expect(input).toMatch(/^ +default: lefine$/m);
    // The choice reaches the script as one word through the environment, never as text inside the command.
    expect(job("publish")).toContain("PACKAGES: ${{ inputs.packages }}");
    expect(yml).not.toMatch(/run:.*inputs\.packages/);
  });

  it("a push to main only opens the Version Packages PR; publishing runs only from workflow_dispatch on main", () => {
    const version = job("version");
    expect(version).toContain("github.event_name == 'push'");
    expect(version).toContain("changesets/action@");
    expect(version).not.toMatch(/^\s+publish:|id-token|release\.ts|npm publish/m);
    const publish = job("publish");
    expect(publish).toContain("github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'");
  });

  it("uploads the tarballs and their digests as an artifact, even when a package failed", () => {
    const publish = job("publish");
    expect(publish).toMatch(/uses: actions\/upload-artifact@[0-9a-f]{40}/);
    expect(publish).toContain("path: release-artifacts/");
  });

  it("pins an npm that can do trusted publishing (>= 11.5.1)", () => {
    const [, major, minor] = /npm@(\d+)\.(\d+)\.\d+/.exec(yml) ?? [];
    expect(Number(major) > 11 || (Number(major) === 11 && Number(minor) >= 5)).toBe(true);
  });
});

describe(".github/workflows/ci.yml package-check", () => {
  const yml = readFileSync(resolve(REPO, ".github/workflows/ci.yml"), "utf-8");
  const matrix = /package: \[([^\]]*)\]/.exec(yml)?.[1].split(",").map((s) => s.trim()) ?? [];

  it("checks every published Lefine package, and each has a check:package script", () => {
    const lefine = readPackages(REPO).filter((p) => p.name === "lefine" || p.name.startsWith("@lefine/"));
    expect(lefine.length).toBeGreaterThan(0);
    for (const p of lefine) {
      const folder = p.dir.split(/[\\/]/).pop()!;
      expect(matrix, p.name).toContain(folder);
      expect((p as { scripts?: Record<string, string> }).scripts?.["check:package"], p.name).toBeTruthy();
    }
  });
});
