// The programs the repo scripts start (npm, bun, git, tar, npx), by full path from PATH: the CLI's own lookup, so never
// a file in the current folder or in a node_modules/.bin. tests/repo-policy/program-starts.test.ts keeps it that way.
import { resolveExecutable, type ExecDeps } from "../packages/cli/src/utils/safe-exec";

export function program(name: string, deps: ExecDeps = {}): string {
  const file = resolveExecutable(name, deps);
  if (!file) throw new Error(`${name} was not found in PATH (the current folder is not searched)`);
  return file;
}
