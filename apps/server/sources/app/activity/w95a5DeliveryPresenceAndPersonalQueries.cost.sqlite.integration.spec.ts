import { randomUUID } from 'node:crypto';
import { decodeBase64 } from 'privacy-kit';
import tweetnacl from 'tweetnacl';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
    signAccountContentKeyBindingV1,
    type DiscussionCreateRequestV1,
} from '@happier-dev/protocol';
import {
    NOTIFICATION_CHANNELS_ACCOUNT_KV_KEY_V1,
} from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';

import { encodeAccountScopedKvJson } from '@/app/kv/accountScopedKv';
import { createDiscussion } from '@/app/discussions/mutations';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { sourceKeyForSessionFollowSourceV1 } from '@/app/session/follow/sessionFollowSourceIdentity';
import { createSessionListScopeWhere } from '@/app/session/personal/queries';
import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { readAccountDeliveryPresence } from './readAccountDeliveryPresence';

function encodeKvFixtureBytes(value: unknown): Uint8Array<ArrayBuffer> {
    const encoded = encodeAccountScopedKvJson(value);
    if (encoded === null) throw new Error('Account KV fixture encoding failed');
    return Uint8Array.from(decodeBase64(encoded));
}

type TxAndSqlMeasurement<T> = Readonly<{
    result: T;
    totalOps: number;
    totalTxOps: number;
    maxConcurrentTxOps: number;
    overlaps: readonly string[];
    countForModel: (model: string) => number;
    countFor: (model: string, action: string) => number;
    countsSnapshot: Readonly<Record<string, number>>;
}>;

/**
 * Observes real Prisma SQLite requests across every interactive transaction
 * (`inTx` / `inReadSnapshot`) and records peak per-tx concurrency
 * (`maxConcurrentTxOps`) and exact per-model / per-action SQL counts.
 */
async function measureTxAndSql<T>(label: string, fn: () => Promise<T>): Promise<TxAndSqlMeasurement<T>> {
    const inFlightByTx = new Map<string, string[]>();
    const countsByModel = new Map<string, number>();
    const countsByModelAction = new Map<string, number>();
    let totalOps = 0;
    let totalTxOps = 0;
    let maxConcurrentTxOps = 0;
    const overlaps: string[] = [];

    const stop = observeSqliteRequests({
        before: (req) => {
            totalOps += 1;
            const model = req.model ?? 'raw';
            const opName = `${model}.${req.action}`;
            countsByModel.set(model, (countsByModel.get(model) ?? 0) + 1);
            countsByModelAction.set(opName, (countsByModelAction.get(opName) ?? 0) + 1);
            if (!req.transactionId) return;
            totalTxOps += 1;
            const active = inFlightByTx.get(req.transactionId) ?? [];
            active.push(opName);
            inFlightByTx.set(req.transactionId, active);
            if (active.length > maxConcurrentTxOps) {
                maxConcurrentTxOps = active.length;
            }
            if (active.length > 1) {
                overlaps.push(`${label} tx=${req.transactionId} concurrent=${active.length} [${active.join(', ')}]`);
            }
        },
        after: (req) => {
            if (!req.transactionId) return;
            const active = inFlightByTx.get(req.transactionId);
            if (!active || active.length === 0) return;
            const opName = `${req.model ?? 'raw'}.${req.action}`;
            const idx = active.lastIndexOf(opName);
            if (idx >= 0) active.splice(idx, 1);
            else active.pop();
        },
    });

    try {
        const result = await fn();
        const countsSnapshot: Record<string, number> = {};
        for (const [k, v] of [...countsByModelAction.entries()].sort(([a], [b]) => a.localeCompare(b))) {
            countsSnapshot[k] = v;
        }
        return {
            result,
            totalOps,
            totalTxOps,
            maxConcurrentTxOps,
            overlaps,
            countForModel: (model: string) => countsByModel.get(model) ?? 0,
            countFor: (model: string, action: string) => countsByModelAction.get(`${model}.${action}`) ?? 0,
            countsSnapshot,
        };
    } finally {
        stop();
    }
}

const authentication = createPresentUserSessionAccessAuthentication();

describe('W95A-5 readAccountDeliveryPresence & session/personal/queries SQL cost, tx serialization, and parity (SQLite)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w95a5-presence-personal-',
            initAuth: false,
            env: { HAPPIER_FEATURE_SHARING_SESSION__ENABLED: 'true' },
        });
    }, 180_000);

    afterEach(async () => {
        await db.sessionFollowEdge.deleteMany();
        await db.accountSessionFollow.deleteMany();
        await db.accountPushToken.deleteMany();
        await db.sessionPin.deleteMany();
        await db.sessionAttentionStanding.deleteMany();
        await db.sessionGrant.deleteMany();
        await db.discussion.deleteMany();
        await db.automationRun.deleteMany();
        await db.sessionMessage.deleteMany();
        await db.session.deleteMany();
        await db.userKVStore.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        await harness?.close();
    });

    it('cuts readAccountDeliveryPresence post-account SQL 4 -> 2, serializes tx ops (maxConcurrentTxOps === 1), and preserves exact parity & cross-account isolation', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const suspended = await db.account.create({ data: { encryptionMode: 'plain', status: 'suspended' } });
        const inconsistent = await db.account.create({
            data: { encryptionMode: 'e2ee', publicKey: null, contentPublicKey: null, contentPublicKeySig: null },
        });
        const e2eeSigning = tweetnacl.sign.keyPair();
        const e2eeContent = tweetnacl.box.keyPair();
        const e2eeContentSig = signAccountContentKeyBindingV1({
            accountSigningSecretKey: e2eeSigning.secretKey,
            contentPublicKey: e2eeContent.publicKey,
        });
        const e2eeAccount = await db.account.create({
            data: {
                encryptionMode: 'e2ee',
                publicKey: Buffer.from(e2eeSigning.publicKey).toString('hex'),
                contentPublicKey: Buffer.from(e2eeContent.publicKey),
                contentPublicKeySig: Buffer.from(e2eeContentSig),
            },
        });

        // Seed another account with every delivery presence signal to verify strict principal isolation.
        const otherSession = await db.session.create({
            data: { accountId: other.id, tag: randomUUID(), metadata: '{}', active: true },
        });
        const otherWorkflowRun = await db.automationRun.create({
            data: {
                accountId: other.id,
                originKind: 'direct',
                automationId: null,
                causeKind: null,
                causeOccurredAt: null,
                workflowAcceptedSnapshotEnvelope: '{}',
                state: 'running',
                workflowCustodyState: 'pending',
                scheduledAt: new Date(),
                dueAt: new Date(),
                revision: 1,
            },
        });
        await db.accountSessionFollow.create({
            data: {
                accountId: other.id,
                sessionId: null,
                sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'workflow_run', runId: otherWorkflowRun.id }),
                sourceWorkflowRunId: otherWorkflowRun.id,
                following: true,
                hasPersistentFollow: true,
            },
        });
        await db.sessionFollowEdge.create({
            data: {
                destinationSessionId: otherSession.id,
                sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'workflow_run', runId: otherWorkflowRun.id }),
                sourceWorkflowRunId: otherWorkflowRun.id,
                relation: 'follower',
                policyJson: JSON.stringify({ preset: 'important' }),
            },
        });
        await db.accountPushToken.create({
            data: { accountId: other.id, token: `ExponentPushToken[other-${randomUUID()}]` },
        });
        await db.userKVStore.create({
            data: {
                accountId: other.id,
                key: NOTIFICATION_CHANNELS_ACCOUNT_KV_KEY_V1,
                value: encodeKvFixtureBytes({ t: 'plain', v: { v: 1, channels: [] } }),
                version: 0,
            },
        });

        // 1. Missing and inactive accounts fail closed with 1 Account read and no follow-up probes.
        const missingMeasured = await measureTxAndSql('presence:missing', () =>
            readAccountDeliveryPresence('missing-account-id'));
        expect(missingMeasured.result).toBeNull();
        expect(missingMeasured.maxConcurrentTxOps, JSON.stringify(missingMeasured.overlaps)).toBe(1);
        expect(missingMeasured.totalTxOps, JSON.stringify(missingMeasured.countsSnapshot)).toBe(1);

        const suspendedMeasured = await measureTxAndSql('presence:suspended', () =>
            readAccountDeliveryPresence(suspended.id));
        expect(suspendedMeasured.result).toBeNull();
        expect(suspendedMeasured.maxConcurrentTxOps, JSON.stringify(suspendedMeasured.overlaps)).toBe(1);
        expect(suspendedMeasured.totalTxOps, JSON.stringify(suspendedMeasured.countsSnapshot)).toBe(1);

        // 2. Empty active owner sees zero leakage from `other` and executes 1 Account + 2 post-account SQL (3 total), strictly serial.
        const emptyMeasured = await measureTxAndSql('presence:empty', () =>
            readAccountDeliveryPresence(owner.id));
        expect(emptyMeasured.result).toEqual({
            workflowReceivers: false,
            personalSources: false,
            pushTokens: false,
            emptyNotificationChannelCatalogRevision: null,
            muteScopes: [],
        });
        expect({
            maxConcurrentTxOps: emptyMeasured.maxConcurrentTxOps,
            totalTxOps: emptyMeasured.totalTxOps,
            postAccountTxOps: emptyMeasured.totalTxOps - emptyMeasured.countForModel('Account'),
            rawOps: emptyMeasured.countForModel('raw'),
        }, JSON.stringify({ overlaps: emptyMeasured.overlaps, counts: emptyMeasured.countsSnapshot })).toEqual({
            maxConcurrentTxOps: 1,
            totalTxOps: 3,
            postAccountTxOps: 2,
            rawOps: 1,
        });
        expect(emptyMeasured.overlaps).toEqual([]);
        expect(emptyMeasured.countForModel('Account'), JSON.stringify(emptyMeasured.countsSnapshot)).toBe(1);
        expect(emptyMeasured.countForModel('UserKVStore'), JSON.stringify(emptyMeasured.countsSnapshot)).toBe(1);
        expect(emptyMeasured.countForModel('AccountSessionFollow'), JSON.stringify(emptyMeasured.countsSnapshot)).toBe(0);
        expect(emptyMeasured.countForModel('SessionFollowEdge'), JSON.stringify(emptyMeasured.countsSnapshot)).toBe(0);
        expect(emptyMeasured.countForModel('AccountPushToken'), JSON.stringify(emptyMeasured.countsSnapshot)).toBe(0);

        // 3. Session-scoped AccountSessionFollow (sessionId != null) and non-workflow SessionFollowEdge must NOT set personalSources / workflowReceivers.
        const ownerActiveSession = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', active: true },
        });
        const ownerInactiveSession = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', active: false },
        });
        await db.accountSessionFollow.create({
            data: {
                accountId: owner.id,
                sessionId: ownerActiveSession.id,
                following: true,
                hasPersistentFollow: true,
            },
        });
        await db.sessionFollowEdge.create({
            data: {
                destinationSessionId: ownerActiveSession.id,
                sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId: ownerInactiveSession.id }),
                sourceSessionId: ownerInactiveSession.id,
                relation: 'follower',
                policyJson: JSON.stringify({ preset: 'important' }),
            },
        });
        const nonPersonalMeasured = await measureTxAndSql('presence:session-only', () =>
            readAccountDeliveryPresence(owner.id));
        expect(nonPersonalMeasured.result).toEqual({
            workflowReceivers: false,
            personalSources: false,
            pushTokens: false,
            emptyNotificationChannelCatalogRevision: null,
            muteScopes: [],
        });
        expect(nonPersonalMeasured.maxConcurrentTxOps).toBe(1);
        expect(nonPersonalMeasured.totalTxOps).toBe(3);

        // 4. Workflow follower edge on owner's destination session (even when inactive) flips workflowReceivers only.
        const ownerWorkflowRun = await db.automationRun.create({
            data: {
                accountId: owner.id,
                originKind: 'direct',
                automationId: null,
                causeKind: null,
                causeOccurredAt: null,
                workflowAcceptedSnapshotEnvelope: '{}',
                state: 'running',
                workflowCustodyState: 'pending',
                scheduledAt: new Date(),
                dueAt: new Date(),
                revision: 1,
            },
        });
        await db.sessionFollowEdge.create({
            data: {
                destinationSessionId: ownerInactiveSession.id,
                sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'workflow_run', runId: ownerWorkflowRun.id }),
                sourceWorkflowRunId: ownerWorkflowRun.id,
                relation: 'follower',
                policyJson: JSON.stringify({ preset: 'important' }),
            },
        });
        const workflowEdgeMeasured = await measureTxAndSql('presence:workflow-edge', () =>
            readAccountDeliveryPresence(owner.id));
        expect(workflowEdgeMeasured.result).toEqual({
            workflowReceivers: true,
            personalSources: false,
            pushTokens: false,
            emptyNotificationChannelCatalogRevision: null,
            muteScopes: [],
        });
        expect(workflowEdgeMeasured.maxConcurrentTxOps).toBe(1);
        expect(workflowEdgeMeasured.totalTxOps).toBe(3);

        // Remove workflow edge and add a stored personal Unfollow (sessionId: null, following: false):
        // an explicit Unfollow must still keep personalSources=true and workflowReceivers=true.
        await db.sessionFollowEdge.deleteMany({ where: { destinationSessionId: ownerInactiveSession.id } });
        await db.accountSessionFollow.create({
            data: {
                accountId: owner.id,
                sessionId: null,
                sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'workflow_run', runId: ownerWorkflowRun.id }),
                sourceWorkflowRunId: ownerWorkflowRun.id,
                following: false,
                hasPersistentFollow: false,
            },
        });
        await db.accountPushToken.create({
            data: { accountId: owner.id, token: `ExponentPushToken[owner-${randomUUID()}]` },
        });
        const muteScopes = [{ kind: 'source' as const, source: { kind: 'rule' as const, ruleId: 'rule-quiet' } }];
        await db.account.update({
            where: { id: owner.id },
            data: { deliveryMutes: JSON.stringify(muteScopes) },
        });
        await db.userKVStore.create({
            data: {
                accountId: owner.id,
                key: NOTIFICATION_CHANNELS_ACCOUNT_KV_KEY_V1,
                value: encodeKvFixtureBytes({ t: 'plain', v: { v: 1, channels: [] } }),
                version: 0,
            },
        });

        const fullPlainMeasured = await measureTxAndSql('presence:full-plain', () =>
            readAccountDeliveryPresence(owner.id));
        expect(fullPlainMeasured.result).toEqual({
            workflowReceivers: true,
            personalSources: true,
            pushTokens: true,
            emptyNotificationChannelCatalogRevision: 0,
            muteScopes,
        });
        expect(fullPlainMeasured.maxConcurrentTxOps).toBe(1);
        expect(fullPlainMeasured.totalTxOps).toBe(3);

        // Non-empty plain catalog -> emptyNotificationChannelCatalogRevision: null; deleted tombstone -> revision.
        await db.userKVStore.update({
            where: { accountId_key: { accountId: owner.id, key: NOTIFICATION_CHANNELS_ACCOUNT_KV_KEY_V1 } },
            data: {
                value: encodeKvFixtureBytes({
                    t: 'plain',
                    v: {
                        v: 1,
                        channels: [{
                            v: 1,
                            id: 'hook-1',
                            kind: 'webhook',
                            url: 'https://example.test/hook',
                            topics: {},
                        }],
                    },
                }),
                version: 1,
            },
        });
        expect((await readAccountDeliveryPresence(owner.id))?.emptyNotificationChannelCatalogRevision).toBeNull();

        await db.userKVStore.update({
            where: { accountId_key: { accountId: owner.id, key: NOTIFICATION_CHANNELS_ACCOUNT_KV_KEY_V1 } },
            data: { value: null, version: 2 },
        });
        expect((await readAccountDeliveryPresence(owner.id))?.emptyNotificationChannelCatalogRevision).toBe(2);

        // 5. E2EE account cannot have plain catalog opened (returns null), and inconsistent account skips KV read (2 total SQL).
        await db.userKVStore.create({
            data: {
                accountId: e2eeAccount.id,
                key: NOTIFICATION_CHANNELS_ACCOUNT_KV_KEY_V1,
                value: encodeKvFixtureBytes({ t: 'encrypted', c: 'ciphertext' }),
                version: 0,
            },
        });
        const e2eeMeasured = await measureTxAndSql('presence:e2ee', () =>
            readAccountDeliveryPresence(e2eeAccount.id));
        expect(e2eeMeasured.result).toEqual({
            workflowReceivers: false,
            personalSources: false,
            pushTokens: false,
            emptyNotificationChannelCatalogRevision: null,
            muteScopes: [],
        });
        expect(e2eeMeasured.maxConcurrentTxOps).toBe(1);
        expect(e2eeMeasured.totalTxOps).toBe(3);

        await db.accountPushToken.create({
            data: { accountId: inconsistent.id, token: `ExponentPushToken[inc-${randomUUID()}]` },
        });
        const inconsistentMeasured = await measureTxAndSql('presence:inconsistent', () =>
            readAccountDeliveryPresence(inconsistent.id));
        expect(inconsistentMeasured.result).toEqual({
            workflowReceivers: false,
            personalSources: false,
            pushTokens: true,
            emptyNotificationChannelCatalogRevision: null,
            muteScopes: [],
        });
        expect(inconsistentMeasured.maxConcurrentTxOps).toBe(1);
        expect(inconsistentMeasured.totalTxOps, JSON.stringify(inconsistentMeasured.countsSnapshot)).toBe(2);
        expect(inconsistentMeasured.countForModel('UserKVStore')).toBe(0);
    });

    it('serializes session/personal/queries inside tx (maxConcurrentTxOps === 1), cuts my_work SQL 8 -> 7 by merging AccountSessionFollow, and preserves exact scope parity', async () => {
        const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const createSession = async (accountId: string, extra: Record<string, unknown> = {}) =>
            await db.session.create({ data: { accountId, tag: randomUUID(), metadata: '{}', ...extra } });

        // Participation sessions
        const ownedSession = await createSession(viewer.id);
        const assignedSession = await createSession(other.id, { responsibleAccountId: viewer.id });
        const directSharedSession = await createSession(other.id);
        await db.sessionGrant.create({
            data: {
                principalKind: 'account',
                sessionId: directSharedSession.id,
                createdByAccountId: other.id,
                accountId: viewer.id,
                accessLevel: 'edit',
            },
        });
        const authoredTranscriptSession = await createSession(other.id);
        await db.sessionMessage.create({
            data: {
                sessionId: authoredTranscriptSession.id,
                seq: 1,
                messageRole: 'user',
                authorAccountId: viewer.id,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'hello' } } },
            },
        });

        // Follow / notifyOnce matrix (tests every boolean arm of the merged AccountSessionFollow query)
        const persistentFollowSession = await createSession(other.id);
        await db.accountSessionFollow.create({
            data: {
                accountId: viewer.id,
                sessionId: persistentFollowSession.id,
                following: true,
                hasPersistentFollow: true,
                notifyOnce: null,
            },
        });

        const notifyOnceOnlySession = await createSession(other.id);
        await db.accountSessionFollow.create({
            data: {
                accountId: viewer.id,
                sessionId: notifyOnceOnlySession.id,
                following: false,
                hasPersistentFollow: false,
                notifyOnce: JSON.stringify({ v: 1, state: 'armed' }),
            },
        });

        const bothFollowAndNotifyOnceSession = await createSession(other.id);
        await db.accountSessionFollow.create({
            data: {
                accountId: viewer.id,
                sessionId: bothFollowAndNotifyOnceSession.id,
                following: true,
                hasPersistentFollow: true,
                notifyOnce: JSON.stringify({ v: 1, state: 'armed' }),
            },
        });

        // Explicit unfollow / suppression: MUST NOT match following or my_work
        const suppressedFollowSession = await createSession(other.id);
        await db.accountSessionFollow.create({
            data: {
                accountId: viewer.id,
                sessionId: suppressedFollowSession.id,
                following: false,
                hasPersistentFollow: true,
                notifyOnce: null,
            },
        });

        // Non-persistent following without notifyOnce: MUST NOT match following or my_work
        const nonPersistentFollowingSession = await createSession(other.id);
        await db.accountSessionFollow.create({
            data: {
                accountId: viewer.id,
                sessionId: nonPersistentFollowingSession.id,
                following: true,
                hasPersistentFollow: false,
                notifyOnce: null,
            },
        });

        // Non-session personal follow row (sessionId: null): MUST be ignored by sessionId: { not: null }
        const workflowRun = await db.automationRun.create({
            data: {
                accountId: viewer.id,
                originKind: 'direct',
                automationId: null,
                causeKind: null,
                causeOccurredAt: null,
                workflowAcceptedSnapshotEnvelope: '{}',
                state: 'running',
                workflowCustodyState: 'pending',
                scheduledAt: new Date(),
                dueAt: new Date(),
                revision: 1,
            },
        });
        await db.accountSessionFollow.create({
            data: {
                accountId: viewer.id,
                sessionId: null,
                sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'workflow_run', runId: workflowRun.id }),
                sourceWorkflowRunId: workflowRun.id,
                following: true,
                hasPersistentFollow: true,
                notifyOnce: JSON.stringify({ v: 1, state: 'armed' }),
            },
        });

        // Pin & AttentionStanding matrix
        const pinnedSession = await createSession(other.id);
        await db.sessionPin.create({ data: { accountId: viewer.id, sessionId: pinnedSession.id } });

        const standingTrueSession = await createSession(other.id);
        await db.sessionAttentionStanding.create({
            data: { accountId: viewer.id, sessionId: standingTrueSession.id, standing: true, remindAt: null },
        });

        const remindAtSession = await createSession(other.id);
        await db.sessionAttentionStanding.create({
            data: { accountId: viewer.id, sessionId: remindAtSession.id, standing: false, remindAt: new Date() },
        });

        const standingFalseQuietSession = await createSession(other.id);
        await db.sessionAttentionStanding.create({
            data: { accountId: viewer.id, sessionId: standingFalseQuietSession.id, standing: false, remindAt: null },
        });

        // Cross-account session: `other` has every personal relation on it; `viewer` must NEVER match it.
        const otherOnlySession = await createSession(other.id, { responsibleAccountId: other.id });
        await db.accountSessionFollow.create({
            data: {
                accountId: other.id,
                sessionId: otherOnlySession.id,
                following: true,
                hasPersistentFollow: true,
                notifyOnce: JSON.stringify({ v: 1, state: 'armed' }),
            },
        });
        await db.sessionPin.create({ data: { accountId: other.id, sessionId: otherOnlySession.id } });
        await db.sessionAttentionStanding.create({
            data: { accountId: other.id, sessionId: otherOnlySession.id, standing: true },
        });

        const allIds = [
            ownedSession.id,
            assignedSession.id,
            directSharedSession.id,
            authoredTranscriptSession.id,
            persistentFollowSession.id,
            notifyOnceOnlySession.id,
            bothFollowAndNotifyOnceSession.id,
            suppressedFollowSession.id,
            nonPersistentFollowingSession.id,
            pinnedSession.id,
            standingTrueSession.id,
            remindAtSession.id,
            standingFalseQuietSession.id,
            otherOnlySession.id,
        ];

        // 1. Measure `involving_me` and `my_work` inside `inReadSnapshot(tx)`:
        //    strictly serial (maxConcurrentTxOps === 1), total `my_work` SQL drops 8 -> 7,
        //    and AccountSessionFollow queries drop 2 -> 1.
        const involvingMeasured = await measureTxAndSql('scope:involving_me', () =>
            inReadSnapshot((tx) => createSessionListScopeWhere({ tx, accountId: viewer.id, authentication, scope: 'involving_me' })));
        const myWorkMeasured = await measureTxAndSql('scope:my_work', () =>
            inReadSnapshot((tx) => createSessionListScopeWhere({ tx, accountId: viewer.id, authentication, scope: 'my_work' })));
        expect({
            involvingMeMaxConcurrentTxOps: involvingMeasured.maxConcurrentTxOps,
            involvingMeTotalTxOps: involvingMeasured.totalTxOps,
            myWorkMaxConcurrentTxOps: myWorkMeasured.maxConcurrentTxOps,
            myWorkTotalTxOps: myWorkMeasured.totalTxOps,
            myWorkAccountSessionFollowOps: myWorkMeasured.countForModel('AccountSessionFollow'),
        }, JSON.stringify({
            involvingOverlaps: involvingMeasured.overlaps,
            involvingCounts: involvingMeasured.countsSnapshot,
            myWorkOverlaps: myWorkMeasured.overlaps,
            myWorkCounts: myWorkMeasured.countsSnapshot,
        })).toEqual({
            involvingMeMaxConcurrentTxOps: 1,
            involvingMeTotalTxOps: 3,
            myWorkMaxConcurrentTxOps: 1,
            myWorkTotalTxOps: 7,
            myWorkAccountSessionFollowOps: 1,
        });
        expect(involvingMeasured.overlaps).toEqual([]);
        expect(myWorkMeasured.overlaps).toEqual([]);

        // 3. Verify exact membership parity for every scope against the full matrix.
        const resolveMatchingIds = async (where: Awaited<ReturnType<typeof createSessionListScopeWhere>>) =>
            (await db.session.findMany({
                where: { AND: [{ id: { in: allIds } }, where] },
                select: { id: true },
            })).map((row) => row.id).sort();

        expect(await resolveMatchingIds(involvingMeasured.result)).toEqual([
            ownedSession.id,
            assignedSession.id,
            directSharedSession.id,
            authoredTranscriptSession.id,
        ].sort());

        expect(await resolveMatchingIds(myWorkMeasured.result)).toEqual([
            ownedSession.id,
            assignedSession.id,
            directSharedSession.id,
            authoredTranscriptSession.id,
            persistentFollowSession.id,
            notifyOnceOnlySession.id,
            bothFollowAndNotifyOnceSession.id,
            pinnedSession.id,
            standingTrueSession.id,
            remindAtSession.id,
        ].sort());

        const followingWhere = await inReadSnapshot((tx) =>
            createSessionListScopeWhere({ tx, accountId: viewer.id, authentication, scope: 'following' }));
        expect(await resolveMatchingIds(followingWhere)).toEqual([
            persistentFollowSession.id,
            bothFollowAndNotifyOnceSession.id,
        ].sort());

        const assignedWhere = await inReadSnapshot((tx) =>
            createSessionListScopeWhere({ tx, accountId: viewer.id, authentication, scope: 'assigned_to_me' }));
        expect(await resolveMatchingIds(assignedWhere)).toEqual([assignedSession.id]);

        // 4. Verify `my_work` stays strictly serial even when anchored discussions (authorship + mention) run access checks.
        const discussedSession = await createSession(other.id, {
            encryptionMode: 'plain',
            metadata: JSON.stringify({ t: 'plain', v: {} }),
        });
        await db.sessionGrant.create({
            data: {
                principalKind: 'account',
                sessionId: discussedSession.id,
                createdByAccountId: other.id,
                accountId: viewer.id,
                accessLevel: 'edit',
            },
        });
        await makeShareEligibleForTest(other.id, [viewer.id]);
        const createdDiscussion = await createDiscussion({
            actorAccountId: other.id,
            request: {
                anchor: { kind: 'session', sessionId: discussedSession.id },
                participants: [{ kind: 'account', accountId: viewer.id }],
                creationLocalId: `w95a5-disc-${randomUUID()}`,
                titleContent: { t: 'plain', v: { v: 1, title: 'Anchored scope check' } },
                firstMessage: {
                    localId: `mention-${randomUUID()}`,
                    content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'ping viewer' }] } },
                    mentionedAccountIds: [viewer.id],
                },
            } as DiscussionCreateRequestV1,
            authentication,
        });
        expect(createdDiscussion.ok).toBe(true);
        if (!createdDiscussion.ok) throw new Error(createdDiscussion.error);
        // Drop the direct Session share so only the anchored discussion mention keeps `discussedSession` in `my_work`.
        await db.sessionGrant.deleteMany({ where: { principalKind: 'account', sessionId: discussedSession.id } });

        const myWorkWithDiscussionMeasured = await measureTxAndSql('scope:my_work:discussion', () =>
            inReadSnapshot((tx) => createSessionListScopeWhere({ tx, accountId: viewer.id, authentication, scope: 'my_work' })));
        expect(myWorkWithDiscussionMeasured.maxConcurrentTxOps, JSON.stringify(myWorkWithDiscussionMeasured.overlaps)).toBe(1);
        expect(myWorkWithDiscussionMeasured.overlaps).toEqual([]);
        expect(myWorkWithDiscussionMeasured.countForModel('AccountSessionFollow')).toBe(1);
        expect(await resolveMatchingIds(myWorkWithDiscussionMeasured.result)).toContain(ownedSession.id);
        const discussedMatch = await db.session.findMany({
            where: { AND: [{ id: discussedSession.id }, myWorkWithDiscussionMeasured.result] },
            select: { id: true },
        });
        expect(discussedMatch.map((row) => row.id)).toEqual([discussedSession.id]);
    });
});
