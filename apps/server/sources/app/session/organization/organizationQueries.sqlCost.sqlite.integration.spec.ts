import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { SessionOrganizationSnapshotRequestSchema } from '@happier-dev/protocol/sessions/organization/snapshot';

import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { fetchSessionOrganizationSnapshot } from './organizationQueries';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { db } from '@/storage/db';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

describe('fetchSessionOrganizationSnapshot SQL cost contract (SQLite)', () => {
    let harness: LightSqliteHarness;
    const authentication = createPresentUserSessionAccessAuthentication();

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-org-sqlcost-',
            initAuth: false,
            env: { HAPPIER_SQL_TELEMETRY: '1', HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1' },
        });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.sessionFolderAssignment.deleteMany(),
            () => db.sessionTagAssignment.deleteMany(),
            () => db.sessionPin.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it('skips guaranteed-empty folder and tag assignment queries when no assignment scope is requested', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const request = SessionOrganizationSnapshotRequestSchema.parse({});

        // Warm up SQLite read-snapshot client.
        await fetchSessionOrganizationSnapshot({ accountId: owner.id, request, authentication });

        const measured = await captureSqlTelemetry(() => fetchSessionOrganizationSnapshot({
            accountId: owner.id,
            request,
            authentication,
        }));

        expect(measured.result).toMatchObject({
            version: 0,
            pins: [],
            folders: [],
            folderAssignments: [],
            tags: [],
            tagAssignments: [],
            orderEntries: [],
            labels: [],
        });

        const tablesHit = measured.summary?.sqlFingerprints?.map(fp => fp.table) ?? [];
        expect(tablesHit).not.toContain('SessionFolderAssignment');
        expect(tablesHit).not.toContain('SessionTagAssignment');
    });
});
