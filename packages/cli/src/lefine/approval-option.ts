/**
 * --approval, checked once for every command that has it, before any call. A script with an empty variable
 * (`--approval "$ID"`) must not become a run that nobody approved.
 */

import type { Command } from "commander";
import { fail } from "./auth-commands.js";
import { APPROVAL_ID } from "./client.js";

export function checkApprovalOption(program: Command): void {
  program.hook("preAction", (_program, command) => {
    const { approval, json } = command.opts() as { approval?: string; json?: boolean };
    if (approval === undefined || APPROVAL_ID.test(approval)) return;
    fail(new Error("--approval needs the id of an approval: apr_ and 32 characters, as the CLI printed it. Nothing was sent. To ask a person, run the command without --approval."), json);
  });
}
