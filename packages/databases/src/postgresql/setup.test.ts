import { expect, it } from 'vitest';
import { compareDatabaseStatsCountersV1 } from '../statsComparisons.js';
import { postgresqlStatsExecutionOptions, type PostgresqlSetupFactsV1 } from './setup.js';

const facts: PostgresqlSetupFactsV1 = { database: 'neondb', databaseOid: '16396', currentUser: 'owner', serverAddress: '169.254.254.254/32',
    serverPort: '5432', serverVersion: '170012', engineStartedAt: '2026-12-24 06:40:55+00', pgStatStatements: { schema: 'public', version: '1.11' } };
const basis = (setup: PostgresqlSetupFactsV1, statsResetAt: string) => ({ ...postgresqlStatsExecutionOptions(setup, {
    target: { kind: 'connection', connectionId: 'saved' }, operation: 'stats.read',
    request: { group: 'statements', selection: { order: 'totalTime', page: { rows: 10, offset: 0 } } },
} as Parameters<typeof postgresqlStatsExecutionOptions>[1]).stats!.intervalBasis, statsResetAt });

it('stays the same database after the server restarts, and says that its statement counts began again', () => {
    const before = basis(facts, '2026-12-24 06:40:55+00');
    const after = basis({ ...facts, engineStartedAt: '2026-12-24 06:41:29+00' }, '2026-12-24 06:41:29+00');
    expect([after.bindingKey, after.databaseIdentity]).toEqual([before.bindingKey, before.databaseIdentity]);
    const sample = (intervalBasis: typeof before, calls: string, observedAtMs: number) => ({ engineId: 'postgresql', observedAtMs,
        coverage: { status: 'complete' as const }, intervalBasis, rows: [{ key: 'a', calls, totalTimeMs: 1, rows: calls }] });
    expect(compareDatabaseStatsCountersV1(sample(before, '10', 1000), sample(after, '20', 2000)))
        .toEqual({ status: 'unavailable', reason: 'counter_reset' });
    expect(basis({ ...facts, databaseOid: '16397' }, 'x').databaseIdentity).not.toBe(before.databaseIdentity);
});
