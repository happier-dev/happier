import { randomBytes, randomUUID } from 'node:crypto';
import fastify, { type FastifyRequest } from 'fastify';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { expect, it, vi } from 'vitest';

import { PRIVATE_PROVISION_BROKER_ARM_RELAY_HTTP_PATH_V1, PRIVATE_PROVISION_BROKER_ARM_WITHDRAWAL_RELAY_HTTP_PATH_V1, PRIVATE_PROVISION_BROKER_KEY_RELAY_HTTP_PATH_V1, PrivateProvisionBrokerArmAcceptedV1Schema } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import { ArmedWorkflowCopyV1Schema } from '@happier-dev/protocol/workflows/armedWorkflowCopyV1';
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';

import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createBrokerTestDatabase } from '@/app/deployments/privateBroker/privateBroker.testFixture';
import { createPrivateDeploymentBroker } from '@/app/deployments/privateBroker/privateDeploymentBroker';
import { createSignedArm } from '@/app/deployments/privateBroker/privateProvisionBroker.testFixture';

import { PRESENT_USER_REQUIRED_ERROR } from '../../utils/requirePresentUser';
import { registerAutomationV3Routes } from './registerAutomationV3Routes';

it('passes the Broker key, a new version and a withdrawal on, only for a person at their own App', async () => {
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
        const wrap = await createXWingDraft11Recipient(new Uint8Array(32).fill(7));
        const { arm } = await createSignedArm({ ...scope, keyId: 'key-a', publicKey: wrap.publicKey, privateKey: wrap.secretKey,
            recoverySecret: new Uint8Array(32).fill(8) });
        const registerAs = (authorization: string) => app.inject({
            method: 'POST', url: PRIVATE_PROVISION_BROKER_ARM_RELAY_HTTP_PATH_V1, headers: { authorization }, payload: arm,
        });
        for (const send of [submitAs, registerAs]) {
            const foreign = await send('other-account');
            expect(foreign.statusCode).toBe(403);
            expect(foreign.json()).toMatchObject({ errorCode: 'broker_signer_unavailable' });
            for (const credential of ['session-runner', 'agent-action']) {
                const agent = await send(credential);
                expect(agent.statusCode).toBe(403);
                expect(agent.json()).toEqual({ error: PRESENT_USER_REQUIRED_ERROR });
            }
        }
        const readKeyAs = (authorization: string) => app.inject({ method: 'GET', url: PRIVATE_PROVISION_BROKER_KEY_RELAY_HTTP_PATH_V1, headers: { authorization } });
        // This Home has no Broker. The person can only choose another computer or ask whoever runs it.
        for (const send of [readKeyAs, registerAs]) {
            expect((await send('installed-account')).json()).toMatchObject({ ok: false, errorCode: 'automation_broker_not_set_up' });
        }
        expect(fetchBoundary).not.toHaveBeenCalled();
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', 'https://test-broker.invalid');
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', 'test-private-relay');
        const receipt = { ...scope, state: 'withdrawn', receiptSignature: signature };
        fetchBoundary.mockResolvedValueOnce(Response.json(receipt));
        expect((await submitAs('installed-account')).json()).toEqual(receipt);
        fetchBoundary.mockResolvedValueOnce(Response.json({ state: 'armed' }));
        expect((await registerAs('installed-account')).json()).toEqual({ state: 'armed' });
        fetchBoundary.mockResolvedValueOnce(Response.json({ ok: false, errorCode: 'broker_operation_unavailable', error: 'broker_operation_unavailable' }, { status: 400 }));
        const refused = await registerAs('installed-account');
        expect(refused.statusCode).toBe(409);
        expect(refused.json()).toMatchObject({ ok: false, errorCode: 'automation_broker_unavailable' });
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

it('relays a signed arm larger than 1 MiB from Home to the Broker', async () => {
    const origin = 'https://test-broker.invalid';
    const scope = { brokerId: 'private-broker', homeId: `srv_${'r'.repeat(32)}`, accountId: 'account-a' };
    const token = randomBytes(32).toString('base64url');
    const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
    const key = { keyId: 'key-a', publicKey, privateKey };
    const storage = await createBrokerTestDatabase();
    let closeBroker: (() => Promise<void>) | undefined;
    try {
        const broker = await createPrivateDeploymentBroker({
            databaseUrl: storage.url, brokerId: scope.brokerId, submissionTokens: [{ homeId: scope.homeId, token }], key,
        });
        closeBroker = broker.close;
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', origin);
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', token);
        const brokerTransport: typeof fetch = async (url, init) => {
            const target = new URL(String(url));
            expect(target.origin).toBe(origin);
            const response = await broker.app.inject({
                method: 'POST', url: target.pathname,
                headers: Object.fromEntries(new Headers(init?.headers)), payload: String(init?.body),
            });
            return new Response(response.body, { status: response.statusCode });
        };
        vi.stubGlobal('fetch', brokerTransport);
        const { arm } = await createSignedArm({
            ...scope, ...key, recoverySecret: randomBytes(32),
            workflowCopy: ArmedWorkflowCopyV1Schema.parse({ children: { [randomUUID()]: {
                definition: { version: 1, blocks: [{ kind: 'wait', id: 'large',
                    document: { text: 'x'.repeat(768 * 1024), references: [], attachments: [] } }] },
                revision: { headerVersion: 1, bodyVersion: 1 },
                savedBy: { kind: 'person', accountId: scope.accountId },
            } } }),
        });
        const payload = JSON.stringify(arm);
        expect(Buffer.byteLength(payload)).toBeGreaterThan(1024 * 1024);
        await withAuthenticatedTestApp(registerAutomationV3Routes, async home => {
            const response = await home.inject({
                method: 'POST', url: PRIVATE_PROVISION_BROKER_ARM_RELAY_HTTP_PATH_V1,
                headers: { 'x-test-user-id': scope.accountId, 'content-type': 'application/json' }, payload,
            });
            expect(response.statusCode).toBe(200);
            expect(PrivateProvisionBrokerArmAcceptedV1Schema.safeParse(response.json()).success).toBe(true);
        }, { bodyLimit: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 });
    } finally {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
        try {
            await closeBroker?.();
        } finally {
            await storage.close();
        }
    }
}, 60_000);
