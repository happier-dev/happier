import assert from 'node:assert/strict';

import { DatabaseOperationResultV1Schema } from '@happier-dev/plugin-sdk/database';

export function assertDatabaseWorkbenchMarker(output: unknown, marker: string, column?: string) {
    const result = DatabaseOperationResultV1Schema.parse(output);
    assert(result.ok && result.operation === 'statement.run', 'Expected the signed database statement to succeed');
    if (column !== undefined) assert.deepEqual(result.results[0]?.columns.map(value => value.name), [column]);
    assert.deepEqual(result.results[0]?.rows.map(row => row.cells.map(cell => ({ ...cell }))), [[{ type: 'text', value: marker }]]);
}
