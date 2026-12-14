import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
    createExternalActionDaemonDispatchResponseV1,
    ExternalActionExecutionAuthorizationV1Schema,
    prepareExternalActionResponseEnvelopeV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';

import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { startWorkflowApprovedOperationServer } from '@/testkit/workflowApprovedOperationServer.testkit';

it('dispatches scoped PAT cancellation only to the stopped Session’s new daemon after a move and refuses another Account', async () => {
    vi.stubEnv('HAPPIER_FEATURE_SESSIONS_USAGE_LIMIT_RECOVERY__ENABLED', '1');
    const actionId = SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1.waitResumeCancel;
    const received: Array<ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse>['binding']> = [];
    const server = await startWorkflowApprovedOperationServer({ workflowSessions: true,
        forwardRpc: async ({ callParams }) => {
            // Substitute only socket delivery. Home selects the Machine and issues its real daemon proof.
            if (!callParams || typeof callParams !== 'object' || !('executionAuthorization' in callParams)) {
                throw new Error('Expected the Home-issued Action authorization');
            }
            const { binding } = ExternalActionExecutionAuthorizationV1Schema.parse(callParams.executionAuthorization);
            received.push(binding);
            if (binding.target.kind !== 'session') throw new Error('Expected an exact Session target');
            const prepared = prepareExternalActionResponseEnvelopeV1({ v: 1, actionId, requestId: binding.requestId,
                execution: { ok: true, result: { ok: true, status: 'cancelled', sessionId: binding.target.sessionId } } });
            return { ok: true, result: createExternalActionDaemonDispatchResponseV1(prepared) };
        },
    });
    try {
        const [oldMachine, machine] = [server.machines[0]!, server.machines[1]!];
        const stranger = await server.createForeignAccount();
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: server.accountId,
            machineId: machine.id, principal: { kind: 'account', accountId: stranger.accountId }, level: 'view' })))
            .toMatchObject({ kind: 'saved' });
        const session = await db.session.create({ data: { accountId: server.accountId, tag: randomUUID(), active: false,
            encryptionMode: 'plain', metadata: '{}' } });
        const authorize = async (accountId: string) => await auth.createApiToken({ accountId, tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(accountId, 'Exact stopped Session cancellation'),
            grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [actionId] },
                targets: { sessions: [session.id], machines: [] } },
        });
        const [ownerPat, strangerPat] = await Promise.all([authorize(server.accountId), authorize(stranger.accountId)]);
        const run = (bearer: string) => fetch(`${server.baseUrl}/v1/actions/${actionId}`, { method: 'POST',
            headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
            body: JSON.stringify({ v: 1, requestId: randomUUID(), target: { kind: 'session', sessionId: session.id },
                input: { sessionId: session.id, issueFingerprint: 'stopped-limit', armedAtMs: 100 } }),
        });

        const unplaced = await run(ownerPat.token);
        expect(unplaced.status).toBe(200);
        expect(await unplaced.json()).toMatchObject({ execution: { ok: false, errorCode: 'target_unavailable' } });
        expect(received).toEqual([]);

        const presence = createSessionPublisherPresence();
        for (const placement of [oldMachine, machine]) {
            await db.accessKey.create({ data: { accountId: server.accountId, sessionId: session.id,
                machineId: placement.id, data: 'opaque-session-key' } });
            await db.machine.update({ where: { id: placement.id }, data: { lastActiveAt: new Date(),
                operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
            const publisher = { data: {} };
            expect(await presence.registerPublisher({
                socket: publisher, binding: { accountId: server.accountId, machineId: placement.id, sessionId: session.id },
                completeActivitySnapshot: { state: 'active', activeCount: 1 },
            })).toMatchObject({ status: 'registered' });
            expect(await presence.closePublisher({ socket: publisher })).toMatchObject({ status: 'closed' });
        }

        const denied = await run(strangerPat.token);
        expect(denied.status).toBe(200);
        expect(await denied.json()).toMatchObject({ execution: { ok: false, errorCode: 'target_unavailable' } });
        expect(received).toEqual([]);

        const owner = await run(ownerPat.token);
        const result = await owner.json();
        expect(owner.status, JSON.stringify(result)).toBe(200);
        expect(result).toMatchObject({ execution: { ok: true, result: { status: 'cancelled', sessionId: session.id } } });
        expect(received).toEqual([expect.objectContaining({ accountId: server.accountId, credentialId: ownerPat.tokenId,
            machineId: machine.id, installationId: machine.installationId, target: { kind: 'session', sessionId: session.id } })]);
    } finally { await server.close(); vi.unstubAllEnvs(); }
}, 120_000);
