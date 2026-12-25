import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_TEAM_CAPABILITIES_V1, type TeamSummaryV1 } from '@happier-dev/protocol/teams';
import { PluginUiJsonValueV1Schema, type PluginUiHostApiRequestEnvelopeV1 } from '@happier-dev/protocol/plugins/ui';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { DATABASE_CONNECTION_RESOURCE_ID_V1 } from '@happier-dev/protocol/databases/databaseResourceIdentityV1';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { installBundledPluginUiDeclarationsForTest } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import type { PluginSurfaceResourceWatchTransport } from './pluginSurfaceResourceWatch';

const databaseManifest = PluginPortableReleaseManifestV1Schema.parse({
    schemaVersion: 2, id: 'happier.database', version: '0.0.0',
    displayName: 'Database', runtime: { apiVersion: 1 }, contributes: {},
});

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
installDisconnectedServerSocketBoundary();
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;
let restoreActionExecutor: (() => void) | undefined;

// Load the real runtime and Action graph outside per-test setup deadlines.
await loadSyncSingletonForTests();
const warmActionLoader = await installRealActionExecutorModuleLoader();
warmActionLoader();

/**
 * The mounted plugin front door and the Home family.
 *
 * Every `teams.*` / `home.governance.*` id is plugin-invocable, so a trusted
 * mounted plugin may ask for one. This file proves the mount's own Home and
 * Account carry that request to the Home it was admitted under, instead of the
 * whole family answering `unsupported_action` because the default executor was
 * built with no Home port.
 */

function team(id: string, name: string): TeamSummaryV1 {
    return {
        id,
        name,
        description: null,
        logo: null,
        archivedAt: null,
        recovery: null,
        policy: {
            v: 1,
            sessionCreationPolicy: 'team_default',
            externalSharingPolicy: 'allowed',
            defaultSessionHistoryAccess: 'from_membership',
            admissionMode: 'invite_only',
            authenticationPolicy: null,
        },
        viewerRole: 'member',
        capabilities: NO_TEAM_CAPABILITIES_V1,
        admission: { historyChoice: { admin: 'choice', member: 'choice', guest: 'hidden' } },
        counts: null,
    };
}

function request(facts: Readonly<{ pluginId: string; contributionId: string; surfaceId: string }>, payload: unknown): PluginUiHostApiRequestEnvelopeV1 {
    return {
        version: 1,
        requestId: 'req:executeAction',
        surface: {
            pluginId: facts.pluginId,
            contributionId: facts.contributionId,
            surfaceId: facts.surfaceId,
            placement: 'browserSurface',
            platform: 'web',
            channel: 'internal',
            resourceScope: [],
            diagnostics: [],
        },
        method: 'executeAction',
        payload: PluginUiJsonValueV1Schema.parse(payload),
    };
}

beforeEach(async () => {
    await harness.reset();
    await loadSyncSingletonForTests();
    restoreActionExecutor = await installRealActionExecutorModuleLoader();
    (await import('@/sync/ops/actions/scopedHomeActionExecutor')).resetScopedHomeActionExecutorsForTests();
});

afterEach(async () => {
    await connection?.dispose();
    connection = null;
    restoreActionExecutor?.();
    restoreActionExecutor = undefined;
    await harness.reset();
    (await import('@/sync/ops/actions/scopedHomeActionExecutor')).resetScopedHomeActionExecutorsForTests();
    vi.clearAllMocks();
});

async function mountedSurface() {
    const serverId = await harness.addHome({
        serverUrl: 'https://home-plugin-front-door.example',
        name: 'Plugin Front Door Home',
        serverIdentityId: 'srv_plugin_front_door',
        accountId: 'account-1',
        teamsEnabled: true,
    });
    connection = await restoreServerAccountForTest({
        serverUrl: 'https://home-plugin-front-door.example', accountId: 'account-1',
        request: harness.request,
    });
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    const scopeId = resolveServerProfileScopeIdForIdentifier(serverId);
    const { storage } = await import('@/sync/domains/state/storage');
    await waitForHomeGovernance(() => expect(storage.getState().profileScope)
        .toEqual({ serverId: scopeId, accountId: 'account-1' }));
    const accountLifetime = (await import('@/sync/domains/scope/activeServerAccountScope')).captureActiveServerAccountScopeLifetime();
    if (!accountLifetime) throw new Error('Expected the restored Home Account to be applied.');
    const facts = {
        pluginId: 'acme.browser',
        contributionId: 'panel',
        surfaceId: 'surfacePlacement:acme.browser:panel',
        placement: 'browserSurface',
        platform: 'web',
        channel: 'internal',
        machineId: 'machine_1',
        serverId: scopeId,
        projectionGeneration: 12,
        occurrenceId: 'browser-front-door-occurrence-12',
        executionOrigin: {
            serverIdentityId: 'srv_plugin_front_door',
            materializationRef: {
                machineId: 'machine_1',
                materializationId: 'materialization-current',
                pluginId: 'acme.browser',
            },
        },
        accountLifetime,
        interactionEnabled: true,
        daemonInteractionEnabled: true,
    } as const;
    return { facts, serverId };
}

describe('mounted plugin surface, Home family Actions', () => {
    it('follows the Environment database Resource and reads its Home without a Machine grant', async () => {
        installBundledPluginUiDeclarationsForTest([{
            pluginId: databaseManifest.id, pluginVersion: databaseManifest.version, displayName: resolvePluginLocalizedStringV2Text(databaseManifest.displayName),
            packageName: '@happier-dev/plugins-database-workbench', normalizedManifest: databaseManifest, entriesById: {},
        }]);
        const { facts, serverId } = await mountedSurface();
        const { scope } = facts.accountLifetime;
        const { createBoundPluginSurfaceController } = await import('./boundPluginSurfaceController');
        const { readPluginAccountAvailability, replacePluginAccountAvailabilityProjection } =
            await import('@/sync/domains/plugins/availability/projection');
        const pluginId = databaseManifest.id;
        replacePluginAccountAvailabilityProjection({ scope, snapshot: {
            availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [],
        } });
        const custody = await readPluginAccountAvailability(scope).ensureCurrentAccountExecution(pluginId);
        if (custody.kind !== 'available') throw new Error(`Database Account fixture unavailable: ${custody.code}`);
        const environment = { serverId: scope.serverId, projectSourceId: 'source', environmentId: 'environment' };
        const target = { kind: 'deployment_service', environment, deploymentId: 'deployment',
            targetLinkId: 'link', serviceId: 'database', database: 'app' };
        const digest = 'sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a';
        const initialContent = { contentType: 'application/json', digest, bytesBase64: 'e30=' } as const;
        const followed: Parameters<NonNullable<PluginSurfaceResourceWatchTransport['follow']>>[1][] = [];
        const rejectOrdinaryTransport = async (): Promise<never> => { throw new Error('Expected the Home Resource follow'); };
        const controller = createBoundPluginSurfaceController({
            facts: { ...facts, pluginId, contributionId: 'workbench', surfaceId: 'database-workbench:environment',
                occurrenceId: custody.custodyId, executionOrigin: undefined, machineId: undefined,
                daemonInteractionEnabled: false, daemonReachable: false, resourceCapability: undefined, resourceContext: undefined,
                accountExecutionOrigin: { ...scope, custodyId: custody.custodyId, sourceCustody: custody.sourceCustody },
                surfaceTarget: { kind: 'deploymentEnvironment', ...environment, controllerMachineId: 'private-controller' } },
            binding: { watchResource: {
                open: rejectOrdinaryTransport, next: rejectOrdinaryTransport, close: rejectOrdinaryTransport,
                async follow(machineId, options) {
                    expect(machineId).toBe('private-controller');
                    followed.push(options);
                    options.onEvent({ version: 1, subscriptionId: options.subscriptionId, kind: 'pages', pages: [initialContent] });
                    options.onOpen(digest);
                    return new Promise(resolve => options.signal.addEventListener('abort',
                        () => resolve({ supported: false, reason: 'aborted' }), { once: true }));
                },
            } },
        });
        try {
            const watch = (environmentId: string) => controller.hostApi.handleRequest({
                version: 1, requestId: `watch:${environmentId}`, surface: controller.surfaceContext, method: 'watchResource',
                payload: { subscriptionId: environmentId, resource: DATABASE_CONNECTION_RESOURCE_ID_V1,
                    input: { operation: 'describe', target: { ...target, environment: { ...environment, environmentId } } } },
            });
            await expect(Promise.resolve(watch('other-environment')))
                .resolves.toMatchObject({ diagnostics: ['plugin_resource_not_found'] });
            expect(followed).toHaveLength(0);
            await expect(Promise.resolve(watch(environment.environmentId))).resolves.toMatchObject({ digest, initialContent });
            expect(followed).toMatchObject([{ accountId: scope.accountId, serverId: scope.serverId,
                resource: { hostRead: 'database.connection', input: { input: { operation: 'describe', target } } } }]);
            harness.answer(serverId, '/v1/teams/list', { body: { items: [team('t1', 'Acme')], nextCursor: null } });
            const { storage } = await import('@/sync/domains/state/storage');
            storage.setState({ machineListByServerId: { ...storage.getState().machineListByServerId,
                [scope.serverId]: [createHydratedPlainMachineFixture({ id: facts.machineId, accountId: scope.accountId })] },
                machineListStatusByServerId: { ...storage.getState().machineListStatusByServerId, [scope.serverId]: 'idle' } });
            const machine = createBoundPluginSurfaceController({ facts });
            try {
                for (const mount of [machine, controller]) {
                    await expect(mount.hostApi.handleRequest({
                        version: 1, requestId: `home-read:${mount.surfaceContext.surfaceId}`,
                        surface: mount.surfaceContext, method: 'executeAction',
                        payload: { action: 'teams.list', input: { v: 1, scope: 'member', archived: 'active', limit: 20 } },
                    })).resolves.toEqual({ items: [team('t1', 'Acme')], nextCursor: null });
                }
            } finally { machine.dispose(); }
        } finally { controller.dispose(); }
        expect(followed[0]?.signal.aborted).toBe(true);
    });

    it('shares an observed Operation Resource within one Account while each surface admits separately', async () => {
        const { facts } = await mountedSurface();
        const { createBoundPluginSurfaceController } = await import('./boundPluginSurfaceController');
        const reference = { hostRead: 'action.operations.get', input: {
            serverId: facts.serverId, machineId: facts.machineId, operationId: 'operation-resource',
        } } as const;
        const first = createBoundPluginSurfaceController({ facts });
        const second = createBoundPluginSurfaceController({ facts: { ...facts, surfaceId: 'second-surface' } });
        let release: (() => void) | undefined;
        try {
            const firstEntry = first.resourceStore!.getEntry(reference);
            const secondEntry = second.resourceStore!.getEntry(reference);
            release = firstEntry.subscribe(() => {}, true);
            await waitForHomeGovernance(() => expect(firstEntry.getSnapshot()).toMatchObject({ freshness: 'fresh', subscription: 'live' }));
            expect(secondEntry.getSnapshot().value).toBeUndefined();

            await secondEntry.refresh();
            const value = firstEntry.getSnapshot().value;
            expect(value).toBeDefined();
            expect(secondEntry.getSnapshot().value).toBe(value);
            first.dispose();
            expect(secondEntry.getSnapshot().value).toBe(value);
        } finally {
            release?.();
            first.dispose();
            second.dispose();
        }
    });

    it('carries a Home-family read to the exact Home the mount is bound to', async () => {
        const { facts, serverId } = await mountedSurface();
        const { scope } = facts.accountLifetime;
        const { storage } = await import('@/sync/domains/state/storage');
        storage.setState({ machineListByServerId: { ...storage.getState().machineListByServerId,
            [scope.serverId]: [createHydratedPlainMachineFixture({ id: facts.machineId, accountId: scope.accountId })] },
            machineListStatusByServerId: { ...storage.getState().machineListStatusByServerId, [scope.serverId]: 'idle' } });
        harness.answer(serverId, '/v1/teams/list', { body: { items: [team('t1', 'Acme')], nextCursor: null } });
        const { createBoundPluginSurfaceController } = await import('./boundPluginSurfaceController');
        const controller = createBoundPluginSurfaceController({ facts });

        const answer = await controller.hostApi.handleRequest(request(facts, {
            action: 'teams.list',
            input: { v: 1, scope: 'member', archived: 'active', limit: 20 },
        }));

        expect(answer).toEqual({ items: [team('t1', 'Acme')], nextCursor: null });
        expect(harness.requestsFor('/v1/teams/list')).toMatchObject([{
            serverId, serverUrl: 'https://home-plugin-front-door.example',
            token: connection!.credentials.token,
        }]);
        expect(serverId).not.toBe('');
        controller.dispose();
    });

    it('refuses the same read once the mount is no longer current', async () => {
        const { facts } = await mountedSurface();
        const { createBoundPluginSurfaceController } = await import('./boundPluginSurfaceController');
        const controller = createBoundPluginSurfaceController({ facts });
        await connection!.dispose();
        connection = null;

        // A retired mount refuses synchronously, so the answer is awaited rather
        // than asserted as a promise.
        expect(await controller.hostApi.handleRequest(request(facts, {
            action: 'teams.list',
            input: { v: 1, scope: 'member', archived: 'active', limit: 20 },
        }))).toMatchObject({ code: 'stale_surface' });
        expect(harness.requestsFor('/v1/teams/list')).toEqual([]);
        controller.dispose();
    });
});
