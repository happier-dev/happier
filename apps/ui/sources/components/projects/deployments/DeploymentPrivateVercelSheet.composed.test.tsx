import * as React from 'react';
import { randomBytes } from 'node:crypto';
import { Platform } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';

import { HAPPIER_CLOUD_ORIGIN } from '@happier-dev/cli-common/happierCloud';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { readDeploymentTargetInspectionV1 } from '@happier-dev/deployments';
import { DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import type { DeploymentEnvironmentReadDetailV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import {
    DEPLOYMENT_BROKER_CREDENTIAL_HTTP_PATH_V1, DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1,
    DeploymentBrokerInspectionInputV1Schema, DeploymentHostedDeployAdmissionInputV1Schema,
    DeploymentHostedTargetLinkInputV1Schema, SignedPrivateBrokerOperationV1Schema,
    type SignedPrivateBrokerOperationV1,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import {
    SignedDeploymentBrokerGrantMutationV1Schema,
    openDeploymentBrokerGrantCredentialV1,
    verifyDeploymentBrokerGrantMutationV1,
} from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';
import { VERCEL_DEPLOYMENT_PLUGIN_ID_V1 } from '@happier-dev/protocol/deployments/vercelDeploymentIdentityV1';
import { SERVER_MONITOR_ADD_ON_PACK_SIZE, type AccountPlanResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import { deriveRecoveryContentKey } from '@/auth/storage/tokenStorage';
import { ProjectRefSelect } from '@/components/projects/ProjectRefSelect';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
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
const { privateDeploymentReview } = await import('./deploymentPresentation');
const { DeploymentPrivateVercelSheet } = await import('./DeploymentPrivateVercelSheet');
const { showDeploymentPlatformTargetSheet } = await import('./DeploymentPlatformTargetSheet');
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

async function openSheet(scenario: string, sourceRevision = 1, mode: 'direct' | 'linked' | 'draft' | 'grant' | 'grant-draft' | 'web' | 'self-hosted-web' = 'direct',
    options?: { paired?: boolean; savedBranch?: string }) {
    const homeId = `srv_${'a'.repeat(32)}`;
    const accountId = 'owner';
    const projectSourceId = 'source-app';
    const recoverySecret = randomBytes(32);
    const token = createAccountTokenForTests(accountId, { currentAccount: true });
    const credentials = options?.paired ? { token, encryption: { ...deriveRecoveryContentKey(recoverySecret),
        contentRoot: encodeBase64(deriveAccountContentRootV2(recoverySecret)) } }
        : { token, secret: encodeBase64(recoverySecret, 'base64url') };
    const cloud = mode === 'grant' || mode === 'grant-draft';
    const draft = mode === 'draft' || mode === 'grant-draft';
    const operatorEnrollment = mode === 'linked' || mode === 'draft';
    const serverId = await homes.addHome({ name: 'Broker Home', serverUrl: cloud ? HAPPIER_CLOUD_ORIGIN : `https://broker-${scenario}.test`,
        serverIdentityId: homeId, accountId, currentAccount: true, accountEncryptionMode: 'e2ee', credentials });
    const currentness = createAccountEncryptionCurrentnessFixtureForCredentials(credentials);
    homes.answer(serverId, 'GET /v1/account/encryption/currentness', { body: cloud
        ? { ...await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret: recoverySecret, homeId, accountId }),
            contentKeyFingerprint: currentness.contentKeyFingerprint } : currentness });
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
        if (draft) {
            homes.answer(serverId, 'GET /v1/deployments/environments', { body: { ok: true, items: [], nextCursor: null } });
            await screen.update(<ModalProvider><DeploymentEnvironmentDraft lifetime={lifetime} sourceId={projectSourceId}
                phone platformAvailable initialTargetKey={`${pluginId}/${runtimeTargetId}`} actions={actions}
                steps={{ onFrame: next => { frames.push(next); }, onExit: () => {} }} onApprovalRequested={() => {}}
                onSaved={() => {}} onDiscard={() => {}} /></ModalProvider>);
            await waitForHomeGovernance(() => expect(frame()?.step).toBe('where'));
        } else {
            await act(async () => showDeploymentPlatformTargetSheet({ name: 'Production', environment: { id: 'environment',
                revision: 1, definition: { kind: 'repository', ...(options?.savedBranch ? { ref: options.savedBranch } : {}) },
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
    if (cloud) return { serverId, screen, account, enrollment, installed, frame, wrappingKey };
    await act(async () => screen.changeTextByTestId('project-deployments.broker.package', JSON.stringify(enrollment)));
    await screen.pressByTestIdAsync(submit);
    return { serverId, screen, account, enrollment, installed, frame, wrappingKey };
}

it.each(['available', 'already linked', 'different branch', 'saved branch', 'paired device',
    'enrollment refused in sheet', 'enrollment refused in draft', 'branch changes in draft'] as const)('checks a Cloud Environment grant before Link (%s)', async scenario => {
    const changesBranch = scenario === 'branch changes in draft';
    const draft = scenario === 'enrollment refused in draft' || changesBranch;
    const rejectEnrollment = scenario === 'enrollment refused in draft' || scenario === 'enrollment refused in sheet';
    const releaseCheck = createDeferred<void>();
    const topicCheck = createDeferred<void>();
    const { serverId, screen, account, enrollment, installed, frame, wrappingKey } = await openSheet('fresh-cloud-grant', 1,
        draft ? 'grant-draft' : 'grant', { paired: scenario === 'paired device', savedBranch: scenario === 'saved branch' ? 'release' : undefined });
    const { providerAccountId, providerProjectId, projectSourceId } = enrollment.target;
    const token = 'synthetic-provider-grant-token';
    const linked = { ok: true, environmentId: 'environment', revision: 2, targetLinkId: 'settled-vercel-link', targetLinkRevision: 1 };
    const associations: Array<ReturnType<typeof DeploymentHostedTargetLinkInputV1Schema.parse>> = [];
    const submissions: Array<ReturnType<typeof SignedDeploymentBrokerGrantMutationV1Schema.parse>> = [];
    const reads: string[] = [];
    const vercelBranch = scenario === 'different branch' || scenario === 'saved branch' ? 'release' : 'main';
    const project = { id: providerProjectId, accountId: providerAccountId, name: 'reviewed-app',
        link: { type: 'github', org: 'example', repo: 'app', repoId: 123,
            productionBranch: vercelBranch } };
    if (scenario === 'already linked') {
        const providerIdentity = { providerAccountId, providerResourceId: providerProjectId, providerEnvironment: 'production' };
        const artifact = await account.createArtifactDocument({
            header: { kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: 'Linked Vercel project' },
            body: JSON.stringify({ providerIdentity }),
        });
        const environment = createDeploymentEnvironmentHeaderV1({ id: 'existing', projectSourceId,
            owner: { kind: 'account', accountId: account.accountId }, serverId: account.serverIdentityId ?? serverId });
        const targetLink = createDeploymentTargetLinkHeaderV1({ id: 'existing-link', environmentId: environment.id,
            machines: [], members: [], targetKind: 'vercel',
            source: { kind: 'plugin', contribution: { pluginId: VERCEL_DEPLOYMENT_PLUGIN_ID_V1, localId: runtimeTargetId } },
            contentArtifactId: artifact.artifactId, contentHeaderVersion: artifact.revision.headerVersion,
            contentBodyVersion: artifact.revision.bodyVersion });
        homes.answer(serverId, 'POST /v1/deployments/targets/list', {
            body: { ok: true, items: [{ environment, targetLink }], nextCursor: null, coverage: 'complete' },
        });
    }
    setRuntimeFetch(async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.hostname !== 'api.vercel.com') return homes.request(input, init);
        expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${token}`);
        expect(init?.method ?? 'GET').toBe('GET');
        reads.push(url.pathname);
        if (url.pathname.endsWith('/projects')) return Response.json({ projects: [project], pagination: { next: null } });
        if (url.pathname.endsWith('/custom-environments')) return Response.json({ environments: [] });
        if (url.pathname === '/v7/deployments') return Response.json({ deployments: [{ uid: 'dpl_production', target: 'production' }] });
        if (url.pathname.startsWith('/v1/integrations')) {
            return Response.json({ repos: [{ id: 123, provider: 'github', namespace: 'example', slug: 'app' }] });
        }
        expect(url.pathname).toBe(`/v9/projects/${providerProjectId}`);
        const checkCount = reads.filter(path => path === url.pathname).length;
        if (changesBranch && checkCount > 1) {
            await (checkCount === 2 ? releaseCheck : topicCheck).promise;
            return Response.json({ ...project, link: { ...project.link, productionBranch: checkCount === 2 ? 'release' : 'topic' } });
        }
        return Response.json(project);
    });
    homes.answer(serverId, 'POST /v1/deployments/environments/environment/targets', { select: input => {
        associations.push(DeploymentHostedTargetLinkInputV1Schema.parse(input));
        expect(JSON.stringify(input)).not.toContain(token);
        return { body: linked };
    } });
    const creates: unknown[] = [];
    if (draft) homes.answer(serverId, 'POST /v1/deployments/environments', { select: input => {
        creates.push(input);
        return { body: { ok: true, environmentId: linked.environmentId, projectSourceId, revision: 1 } };
    } });
    homes.answer(serverId, `POST ${DEPLOYMENT_BROKER_CREDENTIAL_HTTP_PATH_V1}`, { select: async input => {
        expect(associations).toHaveLength(1);
        const association = associations[0].hostedProvider.v;
        const principal = association.credentialPrincipal;
        if (principal?.kind !== 'account' || principal.target.kind !== 'hosted') throw new Error('Expected the new grant reference on Link');
        expect(JSON.stringify(input)).not.toContain(token);
        const signed = SignedDeploymentBrokerGrantMutationV1Schema.parse(input);
        const request = signed.request;
        expect(request.operation).toBe('grant.enroll');
        if (request.operation !== 'grant.enroll') throw new Error('Expected signed grant enrollment');
        expect(request).toMatchObject({
            homeId: enrollment.binding.homeId, brokerId: enrollment.binding.brokerId, accountId: account.accountId,
            ...principal.target.hostedCredential,
            grant: {
                projectSourceId, environmentId: linked.environmentId, targetLinkId: linked.targetLinkId,
                providerIdentity: { providerAccountId, providerResourceId: providerProjectId, providerEnvironment: 'production' },
                repository: { kind: 'github', repository: 'example/app' }, branch: changesBranch ? 'topic' : vercelBranch, operations: ['deploy'],
            },
        });
        expect(await verifyDeploymentBrokerGrantMutationV1(signed, request.signingPublicKey)).toBe(true);
        expect(await openDeploymentBrokerGrantCredentialV1({ keyId: enrollment.wrappingKey.keyId,
            publicKey: wrappingKey.publicKey, privateKey: wrappingKey.secretKey },
        request, request.grant, request.signingPublicKey, request.envelope)).toBe(token);
        submissions.push(signed);
        if (rejectEnrollment && submissions.length === 1) {
            return { status: 403, body: { ok: false, error: 'permission_denied', errorCode: 'permission_denied' } };
        }
        return { body: { ok: true, resourceRevision: request.resourceRevision } };
    } });
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.broker.token'),
            screen.getTextContent()).not.toBeNull());
        expect(screen.findByTestId('project-deployments.broker.package')).toBeNull();
        await act(async () => screen.changeTextByTestId('project-deployments.broker.token', token));
        await screen.pressByTestIdAsync(submit);
        const check = 'project-deployments.platform.check';
        if (!draft) await waitForHomeGovernance(() => {
            expect(reads).toContain(`/v9/projects/${providerProjectId}/custom-environments`);
            expect(screen.findByTestId(check)?.props.disabled, screen.getTextContent()).toBe(false);
        });
        if (!draft) await screen.pressByTestIdAsync(check);
        const link = 'project-deployments.platform.link';
        if (scenario === 'already linked' || scenario === 'different branch') {
            await waitForHomeGovernance(() => {
                expect(reads).toContain(`/v9/projects/${providerProjectId}`);
                expect(screen.findByTestId(scenario === 'already linked' ? 'project-deployments.platform.duplicate'
                    : 'project-deployments.platform.refused') ?? screen.findByTestId(link)).not.toBeNull();
            });
            expect(screen.findByTestId(link)).toBeNull();
            expect(screen.findByTestId(scenario === 'already linked' ? 'project-deployments.platform.duplicate'
                : 'project-deployments.platform.refused')).not.toBeNull();
            if (scenario === 'different branch') expect(screen.getTextContent()).toContain(
                t('projects.deployments.platformLink.brokerPilot.branchDiffers', { branch: 'main', checkedBranch: 'release' }));
            expect(associations).toHaveLength(0);
            expect(submissions).toHaveLength(0);
            return;
        }
        await waitForHomeGovernance(() => {
            expect(reads).toContain(`/v9/projects/${providerProjectId}`);
            if (draft) expect(frame()?.primary.disabled, screen.getTextContent()).toBe(false);
            else expect(screen.findByTestId(link), screen.getTextContent()).not.toBeNull();
        });
        expect(associations).toHaveLength(0);
        expect(submissions).toHaveLength(0);
        if (draft) {
            await act(async () => { void frame()?.press(); });
            await waitForHomeGovernance(() => expect(frame()?.step).toBe('configure'));
            await waitForHomeGovernance(() => expect(frame()?.primary.disabled, screen.getTextContent()).toBe(false));
            if (changesBranch) {
                const changeBranch = async (value: string) => {
                    const picker = screen.findAllByType(ProjectRefSelect)
                        .find(node => node.props.testID === 'project-deployments.draft.ref');
                    expect(picker).toBeDefined();
                    await act(async () => picker!.props.onChange(value));
                };
                const projectReads = () => reads.filter(path => path === `/v9/projects/${providerProjectId}`);
                await changeBranch('release');
                expect(frame()?.primary.disabled).toBe(true);
                await waitForHomeGovernance(() => expect(projectReads()).toHaveLength(2));
                await changeBranch('topic');
                await act(async () => releaseCheck.resolve());
                await waitForHomeGovernance(() => expect(projectReads()).toHaveLength(3));
                expect(frame()?.primary.disabled).toBe(true);
                expect(creates).toHaveLength(0);
                expect(associations).toHaveLength(0);
                await act(async () => topicCheck.resolve());
                await waitForHomeGovernance(() => expect(frame()?.primary.disabled, screen.getTextContent()).toBe(false));
            }
            await act(async () => { void frame()?.press(); });
        } else {
            await screen.pressByTestIdAsync(link);
        }
        if (scenario === 'paired device') {
            await waitForHomeGovernance(() => expect(screen.root.findAllByType(SurfaceStateCard)
                .some(card => card.props.diagnosticCode === 'broker_signer_unavailable')).toBe(true));
            expect(associations).toHaveLength(0);
            expect(submissions).toHaveLength(0);
            return;
        }
        await waitForHomeGovernance(() => expect(submissions).toHaveLength(1));
        if (rejectEnrollment) {
            const noticeId = 'project-deployments.platform.enrollmentRefused';
            const notice = await waitForHomeGovernance(() => {
                const card = screen.root.findAllByType(SurfaceStateCard).find(card => card.props.testID === noticeId);
                expect(card?.props.diagnosticCode, screen.getTextContent()).toBe('permission_denied');
                expect(card?.props.action?.label).toBe(t('common.retry'));
                expect(card?.props.title).toContain('reviewed-app');
                return card!;
            });
            expect(associations).toHaveLength(1);
            await act(async () => { void notice.props.action.onPress(); });
            await waitForHomeGovernance(() => expect(submissions).toHaveLength(2));
            expect(submissions[1]).toEqual(submissions[0]);
            expect(associations).toHaveLength(1);
            expect(creates).toHaveLength(draft ? 1 : 0);
        }
    } finally {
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
    const linked = { ok: true, environmentId: 'environment', revision: 2, targetLinkId: 'vercel-link', targetLinkRevision: 1 };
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
        links.push(DeploymentHostedTargetLinkInputV1Schema.parse(input));
        return { body: linked };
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
        await waitForHomeGovernance(() => expect(links).toEqual([expect.objectContaining({ hostedProvider: { t: 'plain', v: ready.provider } })]));
        if (mode === 'draft') return;

        const provider = links[0].hostedProvider.v;
        const principal = provider.credentialPrincipal;
        if (principal?.kind !== 'account' || principal.target.kind !== 'hosted') throw new Error('Missing private Broker custody on linked target');
        const { hostedCredential } = principal.target;
        const { environmentId, targetLinkId, targetLinkRevision } = linked;
        const projectSourceId = enrollment.target.projectSourceId;
        const environmentPath = `/v1/deployments/environments/${environmentId}`;
        const detail = createDeploymentEnvironmentDetailV1();
        homes.answer(serverId, `GET ${environmentPath}`, { body: { ok: true,
            environment: { ...detail.environment, id: environmentId, projectSourceId, controllerMachineId: null },
            targetLinks: detail.targetLinks.map(item => item.targetLink),
        } });
        const deployed: Array<ReturnType<typeof DeploymentHostedDeployAdmissionInputV1Schema.parse>> = [];
        const receipt = { ok: true, environmentId, revision: 3, deploymentId: 'deployment', deploymentRevision: 1, state: 'queued' };
        homes.answer(serverId, `POST ${environmentPath}/deploy`, { select: input => {
            deployed.push(DeploymentHostedDeployAdmissionInputV1Schema.parse(input));
            return { body: receipt };
        } });
        const actions = createDeploymentActions(account.accountLifetime, projectSourceId);
        await expect(actions.deploy({ environmentId, targetLinkId, hostedCredential, branch: 'main', ...privateDeploymentReview({
            environmentId, projectSourceId, targetLinkId, expectedTargetLinkRevision: targetLinkRevision, hostedCredential, provider,
        }, { operation: 'vercel.deploy', branch: 'main' }) }, { confirmed: true })).resolves.toEqual(receipt);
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
