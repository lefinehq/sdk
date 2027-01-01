/**
 * The safety net under "this key is not used": every text in quotes in the project's own files. The code scan reads
 * .ts/.tsx/.js/.jsx in the usual folders and follows t(); a key can also be named in a .vue, .astro or .swift file, in
 * lib/ next to app/, or in a plain object. A key whose name stands in quotes somewhere is never called unused.
 */

import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { followLink } from "../analyzer/unread.js";

const SKIP = new Set(["node_modules", "dist", "build", "out", "coverage", "vendor", "Pods", "DerivedData", "target"]);
/** Files that hold code or markup. Not .json, .po and the like: a locale file names every key. */
const CODE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|mdx?|html?|php|twig|blade|erb|rb|py|go|rs|java|kt|kts|swift|m|mm|dart|cs|cshtml|razor|ex|exs|heex|liquid|hbs|ejs|njk|graphql)$/;
const MAX_BYTES = 20_000_000;

/** Quoted texts of one file, each side of a quote mark by itself: `a: "x"` gives x. */
export function quotedTexts(text: string, into: Set<string>): void {
  for (const line of text.split("\n")) {
    for (const part of line.split(/["'`]/)) if (part.length > 0 && part.length <= 300) into.add(part);
  }
}

/** `onUnread` is told about each folder and file that is there and cannot be read: a name can stand in it. */
export function quotedTextsIn(rootDir: string, onUnread?: (path: string) => void): Set<string> {
  const found = new Set<string>();
  const skipped = (path: string, err: unknown): void => {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") onUnread?.(path);
  };
  const seen = new Set<string>();
  const read = (path: string): void => {
    try {
      if (statSync(path).size > MAX_BYTES) onUnread?.(path);
      else quotedTexts(readFileSync(path, "utf-8"), found);
    } catch (err) {
      skipped(path, err);
    }
  };
  const walk = (dir: string): void => {
    let entries;
    try {
      // A link can lead back to a folder above it.
      const real = realpathSync(dir);
      if (seen.has(real)) return;
      seen.add(real);
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      skipped(dir, err);
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") || SKIP.has(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isSymbolicLink()) {
        const to = followLink(rootDir, path);
        if (to?.kind === "file" && CODE.test(entry.name)) read(path);
        else if (to?.kind === "folder" && to.outside) onUnread?.(path);
        else if (to?.kind === "folder") walk(path);
      } else if (entry.isFile() && CODE.test(entry.name)) read(path);
    }
  };
  walk(rootDir);
  return found;
}

/** `nav.home`, `nav:home`, and `home` for a key of the namespace nav: the ways code writes one key. */
export const isMentioned = (quoted: ReadonlySet<string>, namespace: string, key: string): boolean =>
  quoted.has(key) || quoted.has(`${namespace}.${key}`) || quoted.has(`${namespace}:${key}`);

/**
 * Is `full` ("home.hero.title") read by a name whose start the scan does not know ("title", or "hero" as an object)?
 * That is t("title") with `const t = useStrings(namespace)`, or with a t that came in as a prop.
 */
export function endsWithName(full: string, names: ReadonlySet<string>): boolean {
  const parts = full.split(".");
  for (let from = 0; from < parts.length; from++) {
    for (let to = from + 1; to <= parts.length; to++) if (names.has(parts.slice(from, to).join("."))) return true;
  }
  return false;
}

/** One line for all of them: a list of keys reads as a list to delete. */
export const notSureMessage = (count: number, reason?: string): string =>
  `Not sure if ${count === 1 ? "1 key is" : `${count} keys are`} used: ${reason ? `the code works out a key's name at run time (${reason})` : "the scan saw no t() call for them, but their names stand in the code"}`;
/** The same line when the scan could not read the whole code: then no key is surely unused. */
export const notReadMessage = (count: number, unread: readonly string[]): string =>
  `Not sure if ${count === 1 ? "1 key is" : `${count} keys are`} used: ${unreadMessage(unread)}`;
export const unreadMessage = (unread: readonly string[]): string =>
  `the scan could not read all of the code (${unread.slice(0, 3).join(", ")}${unread.length > 3 ? ` and ${unread.length - 3} more` : ""})`;
export const NOT_SURE_HELP = "Keep them. The scan cannot see every use";

/** `{ label: "acme" }` with no key of that name, while some t() reads a name from data. One line for all of them. */
export const maybeMissingMessage = (names: string[], reader?: string): string =>
  `Not sure if ${names.length === 1 ? "1 text is a key" : `${names.length} texts are keys`} (${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}): ${names.length === 1 ? "it stands" : "they stand"} in an object, and the code reads a key's name at run time (${reader ?? "t(...)"})`;
export const MAYBE_MISSING_HELP = "Plain texts need nothing. A key needs its text in Lefine";
