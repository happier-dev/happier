type PluralForm = Intl.LDMLPluralRule;

const few = (n: number) => n % 10 >= 2 && n % 10 <= 4 && !(n % 100 >= 12 && n % 100 <= 14);
const million = (n: number) => n !== 0 && n % 1_000_000 === 0;

/** Unicode CLDR cardinal rules of the App's languages; every other language counts like English. */
function cardinalForm(language: string, n: number): PluralForm {
    const whole = Number.isInteger(n);
    switch (language) {
        case 'ja':
        case 'zh':
            return 'other';
        case 'fr':
        case 'pt':
            return n < 2 ? 'one' : million(n) ? 'many' : 'other';
        case 'ca':
        case 'es':
        case 'it':
            return n === 1 ? 'one' : million(n) ? 'many' : 'other';
        case 'pl':
            return !whole ? 'other' : n === 1 ? 'one' : few(n) ? 'few' : 'many';
        case 'ru':
            return !whole ? 'other' : n % 10 === 1 && n % 100 !== 11 ? 'one' : few(n) ? 'few' : 'many';
        default:
            return n === 1 ? 'one' : 'other';
    }
}

/** Only English ordinals ("2nd") are written with a form; other languages use the number alone. */
function ordinalForm(language: string, n: number): PluralForm {
    if (language !== 'en' || (n % 100 >= 11 && n % 100 <= 13)) return 'other';
    return n % 10 === 1 ? 'one' : n % 10 === 2 ? 'two' : n % 10 === 3 ? 'few' : 'other';
}

class HermesPluralRules {
    private readonly language: string;
    private readonly ordinal: boolean;

    constructor(locales?: string | readonly string[], options?: Intl.PluralRulesOptions) {
        const locale = typeof locales === 'string' ? locales : locales?.[0];
        this.language = (locale ?? 'en').split('-')[0]!.toLowerCase();
        this.ordinal = options?.type === 'ordinal';
    }

    select(value: number): PluralForm {
        const n = Math.abs(value);
        if (!Number.isFinite(n)) return 'other';
        return this.ordinal ? ordinalForm(this.language, n) : cardinalForm(this.language, n);
    }
}

/** Hermes has Intl without PluralRules, which App texts and plugin pages use for counted sentences. */
export function installPluralRules(): void {
    if (typeof Intl.PluralRules === 'function') return;
    Object.defineProperty(Intl, 'PluralRules', { configurable: true, writable: true, value: HermesPluralRules });
}
