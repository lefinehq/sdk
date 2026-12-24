/** The commands the CLI prints for a person or an agent to run next. They must work as they are printed. */

/** One word of a command for the shell. Plain words stay as they are. */
export function shellWord(word: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(word)) return word;
  return process.platform === "win32" ? `"${word.replace(/"/g, '\\"')}"` : `'${word.replace(/'/g, "'\\''")}'`;
}

/** `npx lefine <words> <flags>`. A flag that is undefined or false was not used and is left out; true has no value. */
export function rerunCommand(words: string[], flags: Record<string, string | boolean | undefined>): string {
  const used = Object.entries(flags).flatMap(([flag, value]) => (value === undefined || value === false ? [] : value === true ? [flag] : [flag, value]));
  return ["npx", "lefine", ...words, ...used].map(shellWord).join(" ");
}
