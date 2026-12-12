import { afterEach, expect, it, vi } from 'vitest';
import { Platform } from 'react-native';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import {
    DEPLOYMENT_BROKER_CREDENTIAL_SET_ACTION_ID_V1,
    DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';

import { privateDeploymentEnrollmentKey, privateDeploymentEnrollments } from './privateDeploymentEnrollment';

vi.mock('socket.io-client', async importOriginal => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const homes = createHomeGovernanceHarness();
const initialPlatform = Platform.OS;
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { preparePrivateBrokerOperation } = await import('@/sync/ops/actions/actionAccountAutomationArming');
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');

afterEach(async () => {
    await homes.reset();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: initialPlatform });
});

it('sends signed credential changes after native approval and keeps an unavailable agent review from dispatching', async () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    const secret = new Uint8Array(32).fill(27);
    const serverId = await homes.addHome({ name: 'Installed broker withdrawal', serverUrl: 'https://installed-broker-withdrawal.test',
        serverIdentityId: 'srv_installed_broker_withdrawal', accountId: 'owner', currentAccount: true, active: false, accountEncryptionMode: 'e2ee',
        credentials: { token: createAccountTokenForTests('owner', { currentAccount: true }), secret: encodeBase64(secret, 'base64url') } });
    homes.answer(serverId, 'GET /v1/account/encryption/currentness', {
        body: createLegacyAccountEncryptionCurrentnessFixture({ secret }),
    });
    const account = await captureLazyActionAccountContext(serverId);
    const wrapping = await createXWingDraft11Recipient(new Uint8Array(32).fill(19));
    const target = { projectSourceId: 'source', repository: { kind: 'github', deployment: 'https://github.com', repository: 'example/app' },
        providerAccountId: 'team_bound', providerProjectId: 'prj_bound', providerEnvironment: { kind: 'native', selection: { kind: 'production' } } } as const;
    const enrollment = {
        v: 1 as const,
        binding: { homeId: account.serverIdentityId!, accountId: account.accountId, brokerId: 'broker', tenantId: 'tenant', projectId: 'project',
            resourceId: 'broker:vercel', resourceRevision: 1 },
        target: { ...target, sourceRevision: 3 }, proofLifetimeMs: 60_000,
        accountSigningPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(secret)), 'base64url'),
        wrappingKey: { keyId: 'wrapping', publicKey: encodeBase64(wrapping.publicKey, 'base64url') },
    };
    wrapping.secretKey.fill(0);
    const enrollmentKey = privateDeploymentEnrollmentKey(account.accountLifetime, target.projectSourceId);
    privateDeploymentEnrollments.set(enrollmentKey, enrollment);
    try {
        const signed = await preparePrivateBrokerOperation({ homeId: account.serverIdentityId, accountId: account.accountId,
            credentials: account.credentials, isCurrent: () => true }, enrollment, { projectSourceId: target.projectSourceId }, { operation: 'withdraw' });
        if (!signed) throw new Error('Expected a signed broker withdrawal');
        const input = { serverId, projectSourceId: target.projectSourceId, brokerCredential: signed };
        const path = '/v1/deployments/broker/credential';
        homes.answer(serverId, `POST ${path}`, { select: payload => {
            expect(payload).toEqual(signed);
            return { body: { ok: true, resourceRevision: 2 } };
        } });
        const confirmation = vi.fn(async () => true).mockResolvedValueOnce(false);
        const executor = createDefaultActionExecutor({ presentUserActionConfirmation: confirmation });
        const context = {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, expectedAccountId: account.accountId,
        } as const;
        expect(await executor.execute(DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1, input, context))
            .toMatchObject({ ok: false, errorCode: 'approval_canceled' });
        expect(homes.requestsFor(path)).toHaveLength(0);
        expect(privateDeploymentEnrollments.read(enrollmentKey)).toEqual(enrollment);
        const withdrawn = await executor.execute(DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1, input, context);
        expect(withdrawn).toEqual({ ok: true, result: { status: 'withdrawn', resourceRevision: 2, localEnrollment: 'removed' } });
        expect(confirmation).toHaveBeenCalledTimes(2);
        expect(privateDeploymentEnrollments.read(enrollmentKey)).toBeUndefined();

        privateDeploymentEnrollments.set(enrollmentKey, enrollment);
        const agent = await executor.execute(DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1, input, {
            surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' }, serverId, expectedAccountId: account.accountId,
        });
        expect(agent).toMatchObject({ ok: false, errorCode: 'recipient_key_unavailable' });
        expect(homes.requestsFor(path)).toHaveLength(1);
        expect(privateDeploymentEnrollments.read(enrollmentKey)).toEqual(enrollment);

        for (const operation of ['enroll', 'rotate'] as const) {
            const token = `fixture-token-for-${operation}`;
            const sealed = await preparePrivateBrokerOperation({ homeId: account.serverIdentityId, accountId: account.accountId,
                credentials: account.credentials, isCurrent: () => true }, enrollment, enrollment.target, { operation, token });
            if (!sealed) throw new Error('Expected a signed sealed credential');
            homes.answer(serverId, `POST ${path}`, { select: payload => {
                expect(payload).toEqual(sealed);
                expect(JSON.stringify(payload)).not.toContain(token);
                return { body: { ok: true, resourceRevision: sealed.request.resourceRevision } };
            } });
            expect(await executor.execute(DEPLOYMENT_BROKER_CREDENTIAL_SET_ACTION_ID_V1,
                { serverId, projectSourceId: target.projectSourceId, brokerCredential: sealed }, context))
                .toEqual({ ok: true, result: { status: 'enrolled', resourceRevision: operation === 'enroll' ? 1 : 2 } });
        }
        expect(confirmation).toHaveBeenCalledTimes(4);
        expect(homes.requestsFor(path)).toHaveLength(3);
    } finally {
        privateDeploymentEnrollments.remove(enrollmentKey);
        account.dispose();
    }
});
