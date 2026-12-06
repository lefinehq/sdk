import { describe, expect, it } from "vitest";
import { diagnose, isAhead, type DoctorInput } from "../../scripts/release-doctor.ts";

const now = new Date("2026-12-10T00:00:00Z");
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);
const base: DoctorInput = {
  now,
  graceDays: 3,
  changesets: [],
  versionPrOpen: false,
  packages: [{ name: "lefine", version: "0.12.0", npmVersion: "0.12.0", versionSetAt: daysAgo(10) }],
};

describe("release doctor", () => {
  it("is healthy when nothing is pending and npm matches", () => {
    expect(diagnose(base)).toEqual([]);
  });

  it("fails on an old changeset with no Version Packages PR (the 2026-12-05 stall)", () => {
    const out = diagnose({ ...base, changesets: [{ file: "sdk-analytics.md", addedAt: daysAgo(5) }] });
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("sdk-analytics.md");
    expect(out[0]).toContain("create and approve pull requests");
  });

  it("accepts an old changeset while the Version Packages PR is open", () => {
    expect(diagnose({ ...base, versionPrOpen: true, changesets: [{ file: "a.md", addedAt: daysAgo(30) }] })).toEqual([]);
  });

  it("gives a fresh changeset time (grace)", () => {
    expect(diagnose({ ...base, changesets: [{ file: "a.md", addedAt: daysAgo(1) }] })).toEqual([]);
  });

  it("fails when npm is behind main for longer than the grace", () => {
    const pkg = { name: "lefine", version: "0.12.0", npmVersion: "0.11.2", versionSetAt: daysAgo(4) };
    expect(diagnose({ ...base, packages: [pkg] })[0]).toContain("npm has 0.11.2");
    expect(diagnose({ ...base, packages: [{ ...pkg, versionSetAt: daysAgo(1) }] })).toEqual([]);
  });

  it("fails when a package is not on npm at all", () => {
    expect(diagnose({ ...base, packages: [{ name: "@lefine/x", version: "0.1.0", npmVersion: null, versionSetAt: daysAgo(0) }] })[0]).toContain("not on npm");
  });

  it("compares prereleases", () => {
    expect(isAhead("1.0.0-rc.4", "1.0.0-rc.3")).toBe(true);
    expect(isAhead("1.0.0-rc.3", "1.0.0-rc.3")).toBe(false);
    expect(isAhead("1.0.0", "1.0.0-rc.9")).toBe(true);
  });
});
