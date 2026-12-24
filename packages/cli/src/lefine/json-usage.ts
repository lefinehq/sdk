/**
 * With --json, a wrong command line gets one JSON object on stdout too. Commander alone says it in plain text on stderr,
 * and a program that reads stdout finds nothing. The plain text stays on stderr, and the exit code stays the same.
 */

import type { Command } from "commander";
import { hideKeys, safeJson, safeText } from "./safe-text.js";

/** A key typed as an option the command does not have, or as a command: the message must not repeat it. */
const withoutKeys = (text: string) => hideKeys(text.replace(/(--token)=[\s\S]*'/, "$1'"));

/** Call it before the commands are added: they take the exit callback over from the program when they are made. */
export function jsonUsageErrors(program: Command, argv: string[] = process.argv): void {
  program.configureOutput({ outputError: (text, write) => write(withoutKeys(text)) });
  // `--project --token=<key>`: the key would be the project, to be sent, stored or repeated.
  program.hook("preAction", (_program, command) => {
    const values = command.opts() as Record<string, unknown>;
    for (const option of command.options)
      if ([values[option.attributeName()]].flat().some((v) => typeof v === "string" && v.startsWith("--token="))) command.error(`error: option '${option.flags}' argument missing`, { code: "commander.optionMissingArgument" });
  });
  if (!argv.includes("--json")) return;

  program.exitOverride((err) => {
    if (err.exitCode !== 0) {
      const said = err.code === "commander.help" ? "This needs a command. See `lefine --help`." : err.message.replace(/^error: /, "");
      console.log(safeJson({ ok: false, code: "ERROR", error: safeText(withoutKeys(said).replace(/\s*\n\s*/g, " ")) }));
    }
    process.exit(err.exitCode);
  });

  // Commander gives an option the next word, whatever it is: `init --create --json` would make an app named "--json".
  program.hook("preAction", (_program, command) => {
    const values = command.opts() as Record<string, unknown>;
    for (const option of command.options) {
      const value = values[option.attributeName()];
      if (!option.required || typeof value !== "string" || !value.startsWith("--") || !command.options.some((o) => o.long === value)) continue;
      const typed = argv.some((word, i) => (word === option.long || word === option.short) && argv[i + 1] === value);
      if (typed) command.error(`error: option '${option.flags}' argument missing`, { code: "commander.optionMissingArgument" });
    }
  });
}
