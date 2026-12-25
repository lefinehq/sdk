/** The commands the CLI prints for a person or an agent to run next. They must work as they are printed. */

/** One word of a command for the shell. Plain words stay as they are. */
export function shellWord(word: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(word)) return word;
  return process.platform === "win32" ? `"${word.replace(/"/g, '\\"')}"` : `'${word.replace(/'/g, "'\\''")}'`;
}

/**
 * `npx lefine <words> <flags>`. A flag that is undefined or false was not used and is left out; true has no value.
 * A value that starts with a dash is given as --flag=value, and such a word comes last, after `--`: else it reads as a flag.
 */
export function rerunCommand(words: string[], flags: Record<string, string | boolean | undefined>): string {
  const used = Object.entries(flags).flatMap(([flag, value]) => {
    if (value === undefined || value === false) return [];
    if (value === true) return [flag];
    return value.startsWith("-") ? [`${flag}=${value}`] : [flag, value];
  });
  const dashed = words.findIndex((word) => word.startsWith("-"));
  const [before, after] = dashed === -1 ? [words, []] : [words.slice(0, dashed), ["--", ...words.slice(dashed)]];
  return ["npx", "lefine", ...before, ...used, ...after].map(shellWord).join(" ");
}

/** The same command with the approval's id, which is known once the server asked. */
export const rerunWith =
  (words: string[], flags: Record<string, string | boolean | undefined>) =>
  (approval: string): string =>
    rerunCommand(words, { ...flags, "--approval": approval });
