/**
 * What a push writes over: the warning before it (replacedBy), and `--no-overwrite`, which leaves those texts out.
 *
 * The API has no "only add" mode, so `--no-overwrite` takes the texts Lefine has out of the file, previews the rest and
 * applies it with that preview's digest. The digest is what makes it safe: the server refuses it (CONFLICT, nothing is
 * written) when anything in the app changed since the preview, so a text a person saves meanwhile is not replaced.
 */

import type { OpClient } from "./client.js";
import { safeText as s } from "./safe-text.js";
import { itemsOf, type ImportFileInput, type ImportPreview } from "./types.js";

export interface Replaced {
  /** Texts in Lefine now that the push would write over. */
  texts: number;
  /** How many of them a person wrote or approved. Absent when the server does not say. */
  byPeople?: number;
  /** True when there can be more: an older server lists only the first changes. */
  atLeast?: true;
}

/** What these previews would write over: the server's own count, else counted from the changes it lists. */
export function replacedBy(previews: ImportPreview[]): Replaced {
  const total: Replaced = { texts: 0, byPeople: 0 };
  for (const p of previews) {
    if (p.replaces) {
      total.texts += Number(p.replaces.texts) || 0;
      if (total.byPeople !== undefined) total.byPeople += Number(p.replaces.byPeople) || 0;
      continue;
    }
    const listed = p.changes?.locales ?? [];
    if (listed.length > 0) delete total.byPeople;
    for (const l of listed) {
      total.texts += l.items.filter((i) => i.before).length;
      if (l.truncated) total.atLeast = true;
    }
  }
  return total;
}

/** The warning, or null when nothing is replaced. */
export function replaceWarning(r: Replaced, isSource: boolean): string | null {
  if (r.texts === 0) return r.atLeast ? "This can replace texts that are in Lefine now: the server lists only a part of the changes. To keep them, add --no-overwrite." : null;
  const one = r.texts === 1;
  const n = `${r.atLeast ? "at least " : ""}${r.texts}`;
  const people = r.byPeople ? `, ${r.byPeople} of them written or approved by a person` : "";
  const keep = `To keep ${one && !r.atLeast ? "it" : "them"}, add --no-overwrite.`;
  // A key's push does not replace a source text on its own: Lefine asks a person (older servers replace it at once).
  if (isSource) return `${n[0]!.toUpperCase()}${n.slice(1)} source ${one ? "text differs from the one" : "texts differ from the ones"} in Lefine${people}. The new one replaces it, or waits for a person's yes in Lefine. ${keep}`;
  return `This replaces ${n} ${one ? "text that is" : "texts that are"} in Lefine now${people}. ${keep}`;
}

/** The first texts a preview lists as written over, as `namespace.key`. */
export const replacedKeys = (previews: ImportPreview[]): string[] =>
  previews.flatMap((p) => (p.changes?.locales ?? []).flatMap((l) => l.items.filter((i) => i.before).map((i) => `${i.namespace}.${i.key}`)));

/**
 * What this one preview writes over, also when an older server lists only the first changes: then the texts are read.
 * `atLeast` is left only for a file that is not JSON, which the CLI cannot compare itself.
 */
export async function replacedExactly(ops: OpClient, input: ImportFileInput, preview: ImportPreview): Promise<Replaced> {
  const r = replacedBy([preview]);
  if (!r.atLeast) return r;
  // Every text that is written over is in `updated`.
  if (!(Number(preview.tally.updated) > 0)) return { texts: 0 };
  if (!isJson(input)) return r;
  return { texts: Math.max(r.texts, without(JSON.parse(input.content) as Record<string, unknown>, await textsIn(ops, input)).kept.length) };
}

/** Why a push with only `--yes` stops at translations it would write over, and both ways on. */
export function refusal(r: Replaced, keys: string[], isImport = false): string {
  const named = keys.length > 0 ? ` (${keys.slice(0, 5).map(s).join(", ")}${r.texts > Math.min(5, keys.length) || r.atLeast ? ", ..." : ""})` : "";
  const count = r.texts === 0 ? "can replace translations" : `would replace ${r.atLeast ? "at least " : ""}${r.texts} ${r.texts === 1 ? "translation" : "translations"}`;
  const people = r.byPeople ? `, ${r.byPeople} of them written or approved by a person` : "";
  return `This ${isImport ? "import" : "push"} ${count} that ${r.texts === 1 && !r.atLeast ? "is" : "are"} in Lefine now${named}${people}. --yes alone does not do that. To keep what Lefine has, add --no-overwrite. To replace it with your file, add --overwrite.`;
}

/** The app's keys of one namespace, each with its text in `locale` ("" when it has none), as this key's owner sees them. */
async function textsIn(ops: OpClient, input: ImportFileInput): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const locale = input.locale.toLowerCase();
  let cursor: string | undefined;
  do {
    // No `locale` in the call: a tag in another case than the app's would come back as "no text".
    const page = await ops.callOp<{ nextCursor?: string | null }>("strings.keys.list", { appId: input.appId, namespace: input.namespace, limit: 200, ...(cursor ? { cursor } : {}) });
    for (const k of itemsOf<{ key: string; translations?: Record<string, { text?: string }> }>(page)) {
      found.set(k.key, Object.entries(k.translations ?? {}).find(([l]) => l.toLowerCase() === locale)?.[1]?.text ?? "");
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return found;
}

/** An i18next plural form: `items_one`, `items_ordinal_other`. The server makes one ICU key of a set, named `items`. */
const PLURAL_FORM = /^(.+?)_(?:ordinal_)?(?:zero|one|two|few|many|other)$/;

interface Rest {
  /** The file without the texts Lefine has. */
  content: Record<string, unknown>;
  /** Texts left in `content`. */
  texts: number;
  /** Left out: Lefine has another text. */
  kept: string[];
  /** Left out: Lefine has this very text. */
  same: number;
}

/** The file's texts Lefine does not have. Keys are joined with "." as the server joins them. */
function without(content: Record<string, unknown>, known: Map<string, string>): Rest {
  const rest: Rest = { content: {}, texts: 0, kept: [], same: 0 };
  // Plurals with a form that has a text: another form of it, alone, would become a second plural beside it.
  const started = new Set([...known].flatMap(([key, text]) => (text ? (PLURAL_FORM.exec(key)?.[1] ?? []) : [])));
  const walk = (node: Record<string, unknown>, at: string): Record<string, unknown> | null => {
    // No prototype: a key named __proto__ stays a key.
    const left: Record<string, unknown> = Object.create(null);
    for (const [name, value] of Object.entries(node)) {
      const key = at ? `${at}.${name}` : name;
      if (value && typeof value === "object" && !Array.isArray(value)) {
        const child = walk(value as Record<string, unknown>, key);
        if (child) left[name] = child;
        continue;
      }
      const plural = PLURAL_FORM.exec(key)?.[1];
      const has = known.get(key);
      if (has && has === value) rest.same++;
      else if (has || (plural && (known.get(plural) || (started.has(plural) && !known.has(key))))) rest.kept.push(key);
      else {
        left[name] = value;
        rest.texts++;
      }
    }
    return Object.keys(left).length > 0 ? left : null;
  };
  rest.content = walk(content, "") ?? {};
  return rest;
}

const isJson = (input: ImportFileInput) => input.fileName.endsWith(".json");

/** Throws unless this preview, applied with its digest, writes over no text. */
export async function assertReplacesNothing(ops: OpClient, input: ImportFileInput, preview: ImportPreview): Promise<void> {
  const r = replacedBy([preview]);
  if (r.texts === 0 && preview.replaces) return;
  if (r.texts === 0 && isJson(input)) {
    // An older server does not count. The texts are read after the preview: a later change makes its digest stale.
    const { kept, same } = without(JSON.parse(input.content) as Record<string, unknown>, await textsIn(ops, input));
    if (kept.length + same === 0) return;
  } else if (r.texts === 0 && !r.atLeast) return;
  throw new Error(
    isJson(input)
      ? `"${s(input.namespace)}" got a text in Lefine while pushing that this file would replace, so it was not applied (--no-overwrite). Run push again: it is left out then.`
      : `${s(input.fileName)} ${r.texts ? "would replace" : "can replace"} texts that are in Lefine, and --no-overwrite can take single texts out of a JSON file only. Nothing of it was applied. Push it as JSON, or take those texts out of it.`,
  );
}

export interface Kept {
  input: ImportFileInput;
  /** Null: Lefine has a text for every key, so there is nothing to send. */
  preview: ImportPreview | null;
  kept: string[];
  same: number;
}

/** Previews a file without the texts Lefine has, and makes sure that what is left replaces none. */
export async function previewKeeping(ops: OpClient, input: ImportFileInput): Promise<Kept> {
  let [rest, kept, same]: [ImportFileInput, string[], number] = [input, [], 0];
  if (isJson(input)) {
    const left = without(JSON.parse(input.content) as Record<string, unknown>, await textsIn(ops, input));
    [kept, same] = [left.kept.map((k) => `${input.namespace}.${k}`), left.same];
    if (left.texts === 0) return { input, preview: null, kept, same };
    rest = { ...input, content: JSON.stringify(left.content) };
  }
  const preview = await ops.callOp<ImportPreview>("strings.import.preview", rest);
  await assertReplacesNothing(ops, rest, preview);
  return { input: rest, preview, kept, same };
}
