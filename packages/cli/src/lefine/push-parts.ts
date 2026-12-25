/**
 * What one import call of a push holds. Every namespace of a language goes in one call, namespace "*", as far as the server
 * takes them together. One call per namespace took 14 minutes for 29 namespaces in 2 languages (2026-12-25).
 *
 * A push somebody watches still asks per namespace, so only `--yes` sends them together. Two namespaces stay on their own:
 * one the server marks `alone` (a changed source text of it waits for a person), and one too big to share a call. A server
 * from before "*" refuses the name, and then every namespace goes on its own as before.
 *
 * `--include-same` is an option of "*" only: with it a namespace that goes alone is a "*" file too, and a server that does
 * not take that is an error. Going on without it would leave out the texts the person asked for.
 */

import { LefineError, type OpClient } from "./client.js";
import type { ImportFileInput, ImportPreview } from "./types.js";

export const EVERY_NAMESPACE = "*";
/** What the server takes in one call: 5,000 texts of many namespaces, and 5,000,000 characters of file. */
const MAX_TEXTS = 5_000;
const MAX_CHARS = 4_500_000;

export interface Part {
  input: ImportFileInput;
  /** The namespaces in it, each as the call of its own it would be. One: `input` is that call. */
  single: ImportFileInput[];
}

export const together = (part: Part): boolean => part.input.namespace === EVERY_NAMESPACE;
export const namesIn = (parts: Part[]): string[] => parts.flatMap((p) => p.single.map((i) => i.namespace));

/** Every value that is not an object, as the server counts a file. */
function leaves(node: unknown): number {
  if (!node || typeof node !== "object" || Array.isArray(node)) return 1;
  return Object.values(node).reduce((n: number, v) => n + leaves(v), 0);
}

function join(single: ImportFileInput[]): Part {
  const [first] = single;
  if (single.length === 1 && !first!.includeSame) return { input: first!, single };
  const content = `{${single.map((i) => `${JSON.stringify(i.namespace)}:${i.content}`).join(",")}}`;
  return { input: { ...first!, namespace: EVERY_NAMESPACE, fileName: `${first!.locale}.json`, content }, single };
}

/** One part per namespace. */
export const apart = (single: ImportFileInput[]): Part[] => single.map((i) => join([i]));

/** As few parts as the server takes, in the file's order. */
export function parts(single: ImportFileInput[]): Part[] {
  const out: ImportFileInput[][] = [];
  let [texts, chars] = [0, 0];
  for (const input of single) {
    // Only a JSON file can go into another one.
    const n = input.fileName.endsWith(".json") ? leaves(JSON.parse(input.content)) : Number.POSITIVE_INFINITY;
    const size = input.content.length + input.namespace.length + 8;
    if (out.length === 0 || texts + n > MAX_TEXTS || chars + size > MAX_CHARS) {
      out.push([]);
      [texts, chars] = [0, 0];
    }
    out.at(-1)!.push(input);
    texts += n;
    chars += size;
  }
  return out.map(join);
}

const notIncluded = (said?: string) =>
  new Error(`This Lefine server did not take the texts with --include-same, and none of them was pushed.${said ? ` It said: ${said}` : ""} Push without it, and save those texts in Lefine.`);

/**
 * The preview of many namespaces, or null when the server does not take them together: then each goes on its own. Never null
 * with `--include-same`: on its own a namespace would be the same call again, without end.
 */
export async function previewTogether(ops: OpClient, part: Part, keep: boolean): Promise<ImportPreview | null> {
  let preview: ImportPreview;
  try {
    preview = await ops.callOp<ImportPreview>("strings.import.preview", { ...part.input, ...(keep ? { overwrite: false } : {}) });
  } catch (err) {
    // Also a file it does take but not like this (a bad name, a text at the top): on its own that namespace says why.
    if (!(err instanceof LefineError && err.code === "BAD_INPUT")) throw err;
    if (part.input.includeSame) throw notIncluded(err.message);
    return null;
  }
  // A server that does not know the option leaves them out and says so.
  if (part.input.includeSame && (!preview.namespaces || Number(preview.sourceCopies?.texts) !== 0)) throw notIncluded();
  if (!preview.namespaces) return null;
  // `--no-overwrite` never rests on a server that did not say it kept the texts.
  if (keep && (!preview.kept || !preview.replaces || Number(preview.replaces.texts) > 0)) {
    if (part.input.includeSame) throw new Error("This Lefine server did not say that it keeps the texts it has, so nothing more was pushed. Push without --include-same or without --no-overwrite.");
    return null;
  }
  return preview;
}

/** Null when the part can go as it is, else what goes instead: the namespaces that go on their own, after the rest together. */
export function withoutAlone(part: Part, preview: ImportPreview): Part[] | null {
  const alone = new Set((preview.namespaces ?? []).filter((n) => n.alone).map((n) => n.name));
  const rest = part.single.filter((i) => !alone.has(i.namespace));
  // Nothing to take out, or already on its own. Also for a name that is not in the file: going round again would not end.
  if (rest.length === part.single.length || part.single.length === 1) return null;
  return [...(rest.length > 0 ? [join(rest)] : []), ...apart(part.single.filter((i) => alone.has(i.namespace)))];
}
