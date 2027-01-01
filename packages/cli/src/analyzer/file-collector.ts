/**
 * File collector
 *
 * Collect TypeScript/JavaScript files for analysis
 */

import { existsSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { followLink } from "./unread.js";

export interface CollectOptions {
  rootDir: string;
  include?: string[];
  exclude?: string[];
  extensions?: string[];
  staged?: boolean;
  /** Told about each folder that cannot be read: its files are not in the list. */
  onUnread?: (path: string) => void;
}

const DEFAULT_INCLUDE = ["src", "app", "components", "pages"];
const DEFAULT_EXCLUDE = [
  "node_modules",
  ".git",
  ".next",
  "dist",
  "build",
  "out",
  "__tests__",
  "__mocks__",
];
const DEFAULT_EXTENSIONS = [".tsx", ".jsx", ".ts", ".js"];

/**
 * Collect files to analyze
 */
export async function collectFiles(options: CollectOptions): Promise<string[]> {
  const {
    rootDir,
    include,
    extensions = DEFAULT_EXTENSIONS,
  } = options;

  // Merge default excludes with user-provided excludes
  const allExcludes = [...DEFAULT_EXCLUDE, ...(options.exclude || [])];

  const files: string[] = [];

  // Directory names to exclude (no glob)
  const excludeSet = new Set(allExcludes.filter((e) => !e.includes("*")));

  // Glob patterns to exclude
  const globPatterns = allExcludes.filter((e) => e.includes("*"));

  // Determine which directories to scan
  let dirsToScan: string[] = [];

  if (include && include.length > 0) {
    // If user explicitly provided include patterns, use them
    const existingDirs = include.filter((dir) => existsSync(join(rootDir, dir)));
    dirsToScan = existingDirs.length > 0 ? existingDirs : ["."];
  } else {
    // If no config-based include, use smart defaults:
    // Check if DEFAULT_INCLUDE directories exist in rootDir
    const existingDefaults = DEFAULT_INCLUDE.filter((dir) =>
      existsSync(join(rootDir, dir)),
    );

    if (existingDefaults.length > 0) {
      // Found some default dirs, scan those
      dirsToScan = existingDefaults;
    } else {
      // No default dirs found, scan entire root directory
      dirsToScan = ["."];
    }
  }

  const seen = new Set<string>();
  for (const dir of dirsToScan) {
    const fullDir = join(rootDir, dir);
    collectFromDir(
      fullDir,
      rootDir,
      files,
      excludeSet,
      extensions,
      globPatterns,
      options.onUnread,
      seen,
    );
  }

  return files;
}

function collectFromDir(
  dir: string,
  rootDir: string,
  files: string[],
  excludeSet: Set<string>,
  extensions: string[],
  globPatterns: string[] = [],
  onUnread?: (path: string) => void,
  /** The folders read so far, by their real path: a link can lead back to one. */
  seen: Set<string> = new Set(),
): void {
  try {
    const real = realpathSync(dir);
    if (seen.has(real)) return;
    seen.add(real);
    const entries = readdirSync(dir, { withFileTypes: true });

    for (const entry of entries) {
      if (excludeSet.has(entry.name)) continue;

      const fullPath = join(dir, entry.name);

      const link = entry.isSymbolicLink() ? followLink(rootDir, fullPath) : null;
      if (link?.outside) {
        // Not read: its texts would be in the report.
        const code = link.kind === "folder" || extensions.some((ext) => entry.name.endsWith(ext));
        if (code && !shouldExcludeFile(fullPath, globPatterns)) onUnread?.(fullPath);
      } else if (entry.isDirectory() || link?.kind === "folder") {
        // Check if directory matches glob pattern like **/components/ui/**
        if (shouldExcludeFile(fullPath, globPatterns)) continue;
        collectFromDir(
          fullPath,
          rootDir,
          files,
          excludeSet,
          extensions,
          globPatterns,
          onUnread,
          seen,
        );
      } else if (entry.isFile() || link) {
        const ext = entry.name.slice(entry.name.lastIndexOf("."));
        if (extensions.includes(ext)) {
          // Check if file matches glob pattern
          if (shouldExcludeFile(fullPath, globPatterns)) continue;
          files.push(fullPath);
        }
      }
    }
  } catch {
    // A folder nobody can read does not stop the scan
    onUnread?.(dir);
  }
}

/**
 * Check if file matches exclude patterns
 */
export function shouldExcludeFile(
  filePath: string,
  patterns: string[],
): boolean {
  const fileName = filePath.split("/").pop() || "";

  for (const pattern of patterns) {
    // Handle **/filename.ext pattern (match filename anywhere)
    if (pattern.startsWith("**/") && !pattern.slice(3).includes("/")) {
      const filePattern = pattern.slice(3); // Remove **/
      if (filePattern.includes("*")) {
        // Convert glob to regex: *.stories.tsx -> .*\.stories\.tsx
        const regex = new RegExp(
          "^" + filePattern.replace(/\./g, "\\.").replace(/\*/g, ".*") + "$",
        );
        if (regex.test(fileName)) return true;
      } else if (fileName === filePattern) {
        return true;
      }
    }
    // Handle **/dir/** pattern (match directory path)
    else if (pattern.startsWith("**/") && pattern.endsWith("/**")) {
      const dirName = pattern.slice(3, -3); // Remove **/ and /**
      if (
        filePath.includes(`/${dirName}/`) ||
        filePath.includes(`${dirName}/`)
      ) {
        return true;
      }
    }
    // Handle **/*.ext pattern (match extension)
    else if (pattern.startsWith("**/*.")) {
      const ext = pattern.slice(4);
      if (fileName.endsWith(ext)) return true;
    }
    // Handle simple glob
    else if (pattern.includes("*")) {
      const regex = new RegExp(
        "^" +
          pattern
            .replace(/\./g, "\\.")
            .replace(/\*\*/g, ".*")
            .replace(/\*/g, "[^/]*") +
          "$",
      );
      if (regex.test(filePath) || regex.test(fileName)) return true;
    }
    // Simple string match
    else if (filePath.includes(pattern)) {
      return true;
    }
  }

  return false;
}
