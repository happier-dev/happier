import type { DatabaseCellReadInputV1, DatabaseOperationResultV1 } from '@happier-dev/plugin-sdk/database';

/** Project native bytes without losing stored characters or advancing past a partial UTF-8 scalar. */
export function projectDatabaseCellRange(
    input: DatabaseCellReadInputV1,
    bytes: Buffer,
    total: number,
    valueType: 'binary' | 'json' | 'text',
    invalid: (reason: string) => never,
): DatabaseOperationResultV1 {
    const { offset, length, unit } = input.range;
    let value: string;
    let retained: number;
    if (valueType === 'binary') {
        value = bytes.toString('base64');
        retained = bytes.length;
    } else {
        try {
            // The input is a slice of a stored value. U+FEFF at any byte offset is content.
            value = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
                .decode(bytes, { stream: offset + bytes.length < total });
        } catch {
            return invalid('invalid_cell_range_boundary');
        }
        retained = Buffer.byteLength(value);
        if (retained === 0 && offset < total && length > 0) return invalid('cell_range_too_short_for_character');
    }

    if (offset === 0 && retained === total) {
        return { ok: true, operation: 'cell.read', completeness: { complete: true },
            value: valueType === 'binary' ? { type: 'binary', encoding: 'base64', value } : { type: valueType, value } };
    }
    const nextOffset = offset + retained;
    const range = { offset, length: retained, total };
    const { target, relation, key, column, subscriptionId } = input;
    return {
        ok: true, operation: 'cell.read',
        value: valueType === 'binary'
            ? { type: 'partial', valueType, value, encoding: 'base64', range: { ...range, unit: 'bytes' } }
            : { type: 'partial', valueType, value, encoding: 'utf8', range: { ...range, unit: 'utf8_bytes' } },
        completeness: {
            complete: false, reason: 'page',
            ...(nextOffset < total ? { continuation: {
                kind: 'cell', input: { target, relation, key, column, ...(subscriptionId ? { subscriptionId } : {}) },
                range: { offset: nextOffset, length, unit, total },
            } } : {}),
        },
    };
}
