/** Substitute the values in one pass so values containing braces are preserved. */
export const fillTranslation = <T extends Readonly<Record<string, string | number>>>(template: string) => (values: T): string =>
    template.replace(/\{(\w+)\}/g, (whole, key: string) => key in values ? String(values[key]) : whole);
