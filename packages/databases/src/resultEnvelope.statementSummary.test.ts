import { expect, it } from 'vitest';
import { DatabaseOperationResultV1Schema, type DatabaseWriteStatementInputV1 } from '@happier-dev/plugin-sdk/database';
import { fitDatabaseOperationResult } from './resultEnvelope.js';

it('retains the executor duration and affected rows in a trimmed write summary', () => {
    const input: DatabaseWriteStatementInputV1 = {
        operation: 'statement.run', target: { kind: 'connection', ownerAccountId: 'account', connectionId: 'database' },
        mode: 'write', executionMode: 'transaction', statements: [{ sql: 'UPDATE items SET label = label RETURNING label', parameters: [] }],
    };
    const fitted = fitDatabaseOperationResult(input, { ok: true, operation: 'statement.run', results: [{
        columns: [{ name: 'alias'.repeat(5_000_000), nativeType: 'text', semanticType: 'text' }],
        rows: [{ cells: [{ type: 'text', value: 'updated' }] }], command: 'UPDATE', affectedRows: '1',
        durationMs: 42, completeness: { complete: true },
    }] });
    expect(DatabaseOperationResultV1Schema.parse(fitted)).toEqual({ ok: true, operation: 'statement.run', results: [{
        columns: [], rows: [], command: 'UPDATE', affectedRows: '1', durationMs: 42,
        completeness: { complete: false, reason: 'response_envelope' },
    }] });
});
