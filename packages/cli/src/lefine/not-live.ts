/**
 * The languages that miss texts after a release, as the server names them (`incomplete`, or `notChecked` when it could
 * not look). An older server sends neither, and then nothing is said: no answer is not "complete".
 */

import { safeText as s } from "./safe-text.js";
import type { IncompleteLanguage } from "./types.js";

const count = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** "tr misses 1 text of 47: cart.giftWrap". Server text, so it is safe to print as it is returned. */
export function missesLine(l: IncompleteLanguage): string {
  const missing = count(l.missing);
  const of = count(l.of);
  const texts = (n: number) => `${n} ${n === 1 ? "text" : "texts"}`;
  if (missing >= of) return `${s(l.locale)} misses all ${texts(missing)}`;
  const keys = Array.isArray(l.keys) ? l.keys : [];
  const more = missing - keys.length;
  return `${s(l.locale)} misses ${texts(missing)} of ${of}${keys.length > 0 ? `: ${keys.map(s).join(", ")}${more > 0 ? ` and ${more} more` : ""}` : ""}`;
}

/** The lines for a terminal; none when the server names no language. */
export function notLiveLines(answer: { incomplete?: IncompleteLanguage[]; notChecked?: string }): string[] {
  const languages = Array.isArray(answer.incomplete) ? answer.incomplete : [];
  return [
    ...(languages.length > 0 ? ["  Not live yet:", ...languages.map((l) => `    ${missesLine(l)}`)] : []),
    ...(answer.notChecked ? [`  ${s(answer.notChecked)}`] : []),
  ];
}

/** The same two fields for --json, only when the server sent them. */
export const notLiveJson = (answer: { incomplete?: IncompleteLanguage[]; notChecked?: string }) => ({
  ...(answer.incomplete !== undefined ? { incomplete: answer.incomplete } : {}),
  ...(answer.notChecked !== undefined ? { notChecked: answer.notChecked } : {}),
});
