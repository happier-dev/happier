import { describe, expect, it } from 'vitest';
import { DatabaseDemandSnapshotV1Schema, DatabaseOwnWriteV1Schema, type DatabaseDemandSnapshotV1 } from './databaseDemand.js';

describe('database demand snapshot boundary', () => {
    it('preserves the descriptor and own-write revision, refusing malformed publication state', () => {
        const snapshot = {
            ownWriteRevision: 0,
            relationRevisions: [],
            descriptor: {
                target: { kind: 'connection', ownerAccountId: 'alice', connectionId: 'selected' },
                label: 'Selected',
                engine: 'sqlite',
                origin: { label: 'Manual' },
                capabilities: [],
                access: { canRead: true, canWrite: false },
                placement: { serverId: 'server', accountId: 'alice', machineId: 'machine', installationId: 'installation' },
            },
        } satisfies DatabaseDemandSnapshotV1;
        expect(DatabaseDemandSnapshotV1Schema.parse(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot);
        expect(DatabaseDemandSnapshotV1Schema.safeParse({ ...snapshot, ownWriteRevision: -1 }).success).toBe(false);
        expect(DatabaseDemandSnapshotV1Schema.safeParse({ ...snapshot, ownWriteRevision: 0.5 }).success).toBe(false);
        expect(DatabaseDemandSnapshotV1Schema.safeParse({ ...snapshot, credential: 'private' }).success).toBe(false);
        const relation = { schema: 'main', name: 'selected' };
        expect(DatabaseOwnWriteV1Schema.parse({ target: snapshot.descriptor.target, relation }))
            .toEqual({ target: snapshot.descriptor.target, relation });
        expect(DatabaseDemandSnapshotV1Schema.safeParse({ ...snapshot, relationRevisions: [{ relation, revision: -1 }] }).success).toBe(false);
        expect(DatabaseDemandSnapshotV1Schema.safeParse({ ...snapshot, relationRevisions: [{ relation, revision: 0.5 }] }).success).toBe(false);
    });
});
