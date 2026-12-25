import { afterAll, beforeAll, expect, it } from 'vitest';

import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import { takeUpRunningHomeCloudTurns } from './takeUpRunningHomeCloudTurns';

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'home-cloud-take-up-',
        env: { HAPPIER_SQL_TELEMETRY: '1', HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1' },
    });
});

afterAll(async () => {
    await harness?.close();
});

it('reads retained vendor turns and their initiating messages as a set', async () => {
    const homeId = await readCurrentServerIdentityId();
    expect(homeId).toBeTruthy();
    const [owner, formerEditor] = await Promise.all([
        db.account.create({ data: { encryptionMode: 'plain' } }),
        db.account.create({ data: { encryptionMode: 'plain' } }),
    ]);
    const ids = Array.from({ length: 501 }, (_, index) => `recovery-${index}`);
    const startedAt = BigInt(Date.now());
    await db.session.createMany({
        data: ids.map(id => ({
            id, accountId: owner.id, tag: id, metadata: '{}', encryptionMode: 'plain', active: false,
            runtimeMachineTarget: { kind: 'home', homeId, accountId: owner.id, sessionId: id },
            latestTurnId: 'running-turn', latestTurnStatus: 'in_progress',
        })),
    });
    await db.sessionTurn.createMany({
        data: ids.map(sessionId => ({
            sessionId, turnId: 'running-turn', agentTurnId: `vendor-${sessionId}`,
            status: 'in_progress', startedAt, updatedAt: startedAt,
        })),
    });
    await db.sessionMessage.createMany({
        data: ids.map(sessionId => ({
            sessionId, localId: 'initial-input', seq: 1, messageRole: 'user',
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'continue work' } } },
            acceptedTurnId: 'running-turn', acceptedTurnKind: 'newTurn',
            inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount',
                actorAccountId: formerEditor.id, sessionRelationship: 'sharedEditor' },
        })),
    });
    const readCount = async (sessionIds: string[]) => {
        const { summary } = await captureSqlTelemetry(() => takeUpRunningHomeCloudTurns({
            sessionIds,
            signal: new AbortController().signal,
            async openPublisher() { throw new Error('A former editor cannot reopen the Session'); },
            reportCleanupFailure(error) { throw error; },
        }));
        const selects = (table: string) => summary?.sqlFingerprints
            ?.filter(entry => entry.verb === 'SELECT' && entry.table === table)
            .reduce((sum, entry) => sum + entry.count, 0);
        return { turns: selects('SessionTurn'), senders: selects('SessionMessage') };
    };

    const small = await readCount(ids.slice(0, 2));
    const large = await readCount(ids.slice(0, 20));
    expect({ small, large }).toEqual({ small: { turns: 1, senders: 1 }, large: { turns: 1, senders: 1 } });
    const extraIds = Array.from({ length: 500 }, (_, index) => 'missing-' + index);
    expect(await readCount([...ids, ...extraIds])).toEqual({ turns: 2, senders: 2 });
}, 30_000);
