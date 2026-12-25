import fastify, { type FastifyRequest } from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { expect, it, vi } from 'vitest';

import { PRIVATE_PROVISION_BROKER_ARM_WITHDRAWAL_RELAY_HTTP_PATH_V1, PRIVATE_PROVISION_BROKER_KEY_RELAY_HTTP_PATH_V1 } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';

import { PRESENT_USER_REQUIRED_ERROR } from '../../utils/requirePresentUser';
import { registerAutomationV3Routes } from './registerAutomationV3Routes';

it('passes the Broker key and a withdrawal on, only for a person at their own App', async () => {
    const app = fastify().withTypeProvider<ZodTypeProvider>();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    app.decorate('authenticate', async (request: FastifyRequest) => {
        const credential = request.headers.authorization;
        request.userId = credential === 'other-account' ? 'account-b' : 'account-a';
        request.authTokenKind = credential === 'session-runner' ? 'ephemeral_session_runner' : 'account';
        request.authAuthority = credential === 'agent-action' ? 'account_automation' : 'present_user';
        request.authTokenLegacy = false;
        request.authMachineId = null;
    });
    const fetchBoundary = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchBoundary);
    try {
        registerAutomationV3Routes(app);
        const scope = {
            v: 1, brokerId: 'private-broker', homeId: `srv_${'r'.repeat(32)}`, accountId: 'account-a',
            armId: 'arm', automationId: 'automation', templateVersion: 1, triggerId: 'trigger',
        } as const;
        const signature = Buffer.alloc(3309, 1).toString('base64url');
        const submitAs = (authorization: string) => app.inject({
            method: 'POST', url: PRIVATE_PROVISION_BROKER_ARM_WITHDRAWAL_RELAY_HTTP_PATH_V1,
            headers: { authorization },
            payload: { ...scope, operation: 'withdraw', issuedAt: 1000, withdrawalSignature: signature },
        });
        const foreign = await submitAs('other-account');
        expect(foreign.statusCode).toBe(403);
        expect(foreign.json()).toMatchObject({ errorCode: 'broker_signer_unavailable' });
        for (const credential of ['session-runner', 'agent-action']) {
            const agent = await submitAs(credential);
            expect(agent.statusCode).toBe(403);
            expect(agent.json()).toEqual({ error: PRESENT_USER_REQUIRED_ERROR });
        }
        expect(fetchBoundary).not.toHaveBeenCalled();
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', 'https://test-broker.invalid');
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', 'test-private-relay');
        const receipt = { ...scope, state: 'withdrawn', receiptSignature: signature };
        fetchBoundary.mockResolvedValueOnce(Response.json(receipt));
        expect((await submitAs('installed-account')).json()).toEqual(receipt);
        const readKeyAs = (authorization: string) => app.inject({ method: 'GET', url: PRIVATE_PROVISION_BROKER_KEY_RELAY_HTTP_PATH_V1, headers: { authorization } });
        const key = { brokerId: 'private-broker', keyId: 'key-a', publicKey: Buffer.alloc(1216, 1).toString('base64url') };
        fetchBoundary.mockResolvedValueOnce(Response.json(key));
        expect((await readKeyAs('installed-account')).json()).toEqual(key);
        fetchBoundary.mockResolvedValueOnce(Response.json({ ...key, publicKey: 'short' }));
        expect((await readKeyAs('installed-account')).json()).toMatchObject({ ok: false });
        expect((await readKeyAs('agent-action')).statusCode).toBe(403);
    } finally {
        await app.close();
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
    }
});
