import * as React from 'react';
import { randomBytes } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';

import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import {
    DEPLOYMENT_BROKER_CREDENTIAL_HTTP_PATH_V1, DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1,
    DeploymentBrokerInspectionInputV1Schema, SignedPrivateBrokerOperationV1Schema,
    type SignedPrivateBrokerOperationV1,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { t } from '@/text';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);
vi.mock('@/platform/cryptoRandom', () => ({ getRandomBytes: (length: number) => randomBytes(length) }));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { createDeploymentActions } = await import('./deploymentActions');
const { DeploymentPrivateVercelSheet } = await import('./DeploymentPrivateVercelSheet');

afterEach(async () => {
    standardCleanup();
    await homes.reset();
});

const submit = 'project-deployments.broker.submit';
const uncertainty = 'broker_operation_outcome_uncertain';
const refusal = { status: 409, body: { ok: false, error: uncertainty, errorCode: uncertainty } };

async function chooseMutation(screen: Awaited<ReturnType<typeof renderScreen>>, mode: 'rotate' | 'withdraw') {
    const button = await waitForHomeGovernance(() => {
        const title = t(`projects.deployments.platformLink.brokerPilot.${mode}`);
        const control = screen.root.findAll(node => node.props.title === title && typeof node.props.onPress === 'function')[0];
        if (!control) throw new Error(`Missing ${mode} control`);
        return control;
    });
    await act(async () => button.props.onPress());
}

async function openSheet(scenario: string, sourceRevision = 1) {
    const homeId = `srv_${'a'.repeat(32)}`;
    const accountId = 'owner';
    const projectSourceId = 'source-app';
    const recoverySecret = randomBytes(32);
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }), secret: encodeBase64(recoverySecret, 'base64url') };
    const serverId = await homes.addHome({ name: 'Broker Home', serverUrl: `https://broker-${scenario}.test`,
        serverIdentityId: homeId, accountId, currentAccount: true, accountEncryptionMode: 'e2ee', credentials });
    homes.answer(serverId, 'GET /v1/account/encryption/currentness', {
        body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
    });
    const account = await captureLazyActionAccountContext(serverId);
    homes.answer(serverId, `GET /v1/projects/sources/${projectSourceId}`, { body: { ok: true, canManage: true, source: {
        id: projectSourceId, revision: sourceRevision, name: sourceRevision === 1 ? 'App' : 'Renamed App',
        owner: { kind: 'account', accountId }, audience: [], createdByAccountId: accountId,
        repository: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
            repository: { nameWithOwner: 'example/app' }, protocol: 'https' },
    } } });
    const wrappingKey = await createXWingDraft11Recipient(randomBytes(32));
    const enrollment = { v: 1, binding: { homeId, accountId, brokerId: 'broker', tenantId: 'tenant', projectId: 'project',
        resourceId: 'broker:vercel', resourceRevision: 1 },
    target: { projectSourceId, sourceRevision: 1, repository: { kind: 'github', deployment: 'https://github.com', repository: 'example/app' },
        providerAccountId: 'team_exact', providerProjectId: 'prj_exact', providerEnvironment: { kind: 'native', selection: { kind: 'production' } } },
    accountSigningPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret)), 'base64url'),
    wrappingKey: { keyId: 'broker-wrap', publicKey: encodeBase64(wrappingKey.publicKey, 'base64url') }, proofLifetimeMs: 60_000 };
    const lifetime = account.accountLifetime;
    const screen = await renderScreen(<DeploymentPrivateVercelSheet lifetime={lifetime} projectSourceId={projectSourceId}
        environmentId="environment" target={{ pluginId: 'happier.deploy.vercel', localId: 'vercel' }} platform="Vercel"
        check={createDeploymentActions(lifetime, projectSourceId).checkPlatformTarget} onClose={() => {}} />);
    await waitForHomeGovernance(async () => {
        await act(async () => {});
        expect(homes.requests.some(request => request.path.startsWith(`/v1/projects/sources/${projectSourceId}?`))).toBe(true);
    });
    await act(async () => screen.changeTextByTestId('project-deployments.broker.package', JSON.stringify(enrollment)));
    await screen.pressByTestIdAsync(submit);
    return { serverId, screen, account };
}

it('resubmits the original signed inspection after the Home reports an uncertain result', async () => {
    const { serverId, screen, account } = await openSheet('inspect');
    const inspections: SignedPrivateBrokerOperationV1[] = [];
    homes.answer(serverId, `POST ${DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1}`, { select: input => {
        inspections.push(DeploymentBrokerInspectionInputV1Schema.parse(input).brokerInspection);
        return refusal;
    } });
    try {
        await screen.pressByTestIdAsync(submit);
        await waitForHomeGovernance(() => expect(screen.root.findAllByType(SurfaceStateCard)
            .some(card => card.props.diagnosticCode === uncertainty)).toBe(true));
        await screen.pressByTestIdAsync(submit);
        await waitForHomeGovernance(() => expect(inspections).toHaveLength(2));
        expect(inspections[1]).toEqual(inspections[0]);
    } finally { await screen.unmount(); account.dispose(); }
});

it('replays the sealed rotation after an uncertain acknowledgement and uses the committed revision for withdrawal', async () => {
    const { serverId, screen, account } = await openSheet('rotate');
    const mutations: SignedPrivateBrokerOperationV1[] = [];
    homes.answer(serverId, `POST ${DEPLOYMENT_BROKER_CREDENTIAL_HTTP_PATH_V1}`, { select: input => {
        const signed = SignedPrivateBrokerOperationV1Schema.parse(input);
        mutations.push(signed);
        return mutations.length === 1 ? refusal : { body: { ok: true, resourceRevision: signed.request.resourceRevision } };
    } });
    try {
        await chooseMutation(screen, 'rotate');
        await act(async () => screen.changeTextByTestId('project-deployments.broker.token', 'synthetic-replacement-token'));
        await screen.pressByTestIdAsync(submit);
        await waitForHomeGovernance(() => expect(screen.root.findAllByType(SurfaceStateCard)
            .some(card => card.props.diagnosticCode === uncertainty)).toBe(true));
        await screen.pressByTestIdAsync(submit);
        await waitForHomeGovernance(() => expect(mutations).toHaveLength(2));
        expect(mutations[1]).toEqual(mutations[0]);
        await chooseMutation(screen, 'withdraw');
        await screen.pressByTestIdAsync(submit);
        await waitForHomeGovernance(() => expect(mutations[2]?.request).toMatchObject({ operation: 'withdraw', resourceRevision: 3 }));
    } finally { await screen.unmount(); account.dispose(); }
});

it('withdraws against the enrolled binding after the Project Source was renamed', async () => {
    const { serverId, screen, account } = await openSheet('rename', 2);
    const withdrawals: SignedPrivateBrokerOperationV1[] = [];
    homes.answer(serverId, `POST ${DEPLOYMENT_BROKER_CREDENTIAL_HTTP_PATH_V1}`, { select: input => {
        const signed = SignedPrivateBrokerOperationV1Schema.parse(input);
        withdrawals.push(signed);
        return { body: { ok: true, resourceRevision: signed.request.resourceRevision } };
    } });
    try {
        await chooseMutation(screen, 'withdraw');
        await screen.pressByTestIdAsync(submit);
        await waitForHomeGovernance(() => expect(withdrawals[0]?.request)
            .toMatchObject({ operation: 'withdraw', projectSourceId: 'source-app', sourceRevision: 1, resourceRevision: 2 }));
    } finally { await screen.unmount(); account.dispose(); }
});
