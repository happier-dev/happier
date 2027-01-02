import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { V2SessionListResponseSchema } from '@happier-dev/protocol/sessions/control/contract';

import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { db } from '@/storage/db';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { deletePendingMessage, enqueuePendingMessageByAuthenticatedMachine, settlePendingInputAdmission } from './pendingMessageService';
import { materializeNextPendingMessage } from './materializeNextPendingMessage';

import { isWorkStatusFailure } from '../../../../../ui/sources/components/work/status/resolveWorkStatusTone';
import { computeVisibleSessionListIndex } from '../../../../../ui/sources/sync/domains/session/listing/computeVisibleSessionListIndex';
import { readSessionListRowWorkStatus } from '../../../../../ui/sources/sync/domains/session/listing/sessionListAttentionPlacement';
import { buildRenderableFromRowAndCache } from '../../../../../ui/sources/sync/engine/sessions/sessionSnapshot';

it('puts a Session with two Run check-ins under Needs you and clears it after removal', async () => {
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-run-check-in-attention-',
        initAuth: true, env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    try {
        const serverId = await getOrCreateServerIdentityId();
        const owner = await db.account.create({ data: { publicKey: randomUUID() } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: 'meta' } });
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: owner.id, installationId: randomUUID(), metadata: '{}',
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const binding = { accountId: owner.id, sessionId: session.id, machineId: machine.id };
        await db.accessKey.create({ data: { ...binding, data: 'test-binding' } });
        const presence = createSessionPublisherPresence();
        const opened = await presence.registerPublisher({ socket: {}, binding,
            completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (opened.status !== 'registered') throw new Error('Expected the Session publisher');
        const publisherAuthority = { ...binding, committedFence: opened.committedFence };

        // Begin at the stored boundary after the original exchange has used its first two starts.
        const root = { sessionId: session.id, localId: 'original-user-input' };
        const receipt = { v: 1, issuer: 'authenticatedAccount', actorAccountId: owner.id, sessionRelationship: 'owner' };
        const content = { t: 'encrypted', c: 'protected-input' } as const;
        await db.sessionMessage.create({ data: {
            ...root, seq: 1, messageRole: 'user', inputAdmissionReceipt: receipt, content,
            autonomousExchangeState: { v: 1, observedStarts: 2, pauseAtStarts: null, stopped: false, afterTurns: 2 },
        } });
        await db.sessionMessage.create({ data: {
            sessionId: session.id, localId: 'source-input', seq: 2, messageRole: 'user', content,
            targetExecutionRunId: 'source-run', inputAdmissionReceipt: receipt,
            acceptedTurnKind: 'newTurn', acceptedTurnId: 'source-turn',
            autonomousExchangeRootSessionId: root.sessionId, autonomousExchangeRootLocalId: root.localId,
        } });
        await db.session.update({ where: { id: session.id }, data: { seq: 2 } });

        const requestEqualityEvidenceV1 = { kind: 'e2eeTag', tag: 'A'.repeat(43) } as const;
        const inputs = ['run-a', 'run-b'].map(runId => ({
            actorUserId: owner.id, sessionId: session.id, publisherAuthority, localId: `pending-${runId}`,
            targetExecutionRunId: runId, expectedSidechainId: `sidechain-${runId}`,
        }));
        for (const input of inputs) {
            expect(await enqueuePendingMessageByAuthenticatedMachine({
                accountId: owner.id, sourceMachineId: machine.id, targetMachineId: machine.id, sessionId: session.id,
                localId: input.localId, targetExecutionRunId: input.targetExecutionRunId, content,
                requestEqualityEvidenceV1, requestedAction: { v: 1, kind: 'enqueue' },
            })).toMatchObject({ status: 'accepted' });
            expect(await materializeNextPendingMessage({ ...input, deliveryState: 'provider',
                deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' }))
                .toMatchObject({ ok: true, didMaterialize: true });
            expect(await settlePendingInputAdmission({ ...input,
                decision: { kind: 'admit', finalContent: content, requestEqualityEvidenceV1,
                    validation: { autonomousCheckIn: { afterTurns: 2 }, sourceSession: {
                        sourceSessionId: session.id, sourceTurnId: 'source-turn', sourceInputId: 'source-input', via: 'action',
                    } },
                },
            })).toMatchObject({ ok: true, result: { status: 'held', code: 'autonomous_check_in' } });
        }

        await withAuthenticatedTestApp(registerSessionListingRoutes, async app => {
            const expectAppAttention = async (count: number) => {
                const response = await app.inject({ url: '/v2/sessions?includeAttention=true',
                    headers: { 'x-test-user-id': owner.id } });
                expect(response.statusCode, response.body).toBe(200);
                const row = V2SessionListResponseSchema.parse(response.json()).sessions.find(item => item.id === session.id);
                if (!row) throw new Error('Expected the Home list row for the parent Session');
                expect(row).toMatchObject({ pendingCount: count, pendingBlockedCount: count });

                const renderable = buildRenderableFromRowAndCache(row, { token: 'test-token' }, undefined, undefined);
                const index = computeVisibleSessionListIndex({
                    source: [
                        { type: 'header', headerKind: 'project', title: 'Project', serverId, groupKey: 'project' },
                        { type: 'session', sessionId: row.id, serverId, groupKey: 'project', groupKind: 'project',
                            section: row.active ? 'active' : 'inactive' },
                    ],
                    resolveSessionRow: (_serverId, sessionId) => sessionId === row.id ? renderable : null,
                    hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
                    presentation: { enabled: false, presentation: 'grouped', selectedServerIds: [] },
                    sessionListAttentionPlacementV1: 'top', attentionPlacement: { mode: 'global' },
                });
                expect(index).toContainEqual(expect.objectContaining({ type: 'session', sessionId: row.id }));
                const placements = index?.some(item => item.type === 'session' && item.sessionId === row.id
                    && item.groupKind === 'attention' && item.attentionPlacementReason === 'action_required');
                expect(placements).toBe(count > 0);
                if (count > 0) expect(index).toContainEqual(expect.objectContaining({ type: 'header', title: 'Needs you' }));
                const { status } = readSessionListRowWorkStatus(renderable, Date.now());
                expect(status.bucket === 'needs_you').toBe(count > 0);
                expect(isWorkStatusFailure(status)).toBe(false);
                expect(status.word).not.toMatch(/failed/i);
            };

            await expectAppAttention(2);
            const authentication = createPresentUserSessionAccessAuthentication();
            for (const input of inputs) {
                expect(await deletePendingMessage({ ...input, authentication })).toMatchObject({ ok: true });
            }
            await expectAppAttention(0);
        });
    } finally {
        await harness.close();
    }
}, 60_000);
