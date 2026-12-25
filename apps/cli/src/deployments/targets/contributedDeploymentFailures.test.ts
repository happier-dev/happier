import { afterEach, expect, it, vi } from 'vitest';
import * as installationStore from '@/daemon/identity/store';
import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';
import { createContributedDeploymentTargetForHost } from './contributedDeploymentTargetForHost';
import { createContributedDomainActionsForHost } from './contributedDomainActionsForHost';
import { createDeploymentTargetRoleAdmissionFixture } from './deploymentTargetRoleAdmission.testkit';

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
    const writeTransition = vi.fn(async () => ({
        ok: true as const,
        environmentId: fixture.state.environment.environment.id,
        revision: fixture.state.environment.environment.revision,
        deploymentId: receipt.deployment.id,
        deploymentRevision: receipt.deployment.revision + 1,
        state: 'outcome_unknown' as const,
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
});
