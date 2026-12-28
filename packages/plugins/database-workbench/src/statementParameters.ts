import type { DatabaseValueV1 } from '@happier-dev/plugin-sdk/database';

/** A definition names an actual slot. Raw SQL operands also carry unused native positions. */
export function nativeStatementParameters(
    indices: readonly number[], values: readonly DatabaseValueV1[],
): readonly DatabaseValueV1[] {
    if (indices.every((index, ordinal) => index === ordinal + 1)) return values;
    const indexed: DatabaseValueV1[] = [];
    for (const [ordinal, index] of indices.entries()) indexed[index - 1] = values[ordinal]!;
    return Array.from(indexed, value => value ?? { type: 'text', value: '' });
}
