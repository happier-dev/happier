/**
 * The plain text a searchable row is matched by. `label` is the row's visible name; `subtitle` its
 * visible second line; `searchText` hidden metadata that may match; `exactSearchText` newline-separated
 * canonical identities (an id, a path) that count only on exact equality.
 */
export type HappierQueryText = Readonly<{
  label: string;
  subtitle?: string;
  searchText?: string;
  exactSearchText?: string;
  /** Optional preference within one relevance band. Missing ranks have priority zero. */
  searchRank?: number;
}>;

export type HappierQueryRankOptions = Readonly<{
  /**
   * Leave the subtitle out of matching. For domains whose subtitle repeats the query's context on every
   * row (a path picker, where each child's subtitle contains its parent folder).
   */
  matchSubtitle?: boolean;
}>;

type PreparedQueryText = {
  rawLabel: string;
  label: string;
  rawSubtitle: string | undefined;
  subtitle: string | undefined;
  subtitlePrepared: boolean;
  rawSearchText: string | undefined;
  searchText: string | undefined;
  searchTextPrepared: boolean;
  rawExactSearchText: string | undefined;
  exactSingle: string | undefined;
  exactSet: Set<string> | undefined;
  exactPrepared: boolean;
};

const preparedTextCache = new WeakMap<object, PreparedQueryText>();

function isAsciiWhitespace(code: number): boolean {
  return code === 32 || (code >= 9 && code <= 13);
}

function populateExactLines(entry: PreparedQueryText, raw: string | undefined): void {
  entry.rawExactSearchText = raw;
  entry.exactPrepared = true;
  entry.exactSingle = undefined;
  entry.exactSet = undefined;
  if (!raw) return;

  const len = raw.length;
  let start = 0;
  let first: string | undefined;
  let set: Set<string> | undefined;
  while (start <= len) {
    let end = raw.indexOf('\n', start);
    if (end === -1) end = len;
    let lo = start;
    let hi = end;
    while (lo < hi && isAsciiWhitespace(raw.charCodeAt(lo))) lo += 1;
    while (hi > lo && isAsciiWhitespace(raw.charCodeAt(hi - 1))) hi -= 1;
    if (hi > lo) {
      const slice = lo === 0 && hi === len ? raw : raw.slice(lo, hi);
      const token = slice.trim().toLowerCase();
      if (token.length > 0) {
        if (first === undefined) {
          first = token;
        } else if (set === undefined) {
          if (token !== first) {
            set = new Set([first, token]);
          }
        } else {
          set.add(token);
        }
      }
    }
    if (end === len) break;
    start = end + 1;
  }
  if (set !== undefined) {
    entry.exactSet = set;
  } else {
    entry.exactSingle = first;
  }
}

function getPreparedEntry(cacheKey: object | null, text: HappierQueryText): PreparedQueryText {
  if (cacheKey !== null) {
    const cached = preparedTextCache.get(cacheKey);
    if (cached !== undefined) {
      if (cached.rawLabel !== text.label) {
        cached.rawLabel = text.label;
        cached.label = text.label.toLowerCase();
      }
      return cached;
    }
    const created: PreparedQueryText = {
      rawLabel: text.label,
      label: text.label.toLowerCase(),
      rawSubtitle: undefined,
      subtitle: undefined,
      subtitlePrepared: false,
      rawSearchText: undefined,
      searchText: undefined,
      searchTextPrepared: false,
      rawExactSearchText: undefined,
      exactSingle: undefined,
      exactSet: undefined,
      exactPrepared: false,
    };
    preparedTextCache.set(cacheKey, created);
    return created;
  }
  return {
    rawLabel: text.label,
    label: text.label.toLowerCase(),
    rawSubtitle: undefined,
    subtitle: undefined,
    subtitlePrepared: false,
    rawSearchText: undefined,
    searchText: undefined,
    searchTextPrepared: false,
    rawExactSearchText: undefined,
    exactSingle: undefined,
    exactSet: undefined,
    exactPrepared: false,
  };
}

function hasPreparedExactMatch(entry: PreparedQueryText, raw: string | undefined, normalized: string): boolean {
  if (!raw) return false;
  if (!entry.exactPrepared || entry.rawExactSearchText !== raw) {
    populateExactLines(entry, raw);
  }
  if (entry.exactSet !== undefined) return entry.exactSet.has(normalized);
  return entry.exactSingle !== undefined && entry.exactSingle === normalized;
}

/**
 * The one query ranking for searchable lists (core pickers and the public List). A case-insensitive query
 * keeps matching items in four bands, ordered by ascending rank and then by caller order:
 *   1. the label starts with the query, or an exact identity equals it;
 *   2. the label contains it;
 *   3. the subtitle contains it;
 *   4. the hidden search text contains it.
 * Items that match nothing are dropped. An empty query returns the caller's array itself, so a list can
 * skip re-deriving its window.
 */
export function rankHappierQueryMatches<Item>(
  items: readonly Item[],
  query: string,
  textOf: (item: Item) => HappierQueryText,
  options?: HappierQueryRankOptions,
): readonly Item[] {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) return items;
  const matchSubtitle = options?.matchSubtitle !== false;
  const band0: Item[] = [];
  const band1: Item[] = [];
  const band2: Item[] = [];
  const band3: Item[] = [];
  let ranks: Map<Item, number> | undefined;
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    const text = textOf(item);
    if (text.searchRank) {
      ranks ??= new Map();
      ranks.set(item, text.searchRank);
    }
    const cacheKey = item !== null && typeof item === 'object'
      ? (item as object)
      : (text !== null && typeof text === 'object' ? (text as object) : null);
    const entry = getPreparedEntry(cacheKey, text);
    const labelIndex = entry.label.indexOf(normalized);
    if (
      labelIndex === 0 ||
      hasPreparedExactMatch(entry, text.exactSearchText, normalized)
    ) {
      band0.push(item);
    } else if (labelIndex > 0) {
      band1.push(item);
    } else if (matchSubtitle && text.subtitle !== undefined) {
      if (!entry.subtitlePrepared || entry.rawSubtitle !== text.subtitle) {
        entry.rawSubtitle = text.subtitle;
        entry.subtitle = text.subtitle.toLowerCase();
        entry.subtitlePrepared = true;
      }
      if (entry.subtitle!.indexOf(normalized) !== -1) {
        band2.push(item);
        continue;
      }
      if (text.searchText !== undefined) {
        if (!entry.searchTextPrepared || entry.rawSearchText !== text.searchText) {
          entry.rawSearchText = text.searchText;
          entry.searchText = text.searchText.toLowerCase();
          entry.searchTextPrepared = true;
        }
        if (entry.searchText!.indexOf(normalized) !== -1) {
          band3.push(item);
        }
      }
    } else if (text.searchText !== undefined) {
      if (!entry.searchTextPrepared || entry.rawSearchText !== text.searchText) {
        entry.rawSearchText = text.searchText;
        entry.searchText = text.searchText.toLowerCase();
        entry.searchTextPrepared = true;
      }
      if (entry.searchText!.indexOf(normalized) !== -1) {
        band3.push(item);
      }
    }
  }
  if (ranks) {
    const ranksByItem = ranks;
    const compareRank = (a: Item, b: Item) => (ranksByItem.get(a) ?? 0) - (ranksByItem.get(b) ?? 0);
    for (const band of [band0, band1, band2, band3]) band.sort(compareRank);
  }
  if (band1.length === 0 && band2.length === 0 && band3.length === 0) return band0;
  for (let i = 0; i < band1.length; i += 1) band0.push(band1[i]!);
  for (let i = 0; i < band2.length; i += 1) band0.push(band2[i]!);
  for (let i = 0; i < band3.length; i += 1) band0.push(band3[i]!);
  return band0;
}
