/** Substitute the values in one pass so values containing braces are preserved. */
export const fillTranslation = <T extends Readonly<Record<string, string | number>>>(template: string) => (values: T): string =>
    template.replace(/\{(\w+)\}/g, (whole, key: string) => key in values ? String(values[key]) : whole);

export type CountedTranslation<T extends Readonly<Record<string, string>> = Readonly<Record<never, string>>> = (values: T & Readonly<{ count: number }>) => string;

/** A sentence that changes with its `count`, in the language's own plural forms; `{count}` is written as that language writes numbers. */
export function fillCount<T extends Readonly<Record<string, string>> = Readonly<Record<never, string>>>(
    locale: string, forms: Readonly<{ other: string } & Partial<Record<Intl.LDMLPluralRule, string>>>): CountedTranslation<T> {
    let rules: Intl.PluralRules | undefined;
    let numbers: Intl.NumberFormat | undefined;
    return (values) => fillTranslation(forms[(rules ??= new Intl.PluralRules(locale)).select(values.count)] ?? forms.other)({
        ...values, count: (numbers ??= new Intl.NumberFormat(locale)).format(values.count),
    });
}
