import { bigQueryParameterSlots, databaseConsoleStatementsV1, type DatabaseStatementParameterSlotV1 } from '@happier-dev/databases/statements';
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

export function savedQueryParameterKey({ index, placeholder }: DatabaseStatementParameterSlotV1, engine: string): number | string {
    return engine === 'postgresql' || placeholder.startsWith('?') ? index : placeholder;
}

export function savedQueryParameterKeys(sql: string, engine: string, count: number): readonly (number | string | undefined)[] {
    const slots = engine === 'sqlite' ? databaseConsoleStatementsV1(sql, engine)[0]?.parameterSlots
        : engine === 'bigquery' ? bigQueryParameterSlots(sql) : undefined;
    if (engine === 'sqlite' || engine === 'bigquery') {
        return Array.from({ length: count }, (_, position) => {
            const slot = slots?.[position];
            return slot && savedQueryParameterKey(slot, engine);
        });
    }
    return Array.from({ length: count }, (_, position) => position + 1);
}
