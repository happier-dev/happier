import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { decodeBase64 } from 'privacy-kit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { buildSessionFollowRulePhysicalKeyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import { deriveSessionFollowInputLocalIdV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { encodeAccountScopedKvJson } from '@/app/kv/accountScopedKv';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import {
    listAccountSessionFollows,
    replaceAccountSessionVoiceInclusions,
} from './accountFollowService';
import { acceptAccountFollowPersonalProgress } from './accountFollowPersonalProgress';
import {
    acknowledgeStalledSessionFollowRulesInTx,
    admitStalledSessionFollowRulesInTx,
    readStalledSessionFollowRulesInTx,
} from './sessionFollowStalledRule';
import {
    readAdmittedSessionFollowInputInTx,
    sessionFollowInputFrontiers,
    settleSessionFollowInputReasonsInTx,
} from './sessionFollowRuleProgress';
import { readPendingFollowReceivers } from './pendingFollowReceivers';
import { applySessionArchiveTransitionToManagerInTx } from './sessionManagerService';
import { sourceKeyForSessionFollowSourceV1 } from './sessionFollowSourceIdentity';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';

const authentication = createPresentUserSessionAccessAuthentication({ env: {} });

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe('Session follow full-lifecycle SQL cost contracts (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-account-follow-cost-' });
    }, 120_000);

    afterEach(async () => {
        await db.sessionPendingMessage.deleteMany();
        await db.sessionMessage.deleteMany();
        await db.sessionFollowEdge.deleteMany();
        await db.accountSessionFollow.deleteMany();
        await db.accountSessionReadState.deleteMany();
        await db.userKVStore.deleteMany();
        await db.discussionGrant.deleteMany();
        await db.discussion.deleteMany();
        await db.automationRun.deleteMany();
        await db.accessKey.deleteMany();
        await db.sessionGrant.deleteMany();
        await db.session.deleteMany();
        await db.machine.deleteMany();
        await db.accountChange.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('1A: batches source read admission in listAccountSessionFollows across sessions, discussions, execution runs, and workflow runs', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const colleague = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });

        const ownedSessionIds: string[] = [];
        for (let i = 0; i < 12; i++) {
            const s = await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
            });
            ownedSessionIds.push(s.id);
        }
        const sharedSessions = await Promise.all([0, 1].map(() =>
            db.session.create({ data: { accountId: colleague.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' } }),
        ));
        const revokedSessions = await Promise.all([0, 1].map(() =>
            db.session.create({ data: { accountId: colleague.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' } }),
        ));
        await db.sessionGrant.createMany({
            data: sharedSessions.map((session) => ({
                principalKind: 'account',
                sessionId: session.id,
                accountId: owner.id,
                createdByAccountId: colleague.id,
                accessLevel: 'view',
                canApprovePermissions: false,
            })),
        });

        const readableDiscussion = await db.discussion.create({
            data: {
                ownerAccountId: owner.id,
                encryptionMode: 'plain',
                dataEncryptionKey: Uint8Array.from(decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)),
                anchorV1: { kind: 'session', sessionId: ownedSessionIds[0]! },
                anchorSessionId: ownedSessionIds[0]!,
                creationLocalId: randomUUID(),
                creationEqualityEvidenceV1: { kind: 'plainDigest', digest: randomUUID() },
                createdByAccountId: owner.id,
                titleContent: { t: 'plain', v: { v: 1, title: 'Readable discussion' } },
                messageSeq: 1,
                lastMessageAt: new Date(),
            },
        });
        const unreadableDiscussion = await db.discussion.create({
            data: {
                ownerAccountId: colleague.id,
                encryptionMode: 'plain',
                dataEncryptionKey: Uint8Array.from(decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)),
                anchorV1: { kind: 'session', sessionId: revokedSessions[0]!.id },
                anchorSessionId: revokedSessions[0]!.id,
                creationLocalId: randomUUID(),
                creationEqualityEvidenceV1: { kind: 'plainDigest', digest: randomUUID() },
                createdByAccountId: colleague.id,
                titleContent: { t: 'plain', v: { v: 1, title: 'Unreadable discussion' } },
                messageSeq: 1,
                lastMessageAt: new Date(),
            },
        });

        const readableWorkflowRun = await db.automationRun.create({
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
        const unreadableWorkflowRun = await db.automationRun.create({
            data: {
                accountId: colleague.id,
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

        const readableExecRunSource = { kind: 'execution_run' as const, sessionId: ownedSessionIds[0]!, runId: 'run-readable' };
        const revokedExecRunSource = { kind: 'execution_run' as const, sessionId: revokedSessions[0]!.id, runId: 'run-revoked' };

        const allSessionIds = [...ownedSessionIds, ...sharedSessions.map(s => s.id), ...revokedSessions.map(s => s.id)];
        await db.accountSessionFollow.createMany({
            data: [
                ...allSessionIds.map((sessionId, idx) => ({
                    accountId: owner.id,
                    sessionId,
                    sourceKey: idx % 2 === 0 ? null : sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId }),
                    following: true,
                    followPolicy: '{"preset":"important"}',
                })),
                {
                    accountId: owner.id,
                    sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'discussion', discussionId: readableDiscussion.id }),
                    sourceDiscussionId: readableDiscussion.id,
                    following: true,
                    followPolicy: '{"preset":"important"}',
                },
                {
                    accountId: owner.id,
                    sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'discussion', discussionId: unreadableDiscussion.id }),
                    sourceDiscussionId: unreadableDiscussion.id,
                    following: true,
                    followPolicy: '{"preset":"important"}',
                },
                {
                    accountId: owner.id,
                    sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'workflow_run', runId: readableWorkflowRun.id }),
                    sourceWorkflowRunId: readableWorkflowRun.id,
                    following: true,
                    followPolicy: '{"preset":"important"}',
                },
                {
                    accountId: owner.id,
                    sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'workflow_run', runId: unreadableWorkflowRun.id }),
                    sourceWorkflowRunId: unreadableWorkflowRun.id,
                    following: true,
                    followPolicy: '{"preset":"important"}',
                },
                {
                    accountId: owner.id,
                    sourceKey: sourceKeyForSessionFollowSourceV1(readableExecRunSource),
                    sourceExecutionRunSessionId: readableExecRunSource.sessionId,
                    sourceExecutionRunId: readableExecRunSource.runId,
                    following: true,
                    followPolicy: '{"preset":"important"}',
                },
                {
                    accountId: owner.id,
                    sourceKey: sourceKeyForSessionFollowSourceV1(revokedExecRunSource),
                    sourceExecutionRunSessionId: revokedExecRunSource.sessionId,
                    sourceExecutionRunId: revokedExecRunSource.runId,
                    following: true,
                    followPolicy: '{"preset":"important"}',
                },
            ],
        });

        const { result, summary } = await captureSqlTelemetry(() =>
            listAccountSessionFollows({ accountId: owner.id, authentication }),
        );
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.error);

        expect(result.value.follows).toHaveLength(17);
        const listedSessionIds = new Set(
            result.value.follows.flatMap((row) => ('sessionId' in row ? [row.sessionId] : [])),
        );
        for (const id of ownedSessionIds) expect(listedSessionIds.has(id)).toBe(true);
        for (const s of sharedSessions) expect(listedSessionIds.has(s.id)).toBe(true);
        for (const s of revokedSessions) expect(listedSessionIds.has(s.id)).toBe(false);

        const sessionSelects = countTableVerb(summary!, 'SELECT', 'Session');
        const accountSelects = countTableVerb(summary!, 'SELECT', 'Account');
        const diag = `list sql=${summary!.sqlCount} orm=${summary!.ormCount} sessSel=${sessionSelects} acctSel=${accountSelects} fp=${JSON.stringify(summary!.sqlFingerprints)}`;
        console.info('COST_1A_LIST_ACCOUNT_FOLLOWS', diag);

        expect(sessionSelects, diag).toBeLessThanOrEqual(3);
        expect(accountSelects, diag).toBeLessThanOrEqual(6);
        expect(summary!.sqlCount, diag).toBeLessThanOrEqual(24);
    });

    it('1B: batches session read admission in replaceAccountSessionVoiceInclusions across 12 sessions', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const colleague = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });

        const sessionIds: string[] = [];
        for (let i = 0; i < 10; i++) {
            const s = await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
            });
            sessionIds.push(s.id);
        }
        for (let i = 0; i < 2; i++) {
            const s = await db.session.create({
                data: { accountId: colleague.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
            });
            await db.sessionGrant.create({
                data: {
                    principalKind: 'account',
                    sessionId: s.id,
                    accountId: owner.id,
                    createdByAccountId: colleague.id,
                    accessLevel: 'view',
                    canApprovePermissions: false,
                },
            });
            sessionIds.push(s.id);
        }

        const { result, summary } = await captureSqlTelemetry(() =>
            replaceAccountSessionVoiceInclusions({
                accountId: owner.id,
                sessionIds,
                authentication,
            }),
        );
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.error);
        expect(result.value.changed).toBe(true);
        expect(result.value.sessionIds).toEqual([...sessionIds].sort());

        const sessionSelects = countTableVerb(summary!, 'SELECT', 'Session');
        const accountSelects = countTableVerb(summary!, 'SELECT', 'Account');
        const diag = `voiceReplace sql=${summary!.sqlCount} orm=${summary!.ormCount} sessSel=${sessionSelects} acctSel=${accountSelects} fp=${JSON.stringify(summary!.sqlFingerprints)}`;
        console.info('COST_1B_VOICE_INCLUSIONS', diag);

        expect(sessionSelects, diag).toBeLessThanOrEqual(4);
        expect(accountSelects, diag).toBeLessThanOrEqual(5);
    });

    it('2A: batches rule KV reads, writes, and change publication in acceptAccountFollowPersonalProgress across 10 matching rules', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const sourceOwner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const source = await db.session.create({
            data: { accountId: sourceOwner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', seq: 5 },
        });
        await db.sessionGrant.create({
            data: {
                principalKind: 'account',
                sessionId: source.id,
                accountId: owner.id,
                createdByAccountId: sourceOwner.id,
                accessLevel: 'view',
                canApprovePermissions: false,
            },
        });
        await db.sessionMessage.create({
            data: {
                sessionId: source.id,
                seq: 5,
                localId: 'msg-5',
                messageRole: 'agent',
                content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Update' } } },
                createdAt: new Date(10_000),
            },
        });

        const ruleRefs: { ruleId: string; ruleVersion: number }[] = [];
        for (let i = 0; i < 10; i++) {
            const ruleId = `rule-personal-${i}`;
            ruleRefs.push({ ruleId, ruleVersion: 0 });
            const encoded = encodeAccountScopedKvJson({
                version: 0,
                receiver: { kind: 'account' },
                inception: { createdAt: 1_000 },
                content: { t: 'plain', v: { v: 1, enabled: true, filter: normalizeSessionListFilterV1(), policy: { preset: 'everything' } } },
            });
            await db.userKVStore.create({
                data: {
                    accountId: owner.id,
                    key: buildSessionFollowRulePhysicalKeyV1(ruleId),
                    version: 0,
                    value: decodeBase64(encoded!),
                },
            });
        }

        const { result, summary } = await captureSqlTelemetry(() =>
            acceptAccountFollowPersonalProgress({
                accountId: owner.id,
                authentication,
                occurrence: {
                    evaluation: 'receiver',
                    production: 'source',
                    sourceSessionId: source.id,
                    rules: ruleRefs,
                    sourceMessage: { localId: 'msg-5', seq: 5 },
                },
            }),
        );
        expect(result).toEqual({ ok: true, value: { accepted: true, alreadyRepresented: false } });

        const kvSelects = countTableVerb(summary!, 'SELECT', 'UserKVStore');
        const accountSelects = countTableVerb(summary!, 'SELECT', 'Account');
        const changeUpserts = countTableVerb(summary!, 'INSERT', 'AccountChange') + countTableVerb(summary!, 'UPDATE', 'AccountChange');
        const diag = `personalProgress sql=${summary!.sqlCount} kvSel=${kvSelects} acctSel=${accountSelects} chg=${changeUpserts} fp=${JSON.stringify(summary!.sqlFingerprints)}`;
        console.info('COST_2A_PERSONAL_PROGRESS', diag);

        // 1 batched KV read + 1 batched KV mutation read (not 10 + 10 = 20+); 1 coalesced AccountChange (not 10!)
        expect(kvSelects, diag).toBeLessThanOrEqual(3);
        expect(accountSelects, diag).toBeLessThanOrEqual(8);
        expect(changeUpserts, diag).toBeLessThanOrEqual(2);
    });

    it('2B: batches stalled-rule admission and acknowledgement across 8 rules', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const source = await db.session.create({
            data: {
                accountId: owner.id,
                tag: randomUUID(),
                metadata: '{}',
                encryptionMode: 'plain',
                active: false,
                lastActiveAt: new Date(5_000),
                latestTurnId: 'turn-stalled',
                latestTurnStatus: 'in_progress',
                seq: 2,
            },
        });
        const destination = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        const ruleSpecs: { ruleId: string; ruleVersion: number; selectedDelivery: 'wake' }[] = [];
        for (let i = 0; i < 8; i++) {
            const ruleId = `rule-stalled-${i}`;
            ruleSpecs.push({ ruleId, ruleVersion: 0, selectedDelivery: 'wake' });
            const encoded = encodeAccountScopedKvJson({
                version: 0,
                receiver: { kind: 'session', sessionId: destination.id },
                inception: { createdAt: 1_000 },
                content: { t: 'plain', v: { v: 1, enabled: true, filter: normalizeSessionListFilterV1(), policy: { preset: 'everything' } } },
            });
            await db.userKVStore.create({
                data: {
                    accountId: owner.id,
                    key: buildSessionFollowRulePhysicalKeyV1(ruleId),
                    version: 0,
                    value: decodeBase64(encoded!),
                },
            });
        }

        const { result: admitRes, summary: admitSummary } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                admitStalledSessionFollowRulesInTx(tx, {
                    accountId: owner.id,
                    authentication,
                    selection: {
                        kind: 'session_stalled',
                        sourceSessionId: source.id,
                        destinationSessionId: destination.id,
                        presence: { turnId: 'turn-stalled', publisherFence: 5_000 },
                        rules: ruleSpecs,
                    },
                }),
            ),
        );
        expect(admitRes).toEqual({ accepted: true, alreadyRepresented: false });

        const admitKvSelects = countTableVerb(admitSummary!, 'SELECT', 'UserKVStore');
        const admitAccountSelects = countTableVerb(admitSummary!, 'SELECT', 'Account');
        const admitDiag = `stalledAdmit sql=${admitSummary!.sqlCount} kvSel=${admitKvSelects} acctSel=${admitAccountSelects} fp=${JSON.stringify(admitSummary!.sqlFingerprints)}`;
        console.info('COST_2B_STALLED_ADMIT', admitDiag);
        expect(admitKvSelects, admitDiag).toBeLessThanOrEqual(3);
        expect(admitAccountSelects, admitDiag).toBeLessThanOrEqual(10);

        const { summary: ackSummary } = await captureSqlTelemetry(() =>
            inTx(async (tx) => {
                const groups = await readStalledSessionFollowRulesInTx(tx, {
                    accountId: owner.id,
                    destinationSessionId: destination.id,
                    sourceSessionId: source.id,
                });
                expect(groups).toHaveLength(1);
                await acknowledgeStalledSessionFollowRulesInTx(tx, groups[0]!.progress, {
                    transcriptSeq: 2,
                    readyEventSeq: 0,
                    agentStateVersion: 0,
                    turn: { id: 'turn-stalled', status: 'stalled' },
                });
            }),
        );
        const ackAccountSelects = countTableVerb(ackSummary!, 'SELECT', 'Account');
        const ackChangeWrites = countTableVerb(ackSummary!, 'INSERT', 'AccountChange') + countTableVerb(ackSummary!, 'UPDATE', 'AccountChange');
        const ackDiag = `stalledAck sql=${ackSummary!.sqlCount} acctSel=${ackAccountSelects} chg=${ackChangeWrites} fp=${JSON.stringify(ackSummary!.sqlFingerprints)}`;
        console.info('COST_2B_STALLED_ACK', ackDiag);
        expect(ackAccountSelects, ackDiag).toBeLessThanOrEqual(5);
        expect(ackChangeWrites, ackDiag).toBeLessThanOrEqual(2);
    });

    it('2C: eliminates per-witness N+1 admission and settlement in readAdmittedSessionFollowInputInTx and settleSessionFollowInputReasonsInTx across 8 rules', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const source = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', seq: 3 },
        });
        const destination = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        await db.sessionMessage.create({
            data: {
                sessionId: source.id,
                seq: 3,
                localId: 'src-msg-3',
                messageRole: 'agent',
                content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Done' } } },
                createdAt: new Date(10_000),
            },
        });
        const followSources = [];
        for (let i = 0; i < 8; i++) {
            const ruleId = `rule-admit-${i}`;
            const encoded = encodeAccountScopedKvJson({
                version: 0,
                receiver: { kind: 'session', sessionId: destination.id },
                inception: { createdAt: 1_000 },
                content: { t: 'plain', v: { v: 1, enabled: true, filter: normalizeSessionListFilterV1(), policy: { preset: 'everything' } } },
            });
            await db.userKVStore.create({
                data: {
                    accountId: owner.id,
                    key: buildSessionFollowRulePhysicalKeyV1(ruleId),
                    version: 0,
                    value: decodeBase64(encoded!),
                },
            });
            followSources.push({
                sourceSessionId: source.id,
                destinationSessionId: destination.id,
                evaluation: 'receiver' as const,
                rule: { ruleId, ruleVersion: 0 },
                selectedDelivery: 'wake' as const,
                sourceMessage: { localId: 'src-msg-3', seq: 3 },
            });
        }
        const delivery = {
            v: 1 as const,
            delivery: 'wake' as const,
            original: { sourceSessionId: source.id, sourceMessage: { localId: 'src-msg-3', seq: 3 } },
            event: { kind: 'message' as const },
        };
        const localInputId = deriveSessionFollowInputLocalIdV1({ destinationSessionId: destination.id, original: delivery.original });
        await db.sessionPendingMessage.create({
            data: {
                sessionId: destination.id,
                localId: localInputId,
                messageRole: 'user',
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Follow update' } } },
                requestedAction: { v: 1, kind: 'enqueue' },
                position: 1,
                status: 'queued',
                inputAdmissionReceipt: {
                    v: 1,
                    issuer: 'authenticatedAccount',
                    actorAccountId: owner.id,
                    sessionRelationship: 'owner',
                    admittedTarget: {
                        homeId: await getOrCreateServerIdentityId(),
                        accountId: owner.id,
                        sessionId: destination.id,
                        machineId: 'machine-1',
                        installationId: 'inst-1',
                    },
                    followDeliveryV1: delivery,
                    followSources,
                },
            },
        });

        const { result: readRes, summary: readSummary } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                readAdmittedSessionFollowInputInTx(tx, {
                    accountId: owner.id,
                    destinationSessionId: destination.id,
                    localInputId,
                    authority: { kind: 'account', authentication, admitted: true },
                }),
            ),
        );
        expect(readRes).not.toBeNull();
        expect(readRes!.admissions).toHaveLength(8);

        const readSessionSelects = countTableVerb(readSummary!, 'SELECT', 'Session');
        const readMsgSelects = countTableVerb(readSummary!, 'SELECT', 'SessionMessage');
        const readKvSelects = countTableVerb(readSummary!, 'SELECT', 'UserKVStore');
        const readDiag = `admittedRead sql=${readSummary!.sqlCount} sessSel=${readSessionSelects} msgSel=${readMsgSelects} kvSel=${readKvSelects} fp=${JSON.stringify(readSummary!.sqlFingerprints)}`;
        console.info('COST_2C_ADMITTED_INPUT_READ', readDiag);

        // Must NOT re-read Session/SessionMessage/UserKVStore 8x for 8 rule witnesses!
        expect(readSessionSelects, readDiag).toBeLessThanOrEqual(8);
        expect(readMsgSelects, readDiag).toBeLessThanOrEqual(2);
        expect(readKvSelects, readDiag).toBeLessThanOrEqual(2);

        const { summary: settleSummary } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                settleSessionFollowInputReasonsInTx(tx, {
                    progresses: readRes!.admissions.map((entry) => entry.progress),
                    relations: readRes!.relations,
                    observed: sessionFollowInputFrontiers(readRes!.delivery).observed,
                    delivery: readRes!.delivery,
                    source: readRes!.source,
                }),
            ),
        );
        const settleAccountSelects = countTableVerb(settleSummary!, 'SELECT', 'Account');
        const settleChangeWrites = countTableVerb(settleSummary!, 'INSERT', 'AccountChange') + countTableVerb(settleSummary!, 'UPDATE', 'AccountChange');
        const settleDiag = `admittedSettle sql=${settleSummary!.sqlCount} acctSel=${settleAccountSelects} chg=${settleChangeWrites} fp=${JSON.stringify(settleSummary!.sqlFingerprints)}`;
        console.info('COST_2C_ADMITTED_INPUT_SETTLE', settleDiag);

        expect(settleAccountSelects, settleDiag).toBeLessThanOrEqual(5);
        expect(settleChangeWrites, settleDiag).toBeLessThanOrEqual(2);
    });

    it('3A: pre-filters non-matching machine targets in readPendingFollowReceivers before invoking per-destination observation', async () => {
        const homeId = await getOrCreateServerIdentityId();
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const machineA = await db.machine.create({
            data: {
                id: 'machine-a',
                accountId: owner.id,
                installationId: 'inst-a',
                metadata: encodePlainMachineStoredContent({ host: 'a' }),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                active: true,
            },
        });
        const machineB = await db.machine.create({
            data: {
                id: 'machine-b',
                accountId: owner.id,
                installationId: 'inst-b',
                metadata: encodePlainMachineStoredContent({ host: 'b' }),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                active: true,
            },
        });
        const source = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', seq: 5 },
        });
        const destIdsMachineA: string[] = [];
        for (let i = 0; i < 15; i++) {
            const onA = i < 2;
            const machine = onA ? machineA : machineB;
            const destId = randomUUID();
            if (onA) destIdsMachineA.push(destId);
            await db.session.create({
                data: {
                    id: destId,
                    accountId: owner.id,
                    tag: destId,
                    metadata: '{}',
                    encryptionMode: 'plain',
                    runtimeMachineTarget: {
                        homeId,
                        accountId: owner.id,
                        sessionId: destId,
                        machineId: machine.id,
                        installationId: machine.installationId,
                    },
                },
            });
            await db.accessKey.create({
                data: {
                    accountId: owner.id,
                    machineId: machine.id,
                    sessionId: destId,
                    data: '{}',
                },
            });
            await db.sessionFollowEdge.create({
                data: {
                    sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId: source.id }),
                    sourceSessionId: source.id,
                    destinationSessionId: destId,
                    relation: 'follower',
                    policyJson: '{"preset":"everything"}',
                    deliveredTranscriptSeq: 1,
                },
            });
        }

        const { result, summary } = await captureSqlTelemetry(() =>
            readPendingFollowReceivers({
                accountId: owner.id,
                machineId: machineA.id,
                installationId: machineA.installationId!,
                authentication,
            }),
        );
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.error);
        expect(result.sessionIds).toEqual(destIdsMachineA.sort());

        const machineSelects = countTableVerb(summary!, 'SELECT', 'Machine');
        const sessionSelects = countTableVerb(summary!, 'SELECT', 'Session');
        const diag = `pendingReceivers sql=${summary!.sqlCount} machSel=${machineSelects} sessSel=${sessionSelects} fp=${JSON.stringify(summary!.sqlFingerprints)}`;
        console.info('COST_3A_PENDING_RECEIVERS', diag);

        // Only the 2 destinations placed on machineA should trigger machine/access observation, not all 15!
        expect(machineSelects, diag).toBeLessThanOrEqual(4);
        expect(sessionSelects, diag).toBeLessThanOrEqual(18);
        expect(summary!.sqlCount, diag).toBeLessThanOrEqual(65);
    });

    it('3B: batches child and manager Session loads in applySessionArchiveTransitionToManagerInTx across 12 managed children', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const manager = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', archivedAt: null },
        });
        for (let i = 0; i < 12; i++) {
            const child = await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', seq: 4 },
            });
            await db.sessionFollowEdge.create({
                data: {
                    sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId: child.id }),
                    sourceSessionId: child.id,
                    managerSourceSessionId: child.id,
                    destinationSessionId: manager.id,
                    relation: 'manager',
                    policyJson: '{"preset":"important"}',
                    deliveredTranscriptSeq: 0,
                },
            });
        }

        const { summary } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                applySessionArchiveTransitionToManagerInTx(tx, {
                    sessionId: manager.id,
                    wasArchived: true,
                    isArchived: false,
                }),
            ),
        );

        const sessionSelects = countTableVerb(summary!, 'SELECT', 'Session');
        const diag = `managerUnarchive sql=${summary!.sqlCount} sessSel=${sessionSelects} fp=${JSON.stringify(summary!.sqlFingerprints)}`;
        console.info('COST_3B_MANAGER_UNARCHIVE', diag);

        // 1 batched Session load for manager + all 12 children (not 12 * 2 = 24 SELECTs!)
        expect(sessionSelects, diag).toBeLessThanOrEqual(3);
    });
});
