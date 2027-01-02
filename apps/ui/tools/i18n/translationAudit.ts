import { NAMES_IN_EVERY_LANGUAGE, WORDS_SHARED_WITH_ENGLISH } from './sharedWithEnglish';

export type TranslationLeaf =
    | Readonly<{
        key: string;
        kind: 'string';
        value: string;
    }>
    | Readonly<{
        key: string;
        kind: 'function';
        value: Function;
    }>;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function flattenTranslationLeaves(root: unknown): ReadonlyArray<TranslationLeaf> {
    const out: TranslationLeaf[] = [];

    const visit = (node: unknown, path: string[]): void => {
        if (typeof node === 'string') {
            out.push({ key: path.join('.'), kind: 'string', value: node });
            return;
        }

        if (typeof node === 'function') {
            out.push({ key: path.join('.'), kind: 'function', value: node });
            return;
        }

        if (!isRecord(node)) return;

        for (const key of Object.keys(node)) {
            visit(node[key], [...path, key]);
        }
    };

    visit(root, []);
    return out;
}

export type UntranslatedString = Readonly<{
    locale: string;
    key: string;
    en: string;
    value: string;
}>;

export function findMissingKeys(
    enRoot: unknown,
    locale: { code: string; root: unknown },
): ReadonlyArray<Readonly<{ locale: string; key: string }>> {
    const localeKeys = new Set(flattenTranslationLeaves(locale.root).map((leaf) => leaf.key));
    return flattenTranslationLeaves(enRoot)
        .filter((leaf) => !localeKeys.has(leaf.key))
        .map((leaf) => ({ locale: locale.code, key: leaf.key }));
}

/** What a text says once its inserted values are taken out: a string as it is, a function called with stand-in values. */
function readTexts(leaf: TranslationLeaf): ReadonlyArray<string | null> {
    if (leaf.kind === 'string') return [leaf.value];
    return SAMPLE_VALUES.map((sample) => {
        const params = new Proxy({}, { get: (_target, name) => typeof name === 'symbol' ? undefined : sample });
        try {
            const text: unknown = leaf.value(params);
            if (typeof text !== 'string') return null;
            // Intl may print NaN when a synthetic non-number is passed to a count formatter.
            const withoutSample = typeof sample === 'number' ? text : text.replace(/\bNaN\b/g, ' ');
            return withoutSample.replaceAll(INSERTED, ' ').replace(/undefined|true/g, ' ');
        } catch {
            return null;
        }
    });
}

const INSERTED = '\u25cc';
const SAMPLE_VALUES: readonly unknown[] = [INSERTED, 3, 1, true, [INSERTED, INSERTED], undefined];

/** Placeholders, addresses, paths, flags, code and cut-off examples hold no words to translate. */
const NOT_WORDS = /\{\{?[^{}]*\}?\}|\S+@\S+|\S*[/\\_=<>*"]\S*|\S*[^\s.]\.[^\s.]\S*|(?<!\S)--?[A-Za-z][\w-]*|(?<!\S)\S*…/gu;
const LETTER = /\p{L}/u;

function removeNames(text: string): string {
    return NAMES_LONGEST_FIRST.reduce((rest, name) => {
        let from = rest.indexOf(name);
        while (from >= 0) {
            const end = from + name.length;
            const standsAlone = !LETTER.test(rest[from - 1] ?? '') && !LETTER.test(rest[end] ?? '');
            rest = standsAlone ? `${rest.slice(0, from)} ${rest.slice(end)}` : rest;
            from = rest.indexOf(name, standsAlone ? from : end);
        }
        return rest;
    }, text);
}

const NAMES_LONGEST_FIRST = [...NAMES_IN_EVERY_LANGUAGE].sort((left, right) => right.length - left.length);

/** Words of an English text that this language neither keeps as a name nor spells the same way. */
export function findEnglishWords(locale: string, text: string): ReadonlyArray<string> {
    const shared = WORDS_SHARED_WITH_ENGLISH[locale];
    return (removeNames(text).replace(NOT_WORDS, ' ').match(/\p{L}+(?:[’']\p{L}+)?/gu) ?? [])
        .filter((word) => word.length > 1 && word !== word.toUpperCase() && !shared?.has(word.toLowerCase()));
}

function findUntranslatedStrings(
    english: ReadonlyArray<Readonly<{ leaf: TranslationLeaf; texts: ReadonlyArray<string | null> }>>,
    locale: { code: string; root: unknown }
): ReadonlyArray<UntranslatedString> {
    const localeByKey = new Map(flattenTranslationLeaves(locale.root).map((leaf) => [leaf.key, leaf]));
    return english.flatMap(({ leaf: enLeaf, texts }) => {
        const localeLeaf = localeByKey.get(enLeaf.key);
        if (!localeLeaf || localeLeaf.kind !== enLeaf.kind) return [];
        const localeTexts = readTexts(localeLeaf);
        const same = texts.find((text, index) => (
            text !== null && text === localeTexts[index] && findEnglishWords(locale.code, text).length > 0
        ));
        return same ? [{ locale: locale.code, key: enLeaf.key, en: same, value: same }] : [];
    });
}

export type LocaleAuditReport = Readonly<{
    untranslatedStrings: ReadonlyArray<UntranslatedString>;
    missingKeys: ReadonlyArray<Readonly<{ locale: string; key: string }>>;
}>;

export function auditTranslations(args: Readonly<{
    en: unknown;
    locales: ReadonlyArray<{ code: string; root: unknown }>;
}>): Record<string, LocaleAuditReport> {
    const out: Record<string, LocaleAuditReport> = {};
    const english = flattenTranslationLeaves(args.en).map((leaf) => ({ leaf, texts: readTexts(leaf) }));

    for (const locale of args.locales) {
        if (locale.code === 'en') continue;
        out[locale.code] = {
            untranslatedStrings: findUntranslatedStrings(english, locale),
            missingKeys: findMissingKeys(args.en, locale),
        };
    }

    return out;
}
