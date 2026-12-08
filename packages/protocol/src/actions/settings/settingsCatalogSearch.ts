import Fuse, { type FuseResult, type IFuseOptions } from 'fuse.js';

export type SettingsCatalogSearchText = Readonly<{
    title: string;
    subtitle: string;
    keywords: readonly string[];
    pathTokens: readonly string[];
}>;

type SettingsSearchLabel<Key extends string> = Readonly<{
    anchor: string;
    title?: string;
    titleKey?: Key;
    description?: string;
    descriptionKey?: Key;
    sectionTitle?: string;
    sectionTitleKey?: Key;
    keywordKeys?: readonly Key[];
}>;

export function readSettingsCatalogLabel<Key extends string>(
    row: SettingsSearchLabel<Key>,
    resolveLabel: (key: Key) => string | undefined,
) {
    return {
        title: row.title ?? (row.titleKey ? resolveLabel(row.titleKey) : undefined) ?? row.anchor,
        subtitle: row.description ?? (row.descriptionKey ? resolveLabel(row.descriptionKey) : undefined) ?? '',
    };
}

/** Produce identical search fields from a declaration, using the host's text resolver. */
export function readSettingsCatalogSearchText<Key extends string>(
    row: SettingsSearchLabel<Key>,
    resolveLabel: (key: Key) => string | undefined,
): SettingsCatalogSearchText {
    const anchorWords = row.anchor.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[._:-]+/g, ' ');
    const section = row.sectionTitle ?? (row.sectionTitleKey ? resolveLabel(row.sectionTitleKey) : undefined);
    const labels = readSettingsCatalogLabel(row, resolveLabel);
    const aliases = [
        row.title && row.titleKey ? resolveLabel(row.titleKey) : undefined,
        row.description && row.descriptionKey ? resolveLabel(row.descriptionKey) : undefined,
    ].filter((value): value is string => Boolean(value && value !== labels.title && value !== labels.subtitle));
    return {
        ...labels,
        keywords: [...(row.keywordKeys ?? []).flatMap(key => resolveLabel(key) ?? []), ...aliases, anchorWords, row.anchor],
        pathTokens: section ? [section] : [],
    };
}

const TITLE_TYPO_OPTIONS: IFuseOptions<SettingsCatalogSearchText> = {
    includeMatches: true,
    ignoreLocation: true,
    // Recover a small typo in the title without accepting unrelated words.
    threshold: 0.2,
    keys: [{ name: 'title', weight: 1 }],
};

type IndexedSearchDoc<T extends SettingsCatalogSearchText> = Readonly<{
    item: T;
    isSetting: boolean;
    index: number;
    titleLower: string;
    subtitleLower: string;
    keywordsLower: readonly string[];
    pathTokensLower: readonly string[];
}>;

type ScoredLiteralMatch<T extends SettingsCatalogSearchText> = Readonly<{
    item: T;
    matchText?: string;
    tier: number;
    weightSum: number;
    fieldLength: number;
    matchIndex: number;
    docIndex: number;
}>;

function compareLiteralMatches<T extends SettingsCatalogSearchText>(
    left: ScoredLiteralMatch<T>,
    right: ScoredLiteralMatch<T>,
): number {
    return (
        left.tier - right.tier
        || right.weightSum - left.weightSum
        || left.matchIndex - right.matchIndex
        || left.fieldLength - right.fieldLength
        || left.docIndex - right.docIndex
    );
}

function searchIndexedBucket<T extends SettingsCatalogSearchText>(
    entries: readonly IndexedSearchDoc<T>[],
    q: string,
): ReadonlyArray<Readonly<{ item: T; matchText?: string }>> {
    const scored: ScoredLiteralMatch<T>[] = [];
    for (const entry of entries) {
        const titleIndex = entry.titleLower.indexOf(q);
        let pathMatch = false;
        if (entry.isSetting && entry.pathTokensLower.length > 0) {
            for (const token of entry.pathTokensLower) {
                if (token.includes(q)) {
                    pathMatch = true;
                    break;
                }
            }
        }
        const visibleMatch = titleIndex >= 0 || pathMatch;
        let keywordIndex = -1;
        let keywordMatchPos = -1;
        for (let i = 0; i < entry.keywordsLower.length; i += 1) {
            const pos = entry.keywordsLower[i]!.indexOf(q);
            if (pos >= 0) {
                keywordIndex = i;
                keywordMatchPos = pos;
                break;
            }
        }
        const descriptionIndex = entry.subtitleLower.indexOf(q);
        if (!visibleMatch && keywordIndex < 0 && descriptionIndex < 0) continue;

        const matchText = visibleMatch
            ? undefined
            : keywordIndex >= 0
                ? entry.item.keywords[keywordIndex]
                : `${descriptionIndex > 0 ? '…' : ''}${entry.item.subtitle.slice(descriptionIndex)}`;

        let tier: number;
        let matchIndex: number;
        let fieldLength: number;
        if (titleIndex >= 0) {
            tier = entry.titleLower === q ? 0 : titleIndex === 0 ? 1 : 2;
            matchIndex = titleIndex;
            fieldLength = entry.titleLower.length;
        } else if (keywordIndex >= 0) {
            tier = 3;
            matchIndex = keywordMatchPos;
            fieldLength = entry.keywordsLower[keywordIndex]!.length;
        } else if (descriptionIndex >= 0) {
            tier = 4;
            matchIndex = descriptionIndex;
            fieldLength = entry.subtitleLower.length;
        } else {
            tier = 5;
            matchIndex = 0;
            fieldLength = entry.titleLower.length;
        }

        const weightSum = (titleIndex >= 0 ? 0.6 : 0)
            + (keywordIndex >= 0 ? 0.3 : 0)
            + (descriptionIndex >= 0 ? 0.1 : 0)
            + (pathMatch ? 0.05 : 0);

        scored.push({
            item: entry.item,
            ...(matchText !== undefined ? { matchText } : {}),
            tier,
            weightSum,
            fieldLength,
            matchIndex,
            docIndex: entry.index,
        });
    }
    scored.sort(compareLiteralMatches);
    return scored.map(({ item, matchText }) => (matchText !== undefined ? { item, matchText } : { item }));
}

export function createSettingsCatalogSearch<T extends SettingsCatalogSearchText>(
    docs: readonly T[],
    isSetting: (doc: T) => boolean = () => true,
) {
    const pageDocs: T[] = [];
    const settingDocs: T[] = [];
    const pageEntries: IndexedSearchDoc<T>[] = [];
    const settingEntries: IndexedSearchDoc<T>[] = [];

    for (let index = 0; index < docs.length; index += 1) {
        const item = docs[index]!;
        const setting = isSetting(item);
        const indexed: IndexedSearchDoc<T> = {
            item,
            isSetting: setting,
            index,
            titleLower: item.title.toLowerCase(),
            subtitleLower: item.subtitle.toLowerCase(),
            keywordsLower: item.keywords.map(value => value.toLowerCase()),
            pathTokensLower: item.pathTokens.map(value => value.toLowerCase()),
        };
        if (setting) {
            settingDocs.push(item);
            settingEntries.push(indexed);
        } else {
            pageDocs.push(item);
            pageEntries.push(indexed);
        }
    }

    // Typo recovery only ever accepts title matches when zero literal matches exist;
    // build the title-only Fuse indexes lazily on the first zero-literal-hit query.
    let pageTitleFuse: Fuse<T> | undefined;
    let settingTitleFuse: Fuse<T> | undefined;

    return (query: string): ReadonlyArray<Readonly<{ item: T; matchText?: string }>> => {
        const q = query.trim().toLowerCase();
        if (!q) return [];
        // Rank pages independently so a page name still returns the page itself.
        const pageHits = searchIndexedBucket(pageEntries, q);
        const settingHits = searchIndexedBucket(settingEntries, q);
        if (pageHits.length > 0 || settingHits.length > 0) {
            return pageHits.length === 0 ? settingHits
                : settingHits.length === 0 ? pageHits
                    : [...pageHits, ...settingHits];
        }
        pageTitleFuse ??= new Fuse<T>(pageDocs, TITLE_TYPO_OPTIONS);
        settingTitleFuse ??= new Fuse<T>(settingDocs, TITLE_TYPO_OPTIONS);
        const projectTypo = ({ item, matches }: FuseResult<T>) =>
            matches?.some(match => match.key === 'title') ? [{ item }] : [];
        return [
            ...pageTitleFuse.search(q).flatMap(projectTypo),
            ...settingTitleFuse.search(q).flatMap(projectTypo),
        ];
    };
}
