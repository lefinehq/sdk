/**
 * `lefine migrate`: moves next-intl / @better-i18n code to lefine, file by file (migrate-source.ts). Dry run unless
 * --write.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { glob } from "glob";
import { fail } from "./auth-commands.js";
import { safeText } from "./safe-text.js";

export interface FileResult {
  file: string;
  changed: boolean;
  todo: string[];
}

export async function migrateCommand(dir: string | undefined, options: { write?: boolean; lefineImport?: string }): Promise<void> {
  const root = resolve(dir || process.cwd());
  const files = (await glob("**/*.{ts,tsx,js,jsx}", { cwd: root, ignore: ["**/node_modules/**", "**/.next/**", "**/dist/**"], absolute: true, nodir: true })).sort();
  const results: FileResult[] = [];
  let migrateSource: typeof import("./migrate-source.js").migrateSource;
  try {
    ({ migrateSource } = await import("./migrate-source.js"));
  } catch (err) {
    fail(String(err).includes("typescript") ? new Error("`lefine migrate` reads your code with TypeScript. Add it: npm i -D typescript") : err);
  }
  for (const file of files) {
    const bytes = readFileSync(file);
    const source = bytes.toString("utf-8");
    if (!/next-intl|use-intl|@better-i18n\//.test(source)) continue;
    if (!Buffer.from(source, "utf-8").equals(bytes)) {
      results.push({ file: relative(root, file), changed: false, todo: ["this file is not UTF-8, so it is left as it is."] });
      continue;
    }
    const { text, todo } = migrateSource(source, options.lefineImport, file);
    if (options.write && text !== source) writeFileSync(file, text);
    results.push({ file: relative(root, file), changed: text !== source, todo });
  }
  for (const r of results) {
    console.log(`${r.changed ? (options.write ? "rewrote" : "would rewrite") : "check  "} ${safeText(r.file)}`);
    for (const t of r.todo) console.log(`    TODO ${safeText(t)}`);
  }
  console.log(results.length === 0 ? "Nothing uses next-intl or @better-i18n here." : options.write ? "" : "Dry run. Run again with --write to change the files.");
}
