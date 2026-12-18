#!/usr/bin/env bun
/**
 * Release doctor: fails when the release setup is broken, so a stall is red instead of silent.
 *
 * The 2026-12-05 stall: changesets were pending on main, the Version Packages PR never opened (the repo setting
 * "Actions may create PRs" was off), and nothing complained for days. Two checks catch that class:
 *
 *   1. A changeset older than GRACE_DAYS while no Version Packages PR is open.
 *   2. A package whose package.json version is ahead of npm for longer than GRACE_DAYS (merged, never published).
 *
 * Idea from limrun-inc/typescript-sdk release-doctor.yml; the age and npm checks are ours. Not covered: reading the
 * repo setting itself (needs admin; GITHUB_TOKEN cannot).
 *
 * Usage: bun scripts/release-doctor.ts [--grace-days 3]. Needs git history (fetch-depth: 0), `gh` and `npm`.
 */
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isLefine, readPackages } from "./release.ts";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const DAY = 86_400_000;

export interface DoctorInput {
  now: Date;
  graceDays: number;
  /** Pending changesets and when each was added to main. */
  changesets: Array<{ file: string; addedAt: Date }>;
  versionPrOpen: boolean;
  packages: Array<{ name: string; version: string; npmVersion: string | null; versionSetAt: Date }>;
}

export function ageDays(from: Date, now: Date): number {
  return (now.getTime() - from.getTime()) / DAY;
}

/** True when `a` is a higher version than `b`: major.minor.patch first, then a release beats its prereleases (semver 2.0 §11). */
export function isAhead(a: string, b: string): boolean {
  const parse = (v: string) => {
    const [core = "", pre] = v.split("-", 2) as [string, string | undefined];
    return { nums: core.split(".").map(Number), pre: pre?.split(".") };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) if ((x.nums[i] ?? 0) !== (y.nums[i] ?? 0)) return (x.nums[i] ?? 0) > (y.nums[i] ?? 0);
  if (!x.pre || !y.pre) return !x.pre && !!y.pre;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const l = x.pre[i];
    const r = y.pre[i];
    if (l === undefined || r === undefined) return l !== undefined;
    if (l === r) continue;
    const ln = /^\d+$/.test(l);
    const rn = /^\d+$/.test(r);
    if (ln && rn) return Number(l) > Number(r);
    return ln ? false : rn ? true : l > r;
  }
  return false;
}

/** Every problem found, as a sentence that says what to do. Empty means healthy. */
export function diagnose(input: DoctorInput): string[] {
  const problems: string[] = [];
  const stale = input.changesets.filter((c) => ageDays(c.addedAt, input.now) > input.graceDays);
  if (stale.length > 0 && !input.versionPrOpen) {
    const oldest = Math.floor(Math.max(...stale.map((c) => ageDays(c.addedAt, input.now))));
    problems.push(
      `${stale.length} changeset(s) pending for up to ${oldest} days (${stale.map((c) => c.file).join(", ")}) and no open "Version Packages" PR. ` +
        `changesets/action could not open it: check Settings > Actions > "Allow GitHub Actions to create and approve pull requests", or open it by hand.`,
    );
  }
  for (const p of input.packages) {
    if (p.npmVersion === null) {
      problems.push(`${p.name}@${p.version} is not on npm at all. Check the name and the trusted publisher, then run the Release workflow.`);
    } else if (isAhead(p.version, p.npmVersion) && ageDays(p.versionSetAt, input.now) > input.graceDays) {
      problems.push(
        `${p.name}: main says ${p.version}, npm has ${p.npmVersion}, and the version is ${Math.floor(ageDays(p.versionSetAt, input.now))} days old. Run the Release workflow (workflow_dispatch).`,
      );
    }
  }
  return problems;
}

const run = (cmd: string, args: string[]): string => execFileSync(cmd, args, { cwd: REPO, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function gather(graceDays: number): DoctorInput {
  const dir = join(REPO, ".changeset");
  const changesets = readdirSync(dir)
    .filter((f) => f.endsWith(".md") && f !== "README.md")
    .map((file) => ({ file, addedAt: new Date(run("git", ["log", "--diff-filter=A", "--format=%cI", "-1", "--", `.changeset/${file}`]) || Date.now()) }));
  const open = JSON.parse(run("gh", ["pr", "list", "--state", "open", "--json", "title,headRefName", "--limit", "100"])) as Array<{ title: string; headRefName: string }>;
  const versionPrOpen = open.some((pr) => /^Version Packages/i.test(pr.title) || pr.headRefName === "changeset-release/main");
  const packages = readPackages(REPO)
    .filter(isLefine)
    .map((p) => {
      let npmVersion: string | null = null;
      try {
        npmVersion = run("npm", ["view", `${p.name}@${/-/.test(p.version) ? "next" : "latest"}`, "version"]) || null;
      } catch {
        npmVersion = null;
      }
      const iso = run("git", ["log", "-1", "--format=%cI", "-G", '"version"', "--", `${p.dir}/package.json`]);
      return { name: p.name, version: p.version, npmVersion, versionSetAt: new Date(iso || Date.now()) };
    });
  return { now: new Date(), graceDays, changesets, versionPrOpen, packages };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const i = process.argv.indexOf("--grace-days");
  const grace = i > 0 ? Number(process.argv[i + 1]) : 3;
  const problems = diagnose(gather(Number.isFinite(grace) ? grace : 3));
  if (problems.length === 0) console.log("release doctor: healthy");
  else {
    for (const p of problems) console.error(`::error::${p}`);
    process.exit(1);
  }
}
