import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { decodeBase64 } from 'privacy-kit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { serializeFollowPolicyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import { buildSessionFollowRulePhysicalKeyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import { deriveDiscussionFollowInputLocalIdV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { deriveSessionFollowOriginalOccurrenceKeyV1, type SessionFollowInputV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { DEFAULT_PENDING_REQUESTED_ACTION_V1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';

import { encodeAccountScopedKvJson } from '@/app/kv/accountScopedKv';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import { observeDiscussionFollowSourcesInTx } from './discussionFollowSource';
import { readPendingFollowReceiversInTx } from './pendingFollowReceivers';
import { observePendingSessionFollowForDestinationInTx } from './sessionFollowEdgeService';
import { readAdmittedSessionFollowInputInTx } from './sessionFollowRuleProgress';
import { sourceKeyForSessionFollowSourceV1 } from './sessionFollowSourceIdentity';
import {
    readPendingStalledSessionFollowSourcesByDestinationInTx,
    readStalledSessionFollowRulesInTx,
} from './sessionFollowStalledRule';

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

describe('W35-A Session Follow observation & stalled-rule SQL cost contracts (SQLite)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        vi.stubEnv('HAPPIER_FEATURE_SESSIONS__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED', 'true');
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-w35a-follow-cost-', initAuth: false });
    }, 120_000);

    afterEach(async () => {
        await db.sessionPendingMessage.deleteMany();
        await db.sessionMessage.deleteMany();
        await db.sessionFollowEdge.deleteMany();
        await db.discussionMessage.deleteMany();
        await db.discussionParticipant.deleteMany();
        await db.discussionGrant.deleteMany();
        await db.discussion.deleteMany();
        await db.accessKey.deleteMany();
        await db.sessionGrant.deleteMany();
        await db.session.deleteMany();
        await db.machine.deleteMany();
        await db.userKVStore.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('Target 1: observeDiscussionFollowSourcesInTx stays O(1) across N=50 discussions x 5 unread addressed messages while preserving participant/access/custody filtering', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const otherAccount = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const destination = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        const policyJson = serializeFollowPolicyV1({ preset: 'everything' });

        const DISCUSSION_COUNT = 50;
        const MESSAGES_PER_DISCUSSION = 5;
        const expectedFirstUnacceptedMessageIdByDiscussion = new Map<string, string>();
        const excludedDiscussionIds = new Set<string>();

        for (let d = 0; d < DISCUSSION_COUNT; d++) {
            const discussionId = `disc-w35a-${String(d).padStart(3, '0')}`;
            const isArchived = d === 47;
            const isRemovedParticipant = d === 48;
            const isViewOnly = d === 49;
            const firstMsgAlreadyAccepted = d === 0;
            const isWatcherSpeaksUp = d === 1;
            const isWatcherSilent = d === 46;

            await db.discussion.create({
                data: {
                    id: discussionId,
                    ownerAccountId: isViewOnly ? otherAccount.id : owner.id,
                    creationLocalId: randomUUID(),
                    encryptionMode: 'plain',
                    dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                    creationEqualityEvidenceV1: { v: 1 },
                    titleContent: { t: 'plain', v: { v: 1, title: `Discussion ${d}` } },
                    messageSeq: MESSAGES_PER_DISCUSSION,
                    lastMessageAt: new Date(),
                    archivedAt: isArchived ? new Date() : null,
                },
            });
            if (isViewOnly) {
                await db.discussionGrant.create({
                    data: {
                        discussionId,
                        principalKind: 'account',
                        accountId: owner.id,
                        createdByAccountId: otherAccount.id,
                        accessLevel: 'view',
                    },
                });
            }
            await db.discussionParticipant.create({
                data: {
                    discussionId,
                    participantSlotId: `slot-${d}`,
                    sessionId: destination.id,
                    answerPolicy: isWatcherSpeaksUp ? 'watches_and_speaks_up' : 'when_addressed',
                    removedAt: isRemovedParticipant ? new Date() : null,
                },
            });
            await db.sessionFollowEdge.create({
                data: {
                    destinationSessionId: destination.id,
                    sourceDiscussionId: discussionId,
                    sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'discussion', discussionId }),
                    relation: 'follower',
                    policyJson,
                    deliveredTranscriptSeq: 0,
                },
            });

            const createdMessages = [];
            for (let m = 1; m <= MESSAGES_PER_DISCUSSION; m++) {
                const msgId = `msg-w35a-${String(d).padStart(3, '0')}-${m}`;
                const addressingV1 = (isWatcherSpeaksUp || isWatcherSilent)
                    ? {
                        throughSeq: m,
                        participantSessionIds: [destination.id],
                        watcherSessionIds: [destination.id],
                    }
                    : {
                        throughSeq: m,
                        participantSessionIds: [destination.id],
                    };
                await db.discussionMessage.create({
                    data: {
                        id: msgId,
                        discussionId,
                        localId: randomUUID(),
                        seq: m,
                        authorAccountId: owner.id,
                        requestEqualityEvidenceV1: { v: 1 },
                        addressingV1,
                        content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: `Ask ${m}` }] } },
                    },
                });
                createdMessages.push({ id: msgId, seq: m });
            }

            if (firstMsgAlreadyAccepted) {
                const firstAddr = {
                    discussionId,
                    messageId: createdMessages[0]!.id,
                    throughSeq: 1,
                    participantSessionId: destination.id,
                };
                await db.sessionPendingMessage.create({
                    data: {
                        sessionId: destination.id,
                        localId: deriveDiscussionFollowInputLocalIdV1(firstAddr),
                        position: 1,
                        requestedAction: DEFAULT_PENDING_REQUESTED_ACTION_V1,
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'already accepted' } } },
                        inputAdmissionReceipt: {
                            v: 1,
                            issuer: 'authenticatedMachine',
                            admittedTarget: {
                                homeId: 'home-1',
                                accountId: owner.id,
                                sessionId: destination.id,
                                machineId: 'mach-1',
                                installationId: 'inst-1',
                            },
                            discussionAddressing: firstAddr,
                        },
                    },
                });
                expectedFirstUnacceptedMessageIdByDiscussion.set(discussionId, createdMessages[1]!.id);
            } else if (isArchived || isRemovedParticipant || isViewOnly || isWatcherSilent) {
                excludedDiscussionIds.add(discussionId);
            } else {
                expectedFirstUnacceptedMessageIdByDiscussion.set(discussionId, createdMessages[0]!.id);
            }
        }

        const { result: observations, summary } = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) =>
                observeDiscussionFollowSourcesInTx(tx, {
                    destinationSessionId: destination.id,
                    destinationRuntimeAccountId: owner.id,
                }),
            ),
        );

        expect(summary).toBeDefined();
        // Functional & security parity: 46 admitted (including d=0 selecting msg #2 and d=1 watcher_speaks_up), 4 excluded
        expect(observations).toHaveLength(expectedFirstUnacceptedMessageIdByDiscussion.size);
        for (const obs of observations) {
            expect(excludedDiscussionIds.has(obs.source.discussionId)).toBe(false);
            expect(obs.addressing.messageId).toBe(
                expectedFirstUnacceptedMessageIdByDiscussion.get(obs.source.discussionId),
            );
        }

        const totalSql = summary!.sqlCount;
        const discussionSelects = countTableVerb(summary!, 'SELECT', 'Discussion');
        const messageSelects = countTableVerb(summary!, 'SELECT', 'DiscussionMessage');
        const participantSelects = countTableVerb(summary!, 'SELECT', 'DiscussionParticipant');
        const accountSelects = countTableVerb(summary!, 'SELECT', 'Account');
        // eslint-disable-next-line no-console
        console.log('[W35-A Target 1 telemetry]', {
            totalSql,
            ormQueries: summary!.ormCount,
            discussionSelects,
            messageSelects,
            participantSelects,
            accountSelects,
        });

        expect(totalSql).toBeLessThanOrEqual(32);
        expect(summary!.ormCount).toBeLessThanOrEqual(15);
        expect(discussionSelects).toBeLessThanOrEqual(4);
        expect(messageSelects).toBeLessThanOrEqual(3);
        expect(participantSelects).toBeLessThanOrEqual(2);
        expect(accountSelects).toBeLessThanOrEqual(6);
    });

    it('Target 2: readPendingFollowReceiversInTx batches machine custody, AccessKey, and Session access across N=50 placed destinations', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const colleague = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const machineId = randomUUID();
        const installationId = randomUUID();
        const otherInstallationId = randomUUID();
        const homeId = await getOrCreateServerIdentityId();

        await db.machine.create({
            data: {
                id: machineId,
                accountId: owner.id,
                installationId,
                active: true,
                metadata: encodePlainMachineStoredContent({}),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] } },
                operationProtocolCapabilitiesRevision: 1,
            },
        });

        const sourceA = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}', seq: 5 },
        });
        const sourceB = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}', seq: 3 },
        });
        const revokedColleagueSource = await db.session.create({
            data: { accountId: colleague.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}', seq: 5 },
        });

        const PLACED_COUNT = 50;
        const expectedSessionIds: string[] = [];
        for (let i = 0; i < PLACED_COUNT; i++) {
            const id = `dest-w35a-${String(i).padStart(3, '0')}`;
            await db.session.create({
                data: {
                    id,
                    accountId: owner.id,
                    tag: id,
                    encryptionMode: 'plain',
                    metadata: '{}',
                    seq: 1,
                    runtimeMachineTarget: { homeId, accountId: owner.id, sessionId: id, machineId, installationId },
                },
            });
            await db.accessKey.create({
                data: { accountId: owner.id, machineId, sessionId: id, data: MACHINE_PLAIN_DATA_KEY_MARKER },
            });
            for (const src of [sourceA, sourceB]) {
                await db.sessionFollowEdge.create({
                    data: {
                        destinationSessionId: id,
                        sourceSessionId: src.id,
                        sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId: src.id }),
                        relation: 'follower',
                        policyJson: '{"preset":"everything"}',
                        deliveredTranscriptSeq: 0,
                    },
                });
            }
            expectedSessionIds.push(id);
        }

        // Negative cases that MUST remain excluded:
        // 1. Missing AccessKey
        const noKeyDestId = 'dest-w35a-no-key';
        await db.session.create({
            data: {
                id: noKeyDestId,
                accountId: owner.id,
                tag: noKeyDestId,
                encryptionMode: 'plain',
                metadata: '{}',
                seq: 1,
                runtimeMachineTarget: { homeId, accountId: owner.id, sessionId: noKeyDestId, machineId, installationId },
            },
        });
        await db.sessionFollowEdge.create({
            data: {
                destinationSessionId: noKeyDestId,
                sourceSessionId: sourceA.id,
                sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId: sourceA.id }),
                relation: 'follower',
                policyJson: '{"preset":"everything"}',
                deliveredTranscriptSeq: 0,
            },
        });

        // 2. Different installationId
        const wrongInstallDestId = 'dest-w35a-wrong-install';
        await db.session.create({
            data: {
                id: wrongInstallDestId,
                accountId: owner.id,
                tag: wrongInstallDestId,
                encryptionMode: 'plain',
                metadata: '{}',
                seq: 1,
                runtimeMachineTarget: {
                    homeId,
                    accountId: owner.id,
                    sessionId: wrongInstallDestId,
                    machineId,
                    installationId: otherInstallationId,
                },
            },
        });
        await db.accessKey.create({
            data: { accountId: owner.id, machineId, sessionId: wrongInstallDestId, data: MACHINE_PLAIN_DATA_KEY_MARKER },
        });
        await db.sessionFollowEdge.create({
            data: {
                destinationSessionId: wrongInstallDestId,
                sourceSessionId: sourceA.id,
                sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId: sourceA.id }),
                relation: 'follower',
                policyJson: '{"preset":"everything"}',
                deliveredTranscriptSeq: 0,
            },
        });

        // 3. Only follows a revoked colleague source (access denied -> must be excluded)
        const revokedSrcDestId = 'dest-w35a-revoked-src';
        await db.session.create({
            data: {
                id: revokedSrcDestId,
                accountId: owner.id,
                tag: revokedSrcDestId,
                encryptionMode: 'plain',
                metadata: '{}',
                seq: 1,
                runtimeMachineTarget: { homeId, accountId: owner.id, sessionId: revokedSrcDestId, machineId, installationId },
            },
        });
        await db.accessKey.create({
            data: { accountId: owner.id, machineId, sessionId: revokedSrcDestId, data: MACHINE_PLAIN_DATA_KEY_MARKER },
        });
        await db.sessionFollowEdge.create({
            data: {
                destinationSessionId: revokedSrcDestId,
                sourceSessionId: revokedColleagueSource.id,
                sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId: revokedColleagueSource.id }),
                relation: 'follower',
                policyJson: '{"preset":"everything"}',
                deliveredTranscriptSeq: 0,
            },
        });

        const { result, summary } = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) =>
                readPendingFollowReceiversInTx(tx, {
                    accountId: owner.id,
                    machineId,
                    installationId,
                    authentication,
                }),
            ),
        );

        expect(summary).toBeDefined();
        expect(result).toEqual({ ok: true, v: 1, sessionIds: expectedSessionIds.sort() });

        const totalSql = summary!.sqlCount;
        const machineSelects = countTableVerb(summary!, 'SELECT', 'Machine');
        const accessKeySelects = countTableVerb(summary!, 'SELECT', 'AccessKey');
        const sessionSelects = countTableVerb(summary!, 'SELECT', 'Session');
        const accountSelects = countTableVerb(summary!, 'SELECT', 'Account');
        // eslint-disable-next-line no-console
        console.log('[W35-A Target 2 telemetry]', {
            totalSql,
            ormQueries: summary!.ormCount,
            machineSelects,
            accessKeySelects,
            sessionSelects,
            accountSelects,
        });

        expect(totalSql).toBeLessThanOrEqual(30);
        expect(summary!.ormCount).toBeLessThanOrEqual(16);
        expect(machineSelects).toBeLessThanOrEqual(2);
        expect(accessKeySelects).toBeLessThanOrEqual(2);
        expect(sessionSelects).toBeLessThanOrEqual(8);
        expect(accountSelects).toBeLessThanOrEqual(6);

        // Verify revoked machine fails closed -> returns []
        await db.machine.update({ where: { id: machineId }, data: { revokedAt: new Date() } });
        const revokedResult = await inReadSnapshot((tx) =>
            readPendingFollowReceiversInTx(tx, {
                accountId: owner.id,
                machineId,
                installationId,
                authentication,
            }),
        );
        expect(revokedResult).toEqual({ ok: true, v: 1, sessionIds: [] });
    });

    it('Target 4A: readAdmittedSessionFollowInputInTx batches SessionFollowEdge lookup for native-accepted non-session followRelations', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const destination = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', seq: 1 },
        });
        const runSourceSession = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', seq: 1 },
        });
        const runId = 'exec-run-w35a-1';
        const runSource = { kind: 'execution_run' as const, sessionId: runSourceSession.id, runId };
        const attachedAt = new Date('2026-12-08T10:00:00.000Z');
        const edgeSourceKey = sourceKeyForSessionFollowSourceV1(runSource);
        await db.sessionFollowEdge.create({
            data: {
                destinationSessionId: destination.id,
                sourceExecutionRunSessionId: runSourceSession.id,
                sourceExecutionRunId: runId,
                sourceKey: edgeSourceKey,
                relation: 'follower',
                attachedAt,
                policyJson: serializeFollowPolicyV1({ preset: 'everything' }),
            },
        });

        const delivery: SessionFollowInputV1 = {
            v: 1,
            original: {
                source: runSource,
                terminalEventId: 'term-evt-1',
            },
            event: { kind: 'finished' },
            delivery: 'wake',
        };
        const localInputId = `follow-input-${randomUUID()}`;
        const followRelations = [
            {
                source: runSource,
                relation: 'follower' as const,
                attachedAt: attachedAt.getTime(),
                expectedTerminalEventId: null,
            },
        ];
        await db.sessionMessage.create({
            data: {
                sessionId: destination.id,
                seq: 1,
                localId: localInputId,
                messageRole: 'user',
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'run update' } } },
                acceptedTurnId: 'turn-1',
                acceptedTurnKind: 'newTurn',
                turnStartWitnessId: 'turn-1',
                acceptedFollowOriginalKey: deriveSessionFollowOriginalOccurrenceKeyV1(delivery.original),
                inputAdmissionReceipt: {
                    v: 1,
                    issuer: 'authenticatedMachine',
                    admittedTarget: {
                        homeId: 'home-1',
                        accountId: owner.id,
                        sessionId: destination.id,
                        machineId: 'mach-1',
                        installationId: 'inst-1',
                    },
                    followDeliveryV1: delivery,
                    followRelations,
                },
            },
        });

        const { result, summary } = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) =>
                readAdmittedSessionFollowInputInTx(tx, {
                    accountId: owner.id,
                    destinationSessionId: destination.id,
                    localInputId,
                    principal: {
                        kind: 'destination_runtime',
                        destinationRuntimeAccountId: owner.id,
                        authentication,
                    },
                }),
            ),
        );

        expect(summary).toBeDefined();
        expect(result).not.toBeNull();
        expect(result?.nativeAccepted).toBe(true);
        expect(result?.relations).toHaveLength(1);

        // Also verify fail-fast validation before DB lookup when a second relation mismatches delivery.original.source
        const mismatchLocalId = `follow-input-mismatch-${randomUUID()}`;
        await db.sessionMessage.create({
            data: {
                sessionId: destination.id,
                seq: 2,
                localId: mismatchLocalId,
                messageRole: 'user',
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'mismatch run update' } } },
                acceptedTurnId: 'turn-2',
                acceptedTurnKind: 'newTurn',
                turnStartWitnessId: 'turn-2',
                acceptedFollowOriginalKey: deriveSessionFollowOriginalOccurrenceKeyV1(delivery.original),
                inputAdmissionReceipt: {
                    v: 1,
                    issuer: 'authenticatedMachine',
                    admittedTarget: {
                        homeId: 'home-1',
                        accountId: owner.id,
                        sessionId: destination.id,
                        machineId: 'mach-1',
                        installationId: 'inst-1',
                    },
                    followDeliveryV1: delivery,
                    followRelations: [
                        ...followRelations,
                        {
                            source: { kind: 'execution_run' as const, sessionId: runSourceSession.id, runId: 'other-run-id' },
                            relation: 'follower' as const,
                            attachedAt: attachedAt.getTime(),
                            expectedTerminalEventId: null,
                        },
                    ],
                },
            },
        });
        const { result: mismatchResult, summary: mismatchSummary } = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) =>
                readAdmittedSessionFollowInputInTx(tx, {
                    accountId: owner.id,
                    destinationSessionId: destination.id,
                    localInputId: mismatchLocalId,
                    principal: {
                        kind: 'destination_runtime',
                        destinationRuntimeAccountId: owner.id,
                        authentication,
                    },
                }),
            ),
        );
        expect(mismatchResult).toBeNull();
        const mismatchEdgeSelects = countTableVerb(mismatchSummary!, 'SELECT', 'SessionFollowEdge');

        const edgeSelects = countTableVerb(summary!, 'SELECT', 'SessionFollowEdge');
        // eslint-disable-next-line no-console
        console.log('[W35-A Target 4A telemetry]', {
            totalSql: summary!.sqlCount,
            edgeSelects,
            mismatchEdgeSelects,
        });
        expect(edgeSelects).toBeLessThanOrEqual(1);
        expect(mismatchEdgeSelects).toBe(0);
    });

    it('skips empty stalled-Follow discovery and keeps current, valid sources for reconnect', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const destination = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        const source = await db.session.create({
            data: {
                accountId: owner.id,
                tag: randomUUID(),
                metadata: '{}',
                encryptionMode: 'plain',
                active: false,
                lastActiveAt: new Date(0),
                latestTurnId: 'turn-stalled-1',
                latestTurnStatus: 'in_progress',
                seq: 1,
            },
        });

        // Create 40 valid follow rules with NO stalled entries
        const now = Date.now();
        const validFilter = {
            show: ['sessions', 'runs'] as const,
            startedBy: ['you' as const],
            scope: 'all_accessible' as const,
            attention: 'any' as const,
            homeServerIds: ['home'],
            audiences: { include: [] as string[], exclude: [] as string[] },
            tagIds: { include: [] as string[], exclude: [] as string[] },
            source: 'all' as const,
        };
        await db.userKVStore.createMany({
            data: Array.from({ length: 40 }, (_, i) => {
                const ruleId = `rule-w35a-${String(i).padStart(3, '0')}`;
                const encoded = encodeAccountScopedKvJson({
                    version: 1,
                    receiver: { kind: 'session', sessionId: destination.id },
                    inception: { createdAt: now },
                    content: {
                        t: 'plain',
                        v: {
                            v: 1,
                            enabled: true,
                            policy: { preset: 'everything' },
                            filter: validFilter,
                        },
                    },
                    sources: [
                        {
                            sourceSessionId: source.id,
                            delivered: {
                                transcriptSeq: 0,
                                readyEventSeq: 0,
                                agentStateVersion: 0,
                                turn: null,
                            },
                        },
                    ],
                });
                return {
                    accountId: owner.id,
                    key: buildSessionFollowRulePhysicalKeyV1(ruleId),
                    value: encoded ? decodeBase64(encoded) : null,
                    version: 1,
                };
            }),
        });

        const { result: sourcesByDestination, summary: receiverSummary } = await captureSqlTelemetry(
            () => inReadSnapshot((tx) => readPendingStalledSessionFollowSourcesByDestinationInTx(tx, { accountId: owner.id })),
        );
        const { result: ruleObs, summary: ruleSummary } = await captureSqlTelemetry(
            () =>
                inReadSnapshot((tx) =>
                    readStalledSessionFollowRulesInTx(tx, {
                        accountId: owner.id,
                        destinationSessionId: destination.id,
                    }),
                ),
        );

        expect(sourcesByDestination.size).toBe(0);
        expect(ruleObs).toEqual([]);
        const receiverAccountSelects = countTableVerb(receiverSummary!, 'SELECT', 'Account');
        const ruleAccountSelects = countTableVerb(ruleSummary!, 'SELECT', 'Account');
        // eslint-disable-next-line no-console
        console.log('[W35-A Target 4B telemetry (0 stalled, 40 rules)]', {
            receiverTotalSql: receiverSummary!.sqlCount,
            receiverAccountSelects,
            ruleTotalSql: ruleSummary!.sqlCount,
            ruleAccountSelects,
        });

        expect(receiverSummary!.sqlCount).toBeLessThanOrEqual(4);
        expect(receiverAccountSelects).toBe(0);
        expect(ruleSummary!.sqlCount).toBeLessThanOrEqual(4);
        expect(ruleAccountSelects).toBe(0);

        // Now add 1 genuinely stalled rule and verify it IS detected!
        const stalledRuleId = 'rule-w35a-stalled-1';
        const stalledEncoded = encodeAccountScopedKvJson({
            version: 1,
            receiver: { kind: 'session', sessionId: destination.id },
            inception: { createdAt: now },
            content: {
                t: 'plain',
                v: {
                    v: 1,
                    enabled: true,
                    policy: { preset: 'everything' },
                    filter: validFilter,
                },
            },
            sources: [
                {
                    sourceSessionId: source.id,
                    delivered: {
                        transcriptSeq: 0,
                        readyEventSeq: 0,
                        agentStateVersion: 0,
                        turn: null,
                    },
                    stalled: {
                        ruleVersion: 1,
                        presence: {
                            turnId: 'turn-stalled-1',
                            publisherFence: 0,
                        },
                        effectiveDelivery: 'wake',
                    },
                },
            ],
        });
        await db.userKVStore.create({
            data: {
                accountId: owner.id,
                key: buildSessionFollowRulePhysicalKeyV1(stalledRuleId),
                value: stalledEncoded ? decodeBase64(stalledEncoded) : null,
                version: 1,
            },
        });

        const detectedReceivers = await inReadSnapshot((tx) =>
            readPendingStalledSessionFollowSourcesByDestinationInTx(tx, { accountId: owner.id }),
        );
        expect([...detectedReceivers]).toEqual([[destination.id, [{ sourceSessionId: source.id, ruleId: stalledRuleId }]]]);

        const detectedObs = await inReadSnapshot((tx) =>
            readStalledSessionFollowRulesInTx(tx, { accountId: owner.id, destinationSessionId: destination.id }),
        );
        expect(detectedObs).toHaveLength(1);
        expect(detectedObs[0]?.observation.sourceSessionId).toBe(source.id);

        // A stalled Turn that a colleague asked for says so to the receiver, like any other update.
        const observeRule = async () => (await inTx(tx => observePendingSessionFollowForDestinationInTx(tx, { destinationSessionId: destination.id,
            principal: { kind: 'destination_runtime', destinationRuntimeAccountId: owner.id, authentication } }))).observations;
        expect(await observeRule()).toEqual([expect.not.objectContaining({ setByAnotherPerson: true })]);
        const colleague = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        await db.sessionMessage.create({ data: { sessionId: source.id, seq: 1, localId: 'colleague-input', messageRole: 'user',
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'work' } } },
            acceptedTurnId: 'turn-stalled-1', acceptedTurnKind: 'newTurn', inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount',
                actorAccountId: colleague.id, sessionRelationship: 'sharedEditor' } } });
        expect(await observeRule()).toEqual([expect.objectContaining({ relation: 'rule', setByAnotherPerson: true })]);

        // Verify fail-closed validation still fires if another rule is corrupt when a stalled rule exists!
        await db.userKVStore.create({
            data: {
                accountId: owner.id,
                key: buildSessionFollowRulePhysicalKeyV1('rule-w35a-corrupt'),
                value: Buffer.from('{not valid json', 'utf8'),
                version: 1,
            },
        });
        const failClosedReceivers = await inReadSnapshot((tx) =>
            readPendingStalledSessionFollowSourcesByDestinationInTx(tx, { accountId: owner.id }),
        );
        expect(failClosedReceivers.size).toBe(0);
    });
});
