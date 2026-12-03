const NO_REMOVALS: readonly number[] = [];

/** Strip clipboard and link artifacts while preserving the original string's shaping characters. */
export function normalizeImportedComposerText(value: string): Readonly<{ text: string; removedOffsets: readonly number[] }> {
    let removedOffsets: number[] | undefined;
    const text = value.replace(/[\u200b\ufeff]/g, (_character, offset: number) => {
        removedOffsets ??= [];
        removedOffsets.push(offset - removedOffsets.length);
        return '';
    });
    return { text, removedOffsets: removedOffsets ?? NO_REMOVALS };
}
