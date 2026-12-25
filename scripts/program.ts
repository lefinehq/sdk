// The programs the repo scripts start (npm, bun, git, tar, npx), by full path from PATH: the CLI's own lookup, so never
// a file in the current folder or in a node_modules/.bin. tests/repo-policy/program-starts.test.ts keeps it that way.
// A full path is already an answer (verify-published.ts starts the tsc of the folder it just installed).
import { isAbsolute } from "node:path";
import { resolveExecutable, type ExecDeps } from "../packages/cli/src/utils/safe-exec";

export function program(name: string, deps: ExecDeps = {}): string {
  const file = isAbsolute(name) ? name : resolveExecutable(name, deps);
  if (!file) throw new Error(`${name} was not found in PATH (the current folder is not searched)`);
  return file;
}
