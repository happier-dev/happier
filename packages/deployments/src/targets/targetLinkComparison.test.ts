import { expect, it, vi } from 'vitest';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createDeploymentTargetLinkHeaderV1, createDeploymentTargetLinksListResultV1 } from '@happier-dev/deployments/testing/v1';
import type { PluginPortableReleaseManifestV1 } from '@happier-dev/protocol/plugins/availability';
import {
    checkDeploymentTargetV1,
    findExistingDeploymentTargetLinkV1,
    findExistingNativeComposeTargetLinkV1,
} from './targetLinkComparison.js';

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

it('recognizes the exact linked native Compose project across pages and ignores other engines and installations', async () => {
    const environment = createDeploymentEnvironmentHeaderV1();
    const links = ['other-engine', 'other-installation', 'original'].map(id => createDeploymentTargetLinkHeaderV1({ id,
        members: [{ machineId: 'machine-a', installationId: id === 'other-installation' ? 'retired-installation' : 'installation-a', state: 'active' }] }));
    const origin = { projectName: 'production', dockerEndpoint: 'engine', workingDirectory: '/project', capture: { installationId: 'installation-a' } };
    const found = await findExistingNativeComposeTargetLinkV1({ machineId: 'machine-a', origin }, {
        list: async (_selection, cursor) => createDeploymentTargetLinksListResultV1({ items: (cursor ? links.slice(2) : links.slice(0, 2))
            .map(targetLink => ({ environment: { ...environment, runtimeTargetLinkId: targetLink.id }, targetLink })), nextCursor: cursor ? null : 'next' }),
        artifact: async link => ({ artifactId: link.contentArtifactId, revision: { headerVersion: 1, bodyVersion: 1 },
            header: { kind: 'deployment-target-link.v1', title: '' }, body: JSON.stringify({ nativeOrigin: {
                ...origin, dockerEndpoint: link.id === 'other-engine' ? 'different-engine' : origin.dockerEndpoint,
            } }) }),
    });
    expect(found).toMatchObject({ environment: { id: environment.id }, targetLink: { id: 'original' } });
});

it('fetches per-page candidate artifacts concurrently, preserves deterministic match order, and short-circuits subsequent pages', async () => {
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'env-1' });
    const replaced = createDeploymentTargetLinkHeaderV1({ id: 'replaced', environmentId: environment.id });
    const first = createDeploymentTargetLinkHeaderV1({ id: 'first', environmentId: environment.id });
    const second = createDeploymentTargetLinkHeaderV1({ id: 'second', environmentId: environment.id });
    const gates = new Map([
        ['first', deferred<void>()],
        ['second', deferred<void>()],
    ]);
    let inFlight = 0;
    let maxInFlight = 0;
    const list = vi.fn(async (_selection, cursor?: string) => createDeploymentTargetLinksListResultV1({
        items: cursor ? [] : [replaced, first, second].map(targetLink => ({ environment, targetLink })),
        nextCursor: cursor ? null : 'page-2',
    }));
    const providerIdentity = { providerAccountId: 'acct-1', providerResourceId: 'res-1', providerEnvironment: 'prod' };
    const promise = findExistingDeploymentTargetLinkV1({
        serverId: environment.serverId,
        environmentId: 'env-1',
        replacesLinkId: 'replaced',
        source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.vercel', localId: 'vercel' } },
        targetKind: 'vercel',
        provider: { providerIdentity },
    }, {
        list,
        artifact: async link => {
            inFlight++;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await gates.get(link.id)!.promise;
            inFlight--;
            return {
                artifactId: link.contentArtifactId,
                revision: { headerVersion: 1, bodyVersion: 1 },
                header: { kind: 'deployment-target-link.v1', title: '' },
                body: JSON.stringify({ providerIdentity }),
            };
        },
    });
    await vi.waitFor(() => expect(maxInFlight).toBe(2));
    // Resolve second before first to verify deterministic page order (first wins).
    gates.get('second')!.resolve();
    gates.get('first')!.resolve();
    const match = await promise;
    expect(match).toMatchObject({ ok: false, error: 'provider_scope_already_linked', targetLinkId: 'first' });
    expect(list).toHaveBeenCalledTimes(1);
});

it('fetches native Compose candidate artifacts concurrently per page and preserves deterministic match order', async () => {
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'env-native' });
    const first = createDeploymentTargetLinkHeaderV1({ id: 'native-1', environmentId: environment.id,
        members: [{ machineId: 'machine-a', installationId: 'inst-a', state: 'active' }] });
    const second = createDeploymentTargetLinkHeaderV1({ id: 'native-2', environmentId: environment.id,
        members: [{ machineId: 'machine-a', installationId: 'inst-a', state: 'active' }] });
    const gates = new Map([['native-1', deferred<void>()], ['native-2', deferred<void>()]]);
    let inFlight = 0;
    let maxInFlight = 0;
    const origin = { projectName: 'shop', dockerEndpoint: 'default', workingDirectory: '/shop', capture: { installationId: 'inst-a' } };
    const promise = findExistingNativeComposeTargetLinkV1({ machineId: 'machine-a', origin }, {
        list: async () => createDeploymentTargetLinksListResultV1({
            items: [first, second].map(targetLink => ({ environment: { ...environment, runtimeTargetLinkId: targetLink.id }, targetLink })),
            nextCursor: null,
        }),
        artifact: async link => {
            inFlight++;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await gates.get(link.id)!.promise;
            inFlight--;
            return {
                artifactId: link.contentArtifactId,
                revision: { headerVersion: 1, bodyVersion: 1 },
                header: { kind: 'deployment-target-link.v1', title: '' },
                body: JSON.stringify({ nativeOrigin: origin }),
            };
        },
    });
    await vi.waitFor(() => expect(maxInFlight).toBe(2));
    gates.get('native-2')!.resolve();
    gates.get('native-1')!.resolve();
    const match = await promise;
    expect(match).toMatchObject({ targetLink: { id: 'native-1' } });
});

it('overlaps readSource, readEnvironment, and readTarget concurrently in checkDeploymentTargetV1', async () => {
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'env-check', projectSourceId: 'source-1' });
    const sourceGate = deferred<void>();
    const envGate = deferred<void>();
    const targetGate = deferred<void>();
    let inFlight = 0;
    let maxInFlight = 0;
    const service = { pluginId: 'happier.deploy.vercel', localId: 'vercel' };
    const manifest = {
        id: 'happier.deploy.vercel',
        hostAccess: {
            required: [{
                id: 'manage',
                capability: 'connectedAccounts',
                scope: { operations: ['use'], serviceRefs: ['vercel'] },
            }],
            optional: [],
        },
        contributes: {
            actions: [{
                id: 'inspect',
                connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'manage' }],
                hostAccess: ['manage'],
            }],
        },
    } as unknown as PluginPortableReleaseManifestV1;
    const promise = checkDeploymentTargetV1({
        serverId: environment.serverId,
        projectSourceId: 'source-1',
        environmentId: 'env-check',
        targetKind: 'vercel',
        source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.vercel', localId: 'vercel' } },
        credentialRef: { service, accountId: 'acct-1' },
        fields: {},
    }, {
        accountId: 'owner',
        async assertCurrent() {},
        async readSource() {
            inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
            await sourceGate.promise;
            inFlight--;
            return { ok: true, canManage: true, source: { id: 'source-1', revision: 1, name: 'App',
                owner: { kind: 'account', accountId: 'owner' }, audience: [], createdByAccountId: 'owner' } };
        },
        async readEnvironment() {
            inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
            await envGate.promise;
            inFlight--;
            return { ok: true, environment, targetLinks: [] };
        },
        async readTarget() {
            inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
            await targetGate.promise;
            inFlight--;
            return {
                target: {
                    role: 'runtime',
                    targetKind: 'vercel',
                    title: 'Vercel',
                    source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.vercel', localId: 'vercel' } },
                    actions: { inspect: { kind: 'plugin', actionId: 'happier.deploy.vercel/actions/inspect' } },
                } as never,
                manifests: [{ manifest }],
            };
        },
        async inspect() {
            return { ok: true, result: {
                providerIdentity: { providerAccountId: 'a', providerResourceId: 'b', providerEnvironment: 'prod' },
                providerEnvironment: { kind: 'native', selection: {} },
                credentialPrincipal: { kind: 'account', accountId: 'owner',
                    purpose: { consumer: { pluginId: 'happier.deploy.vercel', localId: 'inspect' }, purpose: 'manage' },
                    target: { kind: 'account', account: { service, accountId: 'acct-1' } } },
            } };
        },
        async list() { return createDeploymentTargetLinksListResultV1({ items: [], nextCursor: null }); },
        async artifact() { return null; },
    });
    await vi.waitFor(() => expect(maxInFlight).toBe(3));
    sourceGate.resolve();
    envGate.resolve();
    targetGate.resolve();
    const result = await promise;
    expect(result).toMatchObject({ kind: 'ready' });
});

it('preserves source refusal over a faster readTarget rejection in checkDeploymentTargetV1', async () => {
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'env-precedence', projectSourceId: 'source-1' });
    const sourceGate = deferred<void>();
    const service = { pluginId: 'happier.deploy.vercel', localId: 'vercel' };
    const promise = checkDeploymentTargetV1({
        serverId: environment.serverId,
        projectSourceId: 'source-1',
        environmentId: 'env-precedence',
        targetKind: 'vercel',
        source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.vercel', localId: 'vercel' } },
        credentialRef: { service, accountId: 'acct-1' },
        fields: {},
    }, {
        accountId: 'owner',
        async assertCurrent() {},
        async readSource() {
            await sourceGate.promise;
            return { ok: false, errorCode: 'source_unavailable', error: 'source_unavailable' };
        },
        async readEnvironment() {
            return { ok: true, environment, targetLinks: [] };
        },
        async readTarget() {
            throw new Error('target_catalog_exploded');
        },
        async inspect() { throw new Error('must not inspect'); },
        async list() { return createDeploymentTargetLinksListResultV1({ items: [], nextCursor: null }); },
        async artifact() { return null; },
    });
    sourceGate.resolve();
    await expect(promise).resolves.toMatchObject({ ok: false, errorCode: 'deployment_content_unavailable' });
});

it('returns an earlier candidate match even if a later candidate artifact fetch rejects faster', async () => {
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'env-order' });
    const first = createDeploymentTargetLinkHeaderV1({ id: 'first', environmentId: environment.id });
    const second = createDeploymentTargetLinkHeaderV1({ id: 'second', environmentId: environment.id });
    const firstGate = deferred<void>();
    const providerIdentity = { providerAccountId: 'acct-1', providerResourceId: 'res-1', providerEnvironment: 'prod' };
    const promise = findExistingDeploymentTargetLinkV1({
        serverId: environment.serverId,
        source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.vercel', localId: 'vercel' } },
        targetKind: 'vercel',
        provider: { providerIdentity },
    }, {
        list: async () => createDeploymentTargetLinksListResultV1({
            items: [first, second].map(targetLink => ({ environment, targetLink })),
            nextCursor: null,
        }),
        artifact: async link => {
            if (link.id === 'second') throw new Error('second_artifact_failed');
            await firstGate.promise;
            return {
                artifactId: link.contentArtifactId,
                revision: { headerVersion: 1, bodyVersion: 1 },
                header: { kind: 'deployment-target-link.v1', title: '' },
                body: JSON.stringify({ providerIdentity }),
            };
        },
    });
    firstGate.resolve();
    await expect(promise).resolves.toMatchObject({ ok: false, error: 'provider_scope_already_linked', targetLinkId: 'first' });
});

it('batches candidate artifact reads via reads.artifacts when provided for both provider and native link comparisons', async () => {
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'env-batch' });
    const first = createDeploymentTargetLinkHeaderV1({ id: 'first', environmentId: environment.id,
        contentArtifactId: 'artifact-first',
        members: [{ machineId: 'machine-a', installationId: 'inst-a', state: 'active' }] });
    const second = createDeploymentTargetLinkHeaderV1({ id: 'second', environmentId: environment.id,
        contentArtifactId: 'artifact-second',
        members: [{ machineId: 'machine-a', installationId: 'inst-a', state: 'active' }] });
    const providerIdentity = { providerAccountId: 'acct-1', providerResourceId: 'res-1', providerEnvironment: 'prod' };
    const singleArtifact = vi.fn(async () => { throw new Error('must not call single artifact when batch artifacts is provided'); });
    const batchArtifacts = vi.fn(async (links: readonly typeof first[]) => links.map((link, index) => index === 0
        ? {
            status: 'fulfilled' as const,
            value: {
                artifactId: link.contentArtifactId,
                revision: { headerVersion: 1, bodyVersion: 1 },
                header: { kind: 'deployment-target-link.v1', title: '' },
                body: JSON.stringify({ providerIdentity }),
            },
        }
        : { status: 'rejected' as const, reason: new Error('later_candidate_failed') }));

    const providerMatch = await findExistingDeploymentTargetLinkV1({
        serverId: environment.serverId,
        source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.vercel', localId: 'vercel' } },
        targetKind: 'vercel',
        provider: { providerIdentity },
    }, {
        list: async () => createDeploymentTargetLinksListResultV1({
            items: [first, second].map(targetLink => ({ environment, targetLink })),
            nextCursor: null,
        }),
        artifact: singleArtifact,
        artifacts: batchArtifacts,
    });
    expect(providerMatch).toMatchObject({ ok: false, error: 'provider_scope_already_linked', targetLinkId: 'first' });
    expect(batchArtifacts).toHaveBeenCalledTimes(1);
    expect(batchArtifacts).toHaveBeenCalledWith([first, second]);
    expect(singleArtifact).not.toHaveBeenCalled();

    const origin = { projectName: 'shop', dockerEndpoint: 'default', workingDirectory: '/shop', capture: { installationId: 'inst-a' } };
    const nativeBatch = vi.fn(async (links: readonly typeof first[]) => links.map((link, index) => ({
        status: 'fulfilled' as const,
        value: {
            artifactId: link.contentArtifactId,
            revision: { headerVersion: 1, bodyVersion: 1 },
            header: { kind: 'deployment-target-link.v1', title: '' },
            body: JSON.stringify({ nativeOrigin: index === 1 ? origin : { ...origin, projectName: 'other' } }),
        },
    })));
    const nativeMatch = await findExistingNativeComposeTargetLinkV1({ machineId: 'machine-a', origin }, {
        list: async () => createDeploymentTargetLinksListResultV1({
            items: [first, second].map(targetLink => ({ environment: { ...environment, runtimeTargetLinkId: targetLink.id }, targetLink })),
            nextCursor: null,
        }),
        artifact: singleArtifact,
        artifacts: nativeBatch,
    });
    expect(nativeMatch).toMatchObject({ targetLink: { id: 'second' } });
    expect(nativeBatch).toHaveBeenCalledTimes(1);
    expect(nativeBatch).toHaveBeenCalledWith([first, second]);
    expect(singleArtifact).not.toHaveBeenCalled();
});

it('admits a brokered Team credentialRef in checkDeploymentTargetV1 and passes a team credentialPrincipal to inspect', async () => {
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'env-brokered', projectSourceId: 'source-1' });
    const manifest = {
        id: 'happier.deploy.railway',
        hostAccess: {
            required: [{
                id: 'railway-manage',
                capability: 'connectedAccounts',
                scope: { operations: ['use'], serviceRefs: ['happier.machine.railway/railway-account'] },
            }],
            optional: [],
        },
        contributes: {
            actions: [{
                id: 'targets-inspect-v1',
                connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'railway-manage' }],
                hostAccess: ['railway-manage'],
            }],
        },
    } as unknown as PluginPortableReleaseManifestV1;
    const brokeredRef = {
        teamId: 'team-1',
        selection: { source: 'team_resource' as const, resourceId: 'res-railway-1', deliveryMode: 'brokered' as const },
    };
    const inspectInputs: unknown[] = [];
    const expectedPrincipal = {
        kind: 'team' as const,
        teamId: 'team-1',
        purpose: { consumer: { pluginId: 'happier.deploy.railway', localId: 'targets-inspect-v1' }, purpose: 'railway-manage' },
        selection: brokeredRef.selection,
    };
    const result = await checkDeploymentTargetV1({
        serverId: environment.serverId,
        projectSourceId: 'source-1',
        environmentId: 'env-brokered',
        target: { pluginId: 'happier.deploy.railway', localId: 'railway' },
        credentialRef: brokeredRef,
        fields: { providerAccountId: 'proj-1' },
    }, {
        accountId: 'recipient-account',
        async assertCurrent() {},
        async readSource() {
            return { ok: true, canManage: true, source: { id: 'source-1', revision: 1, name: 'App',
                owner: { kind: 'account', accountId: 'recipient-account' }, audience: [], createdByAccountId: 'recipient-account' } };
        },
        async readEnvironment() {
            return { ok: true, environment };
        },
        async readTarget() {
            return {
                target: {
                    role: 'runtime',
                    targetKind: 'railway',
                    source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.railway', localId: 'railway' } },
                    actions: { inspect: { kind: 'plugin', actionId: 'happier.deploy.railway/actions/targets-inspect-v1' } },
                } as unknown as DeploymentTargetV1,
                manifests: [{ manifest }],
            };
        },
        async inspect(_action, input) {
            inspectInputs.push(input);
            return {
                ok: true,
                result: {
                    credentialPrincipal: expectedPrincipal,
                    providerIdentity: { providerAccountId: 'proj-1', providerResourceId: 'svc-1', providerEnvironment: 'env-1' },
                    providerEnvironment: { kind: 'native', selection: { projectId: 'proj-1', environmentId: 'env-1', serviceId: 'svc-1' } },
                },
            };
        },
        async list() {
            return createDeploymentTargetLinksListResultV1({ items: [], nextCursor: null });
        },
        async artifact() { throw new Error('unexpected artifact read'); },
    });
    expect(result).toMatchObject({ kind: 'ready', provider: { credentialPrincipal: expectedPrincipal } });
    expect(inspectInputs).toHaveLength(1);
    expect(inspectInputs[0]).toMatchObject({
        credentialRef: brokeredRef,
        credentialPrincipal: expectedPrincipal,
        providerAccountId: 'proj-1',
    });
});
