import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { act, renderHook, standardCleanup } from '@/dev/testkit';
import type { MountedAuthoringActionExecute } from '@/sync/ops/actions/sessionAuthoringActions';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { createPlainPromptLibraryCatalogHomeFixture } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { createUiPromptLibraryArtifactStore } from '@/sync/ops/promptLibrary/promptLibraryArtifactStore';
import { setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { BUILT_IN_REGISTRY_SOURCES_V1, REGISTRY_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/registries';
import { createUiRegistryHostV1 } from './registryHostDeps';
import { useRegistryAppUpdate, useRegistryUpdateCheck } from './useRegistryUpdateCheck';

installDisconnectedServerSocketBoundary();
afterEach(standardCleanup);

it('checks exact installed Environment revisions through the existing registry Action', async () => {
    const requests: unknown[] = [];
    // Action execution crosses the transport boundary; the hook and output parser remain real.
    const execute: MountedAuthoringActionExecute = async (actionId, input) => {
        requests.push({ actionId, input });
        return { ok: true, result: { checkedAt: 10, results: [{ kind: 'app', key: 'environment-a',
            upstream: { state: 'update_available', latest: { kind: 'version', version: '2.0' } } }] } };
    };
    const environments = [{ environmentId: 'environment-a', expectedRevision: 3 }];
    let enabled = true;
    const hook = await renderHook(() => useRegistryUpdateCheck({ scopeKey: 'home:account', kind: 'app', environments,
        execute, isCurrent: () => true, retry: () => {}, enabled }));
    await act(async () => { await hook.getCurrent().checkNow(); });
    expect(requests).toEqual([{ actionId: 'registries.updates.check', input: { kind: 'app', environments } }]);
    expect(hook.getCurrent().check.results).toMatchObject([{ kind: 'app', key: 'environment-a', upstream: { state: 'update_available' } }]);
    enabled = false;
    await hook.rerender();
    expect(hook.getCurrent().check.results).toEqual([]);
    await act(async () => { await hook.getCurrent().checkNow(); });
    expect(requests).toHaveLength(1);
});

it('checks public HTTPS app catalog updates directly in UI without an online Machine and ignores unrelated environment.revision bumps', async () => {
    const source = {
        id: 'public-app-catalog',
        title: 'Public App Catalog',
        format: 'happier-catalog' as const,
        kinds: ['app' as const],
        url: 'https://public-app-catalog.test/apps.json',
        enabled: true,
        addedAt: 1,
    };
    const definition = {
        kind: 'stored' as const,
        document: 'services:\n  app:\n    image: nginx:1\n',
        contentRevision: 1,
        composeDigest: `sha256:${'a'.repeat(64)}`,
        profiles: [],
        services: ['app'],
    };
    let catalogFetches = 0;
    const base = createDeploymentEnvironmentDetailV1();
    const baseDetail = createDeploymentEnvironmentDetailV1({
        content: {
            ...base.content,
            definition,
            template: {
                templateRef: {
                    sourceId: source.id,
                    itemId: 'demo-app',
                    version: '1',
                    ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` },
                },
                definition: { kind: 'stored', contentRevision: 1, composeDigest: definition.composeDigest },
                services: ['app'],
            },
        },
    });
    let contentArtifactId = baseDetail.environment.contentArtifactId;
    const fixture = await createPlainPromptLibraryCatalogHomeFixture('https://public-app-update-home.test', {
        key: 'registry-sources',
        value: { v: 2, sources: [source], disabledSourceIds: BUILT_IN_REGISTRY_SOURCES_V1.map(row => row.id) },
    }, 'updated', {
        handleRequest: async (path) => {
            if (path === `/v1/deployments/environments/${baseDetail.environment.id}`) {
                return Response.json({
                    ok: true,
                    environment: { ...baseDetail.environment, serverId: fixture.home.id, contentArtifactId },
                    targetLinks: [],
                });
            }
            return null;
        },
        handleExternalRequest: async (url) => {
            if (url === source.url) {
                catalogFetches += 1;
                return Response.json({
                    schemaVersion: 1,
                    apps: [{
                        itemId: 'demo-app',
                        app: {
                            schemaVersion: 1,
                            title: 'Demo App',
                            compose: { document: 'services:\n  app:\n    image: nginx:2\n', profiles: [], services: ['app'] },
                            variables: [],
                            generatedSecrets: [],
                            domains: [],
                            volumes: [],
                        },
                    }],
                });
            }
            return new Response(null, { status: 404 });
        },
    });
    onTestFinished(async () => { await fixture.dispose(); });
    await setServerProfileIdentityForUrl(fixture.home.serverUrl, 'srv_public_app_update_home');
    const account = await captureLazyActionAccountContext(fixture.home.id);
    onTestFinished(() => account.dispose());
    contentArtifactId = await account.createArtifact(
        { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Demo' },
        JSON.stringify(baseDetail.content),
    );
    await publishMachineInventoryForTest(account.accountLifetime.scope, []);

    const port = createUiPromptLibraryArtifactStore(account.workflowArtifacts, account).organization!;
    const host = await createUiRegistryHostV1(account, port, {});
    const checked = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.updates.check'].parse(
        await host.execute('registries.updates.check', {
            kind: 'app',
            environments: [{ environmentId: baseDetail.environment.id, expectedRevision: baseDetail.environment.revision }],
        }),
    );
    expect(checked.results).toMatchObject([{
        kind: 'app',
        key: baseDetail.environment.id,
        upstream: { state: 'update_available' },
    }]);
    expect(catalogFetches).toBe(1);

    // Also verify useRegistryAppUpdate does not refetch when unrelated environment.revision bumps.
    const detailV1 = { ...baseDetail, environment: { ...baseDetail.environment, serverId: fixture.home.id, revision: 1 } };
    const detailV2 = { ...baseDetail, environment: { ...baseDetail.environment, serverId: fixture.home.id, revision: 2 } };
    let currentDetail = detailV1;
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    await storage.getState().activateSettingsScope(account.accountLifetime.scope);
    storage.getState().applySettingsForScope(account.accountLifetime.scope, storage.getState().settings, 1);
    storage.getState().activateProfileScope(account.accountLifetime.scope);
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());

    const hook = await renderHook(() => useRegistryAppUpdate(currentDetail, true));
    onTestFinished(() => hook.unmount());
    await waitForHomeGovernance(() => expect(hook.getCurrent().upstream?.state, JSON.stringify(hook.getCurrent())).toBe('update_available'));
    const fetchesAfterFirst = catalogFetches;

    currentDetail = detailV2;
    await hook.rerender();
    await act(async () => {});
    expect(hook.getCurrent().upstream?.state).toBe('update_available');
    expect(catalogFetches).toBe(fetchesAfterFirst);
});
