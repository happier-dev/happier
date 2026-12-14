import { describe, expect, it } from 'vitest';
import { defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { DatabaseFindingObservationV1ProtocolSchema as DatabaseFindingObservationV1Schema } from '@happier-dev/plugin-sdk/database';

const observation = {
    v: 1,
    sourceRef: { pluginId: 'happier.database.workbench', localId: 'stats' },
    sourceScope: { serverId: 'home', machineId: 'observer' },
    evidenceIdentity: 'sample-1', kind: 'statements',
    observedWindow: { fromMs: 10, toMs: 20 }, coverage: { status: 'partial', reasons: ['visibility_restricted'] },
    summary: { records: 1, calls: '9007199254740993', totalTimeMs: 12.5, rows: '100' },
};

describe('safe database finding observation contract', () => {
    it('composes its executable observation through the public SDK', () => {
        const schema = defineProtocolObject({ observation: DatabaseFindingObservationV1Schema }, { policy: 'closed' });
        expect(schema.parse({ observation })).toEqual({ observation });
    });

    it('preserves lossless evidence numbers and partial coverage without admitting database content', () => {
        expect(DatabaseFindingObservationV1Schema.parse(observation)).toEqual(observation);
        for (const content of [{ sql: 'SELECT private_value' }, { rows: [{ password: 'secret' }] },
            { trace: { body: 'private' } }, { url: 'postgresql://private' }]) {
            expect(DatabaseFindingObservationV1Schema.safeParse({ ...observation, ...content }).success).toBe(false);
            expect(DatabaseFindingObservationV1Schema.safeParse({ ...observation, summary: { ...observation.summary, ...content } }).success).toBe(false);
        }
    });
});
