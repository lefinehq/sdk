/**
 * What a scan could not read, as people see it. A scan that misses a part of the code must say so: the names in that
 * part are not known, and a person deletes what a scan calls unused.
 */

import { realpathSync, statSync } from "node:fs";
import { relative, sep } from "node:path";

/** `src/a.tsx`; `.` for the project's folder itself. */
export const unreadAt = (rootDir: string, path: string): string => relative(rootDir, path) || ".";

/** TypeScript reads on after a syntax error, but can leave out what stands around it. */
export const syntaxErrorAt = (rootDir: string, path: string, line: number): string => `${unreadAt(rootDir, path)}:${line} syntax error`;

/** Nothing to scan is not "nothing is used": the command may run in the wrong folder. */
export const NO_CODE = "no .ts, .tsx, .js or .jsx file found";

/**
 * What a link in the project goes to, or null for a link to nothing. A folder outside the project is not followed: it can
 * be the whole disk, so what is there counts as not read.
 */
export function followLink(rootDir: string, path: string): { kind: "folder" | "file"; outside: boolean } | null {
  try {
    const root = realpathSync(rootDir);
    const target = realpathSync(path);
    const stat = statSync(target);
    if (!stat.isDirectory() && !stat.isFile()) return null; // a device or a socket
    return { kind: stat.isDirectory() ? "folder" : "file", outside: target !== root && !target.startsWith(root.endsWith(sep) ? root : root + sep) };
  } catch {
    return null;
  }
}
