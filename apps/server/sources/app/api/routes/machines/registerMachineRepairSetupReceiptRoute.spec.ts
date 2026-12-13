import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fastify, { type FastifyRequest } from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import nacl from 'tweetnacl';
import { expect, it, vi } from 'vitest';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationIdentity';
import {
    MACHINE_REPAIR_BROKER_HOME_ENROLLMENT_HTTP_PATH_V1,
    MACHINE_REPAIR_BROKER_HOME_WITHDRAWAL_HTTP_PATH_V1,
    MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1,
    MACHINE_REPAIR_BROKER_PRIVATE_OPERATION_HTTP_PATH_V1,
} from '@happier-dev/protocol/machines/managed/repairBrokerV1';
import { computeMachineRepairSetupReceiptDigestV1 } from '@happier-dev/protocol/machines/managed/repairCredentialV1';

import { registerMachineRepairSetupReceiptRoute } from './registerMachineRepairSetupReceiptRoute';
import { registerMachineMaintenanceRoutes } from './registerMachineMaintenanceRoutes';
import { PRESENT_USER_REQUIRED_ERROR } from '../../utils/requirePresentUser';

it('relays the authenticated installation receipt to the private broker and requires its activation result', async () => {
    const homeId = `srv_${'r'.repeat(32)}`;
    const accountId = randomUUID();
    const origin = 'https://private-broker.invalid';
    const identityDir = await mkdtemp(join(tmpdir(), 'happier-broker-repair-receipt-'));
    vi.stubEnv('HAPPIER_STACK_SHARED_DB_SOURCE_STACK', 'fixture-private-identity');
    vi.stubEnv('HAPPIER_SERVER_LIGHT_DATA_DIR', identityDir);
    vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', homeId);
    vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', origin);
    vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', 'test-private-relay');
    const app = fastify().withTypeProvider<ZodTypeProvider>();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    app.decorate('authenticate', async (request: FastifyRequest) => {
        const credential = request.headers.authorization;
        request.userId = credential === 'other-account' ? 'independent-account-b' : accountId;
        request.authTokenKind = credential === 'session-runner' ? 'session_runner' : 'account';
        request.authAuthority = credential === 'agent-action' ? 'account_automation' : 'present_user';
        request.authTokenLegacy = false;
        request.authMachineId = null;
    });
    registerMachineRepairSetupReceiptRoute(app);
    registerMachineMaintenanceRoutes(app);
    const fetchBoundary = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchBoundary);
    try {
        const key = nacl.sign.keyPair();
        const publicKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJXmQhNPw7NtvqN7BA5pjk3OmlG6GgD2uXfMWLNa7z5h';
        const body = { machineId: randomUUID(), installationId: randomUUID(), publicKey, hostKey: publicKey,
            address: 'repair.example', port: 22, daemonObservation: { kind: 'dedicated-linux-v1' as const } };
        const receipt = { ...body, proof: signMachineInstallationProof({ privateKey: key.secretKey, payload: {
            version: 1, machineId: body.machineId, installationId: body.installationId, accountId,
            machineRepairSetup: { requestBodyDigest: computeMachineRepairSetupReceiptDigestV1(body) },
        } }) };
        const submit = (machineId = body.machineId) => app.inject({ method: 'POST',
            url: `/v1/machines/${machineId}/repair/setup-receipt`, payload: receipt });
        expect((await submit(randomUUID())).statusCode).toBe(403);
        expect(fetchBoundary).not.toHaveBeenCalled();

        fetchBoundary.mockResolvedValueOnce(Response.json({ kind: 'activated' }));
        expect((await submit()).json()).toEqual({ ok: true });
        const [endpoint, request] = fetchBoundary.mock.calls[0]!;
        expect(String(endpoint)).toBe(`${origin}${MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1}`);
        expect(JSON.parse(String(request?.body))).toEqual({ operation: 'activate', homeId, accountId, receipt });

        fetchBoundary.mockResolvedValueOnce(Response.json({ ok: true }));
        expect((await submit()).statusCode).not.toBe(200);

        fetchBoundary.mockResolvedValueOnce(Response.json({ kind: 'not_enrolled' }));
        const status = await app.inject({ method: 'GET', url: MACHINE_REPAIR_BROKER_HOME_ENROLLMENT_HTTP_PATH_V1.replace(':id', body.machineId) });
        expect(status.json()).toEqual({ kind: 'not_enrolled' });
        expect(JSON.parse(String(fetchBoundary.mock.lastCall?.[1]?.body))).toEqual({
            operation: 'read_public_enrollment', homeId, accountId, machineId: body.machineId,
        });

        const withdrawal = { request: { v: 1, operation: 'machine.repair.withdraw', homeId, accountId,
            brokerId: 'private-broker', bindingId: randomUUID(), machineId: body.machineId, installationId: body.installationId,
            credentialRevision: 1, operationId: randomUUID(), issuedAt: 1000, expiresAt: 1100 },
            signature: Buffer.alloc(3309, 1).toString('base64url') };
        const withdraw = (machineId = body.machineId) => app.inject({ method: 'POST',
            url: MACHINE_REPAIR_BROKER_HOME_WITHDRAWAL_HTTP_PATH_V1.replace(':id', machineId), payload: withdrawal });
        expect((await withdraw(randomUUID())).statusCode).toBe(403);
        const pending = { kind: 'withdrawn', remoteCleanup: { kind: 'pending' } };
        fetchBoundary.mockResolvedValueOnce(Response.json(pending));
        expect((await withdraw()).json()).toEqual(pending);
        expect(JSON.parse(String(fetchBoundary.mock.lastCall?.[1]?.body))).toEqual({ operation: 'withdraw', withdrawal });

        const rebootPath = `/v1/machines/${body.machineId}/repair/reboot`;
        const reboot = { ...withdrawal, request: { ...withdrawal.request, operation: 'machine.repair.reboot',
            occurrenceStartDate: '2026-12-11',
            policy: { v: 1, window: { v: 1, schedule: { kind: 'daily', startTime: '00:00', endTime: '23:59', timeZone: 'UTC' } },
                grants: { reboot: 'automatic', osUpdates: 'ask', happierUpdates: 'ask' } },
        } };
        expect((await app.inject({ method: 'POST', url: rebootPath, payload: { disconnected: true } })).statusCode).toBe(400);
        const privateRequestsBeforeRefusals = fetchBoundary.mock.calls.length;
        for (const address of [{ machineId: randomUUID() }, { homeId: `srv_${'s'.repeat(32)}` }]) {
            const mismatch = await app.inject({ method: 'POST', url: rebootPath,
                payload: { ...reboot, request: { ...reboot.request, ...address } } });
            expect(mismatch.statusCode).toBe(403);
            expect(mismatch.json()).toMatchObject({ errorCode: 'credential_scope_denied' });
        }
        for (const [url, payload] of [[rebootPath, reboot],
            [MACHINE_REPAIR_BROKER_HOME_WITHDRAWAL_HTTP_PATH_V1.replace(':id', body.machineId), withdrawal]] as const) {
            const submitAs = (authorization: string) => app.inject({ method: 'POST', url, payload, headers: { authorization } });
            const otherAccount = await submitAs('other-account');
            expect(otherAccount.statusCode).toBe(403);
            expect(otherAccount.json()).toMatchObject({ errorCode: 'credential_scope_denied' });
            for (const credential of ['session-runner', 'agent-action']) {
                const agent = await submitAs(credential);
                expect(agent.statusCode).toBe(403);
                expect(agent.json()).toEqual({ error: PRESENT_USER_REQUIRED_ERROR });
            }
        }
        expect(fetchBoundary).toHaveBeenCalledTimes(privateRequestsBeforeRefusals);
        const rebooted = { ok: true, path: 'daemon_reboot', occurrenceStartDate: reboot.request.occurrenceStartDate };
        fetchBoundary.mockResolvedValueOnce(Response.json(rebooted));
        expect((await app.inject({ method: 'POST', url: rebootPath, payload: reboot })).json()).toEqual(rebooted);
        const call = fetchBoundary.mock.lastCall;
        expect(String(call?.[0])).toBe(`${origin}${MACHINE_REPAIR_BROKER_PRIVATE_OPERATION_HTTP_PATH_V1}`);
        expect(JSON.parse(String(call?.[1]?.body))).toEqual(reboot);

        const refused = { ok: false, error: 'maintenance_not_admitted', reason: 'occurrence_already_consumed' };
        fetchBoundary.mockResolvedValueOnce(Response.json(refused));
        expect((await app.inject({ method: 'POST', url: rebootPath, payload: reboot })).json()).toEqual(refused);

        fetchBoundary.mockRejectedValueOnce(new Error('lost acknowledgement'));
        const uncertain = await app.inject({ method: 'POST', url: rebootPath, payload: reboot });
        expect(uncertain.statusCode).toBe(503);
        expect(uncertain.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_outcome_uncertain' });
    } finally {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
        await app.close();
        await rm(identityDir, { recursive: true, force: true });
    }
});
