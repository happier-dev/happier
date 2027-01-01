import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { readDeploymentTargetLinkForHost } from '../readTargetLinkForHost';
import { DeploymentPlatformContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import * as installationStore from '@/daemon/identity/store';
import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';
import { createContributedDeploymentTargetForHost } from './contributedDeploymentTargetForHost';
import { createContributedDomainActionsForHost } from './contributedDomainActionsForHost';
import { createDeploymentTargetRoleAdmissionFixture } from './deploymentTargetRoleAdmission.testkit';
import * as deploymentPaths from './ownServer/paths';

afterEach(() => { vi.restoreAllMocks(); });

const unavailable = async (): Promise<never> => { throw new TypeError('Storage reader failed'); };
const base = { serverId: 'home', machineId: 'machine', serverHttpBaseUrl: 'https://home.test',
    credentials: { token: 'test-token', encryption: null }, readEnvironment: unavailable,
    readEnvironmentMetadata: unavailable, readReceipt: unavailable };
const target = createContributedDeploymentTargetForHost({ ...base, resolveRequesterIdentity: unavailable,
    readTargetLink: unavailable, readPreparedDeploymentContent: unavailable,
    assertCurrent: unavailable, createCandidate: unavailable, writeTransition: unavailable });

it('keeps uncoded log preparation errors in the shared Action vocabulary', async () => {
    await expect(target.prepareLogs({ context: {}, input: { kind: 'build', serverId: 'home',
        environmentId: 'environment', deploymentId: 'deployment' } }))
        .resolves.toMatchObject({ ok: false, errorCode: 'action_failed' });
});

it.each(['verify', 'remove'])('keeps a Domain %s storage preflight failure out of uncertain outcomes', async operation => {
    const domains = createContributedDomainActionsForHost({ ...base, target, storage: unavailable,
        dispatch: unavailable, readInstallation: unavailable, open: unavailable, createContent: unavailable,
        persistPreparedContent: unavailable, headers: unavailable, artifacts: { readForUpdate: unavailable } });
    await expect(domains.execute(`deployments.domains.${operation}`, { serverId: 'home',
        environmentId: 'environment', domainId: 'domain', expectedRevision: 1, expectedDomainRevision: 1, requestKey: 'test' },
    { hostReviewedChild: { preparedChildren: [{ role: `domains.${operation}`,
        action: { pluginId: 'fixture', localId: operation }, input: { domainId: 'domain' } }],
    invoke: unavailable } })).resolves.toMatchObject({ ok: false, errorCode: 'action_failed' });
});

it('falls back to result.details when classifying non-PluginError observation failures so machine_offline retries', async () => {
    const fixture = createDeploymentTargetRoleAdmissionFixture('observe');
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'custody-account' })).toString('base64url')}.signature`;
    const account = { service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' }, accountId: 'profile' };
    const credentialPrincipal = {
        kind: 'account' as const,
        accountId: 'custody-account',
        purpose: { consumer: { pluginId: 'happier.deploy.vercel', localId: 'observe' }, purpose: 'deploy.manage' },
        target: { kind: 'account' as const, account },
    };
    const linkRow = fixture.state.environment.targetLinks[0]!;
    linkRow.targetLink = {
        ...linkRow.targetLink,
        targetKind: 'vercel',
        source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.vercel', localId: 'runtime' } },
    };
    linkRow.content = {
        ...linkRow.content,
        credentialPrincipal,
    };
    const receipt = fixture.state.receipt;
    receipt.deployment.state = 'running';
    receipt.deployment.targetLinkId = linkRow.targetLink.id;
    receipt.content.platform = {
        ...receipt.content.platform!,
        credentialPrincipal,
        observation: {
            v: 1,
            state: 'running',
            providerDeploymentId: 'dpl_running_1',
            observedAtMs: 1000,
        },
    };
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
        version: 1,
        installationId: 'installation-controller',
        publicKey: 'pk',
        privateKey: 'sk',
        createdAt: 1,
    });
    const writeTransition = vi.fn<Parameters<typeof createContributedDeploymentTargetForHost>[0]['writeTransition']>(async request => ({
        ok: true as const,
        environmentId: fixture.state.environment.environment.id,
        revision: fixture.state.environment.environment.revision,
        deploymentId: receipt.deployment.id,
        deploymentRevision: receipt.deployment.revision + 1,
        state: request.state,
    }));
    const contributes = getResolvedContributionRegistry();
    const lease = {
        registry: { contributes },
        release: vi.fn(),
    };
    const observeTarget = createContributedDeploymentTargetForHost({
        serverId: 'home',
        machineId: 'controller',
        serverHttpBaseUrl: 'https://home.test',
        credentials: { token, encryption: null },
        readEnvironment: async () => fixture.state.environment,
        readEnvironmentMetadata: unavailable,
        readTargetLink: unavailable,
        readReceipt: async () => receipt,
        readPreparedDeploymentContent: unavailable,
        assertCurrent: async () => {},
        resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
        acquirePluginRuntimeRegistryLease: () => lease as never,
        createCandidate: unavailable,
        writeTransition,
    });

    const prepared = await observeTarget.prepareObservation({
        input: {
            serverId: 'home',
            environmentId: fixture.state.environment.environment.id,
            deploymentId: receipt.deployment.id,
        },
        context: {},
    });
    expect('executeAdmittedAction' in prepared, JSON.stringify(prepared)).toBe(true);
    if (!('executeAdmittedAction' in prepared)) throw new Error('Expected prepared observation');

    // The Action owner hands a child to its host only once its input is known.
    const withInput = (children: typeof prepared.children) => children.map(child => {
        if (child.input === undefined) throw new Error('Expected the prepared child input');
        return { ...child, input: child.input };
    });

    // These observations answer from their reviewed child; the generic Action body is never reached.
    const admitted = { actionId: 'deployments.receipts.get' as const, input: {}, execute: unavailable };
    const offlineFailure = {
        ok: false as const,
        errorCode: 'target_unavailable',
        error: 'target_unavailable',
        details: { reason: 'machine_offline' },
    };
    const outcome = await prepared.executeAdmittedAction!({
        ...admitted,
        context: {
            hostReviewedChild: {
                preparedChildren: withInput(prepared.children),
                invoke: async () => offlineFailure,
            },
        },
    });
    expect(outcome).toEqual(offlineFailure);

    // The read changed nothing: an answer Happier can't match says so, and the running receipt stays as it is.
    const input = { serverId: 'home', environmentId: fixture.state.environment.environment.id,
        targetLinkId: linkRow.targetLink.id, deploymentId: receipt.deployment.id };
    const live = await observeTarget.prepareLiveObservation({ input, context: {} });
    if (!('executeAdmittedAction' in live)) throw new Error(JSON.stringify(live));
    for (const observation of [prepared, live]) for (const result of [{ odd: true },
        { v: 1, state: 'running', providerDeploymentId: 'dpl_another', observedAtMs: 1001 }]) {
        await expect(observation.executeAdmittedAction!({ ...admitted, context: { hostReviewedChild: {
            preparedChildren: withInput(observation.children), invoke: async () => ({ ok: true, result }) } } }))
            .resolves.toMatchObject({ ok: false, errorCode: 'provider_response_invalid' });
    }
    expect(writeTransition).not.toHaveBeenCalled();

    // A running receipt that never got the platform's id may be a lost answer, and keeps saying so.
    delete receipt.content.platform!.observation.providerDeploymentId;
    await expect(observeTarget.prepareObservation({ input: { serverId: 'home',
        environmentId: fixture.state.environment.environment.id, deploymentId: receipt.deployment.id }, context: {} }))
        .resolves.toMatchObject({ ok: false, errorCode: 'outcome_unknown' });

    receipt.deployment.state = 'outcome_unknown';
    receipt.deployment.operation = 'deploy';
    receipt.content.platform!.observation.state = 'outcome_unknown';
    const recovery = await observeTarget.prepareObservation({ input, context: {} });
    if (!('executeAdmittedAction' in recovery)) throw new Error(JSON.stringify(recovery));
    const observation = { v: 1, state: 'succeeded', observedAtMs: 1002, providerDeploymentId: 'dpl_recovered',
        urls: ['https://recovered.vercel.app'] };
    await expect(recovery.executeAdmittedAction!({ ...admitted, context: { hostReviewedChild: {
        preparedChildren: withInput(recovery.children),
        invoke: async child => {
            expect(child.role).toBe('observe');
            expect(child.input).toMatchObject({ actionOperationId: receipt.deployment.actionOperationId, operation: 'deploy' });
            expect(child.input).not.toHaveProperty('providerDeploymentId');
            return { ok: true, result: observation };
        },
    } } })).resolves.toMatchObject({ ok: true, result: { state: 'succeeded' } });
    expect(writeTransition).toHaveBeenCalledWith(expect.objectContaining({ state: 'succeeded',
        content: expect.objectContaining({ platform: expect.objectContaining({ observation: expect.objectContaining(observation) }) }) }));
});


it.each([
    { provider: 'published', state: 'succeeded' },
    { provider: 'absent', state: 'cancelled' },
    { provider: 'unreachable', state: 'outcome_unknown' },
] as const)('settles Stop from an exact Pages observation when the provider is $provider', async ({ provider, state }) => {
    const { environment, receipt } = createDeploymentTargetRoleAdmissionFixture('observe').state;
    const linkRow = environment.targetLinks[0]!;
    linkRow.targetLink = { ...linkRow.targetLink, targetKind: 'cloudflare-pages',
        source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.cloudflare', localId: 'pages' } } };
    environment.environment = { ...environment.environment, runtimeTargetLinkId: linkRow.targetLink.id };
    receipt.deployment = { ...receipt.deployment, state: 'running', operation: 'deploy', targetLinkId: linkRow.targetLink.id };
    const exactId = 'pages-deploy-exact';
    receipt.content.platform!.observation = { v: 1, state: 'running', observedAtMs: 1, providerDeploymentId: exactId };
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
        version: 1, installationId: 'installation-controller', publicKey: 'pk', privateKey: 'sk', createdAt: 1,
    });
    const outcome = { ok: true as const, environmentId: environment.environment.id, revision: environment.environment.revision,
        deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision + 1, state: 'outcome_unknown' as const };
    const writeTransition = vi.fn<Parameters<typeof createContributedDeploymentTargetForHost>[0]['writeTransition']>(
        async input => ({ ...outcome, deploymentRevision: input.expectedRevision + 1, state: input.state }));
    const stopTarget = createContributedDeploymentTargetForHost({
        ...base, machineId: 'controller', readEnvironment: async () => environment,
        readEnvironmentMetadata: async () => ({ ok: true, environment: environment.environment, targetLinks: [linkRow.targetLink] }),
        readReceipt: async () => receipt, resolveRequesterIdentity: unavailable,
        readTargetLink: unavailable, readPreparedDeploymentContent: unavailable, assertCurrent: async () => {}, createCandidate: unavailable,
        acquirePluginRuntimeRegistryLease: async () => ({ registry: { contributes: getResolvedContributionRegistry() }, release() {} }) as never,
        writeTransition,
    });
    const input = { serverId: 'home', environmentId: outcome.environmentId, deploymentId: outcome.deploymentId,
        expectedReceiptRevision: receipt.deployment.revision };
    const plan = await stopTarget.prepareCancellation({ input, context: {}, readReceiptHeader: async () => receipt.deployment,
        openReceipt: async () => receipt, stop: async () => ({ accepted: true, result: outcome }) });
    expect(plan).toHaveProperty('executeAdmittedAction');
    if (!plan || !('executeAdmittedAction' in plan)) throw new Error('Expected Stop to prepare the existing Pages Observe role');
    const result = await plan.executeAdmittedAction!({ actionId: 'deployments.cancel', input, execute: unavailable, context: {
        hostReviewedChild: { invoke: async child => {
            expect(child.role).toBe('observe');
            expect(child.input).toMatchObject({ providerDeploymentId: exactId, expectedDeploymentRevision: outcome.deploymentRevision });
            if (provider === 'published') return { ok: true, result: { v: 1, state: 'succeeded', observedAtMs: 2, providerDeploymentId: exactId } };
            return { ok: false, errorCode: 'deployment_unavailable', error: 'deployment_unavailable',
                failureCause: { phase: 'deployment.provider.observe', errorClass: 'Error', errorCode: null, httpStatus: provider === 'absent' ? 404 : 503 } };
        } },
    } });
    if (provider === 'unreachable') {
        expect(writeTransition).not.toHaveBeenCalled();
        expect(result).toMatchObject({ ok: false, errorCode: 'deployment_unavailable' });
    } else {
        expect(result).toMatchObject({ ok: true, result: { state } });
        expect(writeTransition).toHaveBeenCalledWith(expect.objectContaining({ state, expectedRevision: outcome.deploymentRevision }));
    }
});


it.each(['account', 'team'] as const)('settles an accepted Stop while the Pages build is still running for %s content', async ownerKind => {
    const account = { service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' }, accountId: 'profile' };
    const { environment, receipt } = createDeploymentTargetRoleAdmissionFixture('uploadDeploy', {
        target: { kind: 'account', account },
    }).state;
    const linkRow = environment.targetLinks[0]!;
    const environmentId = environment.environment.id;
    linkRow.targetLink = { ...linkRow.targetLink, environmentId, targetKind: 'cloudflare-pages',
        source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.cloudflare', localId: 'pages' } } };
    environment.environment = {
        ...environment.environment,
        ...(ownerKind === 'team' ? { owner: { kind: 'team' as const, teamId: 'team' }, createdByAccountId: 'environment-author' } : {}),
        runtimeTargetLinkId: linkRow.targetLink.id,
    };
    const providerIdentity = { providerAccountId: 'workspace', providerResourceId: 'project', providerEnvironment: 'production' };
    const providerEnvironment = { kind: 'native' as const, selection: { kind: 'production' } };
    const credentialPrincipal = { kind: 'account' as const, accountId: 'custody-account', target: { kind: 'account' as const, account },
        purpose: { consumer: { pluginId: 'happier.deploy.cloudflare', localId: 'pages-upload-deploy' }, purpose: 'deploy.manage' } };
    linkRow.content = { ...linkRow.content, credentialPrincipal, providerIdentity, providerEnvironment };
    const content = DeploymentPlatformContentV1Schema.parse(receipt.content);
    receipt.content = { ...content, sourceMethod: 'upload', platform: { ...content.platform,
        credentialPrincipal, providerIdentity, providerEnvironment } };
    const { deployment } = receipt;
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'custody-account' })).toString('base64url')}.signature`;
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
        version: 1, installationId: 'installation-controller', publicKey: 'pk', privateKey: 'sk', createdAt: 1,
    });
    const deploymentRoot = await mkdtemp(join(tmpdir(), 'happier-pages-stop-'));
    try {
        vi.spyOn(deploymentPaths, 'resolveOwnServerDeploymentIdentityForHost').mockResolvedValue({
            homeServerIdentityId: 'home', environmentId, environmentInstanceId: 'instance', deploymentRoot, projectName: 'project',
        });
        const initial = { ok: true as const, environmentId, revision: environment.environment.revision,
            deploymentId: deployment.id, deploymentRevision: deployment.revision, state: 'queued' as const };
        let current = deployment;
        const writeTransition = vi.fn<Parameters<typeof createContributedDeploymentTargetForHost>[0]['writeTransition']>(async input => {
            current = { ...current, revision: input.expectedRevision + 1, state: input.state };
            return { ...initial, deploymentRevision: current.revision, state: input.state };
        });
        const stop = new AbortController();
        const controller = createContributedDeploymentTargetForHost({ ...base, machineId: 'controller',
            credentials: { token, encryption: null }, readEnvironment: async () => environment,
            readReceipt: async () => receipt,
            readTargetLink: async (targetLink, context, targetEnvironment) => {
                const artifact = {
                    artifactId: targetLink.contentArtifactId!,
                    revision: { headerVersion: targetLink.contentHeaderVersion, bodyVersion: targetLink.contentBodyVersion },
                    header: { kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: 'Pages', environmentId },
                    body: JSON.stringify(linkRow.content),
                    encryptionMode: 'e2ee' as const,
                    ...(ownerKind === 'account' ? { authoredBy: 'account' as const } : {}),
                };
                const opened = readDeploymentTargetLinkForHost(targetLink, artifact, context, targetEnvironment);
                if (!opened.ok) throw new Error(opened.error);
                return { targetLink, content: opened.content };
            },
            readPreparedDeploymentContent: async () => ({ ok: true, content: receipt.content }),
            assertCurrent: async () => {}, resolveRequesterIdentity: unavailable, createCandidate: unavailable,
            acquirePluginRuntimeRegistryLease: async () => ({ registry: { contributes: getResolvedContributionRegistry() }, release() {} }) as never,
            watchDeploymentStop: () => ({ signal: stop.signal, refresh: async () => {},
                stoppedReceipt: () => stop.signal.aborted ? current : undefined, close: async () => {} }),
            writeTransition,
        });
        const result = await controller.execute({ actionId: 'deployments.deploy', receipt: initial,
            input: { serverId: 'home', environmentId, targetLinkId: linkRow.targetLink.id, expectedRevision: initial.revision,
                expectedTargetLinkRevision: linkRow.targetLink.revision, requestKey: deployment.requestKey,
                contentArtifactId: deployment.contentArtifactId!, contentHeaderVersion: deployment.contentHeaderVersion!,
                contentBodyVersion: deployment.contentBodyVersion! },
            context: { authority: 'account_automation', runtimeAccountId: 'custody-account',
                operationAcceptance: { actionId: 'deployments.deploy', operationId: deployment.actionOperationId, accept() {} },
                hostReviewedChild: { invoke: async child => {
                    const services = child.invocationServices;
                    if (!services?.deploymentUploadPhase) throw new Error('Expected the build phase publisher');
                    await services.deploymentUploadPhase('source');
                    await services.deploymentUploadPhase('build');
                    // Home recorded Stop against the revision shown with the running build.
                    current = { ...current, revision: current.revision + 1, cancelRequestedAtMs: 2, state: 'outcome_unknown' };
                    stop.abort();
                    if (!services.deploymentBuildSignal?.aborted) throw new Error('Expected Stop to reach the build process');
                    return { ok: false, errorCode: 'cloudflare_pages_build_failed', error: 'cloudflare_pages_build_failed',
                        failureCause: { phase: 'deployment.cloudflare.build', errorClass: 'Error', errorCode: null, httpStatus: null } };
                } } },
        }, { environment: environment.environment, link: linkRow.targetLink, receipt });
        expect(result).toMatchObject({ ok: true, state: 'cancelled' });
        expect(writeTransition).toHaveBeenLastCalledWith(expect.objectContaining({ expectedRevision: deployment.revision + 3,
            content: expect.objectContaining({ steps: expect.arrayContaining([expect.objectContaining({ id: 'build', state: 'cancelled' })]) }) }));
    } finally { await rm(deploymentRoot, { recursive: true, force: true }); }
});
