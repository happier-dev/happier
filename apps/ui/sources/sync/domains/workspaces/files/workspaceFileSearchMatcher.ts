import type { FileSearchItem } from '@/sync/domains/fileSystem/fileSearchItem';

export function normalizeFileSearchText(value: string): string {
    return normalizeFileSearchSpelling(value).toLowerCase();
}

function normalizeFileSearchSpelling(value: string): string {
    const slashed = value.includes('\\') ? value.replace(/\\/g, '/') : value;
    return slashed.replace(/[-_ ]+/g, ' ').normalize('NFC');
}

function isFileSearchSeparatorCode(code: number): boolean {
    return code === 47 || code === 46 || code === 32;
}

function fileSearchRelevance(
    file: FileSearchItem,
    name: string,
    path: string,
    needle: string,
    needleLen: number,
    needleHasSlash: boolean,
    needleHasDot: boolean,
    needleDot: string,
    maxRelevance: number,
): number {
    if (path === needle || name === needle) return 0;
    if (maxRelevance === 0) return 9;
    if (!needleHasSlash) {
        if (!needleHasDot && file.fileType === 'file') {
            const extension = name.lastIndexOf('.');
            if (extension === needleLen && extension > 0 && name.startsWith(needle)) return 1;
        }
        if (maxRelevance === 1) return 9;
        if (name.startsWith(needleDot)) return 2;
        if (maxRelevance === 2) return 9;
        if (name.startsWith(needle)) return 3;
    } else {
        if (maxRelevance < 3) return 9;
        if (path.startsWith(needle)) return 3;
    }
    if (maxRelevance <= 3) return 9;
    const nameMatch = name.indexOf(needle);
    if (nameMatch >= 0) return nameMatch === 0 || isFileSearchSeparatorCode(name.charCodeAt(nameMatch - 1)) ? 4 : 5;
    if (maxRelevance <= 5) return 9;
    const pathMatch = path.indexOf(needle);
    if (pathMatch >= 0) return pathMatch === 0 || isFileSearchSeparatorCode(path.charCodeAt(pathMatch - 1)) ? 6 : 7;
    if (maxRelevance <= 7) return 9;
    return 8;
}

let cachedFileSearchCollatorCtor: typeof Intl.Collator | null = null;
let cachedFileSearchNameOrder: Intl.Collator | null = null;

function compareFileSearchNames(left: string, right: string): number {
    if (left === right) return 0;
    const Ctor = typeof Intl === 'object' && Intl !== null ? Intl.Collator : undefined;
    if (typeof Ctor === 'function') {
        if (cachedFileSearchCollatorCtor !== Ctor || cachedFileSearchNameOrder === null) {
            try {
                cachedFileSearchNameOrder = new Ctor('en', { numeric: true });
                cachedFileSearchCollatorCtor = Ctor;
            } catch {
                cachedFileSearchNameOrder = null;
                cachedFileSearchCollatorCtor = Ctor;
            }
        }
        if (cachedFileSearchNameOrder !== null) {
            return cachedFileSearchNameOrder.compare(left, right);
        }
    }
    return left < right ? -1 : 1;
}

export type WorkspaceFileSearchMatch = Readonly<{
    item: FileSearchItem;
    /** Normalized basename and path (no trailing slash), prepared once when the path was indexed. */
    rankName: string;
    rankPath: string;
    boundaryBonus: number;
    basenameBonus: number | null;
    boundaryMatch: boolean;
    basenameBoundaryMatch: boolean;
}>;

export type WorkspaceFileSearchIndex = Readonly<{
    search(query: string): WorkspaceFileSearchMatch[];
}>;

type RankedFileSearchEntry = Readonly<{ match: WorkspaceFileSearchMatch; relevance: number }>;

function compareMatchesWithRelevance(
    a: WorkspaceFileSearchMatch,
    aRelevance: number,
    b: WorkspaceFileSearchMatch,
    bRelevance: number,
): number {
    const relevanceOrder = aRelevance - bRelevance;
    if (relevanceOrder) return relevanceOrder;
    if (aRelevance === 8) {
        const aBasenameNull = a.basenameBonus === null;
        const bBasenameNull = b.basenameBonus === null;
        if (aBasenameNull !== bBasenameNull) return aBasenameNull ? 1 : -1;
        const aInitial = aBasenameNull ? a.boundaryMatch : a.basenameBoundaryMatch;
        const bInitial = bBasenameNull ? b.boundaryMatch : b.basenameBoundaryMatch;
        if (aInitial !== bInitial) return bInitial ? 1 : -1;
        const boundaryOrder = (b.basenameBonus ?? b.boundaryBonus) - (a.basenameBonus ?? a.boundaryBonus);
        if (boundaryOrder) return boundaryOrder;
    }
    return compareFileSearchNames(a.item.fileName, b.item.fileName)
        || compareFileSearchNames(a.item.fullPath, b.item.fullPath);
}

function compareRankedEntries(a: RankedFileSearchEntry, b: RankedFileSearchEntry): number {
    return compareMatchesWithRelevance(a.match, a.relevance, b.match, b.relevance);
}

/**
 * The one file-search ranker. With `limit`, only that many leading results are ordered:
 * a picker page is 8-12 rows while a short query on a large repository matches most of
 * it, and a full sort of every match per keystroke was the dominant cost. The leading
 * page is identical to the full order's prefix (same total comparator).
 */
export function rankFileSearchResults(matches: readonly WorkspaceFileSearchMatch[], query: string, limit = Infinity): FileSearchItem[] {
    const matchCount = matches.length;
    if (matchCount === 0 || limit < 1) return [];
    const needle = normalizeFileSearchText(query.trim()).replace(/\/$/, '');
    const needleLen = needle.length;
    const needleHasSlash = needle.includes('/');
    const needleHasDot = needle.includes('.');
    const needleDot = needleHasSlash ? '' : `${needle}.`;

    if (!(limit < matchCount)) {
        const ranked = new Array<RankedFileSearchEntry>(matchCount);
        for (let i = 0; i < matchCount; i += 1) {
            const match = matches[i]!;
            ranked[i] = {
                match,
                relevance: fileSearchRelevance(
                    match.item, match.rankName, match.rankPath,
                    needle, needleLen, needleHasSlash, needleHasDot, needleDot, 8,
                ),
            };
        }
        ranked.sort(compareRankedEntries);
        const result = new Array<FileSearchItem>(matchCount);
        for (let i = 0; i < matchCount; i += 1) result[i] = ranked[i]!.match.item;
        return result;
    }

    const pageMatches: WorkspaceFileSearchMatch[] = [];
    const pageRelevance: number[] = [];
    let worstRelevance = 8;
    for (let i = 0; i < matchCount; i += 1) {
        const match = matches[i]!;
        const full = pageMatches.length === limit;
        const relevance = fileSearchRelevance(
            match.item, match.rankName, match.rankPath,
            needle, needleLen, needleHasSlash, needleHasDot, needleDot,
            full ? worstRelevance : 8,
        );
        if (full) {
            if (relevance > worstRelevance) continue;
            if (compareMatchesWithRelevance(match, relevance, pageMatches[limit - 1]!, worstRelevance) >= 0) continue;
            pageMatches.pop();
            pageRelevance.pop();
        }
        let low = 0;
        let high = pageMatches.length;
        while (low < high) {
            const middle = (low + high) >> 1;
            if (compareMatchesWithRelevance(pageMatches[middle]!, pageRelevance[middle]!, match, relevance) <= 0) low = middle + 1;
            else high = middle;
        }
        pageMatches.splice(low, 0, match);
        pageRelevance.splice(low, 0, relevance);
        if (pageMatches.length === limit) worstRelevance = pageRelevance[limit - 1]!;
    }
    const result = new Array<FileSearchItem>(pageMatches.length);
    for (let i = 0; i < pageMatches.length; i += 1) result[i] = pageMatches[i]!.item;
    return result;
}

function prepareSearchText(value: string) {
    const cased = normalizeFileSearchSpelling(value);
    const lower = cased.toLowerCase();
    const basenameStart = lower.lastIndexOf('/', lower.length - (lower.endsWith('/') ? 2 : 1)) + 1;
    return { cased, lower, basenameStart };
}

function prepareSearchQuery(query: string): string {
    return normalizeFileSearchText(query.trim()).replace(/\s/g, '');
}

/** One forward scan, with no edit-distance retries or 32-character pattern blocks. */
function matchPreparedEntry(
    entry: PreparedFileSearchEntry,
    needle: string,
    needleLen: number,
    firstChar: string,
): WorkspaceFileSearchMatch | null {
    if (needleLen === 0) {
        return {
            item: entry.item,
            rankName: entry.rankName,
            rankPath: entry.rankPath,
            boundaryBonus: 0,
            basenameBonus: 0,
            boundaryMatch: true,
            basenameBoundaryMatch: true,
        };
    }
    const text = entry.text;
    const lower = text.lower;
    const firstPosition = lower.indexOf(firstChar);
    if (firstPosition < 0) return null;

    const cased = text.cased;
    const basenameStart = text.basenameStart;
    const lowerLen = lower.length;
    let matched = 0;
    let basenameMatched = 0;
    let boundaryMatched = 0;
    let basenameBoundaryMatched = 0;
    let bonus = 0;
    let basenameBonus = 0;
    const firstCode = needle.charCodeAt(0);
    let nextPathCode = firstCode;
    let nextBasenameCode = firstCode;
    let nextBoundaryCode = firstCode;
    let nextBasenameBoundaryCode = firstCode;
    // Track ordinary and word-initial subsequences in one pass. Greedy membership can consume
    // the r inside Dry before the R in Run; that must not hide a complete camelCase abbreviation.
    for (let position = firstPosition; position < lowerLen && (boundaryMatched < needleLen || basenameBoundaryMatched < needleLen); position += 1) {
        const code = lower.charCodeAt(position);
        const pathMatch = code === nextPathCode;
        const inBasename = position >= basenameStart;
        const basenameMatch = inBasename && code === nextBasenameCode;
        const pathInitialMatch = code === nextBoundaryCode;
        const basenameInitialMatch = inBasename && code === nextBasenameBoundaryCode;
        if (!pathMatch && !basenameMatch && !pathInitialMatch && !basenameInitialMatch) continue;
        const previous = position === 0 ? 0 : cased.charCodeAt(position - 1);
        const current = cased.charCodeAt(position);
        const boundaryBonus = position === 0 || previous === 47 || previous === 46 || previous === 32 ? 2
            : current >= 65 && current <= 90 && previous >= 97 && previous <= 122 ? 1 : 0;
        if (pathMatch) {
            bonus += boundaryBonus;
            matched += 1;
            nextPathCode = matched < needleLen ? needle.charCodeAt(matched) : -1;
        }
        if (basenameMatch) {
            basenameBonus += boundaryBonus;
            basenameMatched += 1;
            nextBasenameCode = basenameMatched < needleLen ? needle.charCodeAt(basenameMatched) : -1;
        }
        if (boundaryBonus > 0) {
            if (pathInitialMatch) {
                boundaryMatched += 1;
                nextBoundaryCode = boundaryMatched < needleLen ? needle.charCodeAt(boundaryMatched) : -1;
            }
            if (basenameInitialMatch) {
                basenameBoundaryMatched += 1;
                nextBasenameBoundaryCode = basenameBoundaryMatched < needleLen ? needle.charCodeAt(basenameBoundaryMatched) : -1;
            }
        }
    }
    if (matched !== needleLen) return null;
    return {
        item: entry.item,
        rankName: entry.rankName,
        rankPath: entry.rankPath,
        boundaryBonus: bonus,
        basenameBonus: basenameMatched === needleLen ? basenameBonus : null,
        boundaryMatch: boundaryMatched === needleLen,
        basenameBoundaryMatch: basenameBoundaryMatched === needleLen,
    };
}

function hasSubsequence(lower: string, needle: string): boolean {
    let searchFrom = 0;
    for (let i = 0; i < needle.length; i += 1) {
        const found = lower.indexOf(needle[i]!, searchFrom);
        if (found < 0) return false;
        searchFrom = found + 1;
    }
    return true;
}

type PreparedFileSearchEntry = Readonly<{
    item: FileSearchItem;
    text: ReturnType<typeof prepareSearchText>;
    rankName: string;
    rankPath: string;
}>;

/**
 * The existing inventory index prepares paths once; rankFileSearchResults remains the only ranker.
 *
 * Typing narrows: every path matching `abc` also matches `ab` (the needle is a
 * subsequence and its prefix is too), so a query that extends the previous one scans
 * only the previous query's matches instead of the whole corpus.
 */
export function createWorkspaceFileSearchIndex(files: readonly FileSearchItem[]): WorkspaceFileSearchIndex {
    const entries: readonly PreparedFileSearchEntry[] = files.map(item => {
        const text = prepareSearchText(item.fullPath);
        return {
            item,
            text,
            rankName: normalizeFileSearchText(item.fileName).replace(/\/$/, ''),
            rankPath: text.lower.replace(/\/$/, ''),
        };
    });
    let previous: Readonly<{ needle: string; entries: readonly PreparedFileSearchEntry[] }> | null = null;
    return {
        search(query) {
            const needle = prepareSearchQuery(query);
            const needleLen = needle.length;
            const firstChar = needleLen > 0 ? needle[0]! : '';
            const candidates = previous && needle.startsWith(previous.needle) ? previous.entries : entries;
            const matched: PreparedFileSearchEntry[] = [];
            const matches: WorkspaceFileSearchMatch[] = [];
            for (let i = 0; i < candidates.length; i += 1) {
                const entry = candidates[i]!;
                const match = matchPreparedEntry(entry, needle, needleLen, firstChar);
                if (match === null) continue;
                matched.push(entry);
                matches.push(match);
            }
            previous = { needle, entries: matched };
            return matches;
        },
    };
}

export function matchWorkspaceFileNames(files: readonly FileSearchItem[], query: string): FileSearchItem[] {
    const needle = prepareSearchQuery(query);
    if (!needle) return [...files];
    return files.filter(file => hasSubsequence(normalizeFileSearchText(file.fileName), needle));
}
