import { randomBytes, randomUUID } from 'node:crypto';
import fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { describe, expect, it, vi } from 'vitest';

import type { Fastify } from '../../types';

describe('broker repair daemon relay', () => {
    it('authenticates the broker transport and relays only a typed installation receipt or availability outcome', async () => {
        const { registerMachineRepairBrokerLiveRelay } = await import('./registerMachineRepairBrokerLiveRelay');
        const { MACHINE_REPAIR_BROKER_CHALLENGE_RPC_METHOD_V1, MACHINE_REPAIR_BROKER_LIVE_RELAY_HTTP_PATH_V1, MACHINE_REPAIR_BROKER_LIVE_RPC_METHOD_V1,
            computeMachineRepairBrokerLiveDispatchDigestV1, SignedMachineRepairBrokerLiveDispatchV1Schema } =
            await import('@happier-dev/protocol/machines/managed/repairBrokerV1');
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        const now = Date.UTC(2026, 11, 11, 10);
        const accountId = 'repair-owner';
        const machineId = randomUUID();
        const brokerId = 'repair-broker';
        const authToken = randomBytes(32).toString('base64url');
        const signature = randomBytes(64).toString('base64url');
        const nonce = randomBytes(32).toString('base64url');
        const dispatch = SignedMachineRepairBrokerLiveDispatchV1Schema.parse({
            dispatch: {
                v: 1, brokerId, dispatchKeyId: 'repair-dispatch-key', challengeNonce: nonce, dispatchedAt: now, expiresAt: now + 60_000,
                request: {
                    v: 1, operation: 'machine.repair.reboot', brokerId, bindingId: randomUUID(),
                    homeId: `srv_${'b'.repeat(32)}`, accountId, machineId, installationId: randomUUID(),
                    credentialRevision: 1, operationId: randomUUID(), occurrenceStartDate: '2026-12-11',
                    policy: { v: 1, window: { v: 1, schedule: { kind: 'daily', startTime: '00:00', endTime: '23:59', timeZone: 'UTC' } },
                        grants: { reboot: 'automatic', osUpdates: 'ask', happierUpdates: 'ask' } },
                    issuedAt: now, expiresAt: now + 60_000,
                },
            },
            signature,
        });
        const forward = vi.fn<Fastify['forwardRpcForUser']>();
        app.decorate('forwardRpcForUser', forward);
        registerMachineRepairBrokerLiveRelay(app, { HAPPIER_PRIVATE_REPAIR_BROKER_RELAY_TOKEN: authToken });
        const submit = (token: string, payload: object = { kind: 'dispatch', dispatch }) => app.inject({
            method: 'POST', url: MACHINE_REPAIR_BROKER_LIVE_RELAY_HTTP_PATH_V1, payload,
            headers: { authorization: `Bearer ${token}` },
        });
        try {
            expect((await submit(randomBytes(32).toString('base64url'))).statusCode).toBe(403);
            expect((await submit(authToken, { kind: 'dispatch', dispatch, disconnected: true })).statusCode).toBe(400);
            expect(forward).not.toHaveBeenCalled();

            forward.mockResolvedValueOnce({ ok: true, result: { kind: 'accepted' } });
            expect((await submit(authToken)).json()).toEqual({ kind: 'outcome_uncertain' });
            expect(forward).toHaveBeenLastCalledWith({
                userId: accountId, method: `${machineId}:${MACHINE_REPAIR_BROKER_LIVE_RPC_METHOD_V1}`, params: dispatch,
            });

            forward.mockResolvedValueOnce({ ok: false, error: 'method missing', errorCode: 'RPC_METHOD_NOT_FOUND' });
            expect((await submit(authToken)).json()).toEqual({ kind: 'outcome_uncertain' });

            const request = dispatch.dispatch.request;
            if (request.operation !== 'machine.repair.reboot') throw new Error('Expected reboot fixture');
            const { bindingId, homeId, installationId, credentialRevision, operationId, occurrenceStartDate } = request;
            const probe = { v: 1, brokerId, bindingId, homeId, accountId, machineId, installationId, credentialRevision,
                dispatchKeyId: dispatch.dispatch.dispatchKeyId };
            const challenge = { challenge: { ...probe, nonce }, signature };
            forward.mockResolvedValueOnce({ ok: true, result: challenge });
            expect((await submit(authToken, { kind: 'probe', probe })).json()).toEqual({ kind: 'daemon_challenge', challenge });
            expect(forward).toHaveBeenLastCalledWith({
                userId: accountId, method: `${machineId}:${MACHINE_REPAIR_BROKER_CHALLENGE_RPC_METHOD_V1}`, params: probe,
            });
            forward.mockResolvedValueOnce({ ok: false, error: 'no target', errorCode: 'target_unavailable' });
            expect((await submit(authToken, { kind: 'probe', probe })).json()).toEqual({ kind: 'delivery_unavailable' });
            forward.mockResolvedValueOnce({ ok: false, error: 'no target', errorCode: 'target_unavailable' });
            expect((await submit(authToken)).json()).toEqual({ kind: 'outcome_uncertain' });

            const receipt = { receipt: { v: 1, brokerId, bindingId, machineId, installationId, operationId, occurrenceStartDate,
                dispatchDigest: computeMachineRepairBrokerLiveDispatchDigestV1(dispatch.dispatch),
                result: { kind: 'unavailable', reason: 'required_fact_unavailable' } }, signature };
            forward.mockResolvedValueOnce({ ok: true, result: receipt });
            expect((await submit(authToken)).json()).toEqual({ kind: 'daemon_result', receipt });
        } finally {
            await app.close();
        }
    });
});
