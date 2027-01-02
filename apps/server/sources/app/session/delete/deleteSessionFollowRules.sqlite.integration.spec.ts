import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID } from '@happier-dev/protocol/sessions/follow/changes';
import { sealSessionFollowRuleContentV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleContentCodecV1';
import { buildSessionFollowRulePhysicalKeyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import { SESSION_FOLLOW_ZERO_FRONTIER_V1 } from '@happier-dev/protocol/sessions/follow/sessionFollowFrontierV1';
import type { FollowReceiverRefV1 } from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { listAccountFollowRules, readAccountFollowRuleReceiverCountsInTx, setAccountFollowRule } from '@/app/session/follow/accountFollowRuleService';
import { readSessionFollowRuleProgressInTx, writeSessionFollowRuleProgressInTx } from '@/app/session/follow/sessionFollowRuleProgress';
import { setSessionManager } from '@/app/session/follow/sessionManagerService';
import { createSessionMessage } from '@/app/session/sessionWriteService';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { deleteOwnedSession, deleteRetiredAccountSessionsInTx } from './deleteOwnedSession';
import { removeSessionCloudCopyInTx } from './removeSessionCloudCopyInTx';

const authentication = createPresentUserSessionAccessAuthentication();
const createSession = (accountId: string) => db.session.create({
    data: { accountId, tag: randomUUID(), active: false, encryptionMode: 'plain', metadata: '{}' },
});
const sessionReceiver = (sessionId: string) => ({ kind: 'session' as const, sessionId });

async function createRule(accountId: string, receiver: FollowReceiverRefV1, mode: 'plain' | 'e2ee' = 'plain') {
    const ruleId = randomUUID();
    const content = sealSessionFollowRuleContentV1({
        writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
        ruleId, receiver, mode,
        material: mode === 'e2ee' ? { type: 'legacy', secret: new Uint8Array(32).fill(7) } : null,
        definition: { v: 1, enabled: true, filter: normalizeSessionListFilterV1(), policy: { preset: 'everything' } },
    });
    const result = await setAccountFollowRule({ accountId, authentication, ruleId, mutation: { receiver, content, expectedVersion: -1 } });
    if (!result.ok) throw new Error(result.error);
    return result.value.rule;
}

const countReceivers = (accountId: string) =>
    inReadSnapshot(tx => readAccountFollowRuleReceiverCountsInTx(tx, { accountId, authentication }));

const readFollowChange = (accountId: string) => db.accountChange.findUniqueOrThrow({
    where: { accountId_kind_entityId: { accountId, kind: 'account', entityId: ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID } },
    select: { cursor: true },
});

describe('retiring Follow rule receivers on Session deletion (SQLite)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-delete-follow-rules-', initAuth: false, env: {
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_SQL_TELEMETRY: '1', HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
        } });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    it('retires all rules received by a deleted lead and keeps personal, source and other receiver rules', async () => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        const lead = await createSession(accountId);
        const manager = await createSession(accountId);
        const worker = await createSession(accountId);
        for (const [sessionId, managerSessionId] of [[lead.id, manager.id], [worker.id, lead.id]] as const) {
            await expect(setSessionManager({ accountId, sessionId, managerSessionId, expectedManagerSessionId: null, authentication }))
                .resolves.toMatchObject({ ok: true, managerSessionId });
        }
        const first = await createRule(accountId, sessionReceiver(lead.id));
        const second = await createRule(accountId, sessionReceiver(lead.id));
        const personal = await createRule(accountId, { kind: 'account' });
        const other = await createRule(accountId, sessionReceiver(worker.id));
        const managerRule = await createRule(accountId, sessionReceiver(manager.id));
        const localId = randomUUID();
        const original = await createSessionMessage({ actorUserId: accountId, sessionId: lead.id, inputAdmission: 'transcriptOnly',
            localId, messageRole: 'agent', content: { t: 'plain', v: { role: 'agent', content: {
                type: 'event', id: localId, data: { type: 'worker-report', summary: 'Lead update' },
            } } } });
        if (!original.ok) throw new Error(original.error);
        const delivered = { ...SESSION_FOLLOW_ZERO_FRONTIER_V1, transcriptSeq: original.message.seq };
        await expect(inTx(async tx => {
            const progress = await readSessionFollowRuleProgressInTx(tx, { accountId, sourceSessionId: lead.id,
                destinationSessionId: manager.id, rule: { ruleId: managerRule.ruleId, ruleVersion: managerRule.version } });
            return progress !== null && await writeSessionFollowRuleProgressInTx(tx, progress, delivered);
        })).resolves.toBe(true);
        const before = await readFollowChange(accountId);
        expect(await countReceivers(accountId)).toEqual(new Map([[lead.id, 2], [manager.id, 1], [worker.id, 1]]));

        await expect(deleteOwnedSession({ reason: 'user_request', ownerAccountId: accountId, sessionId: lead.id }))
            .resolves.toEqual({ ok: true });

        expect.soft(await countReceivers(accountId)).toEqual(new Map([[manager.id, 1], [worker.id, 1]]));
        const listed = await listAccountFollowRules({ accountId, authentication });
        if (!listed.ok) throw new Error(listed.error);
        expect.soft(listed.value.rules).toHaveLength(3);
        expect.soft(listed.value.rules).toEqual(expect.arrayContaining([
            personal, other, { ...managerRule, sources: [{ sourceSessionId: lead.id, delivered }] },
        ]));
        expect.soft((await readFollowChange(accountId)).cursor).toBeGreaterThan(before.cursor);
        for (const rule of [first, second]) {
            expect.soft(await db.userKVStore.findUnique({ where: { accountId_key: {
                accountId, key: buildSessionFollowRulePhysicalKeyV1(rule.ruleId),
            } }, select: { version: true, value: true } })).toEqual({ version: rule.version + 1, value: null });
        }
        await expect(db.sessionFollowEdge.count({ where: { relation: 'manager', OR: [
            { sourceSessionId: lead.id }, { destinationSessionId: lead.id },
        ] } })).resolves.toBe(0);
    });

    it('keeps an encrypted rule on cloud copy removal and retires it on physical retention deletion', async () => {
        const { id: accountId } = await db.account.create({
            data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() },
        });
        const receiver = await createSession(accountId);
        const rule = await createRule(accountId, sessionReceiver(receiver.id), 'e2ee');
        expect(rule.content.t).toBe('encrypted');
        await expect(inTx(tx => removeSessionCloudCopyInTx(tx, {
            sessionId: receiver.id, eligible: { accountId }, now: new Date(),
        }))).resolves.toBe(true);
        expect(await countReceivers(accountId)).toEqual(new Map([[receiver.id, 1]]));

        await expect(deleteOwnedSession({ reason: 'retention_policy', sessionId: receiver.id })).resolves.toEqual({ ok: true });
        expect.soft(await countReceivers(accountId)).toEqual(new Map());
        await expect(listAccountFollowRules({ accountId, authentication }))
            .resolves.toMatchObject({ ok: true, value: { rules: [] } });
    });

    it('retires rules for the Account erasure batch with one Account rule census', async () => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        const first = await createSession(accountId);
        const second = await createSession(accountId);
        const kept = await createSession(accountId);
        for (const id of [first.id, second.id, kept.id]) await createRule(accountId, sessionReceiver(id));
        await expect(setSessionManager({ accountId, sessionId: first.id, managerSessionId: kept.id,
            expectedManagerSessionId: null, authentication })).resolves.toMatchObject({ ok: true, managerSessionId: kept.id });

        const measured = await captureSqlTelemetry(() => inTx(tx => deleteRetiredAccountSessionsInTx(tx, {
            accountId, sessionIds: [first.id, second.id], scopedLifecycleSessionIds: [],
        })));

        const ruleReads = measured.summary?.sqlFingerprints?.filter(fp => fp.verb === 'SELECT'
            && fp.table === 'UserKVStore');
        expect(ruleReads).toBeDefined();
        // The lifecycle's draft read, one Follow census and one exact-key CAS read for the removed set.
        expect(ruleReads?.reduce((total, fp) => total + fp.count, 0)).toBeLessThanOrEqual(3);
        expect(await countReceivers(accountId)).toEqual(new Map([[kept.id, 1]]));
    });
});
