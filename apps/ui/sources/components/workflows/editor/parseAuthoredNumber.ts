/** Empty text is no value; anything else is the number the text means, `NaN` when it is not a numeral. */
export function parseAuthoredNumber(text: string): number | undefined {
    const trimmed = text.trim();
    if (trimmed.length === 0) return undefined;
    return Number(trimmed);
}
