/**
 * Text from the server, from translators or from files is printed to a
 * terminal, where ESC, C0 and C1 control characters can rewrite the screen
 * (clear lines, fake a "published" line). Everything not typed by the CLI
 * itself goes through `safeText` first, and JSON through `safeJson`.
 */

// Tab stays. Newline, carriage return, other C0, DEL and C1 become visible escapes,
// so a multi-line text cannot fake extra lines either. Bidi overrides and line
// separators reorder or break lines, so they are shown as escapes too.
// eslint-disable-next-line no-control-regex -- matching control characters is what this does
const UNSAFE = new RegExp("[\\x00-\\x08\\x0a-\\x1f\\x7f-\\x9f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]", "g");

export function safeText(value: unknown): string {
  const text = typeof value === "string" ? value : String(value ?? "");
  return text.replace(UNSAFE, (ch) => {
    const code = ch.codePointAt(0)!;
    return code <= 0xff ? `\\x${code.toString(16).padStart(2, "0")}` : `\\u${code.toString(16).padStart(4, "0")}`;
  });
}

/** What was typed after a --token on this command line, also as it looks after safeText. Short ones are no keys. */
function typedKeys(argv: string[]): string[] {
  const typed = argv.flatMap((word, i) => (word.startsWith("--token=") ? [word.slice(8)] : argv[i - 1] === "--token" ? [word] : []));
  return typed.flatMap((key) => [key, key.trim(), safeText(key)]).filter((key) => key.length > 5);
}

/**
 * Takes keys out of a text about a request that failed: fetch and proxies quote the whole header. `keys` are the values
 * that were sent; anything after "Bearer", what was typed as a --token (also at the wrong place, where an error repeats
 * it) and anything that looks like a Lefine key goes too.
 */
export function hideKeys(text: string, ...keys: Array<string | undefined>): string {
  let hidden = text;
  for (const key of [...keys, ...typedKeys(process.argv)]) if (key) hidden = hidden.split(key).join("[key]");
  return hidden.replace(/\bbearer\s+[^'"]+/gi, "Bearer [key]").replace(/\blfn_[A-Za-z0-9_-]{6,}/g, "[key]");
}

// JSON.stringify escapes C0 (\x00-\x1f) but not DEL, C1 or bidi controls: a C1 CSI (\x9b) can still drive a terminal.
const UNSAFE_IN_JSON = new RegExp("[\\x7f-\\x9f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]", "g");

/** JSON.stringify, then DEL, C1 and bidi controls as \\uXXXX: still valid JSON that parses to the same value. */
export function safeJson(value: unknown, indent?: number): string {
  return JSON.stringify(value, null, indent).replace(UNSAFE_IN_JSON, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
}
