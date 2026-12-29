import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildProjectAccountRowPhysicalKeyV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { db, getDbProviderFromEnv, initDbMysql } from '@/storage/db';
import { inTx } from '@/storage/inTx';

import {
    readSessionProjectGrantContent,
    retireSessionProjectGrantsForRemovedRowsInTx,
    writeSessionProjectGrantContent,
} from './sessionProjectGrantRecord';

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'mysql')('MySQL Session Project grant names', () => {
    let connected = false;
    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_MYSQL_DATABASE_URL || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_MYSQL_DATABASE_URL) {
            throw new Error('Run with the disposable MySQL DB-contract harness');
        }
        await initDbMysql();
        await db.$connect();
        connected = true;
    });
    afterAll(async () => {
        if (connected) await db.$disconnect();
    });

    it('retains the full Project key and retires only the exact key when Project keys differ by case', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: 'project-grant-contract-machine',
            accountId: owner.id, metadata: '{}', dataEncryptionKey: Buffer.alloc(0) } });
        const grantFor = async (label: string, sessionTag: string) => {
            const session = await db.session.create({ data: { accountId: guest.id, tag: sessionTag, encryptionMode: 'plain', metadata: '{}' } });
            const project = { kind: 'workspace-ref', serverId: 'home-profile', id: label + 'x'.repeat(185) } as const;
            const key = buildProjectAccountRowPhysicalKeyV1(project);
            const sealedContent = 'sealed-project-' + label;
            const where = { subjectKey: 'project-grant-contract-' + session.id };
            await db.machineSecretGrant.create({ data: { ...where, kind: 'session', machineId: machine.id,
                installationId: 'project-grant-contract-installation', sessionId: session.id,
                ...writeSessionProjectGrantContent(key, sealedContent) } });
            const read = async () => readSessionProjectGrantContent(await db.machineSecretGrant.findUniqueOrThrow({ where }));
            return { key, read, content: { project, sealedContent } };
        };

        const first = await grantFor('Project', 'session-a');
        const second = await grantFor('project', 'session-b');
        expect(await first.read()).toEqual(first.content);
        expect(await second.read()).toEqual(second.content);

        await inTx(tx => retireSessionProjectGrantsForRemovedRowsInTx(tx, guest.id, [first.key]));
        expect(await first.read()).toBeNull();
        expect(await second.read()).toEqual(second.content);
    });
});
