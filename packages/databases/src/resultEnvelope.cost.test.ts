import { expect, it, vi } from 'vitest';
import { DatabaseOperationInputV1Schema, type DatabaseOperationResultV1 } from '@happier-dev/plugin-sdk/database';
import { isExternalActionResultWithinResponseEnvelopeLimitV1 } from '@happier-dev/plugin-sdk/actions';
import { fitDatabaseOperationResult } from './resultEnvelope.js';

it('measures preceding statement data a fixed number of times while fitting later rows', () => {
    const target = { kind: 'manual', accountId: 'a', installationId: 'i', projectKey: 'p', savedSecretId: 'db',
        workspace: { serverId: 's', machineId: 'm', workspaceId: 'w', rootPath: '/project' } } as const;
    const input = DatabaseOperationInputV1Schema.parse({ operation: 'statement.run', target, mode: 'write', executionMode: 'transaction',
        statements: [{ sql: 'UPDATE a RETURNING body', parameters: [] }, { sql: 'UPDATE b RETURNING body', parameters: [] }] });
    const preceding = 'é'.repeat(6_000_000);
    const row = (value: string) => ({ cells: [{ type: 'text' as const, value }] });
    const resultSet = (rows: ReturnType<typeof row>[]) => ({ rows, columns: [{ name: 'body', nativeType: 'text', semanticType: 'text' as const }],
        completeness: { complete: true as const } });
    const result = { ok: true, operation: 'statement.run', results: [resultSet([row(preceding)]),
        resultSet(Array.from({ length: 16 }, (_, i) => row(`row-${i}-${'x'.repeat(999_990)}`)))],
    } satisfies DatabaseOperationResultV1;
    const stringify = JSON.stringify.bind(JSON);
    let visits = 0;
    const spy = vi.spyOn(JSON, 'stringify').mockImplementation(value => {
        if (value === preceding) visits += 1;
        return stringify(value);
    });
    let fitted: DatabaseOperationResultV1;
    try { fitted = fitDatabaseOperationResult(input, result); }
    finally { spy.mockRestore(); }
    if (!fitted.ok || fitted.operation !== 'statement.run') throw new Error('Expected results for both writes');
    expect(fitted.results[0]?.rows).toBe(result.results[0]?.rows);
    expect(fitted.results[1]?.completeness).toEqual({ complete: false, reason: 'response_envelope' });
    expect(fitted.results[1]?.rows.length).toBeGreaterThan(5);
    expect(fitted.results[1]?.rows.length).toBeLessThan(16);
    expect(isExternalActionResultWithinResponseEnvelopeLimitV1(fitted)).toBe(true);
    expect(visits).toBe(6);
});
