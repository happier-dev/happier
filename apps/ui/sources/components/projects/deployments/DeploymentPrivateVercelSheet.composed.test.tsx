import * as React from 'react';
import { randomBytes } from 'node:crypto';
import { Platform } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';

import { HAPPIER_CLOUD_ORIGIN } from '@happier-dev/cli-common/happierCloud';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveDeploymentTargetLinkIdV1 } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import { readDeploymentTargetInspectionV1 } from '@happier-dev/deployments';
import { DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import type { DeploymentEnvironmentReadDetailV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import {
    DEPLOYMENT_BROKER_CREDENTIAL_HTTP_PATH_V1, DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1,
    DeploymentBrokerInspectionInputV1Schema, DeploymentHostedDeployAdmissionInputV1Schema,
    DeploymentHostedTargetLinkInputV1Schema, SignedPrivateBrokerOperationV1Schema,
    type SignedPrivateBrokerOperationV1,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { BrokerEntrySubmissionV1Schema, computeBrokerEntryDigestV1, HOME_BROKER_ENTRIES_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { DeploymentHostedBrokerTargetReadV1Schema } from '@happier-dev/protocol/deployments/deploymentTargetInspectionV1';
import { SharedSavedSecretCreateInputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { VERCEL_DEPLOYMENT_PLUGIN_ID_V1 } from '@happier-dev/protocol/deployments/vercelDeploymentIdentityV1';
import { SERVER_MONITOR_ADD_ON_PACK_SIZE, type AccountPlanResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { captureActiveServerRuntimeTarget, getActiveServerSnapshot, publishActiveServerRuntimeOrigin,
    releaseActiveServerRuntimeOrigin } from '@/sync/domains/server/serverProfiles';
import { bindUiBrokerAccount, inspectUiDeploymentBrokerProfileCustody } from '@/sync/ops/connectedAccounts/connectedAccountBroker';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { t } from '@/text';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { runtimeTargetId } from '../../../../../../packages/plugins/deploy-vercel/src/identity';
import { prepareHostedDeploymentTargetRead } from '../../../../../server/sources/app/workers/hostedDeploymentTargetRead';
import { projectPrivateBrokerVercelInspection } from '../../../../../server/sources/app/workers/privateBrokerVercel';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    confirmResult: true, renderCustomModals: true,
}).module);
vi.mock('@/platform/cryptoRandom', () => ({ getRandomBytes: (length: number) => randomBytes(length) }));

const native = vi.hoisted(() => ({ manifest: undefined as unknown }));
vi.mock('expo-modules-core', async importOriginal => { const actual = await importOriginal<typeof import('expo-modules-core')>(); return {
    ...actual, requireOptionalNativeModule: (name: string) => name === 'ExponentConstants'
        ? { manifest: native.manifest } : actual.requireOptionalNativeModule(name),
}; });

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { createDeploymentActions } = await import('./deploymentActions');
const { readHostedDeploymentTarget } = await import('./deploymentPresentation');
const { DeploymentPrivateVercelSheet } = await import('./DeploymentPrivateVercelSheet');
const { DeploymentPlatformTargetEditor, showDeploymentPlatformTargetSheet } = await import('./DeploymentPlatformTargetSheet');
const { DeploymentEnvironmentDraft } = await import('./DeploymentEnvironmentDraft');
type DeploymentDraftFrame = import('./DeploymentEnvironmentDraft').DeploymentDraftFrame;
const { DeploymentHostedCredentialField } = await import('./DeploymentHostedCredentialField');
const { Modal, ModalProvider } = await import('@/modal');
const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');

afterEach(async () => {
    await act(async () => Modal.hideAll());
    standardCleanup();
    native.manifest = undefined;
    await homes.reset();
});

const submit = 'project-deployments.broker.submit';
const uncertainty = 'broker_operation_outcome_uncertain';
const refusal = { status: 409, body: { ok: false, error: uncertainty, errorCode: uncertainty } };
const privateRow = 'project-deployments.platform.private-inspection';
const limits = { sessionRetentionDays: 30, subagentRetentionDays: 7, toolOutputRetentionDays: 7, pinnedSessions: 3,
    artifactStorageBytes: null, includedManagedServers: null, includedServerMonitors: null } satisfies AccountPlanResponseV1['limits'];
const plan: AccountPlanResponseV1 = { plan: null, limits, usage: { pinnedSessions: 0, artifactStorageBytes: null },
    supporter: { active: false, since: null, number: null, recurringSince: null }, supporterRing: false,
    offers: { baseLimits: limits, graceDays: 0, teams: null, supporter: null, portalUrl: null, billingReference: 'account', plans: [],
        alwaysOn: { homeKind: 'cloud', homeName: 'Broker Home', alwaysOn: { status: 'available', monthlyPriceCents: 1900, currency: 'USD' },
            managedServers: { active: 0, included: 3, addOnUnits: 0, unitPriceCents: 400, enrolledMachines: [] },
            serverMonitors: { active: 0, included: 25, addOnUnits: 0, addOnPackSize: SERVER_MONITOR_ADD_ON_PACK_SIZE, packPriceCents: 500 } } } };

async function approveCredential(screen: Awaited<ReturnType<typeof renderScreen>>) {
    const approve = 'actions.confirmation-review.decision-approve';
    await waitForHomeGovernance(() => expect(screen.findByTestId(approve)).not.toBeNull());
    await screen.pressByTestIdAsync(approve);
}

async function chooseMutation(screen: Awaited<ReturnType<typeof renderScreen>>, mode: 'enroll' | 'rotate' | 'withdraw') {
    const button = await waitForHomeGovernance(() => {
        const title = t(`projects.deployments.platformLink.brokerPilot.${mode}`);
        const control = screen.root.findAll(node => node.props.title === title && typeof node.props.onPress === 'function')[0];
        if (!control) throw new Error(`Missing ${mode} control`);
        return control;
    });
    await act(async () => button.props.onPress());
}

async function openSheet(scenario: string, sourceRevision = 1, mode: 'direct' | 'linked' | 'draft' | 'signed' | 'web' | 'self-hosted-web' = 'direct') {
    const homeId = `srv_${'a'.repeat(32)}`;
    const accountId = 'owner';
    const projectSourceId = 'source-app';
    const recoverySecret = randomBytes(32);
    const token = createAccountTokenForTests(accountId, { currentAccount: true });
    const cloud = mode === 'signed';
    const credentials = cloud ? { token } : { token, secret: encodeBase64(recoverySecret, 'base64url') };
    const draft = mode === 'draft';
    const operatorEnrollment = mode === 'linked' || mode === 'draft';
    const serverId = await homes.addHome({ name: 'Broker Home', serverUrl: cloud ? HAPPIER_CLOUD_ORIGIN : `https://broker-${scenario}.test`,
        serverIdentityId: homeId, accountId, currentAccount: true, accountEncryptionMode: cloud ? 'plain' : 'e2ee', credentials });
    if (!cloud) homes.answer(serverId, 'GET /v1/account/encryption/currentness', {
        body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
    });
    if (mode === 'self-hosted-web') {
        homes.answer(serverId, 'GET /v1/account/plan', { status: 404,
            body: { error: 'not_found', offers: { deploymentCredentialCustody: 'home' } } });
        homes.answer(serverId, 'GET /v1/account/saved-secrets/resources?includeHostedWorkerConsents=true', { body: { resources: [] } });
    }
    const account = await captureLazyActionAccountContext(serverId);
    homes.answer(serverId, `GET /v1/projects/sources/${projectSourceId}`, { body: { ok: true, canManage: true, source: {
        id: projectSourceId, revision: sourceRevision, name: sourceRevision === 1 ? 'App' : 'Renamed App',
        owner: { kind: 'account', accountId }, audience: [], createdByAccountId: accountId,
        defaultRef: 'main', repository: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
            repository: { nameWithOwner: 'example/app', cloneUrl: 'https://github.com/example/app.git', defaultBranch: 'main' }, protocol: 'https' },
    } } });
    const wrappingKey = await createXWingDraft11Recipient(randomBytes(32));
    const enrollment = { v: 1, binding: { homeId, accountId, brokerId: 'broker', tenantId: 'tenant', projectId: 'project',
        resourceId: 'broker:vercel', resourceRevision: 1 },
    target: { projectSourceId, sourceRevision: 1, repository: { kind: 'github', deployment: 'https://github.com', repository: 'example/app' },
        providerAccountId: 'team_exact', providerProjectId: 'prj_exact', providerEnvironment: { kind: 'native', selection: { kind: 'production' } } },
    accountSigningPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret)), 'base64url'),
    wrappingKey: { keyId: 'broker-wrap', publicKey: encodeBase64(wrappingKey.publicKey, 'base64url') }, proofLifetimeMs: 60_000 };
    if (cloud) {
        native.manifest = { extra: { app: { happierCloudBrokerPin: {
            v: 1, homeOrigin: HAPPIER_CLOUD_ORIGIN, homeId, brokerId: enrollment.binding.brokerId,
            wrappingKey: enrollment.wrappingKey,
            ...(mode === 'signed' ? {
                proofLifetimeMs: enrollment.proofLifetimeMs,
                callbackUrl: 'https://broker.test/v1/broker/oauth/callback',
                appCallbackUrl: `${HAPPIER_CLOUD_ORIGIN}/oauth/connected-account/callback`,
            } : {}),
        } } } };
    }
    const lifetime = account.accountLifetime;
    const actions = createDeploymentActions(lifetime, projectSourceId);
    const pluginId = VERCEL_DEPLOYMENT_PLUGIN_ID_V1;
    const frames: DeploymentDraftFrame[] = [];
    const frame = () => frames.at(-1);
    const screen = await renderScreen(<ModalProvider>{mode !== 'direct' ? null
        : <DeploymentPrivateVercelSheet lifetime={lifetime} projectSourceId={projectSourceId}
            environmentId="environment" target={{ pluginId, localId: 'vercel' }} platform="Vercel"
            check={actions.checkPlatformTarget} onClose={() => {}} />}</ModalProvider>);
    let installed;
    if (mode !== 'direct') {
        const { manifest, activateAccount } = await import('../../../../../../packages/plugins/deploy-vercel/src/index');
        installed = await installPortableAccountPluginReleaseForTest({ manifest, activate: activateAccount,
            accountLifetime: lifetime, publishProjection: true });
        homes.answer(serverId, 'POST /v1/deployments/targets/list', { body: { ok: true, items: [], nextCursor: null, coverage: 'complete' } });
        if (cloud || operatorEnrollment) homes.answer(serverId, '/v1/account/plan', { body: {
            ...plan, offers: { ...plan.offers!, deploymentCredentialCustody: 'broker' },
        } });
        if (mode === 'signed') return { serverId, screen, account, enrollment, installed, frame, wrappingKey };
        if (draft) {
            homes.answer(serverId, 'GET /v1/deployments/environments', { body: { ok: true, items: [], nextCursor: null } });
            await screen.update(<ModalProvider><DeploymentEnvironmentDraft lifetime={lifetime} sourceId={projectSourceId}
                phone platformAvailable initialTargetKey={`${pluginId}/${runtimeTargetId}`} actions={actions}
                steps={{ onFrame: next => { frames.push(next); }, onExit: () => {} }} onApprovalRequested={() => {}}
                onSaved={() => {}} onDiscard={() => {}} /></ModalProvider>);
            await waitForHomeGovernance(() => expect(frame()?.step).toBe('where'));
        } else {
            await act(async () => showDeploymentPlatformTargetSheet({ name: 'Production', environment: { id: 'environment',
                revision: 1, definition: { kind: 'repository' },
                projectSourceId, controllerMachineId: null },
            ownerAccountId: accountId, lifetime, actions, onApproval: () => {}, initialTargetKey: `${pluginId}/${runtimeTargetId}` }));
        }
        if (mode === 'web' || mode === 'self-hosted-web') return { serverId, screen, account, enrollment, installed, frame, wrappingKey };
        await waitForHomeGovernance(() => expect(screen.findByTestId(privateRow), screen.getTextContent()).not.toBeNull());
        if (draft) {
            await waitForHomeGovernance(() => expect(frame()?.primary.disabled, screen.getTextContent()).toBe(true));
        }
        expect(screen.findByTestId('project-deployments.platform.sourceMethod')).toBeNull();
        expect(screen.getTextContent()).not.toContain('Choose an Account first');
        await screen.pressByTestIdAsync(privateRow);
    }
    await waitForHomeGovernance(async () => {
        await act(async () => {});
        expect(homes.requests.some(request => request.path.startsWith(`/v1/projects/sources/${projectSourceId}?`))).toBe(true);
    });
    await act(async () => screen.changeTextByTestId('project-deployments.broker.package', JSON.stringify(enrollment)));
    await screen.pressByTestIdAsync(submit);
    return { serverId, screen, account, enrollment, installed, frame, wrappingKey };
}

it('agrees with the Action Broker binding when the active Home uses a different runtime origin', async () => {
    const homeId = `srv_${'b'.repeat(32)}`;
    const homeOrigin = 'https://broker-variables.test';
    const runtimeOrigin = 'http://127.0.0.1:4123';
    await homes.addHome({ name: 'Broker Variables', serverUrl: homeOrigin, serverIdentityId: homeId,
        accountId: 'owner', currentAccount: true, accountEncryptionMode: 'plain' });
    const wrappingKey = await createXWingDraft11Recipient(randomBytes(32));
    native.manifest = { extra: { app: { happierCloudBrokerPin: {
        v: 1, homeOrigin, homeId, brokerId: 'broker', proofLifetimeMs: 60_000,
        wrappingKey: { keyId: 'broker-wrap', publicKey: encodeBase64(wrappingKey.publicKey, 'base64url') },
        callbackUrl: 'https://broker.test/v1/broker/oauth/callback',
        appCallbackUrl: `${homeOrigin}/oauth/connected-account/callback`,
    } } } };
    setRuntimeFetch((input, init) => {
        const url = new URL(String(input));
        return homes.request(url.origin === runtimeOrigin ? new URL(url.pathname + url.search, homeOrigin) : input, init);
    });
    const target = captureActiveServerRuntimeTarget();
    const leaseId = 'broker-runtime';
    try {
        expect(publishActiveServerRuntimeOrigin({ target, leaseId, runtimeOrigin, carrier: 'iroh' })).toBe(true);
        expect(getActiveServerSnapshot()).toMatchObject({ serverId: homeId, serverUrl: homeOrigin, runtimeOrigin });
        const serverId = target.serverId;
        const account = await captureLazyActionAccountContext(serverId);
        try {
            expect(account.endpointUrl).toBe(homeOrigin);
            const binding = bindUiBrokerAccount(account);
            if (binding.kind !== 'bound') throw new Error(`Action custody is ${binding.kind}`);
            expect(inspectUiDeploymentBrokerProfileCustody(serverId)).toEqual({
                kind: 'bound', cloud: binding.cloud, pin: binding.broker.pin,
            });
        } finally { account.dispose(); }
    } finally {
        releaseActiveServerRuntimeOrigin({ target, leaseId });
        setRuntimeFetch((input, init) => homes.request(input, init));
    }
});

it.each(['refused Check', 'closed while saving'] as const)('uses the ordinary Broker Saved Secret after %s', async scenario => {
    const { serverId, screen, account, enrollment, installed, wrappingKey } = await openSheet('signed-check', 1, 'signed');
    const { providerAccountId, providerProjectId, projectSourceId, providerEnvironment } = enrollment.target;
    const pluginId = VERCEL_DEPLOYMENT_PLUGIN_ID_V1;
    const token = 'synthetic-deployment-token';
    const saveAcknowledgement = createDeferred<void>();
    const lateCheck = createDeferred<void>();
    let entryDigest: string | undefined;
    let stored: ReturnType<typeof SharedSavedSecretCreateInputV1Schema.parse> | undefined;
    const checks: Array<string | undefined> = [];
    const catalogEntry = () => stored ? {
        ref: `happier:shared-secret:v1:${stored.resourceId}`,
        source: 'shared_resource', relationship: 'owner', ownerAccountId: account.accountId,
        name: stored.displayName, kind: 'token', revision: 1, materialStatus: 'ready',
        encryptionMode: 'plain', hostedWorkerConsents: [{ service: 'always_on', purpose: 'api_deploy' }],
        storage: stored.storedContent.storage,
        capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
    } : null;
    homes.answer(serverId, `POST ${HOME_BROKER_ENTRIES_PATH_V1}`, { select: input => {
        const { entry } = BrokerEntrySubmissionV1Schema.parse(input);
        expect(JSON.stringify(input)).not.toContain(token);
        entryDigest = computeBrokerEntryDigestV1(entry);
        return { status: 201, body: { ok: true, entryDigest } };
    } });
    homes.answer(serverId, 'POST /v1/account/saved-secrets/resources', { select: async input => {
        expect(entryDigest).toBeDefined();
        expect(JSON.stringify(input)).not.toContain(token);
        const row = SharedSavedSecretCreateInputV1Schema.parse(input);
        expect(row.storedContent.broker?.entryDigest).toBe(entryDigest);
        await saveAcknowledgement.promise;
        stored = row;
        return { body: { resourceId: row.resourceId, revision: 1 } };
    } });
    homes.answer(serverId, 'GET /v1/account/saved-secrets/resources?includeHostedWorkerConsents=broker', {
        select: () => ({ body: { resources: stored ? [catalogEntry()] : [] } }),
    });
    homes.answer(serverId, 'GET /v1/account/saved-secrets/resources/materials', {
        select: () => ({ body: { resources: stored ? [{ resourceId: stored.resourceId, entry: catalogEntry(),
            encryptionMode: 'plain', storedContent: stored.storedContent, recipientEnvelope: null }] : [] } }),
    });
    homes.answer(serverId, `POST ${DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1}`, { select: async input => {
        expect(JSON.stringify(input)).not.toContain(token);
        const { brokerJob } = input as { brokerJob: { input: unknown } };
        const read = DeploymentHostedBrokerTargetReadV1Schema.parse(brokerJob.input);
        if (read.kind === 'options') {
            const value = read.selection.fieldPath === 'providerAccountId' ? providerAccountId
                : read.selection.fieldPath === 'projectId' ? providerProjectId : providerEnvironment;
            return { body: { options: [{ value, label: 'Selected' }] } };
        }
        checks.push(read.selection.branch);
        if (checks.length === 1 && scenario === 'refused Check') return {
            status: 409, body: { ok: false, error: 'deployment_conflict', errorCode: 'deployment_conflict',
                details: { branch: 'main', checkedBranch: 'release' } },
        };
        if (checks.length === 2) await lateCheck.promise;
        return { body: { kind: 'ready', provider: {
            credentialPrincipal: { kind: 'account', accountId: account.accountId,
                purpose: { consumer: { pluginId, localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' },
                target: { kind: 'hosted', hostedCredential: read.selection.hostedCredential } },
            providerIdentity: { providerAccountId, providerResourceId: providerProjectId, providerEnvironment: 'production' },
            providerEnvironment,
            preparedNative: { projectName: 'Selected', gitBranch: read.selection.branch },
        } } };
    } });
    const onPrepared = vi.fn();
    const actions = createDeploymentActions(account.accountLifetime, projectSourceId);
    const renderBranch = (repositoryBranch: string) => screen.update(
        <ModalProvider><DeploymentPlatformTargetEditor name="Production" environment={{ id: 'environment', revision: 1,
            definition: { kind: 'repository' }, projectSourceId, controllerMachineId: null, repositoryBranch }}
            ownerAccountId={account.accountId} lifetime={account.accountLifetime} actions={actions}
            onApproval={() => {}} onClose={() => {}} onPrepared={onPrepared} initialTargetKey={`${pluginId}/${runtimeTargetId}`} />
        </ModalProvider>,
    );
    const value = 'project-deployments.platform.homeToken.value';
    const save = 'project-deployments.platform.homeToken.save';
    const check = 'project-deployments.platform.check';
    const waitForCheck = () => waitForHomeGovernance(() => {
        expect(screen.findByTestId(check)?.props.disabled, screen.getTextContent()).toBe(false);
    });
    try {
        await renderBranch('main');
        await waitForHomeGovernance(() => expect(screen.findByTestId(value), screen.getTextContent()).not.toBeNull());
        await act(async () => screen.changeTextByTestId(value, token));
        await screen.pressByTestIdAsync(save);
        await waitForHomeGovernance(() => expect(entryDigest, screen.getTextContent()).toBeDefined());
        if (scenario === 'closed while saving') {
            await screen.update(<ModalProvider />);
            await act(async () => saveAcknowledgement.resolve());
            await waitForHomeGovernance(() => expect(stored).toBeDefined());
            await renderBranch('main');
            await waitForCheck();
            expect(screen.findByTestId(value)).toBeNull();
            return;
        }
        await act(async () => saveAcknowledgement.resolve());
        await waitForCheck();
        await screen.pressByTestIdAsync(check);
        await waitForHomeGovernance(() => {
            const refusal = screen.root.findAllByType(SurfaceStateCard).find(card => card.props.diagnosticCode === 'deployment_conflict');
            expect(refusal?.props.reason).toContain('main');
            expect(refusal?.props.reason).toContain('release');
            expect(screen.findByTestId(value)?.props.value).toBe(token);
        });
        expect(onPrepared.mock.calls.some(([prepared]) => Boolean(prepared))).toBe(false);
        await waitForCheck();
        await screen.pressByTestIdAsync(check);
        await waitForHomeGovernance(() => expect(checks).toEqual(['main', 'main']));
        await renderBranch('release');
        await act(async () => lateCheck.resolve());
        await waitForCheck();
        expect(onPrepared.mock.calls.some(([prepared]) => Boolean(prepared))).toBe(false);
        await screen.pressByTestIdAsync(check);
        await waitForHomeGovernance(() => expect(onPrepared).toHaveBeenLastCalledWith(expect.objectContaining({
            kind: 'existing', provider: expect.objectContaining({ preparedNative: { projectName: 'Selected', gitBranch: 'release' } }),
        })));
        expect(checks).toEqual(['main', 'main', 'release']);
    } finally {
        saveAcknowledgement.resolve();
        lateCheck.resolve();
        wrappingKey.secretKey.fill(0);
        await screen.unmount();
        account.dispose();
        await installed?.dispose();
    }
});

it.each(['linked', 'draft'] as const)('uses the enrolled destination from the mounted %s review without offering Home-readable tokens', async mode => {
    const { serverId, screen, account, enrollment, installed, frame } = await openSheet(`mounted-${mode}`, 1, mode);
    const inspections: SignedPrivateBrokerOperationV1[] = [];
    const links: Array<ReturnType<typeof DeploymentHostedTargetLinkInputV1Schema.parse>> = [];
    const linked = { ok: true, environmentId: 'environment', revision: 2, targetLinkRevision: 1 };
    const { providerAccountId, providerProjectId } = enrollment.target;
    const inspected: ReturnType<typeof readDeploymentTargetInspectionV1>[] = [];
    const fetchVercel: typeof fetch = async (url, init) => {
        const path = new URL(String(url)).pathname;
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer synthetic-provider-token');
        if (path === '/v7/deployments') return Response.json({ deployments: [{ uid: 'dpl_production', target: 'production' }] });
        if (path.startsWith('/v1/integrations')) {
            return Response.json({ repos: [{ id: 123, provider: 'github', namespace: 'example', slug: 'app' }] });
        }
        expect(path).toBe(`/v9/projects/${providerProjectId}`);
        return Response.json({ id: providerProjectId, accountId: providerAccountId, name: 'app',
            link: { type: 'github', org: 'example', repo: 'app', repoId: 123, productionBranch: 'main' } });
    };
    homes.answer(serverId, `POST ${DEPLOYMENT_BROKER_CREDENTIAL_HTTP_PATH_V1}`, { select: input => {
        expect(SignedPrivateBrokerOperationV1Schema.parse(input).request.operation).toBe('enroll');
        expect(JSON.stringify(input)).not.toContain('synthetic-provider-token');
        return { body: { ok: true, resourceRevision: 1 } };
    } });
    homes.answer(serverId, `POST ${DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1}`, { select: async input => {
        const inspection = DeploymentBrokerInspectionInputV1Schema.parse(input);
        expect(inspection.environmentId).toBe(mode === 'draft' ? undefined : 'environment');
        const signed = inspection.brokerInspection;
        inspections.push(signed);
        const read = prepareHostedDeploymentTargetRead(`${VERCEL_DEPLOYMENT_PLUGIN_ID_V1}/vercel`, 'synthetic-provider-token',
            { kind: 'inspect', input: projectPrivateBrokerVercelInspection(signed.request) }, new AbortController().signal, fetchVercel);
        const result = readDeploymentTargetInspectionV1(await read());
        inspected.push(result);
        return { body: result };
    } });
    homes.answer(serverId, 'POST /v1/deployments/environments/environment/targets', { select: input => {
        const link = DeploymentHostedTargetLinkInputV1Schema.parse(input);
        links.push(link);
        return { body: { ...linked, targetLinkId: deriveDeploymentTargetLinkIdV1(linked.environmentId, link.requestKey) } };
    } });
    const creates: unknown[] = [];
    homes.answer(serverId, 'POST /v1/deployments/environments', { select: input => {
        creates.push(input);
        return { body: { ok: true, environmentId: 'environment', projectSourceId: enrollment.target.projectSourceId, revision: 1 } };
    } });
    try {
        await chooseMutation(screen, 'enroll');
        await act(async () => screen.changeTextByTestId('project-deployments.broker.token', 'synthetic-provider-token'));
        await screen.pressByTestIdAsync(submit);
        await approveCredential(screen);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('projects.deployments.platformLink.brokerPilot.enrolled')));
        await screen.pressByTestIdAsync(submit);
        await waitForHomeGovernance(() => expect(inspections[0]?.request).toMatchObject({ operation: 'vercel.inspect', providerProjectId }));
        await waitForHomeGovernance(() => expect(inspected[0]).toMatchObject({ kind: 'ready' }));
        const ready = inspected[0];
        if (!('kind' in ready) || ready.kind !== 'ready') throw new Error('Vercel did not confirm the linked repository');
        expect(screen.root.findAllByType(DeploymentHostedCredentialField)).toHaveLength(0);
        if (mode === 'draft') {
            await waitForHomeGovernance(() => expect(frame()?.primary.disabled, screen.getTextContent()).toBe(false));
            await act(async () => { void frame()?.press(); });
            await waitForHomeGovernance(() => expect(frame()?.step).toBe('configure'));
            await waitForHomeGovernance(() => expect(frame()?.primary.disabled, screen.getTextContent()).toBe(false));
            await act(async () => { void frame()?.press(); });
            await waitForHomeGovernance(() => expect(creates).toEqual([expect.objectContaining({
                controllerMachineId: null, projectSourceId: enrollment.target.projectSourceId,
            })]));
        } else {
            const linkButton = 'project-deployments.platform.link';
            await waitForHomeGovernance(() => expect(screen.findByTestId(linkButton)).not.toBeNull());
            await screen.pressByTestIdAsync(linkButton);
        }
        await waitForHomeGovernance(() => expect(links).toEqual([expect.objectContaining({
            hostedProvider: { t: 'plain', v: { ...ready.provider, targetClaim: { v: 1, signature: expect.any(String) } } },
        })]));
        if (mode === 'draft') return;

        const [link] = links;
        const provider = link.hostedProvider.v;
        const { environmentId, targetLinkRevision } = linked;
        const targetLinkId = deriveDeploymentTargetLinkIdV1(environmentId, link.requestKey);
        const projectSourceId = enrollment.target.projectSourceId;
        const environmentPath = `/v1/deployments/environments/${environmentId}`;
        const base = createDeploymentEnvironmentDetailV1();
        const environment = { ...base.environment, id: environmentId, projectSourceId, controllerMachineId: null, revision: linked.revision };
        const targetLink = createDeploymentTargetLinkHeaderV1({ id: targetLinkId, environmentId, revision: targetLinkRevision,
            targetKind: link.targetKind, source: link.source, machines: [], members: [] });
        homes.answer(serverId, `GET ${environmentPath}`, { body: { ok: true, environment, targetLinks: [targetLink] } });
        const reviewed = readHostedDeploymentTarget({ environment, runtimeTargetLink: targetLink, targetLinks: [{ targetLink, content: provider }] },
            targetLinkId, { operation: 'vercel.deploy', branch: 'main' });
        if (!reviewed) throw new Error('Missing private Broker custody on linked target');
        const deployed: Array<ReturnType<typeof DeploymentHostedDeployAdmissionInputV1Schema.parse>> = [];
        const receipt = { ok: true, environmentId, revision: 3, deploymentId: 'deployment', deploymentRevision: 1, state: 'queued' };
        homes.answer(serverId, `POST ${environmentPath}/deploy`, { select: input => {
            deployed.push(DeploymentHostedDeployAdmissionInputV1Schema.parse(input));
            return { body: receipt };
        } });
        const actions = createDeploymentActions(account.accountLifetime, projectSourceId);
        await expect(actions.deploy({ environmentId, branch: 'main', ...reviewed }, { confirmed: true })).resolves.toEqual(receipt);
        expect(deployed).toEqual([expect.objectContaining({ brokerEffect: expect.objectContaining({ request: expect.objectContaining({
            operation: 'vercel.deploy', targetLinkId, expectedTargetLinkRevision: targetLinkRevision, providerProjectId,
            providerEnvironment: provider.providerEnvironment,
        }) }) })]);
    } finally { await screen.unmount(); await installed?.dispose(); account.dispose(); }
});

it('tells web users to continue Vercel enrollment in the native app', async () => {
    const previous = Platform.OS;
    Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
    try {
        const { screen, account, installed } = await openSheet('web', 1, 'web');
        try {
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('from the Happier app on your phone or tablet'));
            expect(screen.findByTestId(privateRow)).toBeNull();
            expect(screen.root.findAllByType(DeploymentHostedCredentialField)).toHaveLength(0);
        } finally { await screen.unmount(); await installed?.dispose(); account.dispose(); }
    } finally { Object.defineProperty(Platform, 'OS', { value: previous, configurable: true }); }
});

it('offers the consented Vercel token on a Brokerless web Home with billing surfaces turned off', async () => {
    const previous = Platform.OS;
    Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
    try {
        const { screen, account, installed } = await openSheet('home-web', 1, 'self-hosted-web');
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.platform.homeToken.form')).not.toBeNull());
        } finally { await screen.unmount(); await installed?.dispose(); account.dispose(); }
    } finally { Object.defineProperty(Platform, 'OS', { value: previous, configurable: true }); }
});

it('shows Git access guidance before diagnostics when the signed Broker Check refuses repository access', async () => {
    const { serverId, screen, account, enrollment, installed, wrappingKey } = await openSheet('inspect-git-access', 1, 'linked');
    const { projectSourceId, providerProjectId } = enrollment.target;
    const inspections: Array<ReturnType<typeof DeploymentBrokerInspectionInputV1Schema.parse>> = [];
    const code = 'needsGitAccess';
    const guidance = 'project-deployments.platform.needsGitAccess';
    homes.answer(serverId, `POST ${DEPLOYMENT_BROKER_CREDENTIAL_HTTP_PATH_V1}`, { select: input => {
        expect(SignedPrivateBrokerOperationV1Schema.parse(input).request.operation).toBe('enroll');
        return { body: { ok: true, resourceRevision: enrollment.binding.resourceRevision } };
    } });
    homes.answer(serverId, `POST ${DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1}`, { select: input => {
        inspections.push(DeploymentBrokerInspectionInputV1Schema.parse(input));
        return { status: 400, body: { ok: false, error: code, errorCode: code } };
    } });
    try {
        await chooseMutation(screen, 'enroll');
        await act(async () => screen.changeTextByTestId('project-deployments.broker.token', 'synthetic-provider-token'));
        await screen.pressByTestIdAsync(submit);
        await approveCredential(screen);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('projects.deployments.platformLink.brokerPilot.enrolled')));

        await screen.pressByTestIdAsync(submit);
        await waitForHomeGovernance(() => expect(inspections).toEqual([expect.objectContaining({
            environmentId: 'environment',
            brokerInspection: expect.objectContaining({ request: expect.objectContaining({
                operation: 'vercel.inspect', projectSourceId, providerProjectId,
            }) }),
        })]));
        await waitForHomeGovernance(() => expect(screen.findByTestId(guidance), screen.getTextContent()).not.toBeNull());
        expect(screen.getTextContent()).toContain(t('projects.deployments.platformLink.needsGit', { platform: 'Vercel' }));
        expect(screen.getTextContent()).toContain(t('projects.deployments.platformLink.needsGitBody'));
        expect(screen.getTextContent()).not.toContain(code);
        await screen.pressByTestIdAsync(`${guidance}-details-toggle`);
        expect(screen.getTextContent()).toContain(code);
    } finally { wrappingKey.secretKey.fill(0); await screen.unmount(); await installed?.dispose(); account.dispose(); }
});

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
        await approveCredential(screen);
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

/** Permissions → Platform access for a hosted grant Link the signed-in Account holds; `answer` is the Home's reply. */
async function openPlatformAccess(answer: (input: unknown) => Readonly<{ status?: number; body: unknown }>) {
    const { DeploymentPermissionsPanel } = await import('./DeploymentPermissionsPanel');
    const { DeploymentTargetCredentialPrincipalV1Schema } = await import('@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1');
    const homeId = `srv_${'b'.repeat(32)}`;
    const accountId = 'owner';
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
    const serverId = await homes.addHome({ name: 'Broker Home', serverUrl: HAPPIER_CLOUD_ORIGIN, serverIdentityId: homeId,
        accountId, currentAccount: true, accountEncryptionMode: 'plain', credentials });
    homes.answer(serverId, 'GET /v1/account/encryption/currentness', {
        body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
    });
    homes.answer(serverId, `POST ${DEPLOYMENT_BROKER_CREDENTIAL_HTTP_PATH_V1}`, { select: answer });
    const { accountLifetime } = await captureLazyActionAccountContext(serverId);
    const base = createDeploymentEnvironmentDetailV1();
    const environment = { ...base.environment, id: 'release-env', projectSourceId: 'source-release',
        serverId: homeId, controllerMachineId: null, owner: { kind: 'account' as const, accountId },
        capabilities: { ...base.environment.capabilities, role: 'manager' as const, manage: true } };
    const resourceId = 'broker:grant:7773026f-302b-4e8a-b70e-9da54c244ce4';
    const targetLink = createDeploymentTargetLinkHeaderV1({ id: 'linked-runtime', environmentId: environment.id,
        targetKind: 'vercel', machines: [], members: [], source: { kind: 'plugin', contribution: { pluginId: VERCEL_DEPLOYMENT_PLUGIN_ID_V1, localId: runtimeTargetId } } });
    const credentialPrincipal = DeploymentTargetCredentialPrincipalV1Schema.parse({ kind: 'account', accountId,
        purpose: { consumer: { pluginId: VERCEL_DEPLOYMENT_PLUGIN_ID_V1, localId: runtimeTargetId }, purpose: 'deploy.manage' },
        target: { kind: 'hosted', hostedCredential: { resourceId, resourceRevision: 1 } } });
    const detail: DeploymentEnvironmentReadDetailV1 = { ...base, environment, runtimeTargetLink: targetLink,
        builtInUrls: null, memberVersions: {}, secretRevisions: [], targetLinks: [{ targetLink, content: {
        credentialPrincipal, providerIdentity: { providerAccountId: 'team_exact', providerResourceId: 'prj_exact', providerEnvironment: 'production' },
        providerEnvironment: { kind: 'native' as const, selection: { kind: 'production' as const } },
    } }] };
    const screen = await renderScreen(<ModalProvider><DeploymentPermissionsPanel detail={detail}
        lifetime={accountLifetime} machineName={id => id}
        editing={{ actions: createDeploymentActions(accountLifetime, environment.projectSourceId), serverId,
            review: { pendingId: null, request: () => {}, open: () => {} }, onChanged: () => {} }} /></ModalProvider>);
    return { screen, environment, targetLink };
}
const withdrawControl = 'project-deployments.environment.permissions.platform.withdraw';

it('withdraws the selected linked Environment grant from a device with no enrollment key', async () => {
    let withdrawal: unknown;
    const { screen, environment, targetLink } = await openPlatformAccess(input => {
        withdrawal = input;
        return { body: { ok: true, resourceRevision: 2 } };
    });
    try {
        expect(withdrawal).toBeUndefined();
        await waitForHomeGovernance(() => expect(screen.findByTestId(withdrawControl)).not.toBeNull());
        await screen.pressByTestIdAsync(withdrawControl);
        // The credential-withdrawal Action owns the person's approval; nothing reaches the Home before it.
        await waitForHomeGovernance(() => expect(screen.findByTestId('actions.confirmation-review.decision-approve')).not.toBeNull());
        expect(withdrawal).toBeUndefined();
        await approveCredential(screen);
        await waitForHomeGovernance(() => expect(withdrawal).toMatchObject({
            operation: 'grant.close', environmentId: environment.id, targetLinkId: targetLink.id,
        }));
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${withdrawControl}.done`)).not.toBeNull());
    } finally { await screen.unmount(); }
});

it('sends no withdrawal when the person rejects the approval', async () => {
    let attempts = 0;
    const { screen } = await openPlatformAccess(() => {
        attempts += 1;
        return { body: { ok: true, resourceRevision: 2 } };
    });
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId(withdrawControl)).not.toBeNull());
        await screen.pressByTestIdAsync(withdrawControl);
        const reject = 'actions.confirmation-review.decision-reject';
        await waitForHomeGovernance(() => expect(screen.findByTestId(reject)).not.toBeNull());
        await screen.pressByTestIdAsync(reject);
        await waitForHomeGovernance(() => expect(screen.findByTestId(reject)).toBeNull());
        expect(attempts).toBe(0);
        expect(screen.findByTestId(`${withdrawControl}.done`)).toBeNull();
        expect(screen.getTextContent()).not.toContain(t('projects.deployments.platformLink.grantWithdrawFailed'));
    } finally { await screen.unmount(); }
});

it('says an unacknowledged withdrawal may have left access on and keeps Retry', async () => {
    let attempts = 0;
    // The Home's answer when its Broker did not acknowledge the close.
    const { screen } = await openPlatformAccess(() => {
        attempts += 1;
        return { status: 409, body: { ok: false, errorCode: 'broker_operation_outcome_uncertain', error: 'broker_operation_outcome_uncertain' } };
    });
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId(withdrawControl)).not.toBeNull());
        await screen.pressByTestIdAsync(withdrawControl);
        await approveCredential(screen);
        await waitForHomeGovernance(() => expect(screen.getTextContent())
            .toContain(t('projects.deployments.platformLink.grantWithdrawUnconfirmed')));
        expect(screen.findByTestId(`${withdrawControl}.done`)).toBeNull();
        await screen.pressByTestIdAsync(withdrawControl);
        await approveCredential(screen);
        await waitForHomeGovernance(() => expect(attempts).toBe(2));
    } finally { await screen.unmount(); }
});
