type Values = Readonly<Record<string, string | number>>;
type Choice = readonly [key: string, english: string];

let translations: Readonly<Record<string, string>> = {};
let locale: string | undefined;

/**
 * Design's hosted page is one document per surface: its entry sets the host's translations once, before any other
 * Design module loads, so constants at module level are translated too. Everywhere else (Actions, tests) the English
 * in the code is the text.
 */
export function setDesignTranslations(surface: Readonly<{ locale: string; translations: Readonly<Record<string, string>> }>) {
    ({ locale, translations } = surface);
}

const fill = (text: string, values: Values) =>
    text.replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/g, (placeholder, name: string) => Object.hasOwn(values, name) ? String(values[name]) : placeholder);

/** Design's words in the App language. */
export function say(key: string, english: string, values?: Values): string {
    const text = Object.hasOwn(translations, key) ? translations[key]! : english;
    return values ? fill(text, values) : text;
}

export const designRoundTitle = (round: number) => say('plugins.design.ui.round', 'Round {round}', { round });

/** A counted phrase: `one` spells out its 1, `many` takes `{count}`. */
export function sayCount(count: number, one: Choice, many: Choice, values?: Values): string {
    const [key, english] = count === 1 ? one : many;
    return say(key, english, { count, ...values });
}

/** A title inside a sentence: lower-case, except where nouns keep their capital. */
export const inSentence = (title: string) => locale?.startsWith('de') ? title : title.toLowerCase();

/** The App language, for dates and numbers; none where the host set no language. */
export const designLocale = () => locale;
