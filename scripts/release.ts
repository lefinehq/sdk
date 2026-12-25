#!/usr/bin/env bun
/**
 * Publishes every package whose version is not on npm yet, and tags only what npm really has.
 *
 * Replaces `bun publish ... || true; changeset tag`, which tagged packages npm never got (2026-08-09:
 * seven tags, one package on npm) because `bun publish` exits 0 on a failed publish. Here:
 *
 *   1. Order: a package after the workspace packages it depends on (core before next).
 *   2. `dist/` must have the files package.json points at (an empty dist/ once shipped silently).
 *   3. `bun pm pack` writes the tarball, so `workspace:` ranges become real versions; a tarball that
 *      still says `workspace:` is refused (use-intl 0.10.1 went out like that).
 *      The ranges must also equal each workspace package's current version (a stale bun.lock packs an old one).
 *   4. `npm publish <tarball>`: in GitHub Actions npm signs in through trusted publishing (OIDC,
 *      no token) and adds provenance when the repo is public. Locally it uses your npm login.
 *   5. A package is tagged and printed as `New tag: name@version` only after `npm view name@version`
 *      returns it, and npm's `dist.integrity` is the sha512 of the tarball we packed. npm can need minutes to
 *      show a version, so what is missing is looked at once more at the end, before the run is called failed.
 *      A version that is on npm without a tag gets it in a later run, when our tarball is the one npm has.
 *   6. With `--out <dir>` the tarballs stay there, with `SHA256SUMS` and `release.json` (name, version,
 *      sha256, integrity, result). The Release workflow uploads that folder as an artifact, so the
 *      digest of what went to npm is on record. Without `--out` a temp folder is used and removed.
 *
 * One run releases one group (RELEASE_GROUPS) and never a package of another one:
 *   --packages lefine   `lefine` and `@lefine/*`. Also without the option.
 *   --packages better   `@better-i18n/cli` and `@better-i18n/mcp`, the two that npm lets publish.yml publish.
 * The other @better-i18n/* packages are in no group. A new one needs its trusted publisher on npm first.
 *
 * Usage: bun scripts/release.ts [--packages lefine|better] [--dry-run] [--out <dir>]. Exits 1 if any package failed; the rest
 * still go out. An option it does not know stops it before anything is packed.
 */
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { program } from "./program";

const REPO = fileURLToPath(new URL("..", import.meta.url));

export interface Pkg {
  dir: string;
  name: string;
  version: string;
  private?: boolean;
  main?: string;
  types?: string;
  exports?: unknown;
  bin?: string | Record<string, string>;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

export function readPackages(root: string, all = false): Pkg[] {
  const dir = join(root, "packages");
  return readdirSync(dir)
    .filter((d) => existsSync(join(dir, d, "package.json")))
    .map((d) => ({ dir: join(dir, d), ...JSON.parse(readFileSync(join(dir, d, "package.json"), "utf-8")) }) as Pkg)
    .filter((p) => all || !p.private);
}

/** What one run may release. `lefine` is the default: the unscoped `lefine` and everything under `@lefine/`. */
export const RELEASE_GROUPS = {
  lefine: /^(lefine|@lefine\/.+)$/,
  better: /^@better-i18n\/(cli|mcp)$/,
} as const;
export type ReleaseGroup = keyof typeof RELEASE_GROUPS;

export function inGroup(group: ReleaseGroup, p: Pick<Pkg, "name">): boolean {
  return RELEASE_GROUPS[group].test(p.name);
}

export interface Options {
  group: ReleaseGroup;
  dry: boolean;
  out?: string;
}

/** Strict: a typo in `--dry-run` or in the group must not turn into a real release of something else. */
export function readOptions(argv: string[]): Options {
  const o: Options = { group: "lefine", dry: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--dry-run") o.dry = true;
    else if (arg === "--packages") {
      const group = argv[++i];
      if (!group || !Object.hasOwn(RELEASE_GROUPS, group)) throw new Error(`--packages needs ${Object.keys(RELEASE_GROUPS).join(" or ")}, not ${group ? `"${group}"` : "nothing"}`);
      o.group = group as ReleaseGroup;
    } else if (arg === "--out") {
      const out = argv[++i];
      if (!out || out.startsWith("--")) throw new Error("--out needs a folder");
      o.out = out;
    } else throw new Error(`unknown option "${arg}"`);
  }
  return o;
}

/** Dependencies on a workspace package that is private here. */
export function privateDeps(p: Pick<Pkg, "dependencies" | "peerDependencies">, everything: Pkg[]): string[] {
  const hidden = new Set(everything.filter((x) => x.private).map((x) => x.name));
  return Object.keys({ ...p.dependencies, ...p.peerDependencies }).filter((d) => hidden.has(d));
}

/**
 * The private ones that a customer cannot install: npm has no version in the range the tarball asks for. Private here does not
 * mean "not on npm": @better-i18n/mcp-types is a copy of a package that is published from another repo, and @better-i18n/mcp needs it.
 */
export function notInstallable(packedManifest: string, everything: Pkg[], npmHas: (name: string, range: string) => boolean): string[] {
  const packed = JSON.parse(packedManifest) as Pick<Pkg, "dependencies" | "peerDependencies">;
  return privateDeps(packed, everything)
    .map((name) => [name, packed.dependencies?.[name] ?? packed.peerDependencies?.[name] ?? ""] as const)
    .filter(([name, range]) => !range || !npmHas(name, range))
    .map(([name, range]) => `${name} ${range || "(no version)"}`);
}

/**
 * Dependencies that failed earlier in this run. A package that needs a version npm does not have cannot be
 * installed, so it waits: 2026-11-28 @lefine/mcp 1.0.0-rc.2 went out needing lefine ^0.11.1, whose publish had
 * just failed, and `npx @lefine/mcp@next` stopped installing.
 */
export function failedDeps(p: Pkg, failedNames: Set<string>): string[] {
  return Object.keys({ ...p.dependencies, ...p.peerDependencies }).filter((d) => failedNames.has(d));
}

/** Dependencies first. Only edges inside the list count; a cycle keeps the remaining order. */
export function publishOrder(pkgs: Pkg[]): Pkg[] {
  const names = new Set(pkgs.map((p) => p.name));
  const done = new Set<string>();
  const out: Pkg[] = [];
  const visit = (p: Pkg, path: Set<string>) => {
    if (done.has(p.name) || path.has(p.name)) return;
    path.add(p.name);
    for (const dep of Object.keys({ ...p.dependencies, ...p.peerDependencies })) {
      const d = names.has(dep) ? pkgs.find((x) => x.name === dep) : undefined;
      if (d) visit(d, path);
    }
    done.add(p.name);
    out.push(p);
  };
  for (const p of [...pkgs].sort((a, b) => a.name.localeCompare(b.name))) visit(p, new Set());
  return out;
}

/**
 * Dependencies the source declares as `workspace:` whose range in the packed manifest is not the workspace
 * package's current version. `bun pm pack` takes the version from bun.lock, so a stale lockfile ships an old
 * range (@lefine/mcp rc.0 went out asking for lefine ^0.10.0 while the repo was at 0.11.0).
 */
export function staleWorkspaceRanges(source: Pkg, packedManifest: string, everything: Pkg[]): string[] {
  type Fields = Record<"dependencies" | "peerDependencies" | "optionalDependencies", Record<string, string> | undefined>;
  const packed = JSON.parse(packedManifest) as Fields;
  const declared = source as unknown as Fields;
  const bad: string[] = [];
  for (const field of ["dependencies", "peerDependencies", "optionalDependencies"] as const) {
    for (const [name, range] of Object.entries(declared[field] ?? {})) {
      if (!range.startsWith("workspace:")) continue;
      const target = everything.find((x) => x.name === name);
      if (!target) continue;
      const got = packed[field]?.[name];
      const ok = [target.version, `^${target.version}`, `~${target.version}`];
      if (got === undefined || !ok.includes(got)) bad.push(`${name} ${got ?? "(missing)"} (workspace is ${target.version})`);
    }
  }
  return bad;
}

/** Files package.json promises (main, types, bin, every string under exports). */
export function promisedFiles(p: Pkg): string[] {
  const files = new Set<string>();
  const add = (v: unknown) => {
    if (typeof v === "string" && v.startsWith("./") && !v.includes("*") && !v.endsWith("package.json")) files.add(v);
    else if (v && typeof v === "object") for (const x of Object.values(v)) add(x);
  };
  add(p.main && `./${p.main.replace(/^\.\//, "")}`);
  add(p.types && `./${p.types.replace(/^\.\//, "")}`);
  add(p.exports);
  // A bin that is not built (lefine's dist/cli.js) would install a command that does not exist.
  for (const bin of typeof p.bin === "string" ? [p.bin] : Object.values(p.bin ?? {})) add(`./${bin.replace(/^\.\//, "")}`);
  return [...files];
}

/** sha256 (hex, for SHA256SUMS) and integrity (sha512, the format of npm's `dist.integrity`) of a tarball. */
export function digests(file: string): { sha256: string; integrity: string } {
  const bytes = readFileSync(file);
  return {
    sha256: createHash("sha256").update(bytes).digest("hex"),
    integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
  };
}

export interface Packed {
  name: string;
  version: string;
  tarball: string;
  sha256: string;
  integrity: string;
  result: "published" | "dry-run" | "failed";
}

/** A prerelease (1.0.0-rc.0) goes to the `next` tag: npm refuses one without --tag, and `latest` must stay what `npx` installs. */
export function distTag(version: string): string[] {
  return version.includes("-") ? ["--tag", "next"] : [];
}

/** The `sha256sum -c` format: `<hex>  <file>`. */
export function sha256sums(packed: Packed[]): string {
  return packed.map((p) => `${p.sha256}  ${p.tarball}\n`).join("");
}

/** What a release touches outside this file: npm, git, the disk and the clock. The tests bring their own. */
export interface World {
  /** npm shows exactly this version. */
  onNpm(name: string, version: string): boolean;
  /** npm has some version in this range. */
  rangeOnNpm(name: string, range: string): boolean;
  /** npm's `dist.integrity`, or "" while npm does not show it. */
  integrity(name: string, version: string): string;
  /** Files package.json points at that are not built. */
  missing(p: Pkg): string[];
  pack(p: Pkg): { manifest: string } & Pick<Packed, "tarball" | "sha256" | "integrity">;
  /** The exit code of `npm publish`. */
  publish(tarball: string, args: string[]): number | null;
  hasTag(id: string): boolean;
  tag(id: string): void;
  sleep(ms: number): Promise<void>;
  log(line: string): void;
}

/** 2026-12-25: npm showed @lefine/cli 0.12.3 after 4 min 7 s. The wait was 3 minutes, so a good release ended red and had no tag. */
export const NPM_WAIT = { tries: 60, everyMs: 10_000 };

async function waitOnNpm(w: World, name: string, version: string, tries: number): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    if (i > 0) await w.sleep(NPM_WAIT.everyMs);
    if (w.onNpm(name, version)) return true;
  }
  return false;
}

/** Releases the candidates, dependencies first. `failed` is what npm does not have in our version at the end. */
export async function release(candidates: Pkg[], everything: Pkg[], dry: boolean, w: World): Promise<{ failed: string[]; records: Packed[] }> {
  const failed: Array<{ id: string; record?: Packed }> = [];
  const failedNames = new Set<string>();
  const records: Packed[] = [];

  /** npm has it with our bytes: tagged. A raced or earlier publish of the same version is not ours. */
  const settle = (record: Packed): boolean => {
    if (w.integrity(record.name, record.version) !== record.integrity) return false;
    const id = `${record.name}@${record.version}`;
    record.result = "published";
    if (!w.hasTag(id)) {
      w.tag(id);
      w.log(`New tag: ${id}`);
    }
    return true;
  };

  for (const p of publishOrder(candidates)) {
    const id = `${p.name}@${p.version}`;
    const fail = (why: string, record?: Packed) => {
      w.log(`FAILED   ${id}: ${why}`);
      failed.push({ id, record });
      failedNames.add(p.name);
    };
    const there = w.onNpm(p.name, p.version);
    if (there && !dry && w.hasTag(id)) {
      w.log(`skip     ${id} (on npm)`);
      continue;
    }
    const blocked = failedDeps(p, failedNames);
    if (!there && blocked.length > 0) {
      fail(`waits for ${blocked.join(", ")}, which did not publish in this run`);
      continue;
    }
    const missing = w.missing(p);
    if (missing.length > 0) {
      fail(`not built, missing ${missing.join(", ")}`);
      continue;
    }
    const { manifest, ...packed } = w.pack(p);
    const record: Packed = { name: p.name, version: p.version, ...packed, result: "failed" };
    if (there && !dry) {
      // On npm, no tag: an earlier run stopped waiting, or somebody published by hand. Only our own bytes get a tag of this commit.
      if (settle(record)) records.push(record);
      else w.log(`skip     ${id} (on npm with other bytes than this commit packs: no tag)`);
      continue;
    }
    if (manifest.includes('"workspace:')) {
      fail("the tarball still has a workspace: range (run bun install so the lockfile knows the versions)");
      continue;
    }
    const stale = staleWorkspaceRanges(p, manifest, everything);
    if (stale.length > 0) {
      fail(`the tarball's dependency ranges are out of date: ${stale.join("; ")}. Run bun install so bun.lock knows the current versions, then release again.`);
      continue;
    }
    const hidden = notInstallable(manifest, everything, w.rangeOnNpm);
    if (hidden.length > 0) {
      fail(`needs ${hidden.join(", ")}, which is private here and not on npm. Publish that first.`);
      continue;
    }
    records.push(record);
    w.log(`packed   ${id} sha256:${record.sha256}`);
    if (there) {
      // npm refuses a version it has, also in a dry run: this rehearsal ends with the checks above.
      record.result = "dry-run";
      w.log(`checked  ${id} (on npm already)`);
      continue;
    }
    const code = w.publish(record.tarball, [...distTag(p.version), ...(dry ? ["--dry-run"] : [])]);
    if (dry) {
      if (code === 0) {
        record.result = "dry-run";
        w.log(`dry-run  ${id}`);
      } else fail(`npm publish --dry-run exited ${code}`);
      continue;
    }
    // A failed exit can still mean "already there" when a retry races npm's processing: npm decides.
    if (!(await waitOnNpm(w, p.name, p.version, code === 0 ? NPM_WAIT.tries : 3))) fail(`npm publish exited ${code} and npm does not show it yet`, record);
    else if (!settle(record)) fail(`npm has it, but its integrity ${w.integrity(p.name, p.version) || "(none)"} is not our tarball's ${record.integrity}`, record);
  }

  // The last look: while the others went out, npm had time to show the ones that were missing.
  const still = failed.filter(({ id, record }) => {
    if (!record || !w.onNpm(record.name, record.version) || !settle(record)) return true;
    w.log(`late     ${id}: npm has it now, with our bytes`);
    return false;
  });
  return { failed: still.map((f) => f.id), records };
}

function npmView(spec: string, field: string): string {
  const r = spawnSync(program("npm"), ["view", spec, field, "--prefer-online"], { encoding: "utf-8" });
  return r.status === 0 ? r.stdout.trim() : "";
}

export function realWorld(out: string): World {
  return {
    onNpm: (name, version) => npmView(`${name}@${version}`, "version") === version,
    // Outside every published version npm view exits 1.
    rangeOnNpm: (name, range) => npmView(`${name}@${range}`, "version") !== "",
    integrity: (name, version) => npmView(`${name}@${version}`, "dist.integrity"),
    missing: (p) => promisedFiles(p).filter((f) => !existsSync(join(p.dir, f))),
    pack: (p) => {
      // --quiet prints only the tarball's file name.
      const packed = execFileSync(program("bun"), ["pm", "pack", "--destination", out, "--quiet"], { cwd: p.dir, encoding: "utf-8" }).trim().split("\n").pop()!;
      const file = join(out, basename(packed));
      return { tarball: basename(file), manifest: execFileSync(program("tar"), ["-xOzf", file, "package/package.json"], { encoding: "utf-8" }), ...digests(file) };
    },
    publish: (tarball, args) => spawnSync(program("npm"), ["publish", join(out, tarball), "--access", "public", ...args], { stdio: "inherit" }).status,
    hasTag: (id) => spawnSync(program("git"), ["rev-parse", "--verify", "--quiet", `refs/tags/${id}`], { cwd: REPO, stdio: "ignore" }).status === 0,
    tag: (id) => void execFileSync(program("git"), ["tag", id], { cwd: REPO, stdio: "ignore" }),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    log: (line) => console.log(line),
  };
}

async function main(): Promise<void> {
  let options: Options;
  try {
    options = readOptions(process.argv.slice(2));
  } catch (err) {
    console.error(`release: ${(err as Error).message}. Nothing was packed or published.`);
    process.exit(2);
  }
  const out = options.out ? resolve(options.out) : mkdtempSync(join(tmpdir(), "release-"));
  mkdirSync(out, { recursive: true });
  const open = readPackages(REPO);
  const candidates = open.filter((p) => inGroup(options.group, p));
  console.log(`group    ${options.group}: ${candidates.map((p) => `${p.name}@${p.version}`).join(", ")}${options.dry ? " (dry run)" : ""}`);
  console.log(`ignored  ${open.length - candidates.length} package(s) that are not in this group`);
  const { failed, records } = await release(candidates, readPackages(REPO, true), options.dry, realWorld(out));
  if (options.out) {
    writeFileSync(join(out, "SHA256SUMS"), sha256sums(records));
    writeFileSync(join(out, "release.json"), `${JSON.stringify(records, null, 2)}\n`);
    console.log(`\nTarballs, SHA256SUMS and release.json are in ${out}`);
  } else rmSync(out, { recursive: true, force: true });
  if (failed.length > 0) {
    console.log(`\n${failed.length} not published: ${failed.join(", ")}. Run the release again; what is on npm is skipped.`);
    process.exit(1);
  }
}

// Run only as a script, not when a test imports the helpers.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
