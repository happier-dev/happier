import { expect, it } from 'vitest';
import { createCaptureSelectedSourceReaders } from '../actions.js';
import { createCaptureRuntime } from '../runtime.js';
import { createCaptureSqliteFixture } from '../testing/sqlite.js';
import { captureMigrations, createCaptureStore } from './capture.js';

it('reads only selected Worktree coverage when Capture opens cold', async () => {
    const fixture = createCaptureSqliteFixture();
    const normalizeStatement = () => ({ shape: null, fingerprint: null, maskedSql: null, statementKind: 'unknown' as const });
    try {
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const store = createCaptureStore(fixture.db, () => {});
        const partitions = ['selected', ...Array.from({ length: 1_000 }, (_, index) => `sibling-${index}`)];
        for (const worktree of partitions) {
            await store.write([{ id: 'coverage', worktree, kind: 'coverage', source: 'capture', at: 1,
                detail: { lostObservations: 3, reason: 'store_busy' } }]);
        }
        fixture.queryRows.length = 0;
        const runtime = await createCaptureRuntime({ database: fixture.db, normalizeStatement, publish() {} });
        expect(fixture.queryRows).toEqual([]);
        const source = { kind: 'worktree', serverId: 'home', machineId: 'machine', projectId: 'project', workspaceId: 'selected' } as const;
        const selected = createCaptureSelectedSourceReaders({ source, runtime, partition: 'selected' });
        runtime.recordCoverage('selected', 'unsupported_frame');
        expect(await selected.captureStatus({ source })).toMatchObject({
            coverage: { lostObservations: 4, reason: 'unsupported_frame' },
        });
        expect(await selected.captureStatus({ source })).toMatchObject({
            coverage: { lostObservations: 4, reason: 'unsupported_frame' },
        });
        expect(fixture.queryRows).toEqual([1]);
    } finally { fixture.close(); }
});
