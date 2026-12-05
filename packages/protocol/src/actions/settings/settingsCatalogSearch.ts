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

const PAGE_OPTIONS: IFuseOptions<SettingsCatalogSearchText> = {
    includeMatches: true,
    ignoreLocation: true,
    // Recover a small typo in the title without accepting unrelated words.
    threshold: 0.2,
    keys: [
        { name: 'title', weight: 0.6 },
        { name: 'keywords', weight: 0.3 },
        { name: 'pathTokens', weight: 0.2 },
        { name: 'subtitle', weight: 0.1 },
    ],
};

const SETTING_OPTIONS: IFuseOptions<SettingsCatalogSearchText> = {
    ...PAGE_OPTIONS,
    keys: [
        { name: 'title', weight: 0.6 },
        { name: 'keywords', weight: 0.3 },
        { name: 'subtitle', weight: 0.1 },
        { name: 'pathTokens', weight: 0.05 },
    ],
};

export function createSettingsCatalogSearch<T extends SettingsCatalogSearchText>(
    docs: readonly T[],
    isSetting: (doc: T) => boolean = () => true,
) {
    const pages = new Fuse<T>(docs.filter(doc => !isSetting(doc)), PAGE_OPTIONS);
    const settings = new Fuse<T>(docs.filter(isSetting), SETTING_OPTIONS);
    return (query: string): ReadonlyArray<Readonly<{ item: T; matchText?: string }>> => {
        const q = query.trim().toLowerCase();
        if (!q) return [];
        const contains = (value: string) => value.toLowerCase().includes(q);
        const project = ({ item, matches }: FuseResult<T>, allowTitleTypo = false) => {
            const visibleMatch = contains(item.title) || (isSetting(item) && item.pathTokens.some(contains));
            const keyword = item.keywords.find(contains);
            const descriptionMatch = item.subtitle.toLowerCase().indexOf(q);
            const matchText = visibleMatch ? undefined : keyword ?? (descriptionMatch < 0 ? undefined
                : `${descriptionMatch > 0 ? '…' : ''}${item.subtitle.slice(descriptionMatch)}`);
            if (!visibleMatch && !matchText && !(allowTitleTypo && matches?.some(match => match.key === 'title'))) return [];
            return [{ item, ...(matchText ? { matchText } : {}) }];
        };
        // Rank pages independently so a page name still returns the page itself.
        const matches = [...pages.search(q), ...settings.search(q)];
        const literal = matches.flatMap(result => project(result));
        return literal.length > 0 ? literal : matches.flatMap(result => project(result, true));
    };
}
