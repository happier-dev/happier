import { randomBytes, randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';

import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import {
    DEPLOYMENT_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1, DeploymentBrokerCredentialResultV1Schema, PRIVATE_VERCEL_BROKER_PLUGIN_ID,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createDeploymentBrokerGrantResourceIdV1, sealDeploymentBrokerGrantMutationV1 } from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';
import { PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1, PrivateProvisionBrokerArmAcceptedV1Schema } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';

import { closeDeploymentBrokerAccount } from './deploymentBrokerGrantClose';
import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';
import { createSignedArm } from './privateProvisionBroker.testFixture';
import { submitPrivateBrokerRequest } from './submitPrivateBrokerOperation';

it('refuses first grants and provision forms delivered after the Broker acknowledges Account close', async () => {
    const homeId = `srv_${'a'.repeat(32)}`;
    const accountId = 'account-a';
    const brokerId = 'broker';
    const origin = 'https://broker.example.test';
    const token = randomBytes(32).toString('base64url');
    const env = {
        HAPPIER_SERVER_IDENTITY_ID: homeId,
        HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: origin,
        HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: token,
    };
    const storage = await createBrokerTestDatabase();
    const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
    const key = { keyId: 'test-key', publicKey, privateKey };
    const signingSeed = randomBytes(32);
    const recoverySecret = randomBytes(32);
    const signal = new AbortController().signal;
    const start = () => createPrivateDeploymentBroker({ databaseUrl: storage.url, brokerId, key, submissionTokens: [{ homeId, token }] });
    const form = (owner: string) => createSignedArm({ brokerId, homeId, accountId: owner, ...key, recoverySecret });
    const grant = (owner: string) => sealDeploymentBrokerGrantMutationV1({
        operation: 'grant.enroll', signingSeed, key, randomBytes, credential: 'synthetic-credential',
        binding: { homeId, brokerId, accountId: owner, tenantId: 'tenant', projectId: 'project', resourceRevision: 1,
            resourceId: createDeploymentBrokerGrantResourceIdV1(randomUUID()) },
        grant: { targetKey: `${PRIVATE_VERCEL_BROKER_PLUGIN_ID}/vercel`, projectSourceId: 'source', environmentId: 'environment',
            targetLinkId: 'link', branch: 'main', operations: ['deploy'],
            providerIdentity: { providerAccountId: 'team_exact', providerResourceId: 'prj_exact', providerEnvironment: 'production' },
            providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
            gitSource: { type: 'github', repoId: '123' },
            repository: { kind: 'github', deployment: 'https://github.com', repository: 'example/backend' } },
    });
    let broker: Awaited<ReturnType<typeof start>> | undefined;
    try {
        const { arm: lateForm } = await form(accountId);
        const lateGrant = await grant(accountId);
        const { arm: openForm } = await form('account-b');
        const openGrant = await grant('account-b');
        broker = await start();
        const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
            const address = new URL(String(url));
            if (address.origin !== origin || !broker) throw new Error('Expected the Home relay to reach the test Broker');
            const response = await broker.app.inject({ method: 'POST', url: address.pathname,
                headers: Object.fromEntries(new Headers(init?.headers)), payload: String(init?.body) });
            return new Response(response.body, { status: response.statusCode });
        });
        try {
            const sendForm = (arm: typeof lateForm) => submitPrivateBrokerRequest(PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1,
                { arm }, PrivateProvisionBrokerArmAcceptedV1Schema, signal, env);
            const sendGrant = (signed: typeof lateGrant) => submitPrivateBrokerRequest(DEPLOYMENT_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1,
                signed, DeploymentBrokerCredentialResultV1Schema, signal, env);

            expect(await sendGrant(openGrant)).toEqual({ ok: true, resourceRevision: 1 });
            expect(await sendForm(openForm)).toEqual({ state: 'armed' });
            await expect(closeDeploymentBrokerAccount(accountId, env)).resolves.toBe(true);
            await broker.close();
            broker = undefined;
            broker = await start();

            const refused = { ok: false, errorCode: 'broker_operation_unavailable' };
            expect.soft(await sendGrant(lateGrant)).toMatchObject(refused);
            expect.soft(await sendForm(lateForm)).toMatchObject(refused);
            expect.soft((await storage.database.query('SELECT 1 FROM broker_credential_binding WHERE resource_id = $1',
                [lateGrant.request.resourceId])).rows).toEqual([]);
            expect.soft((await storage.database.query('SELECT 1 FROM broker_computer_form WHERE arm_id = $1',
                [lateForm.armId])).rows).toEqual([]);
        } finally {
            upstream.mockRestore();
        }
    } finally {
        signingSeed.fill(0);
        recoverySecret.fill(0);
        privateKey.fill(0);
        try { await broker?.close(); } finally { await storage.close(); }
    }
});
