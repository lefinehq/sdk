/**
 * Shapes of the `strings.*` actions as this client uses them.
 *
 * Written from the actions' documented outputs (`/v1/ops/strings.*`); the types
 * below are the parts of those outputs this client reads.
 */

export interface AppSummary {
  id: string;
  slug: string;
  name: string;
  sourceLocale: string;
  targetLocales: string[];
  keyCount: number;
  /** What a release serves where a translation is missing: the source text, or nothing (the app then shows the key's name). */
  cdn?: { fallbackToSource?: boolean };
}

/** Input of strings.import.preview; apply takes the same plus `digest`. */
export interface ImportFileInput {
  appId: string;
  locale: string;
  namespace: string;
  fileName: string;
  content: string;
  /** Target languages: reviewed (default) or approved (lefine import from a tool that tracked approval). */
  state?: "reviewed" | "approved";
  /** With namespace "*" only. false: the server leaves the texts it has. */
  overwrite?: boolean;
  /** With namespace "*" only, target languages: a text that is the source text unchanged goes in too. */
  includeSame?: true;
}

export interface ChangeItem {
  namespace: string;
  key: string;
  kind: "added" | "edited" | "removed";
  before: string | null;
  after: string | null;
  author: string | null;
}

export interface ChangeSet {
  locales: Array<{
    locale: string;
    added: number;
    edited: number;
    removed: number;
    items: ChangeItem[];
    truncated: boolean;
  }>;
}

/** Texts of a language that are still the source text (three words or more). Lefine does not import them, so it can draft them. */
export interface SourceCopies {
  texts: number;
  /** Of these, the ones Lefine has no text for: the language misses them. */
  missing: number;
  /** The first ones, the missing first. */
  keys: string[];
}

export interface ImportPreview {
  /** Pass to strings.import.apply: what was shown is what is applied. */
  digest: string;
  source: number;
  tally: { created: number; updated: number; skipped: number; dropped: number };
  dropped: Array<{ key: string; reason: string }>;
  newNamespace: boolean;
  /** Texts in Lefine now that the file would write over, and how many a person wrote or approved. Absent from an older server. */
  replaces?: { texts: number; byPeople: number };
  /** Texts the import leaves out because they are the source text unchanged; also counted in `tally.skipped`. Absent from an older server. */
  sourceCopies?: SourceCopies;
  /** `overwrite: false`: texts of the file left out because Lefine has another one. */
  kept?: { texts: number; keys: string[] };
  /** Namespace "*" only: what the file does to each one. `alone`: it has to go in a call of its own. */
  namespaces?: Array<{ name: string; created: number; updated: number; skipped: number; dropped: number; leftOut: number; kept: number; isNew: boolean; alone: boolean }>;
  alreadyImported: { runId: string; at: string } | null;
  /** Empty `locales`: nothing would change. */
  changes: ChangeSet;
}

export type RunStatus = "running" | "waiting" | "succeeded" | "partial" | "failed";

export interface Run {
  id: string;
  status: RunStatus;
  steps: Array<{ name: string; status: string; detail: string }>;
  counts: { source: number; pushed: number; live: number | null };
  tally: { created: number; updated: number; skipped: number; dropped: number; failed?: number };
  failure?: { step: string; reason: string; fixAction: string };
}

/** A target language that misses texts after a release. `keys` names the first few. */
export interface IncompleteLanguage {
  locale: string;
  missing: number;
  /** Source texts of the app that are ready to go live. */
  of: number;
  keys: string[];
}

/** Result of strings.import.apply and strings.releases.publish. */
export interface RunOutput {
  run: Run;
  replayed: boolean;
  /** Publish: the languages that miss texts. Absent when there are none, and from an older server. */
  incomplete?: IncompleteLanguage[];
  /** Publish: said instead of `incomplete` when the server could not look. */
  notChecked?: string;
}

export interface CheckPage {
  keys: number;
  checked: number;
  problems: Array<{ namespace: string; key: string; locale: string; reason: string; message: string }>;
  nextCursor: string | null;
}

export interface ReleasePreview {
  appId: string;
  cdnEnabled: boolean;
  liveVersion: string | null;
  locales: Array<{
    locale: string;
    willServe: number;
    draftsExcluded: number;
    added: number;
    edited: number;
    removed: number;
  }>;
  keysAdded: number;
  keysChanged: number;
  keysRemoved: number;
  blocker: string | null;
  /** The list a yes to this preview covers. Absent when a publish would change nothing, and from an older server. */
  digest?: string;
  /** The languages that miss texts once this release is out. Absent when there are none, and from an older server. */
  incomplete?: IncompleteLanguage[];
}

/**
 * How the server's blocker starts when everything that is ready is live ("Nothing to publish: every language is already
 * live."): not an error. Only the start, so the server can say the rest in other words. "Nothing to publish: no
 * translation is reviewed or approved yet." is an error: something is waiting for a person.
 */
export const NOTHING_TO_PUBLISH = "Nothing to publish: every";

/** The preview has a release for which no file changes: a translation that is the same word as the source, or a live file to put back. */
export const releasesWithoutChanges = (p: ReleasePreview): boolean =>
  !p.blocker && Boolean(p.digest) && p.locales.every((l) => !(Number(l.added) + Number(l.edited) + Number(l.removed)));

export interface DeliveryCheck {
  locale: string;
  version: string;
  expectedKeys: number;
  servedKeys: number;
  status: "ok" | "partial" | "empty";
  checkedAt?: string;
}

/** strings.delivery.checks: the latest version and a check per locale. */
export interface DeliveryChecks {
  version: string | null;
  checks: DeliveryCheck[];
}

/** Lists come as `{ items }`, or `{ items, nextCursor }` when they page. */
export function itemsOf<T>(result: unknown): T[] {
  const items = (result as { items?: unknown } | null)?.items;
  return Array.isArray(items) ? (items as T[]) : [];
}
