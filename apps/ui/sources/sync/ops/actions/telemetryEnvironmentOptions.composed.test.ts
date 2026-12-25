import { createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarationProjection';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';
import { PluginUiArtifactsManifestEntryV2Schema } from '@happier-dev/protocol/plugins/ui';
import { publishCommittedAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import type { InputFieldOptionsState } from '@/components/sessions/actions/inputFieldOptionsStore';
import { useInputFieldOptions } from '@/components/sessions/actions/useInputFieldOptions';
import { widgetInstalledPackage } from '@/dev/testkit/fixtures/pluginWidgetProjectionFixtures';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactStoreBoundary, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { normalizePluginInstalledUiDeclarations } from '@/sync/domains/plugins/ui/projection';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { PLUGIN_MANIFEST } from '../../../../../../packages/plugins/telemetry/src/manifest';
import { TELEMETRY_WIDGET_ARTIFACTS } from '../../../../../../packages/plugins/telemetry/src/widgets';

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

it('distinguishes Production and Preview in the mounted Telemetry Environment picker using their private titles', async () => {
    const ingested = ingestPluginManifestV2(PLUGIN_MANIFEST);
    if (!ingested.ok) throw new Error(JSON.stringify(ingested.diagnostics));
    const { manifest } = ingested;
    const artifactId = TELEMETRY_WIDGET_ARTIFACTS.appVitals;
    const entry = `react-native/${artifactId}/entry.cjs.bundle`;
    const digest = `sha256:${'a'.repeat(64)}`;
    // The test app supplies installed renderer metadata at the bundle boundary.
    // Opening the picker does not load or execute the widget renderer.
    const rendererGraph = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId, tier: 'reactNative', entry, digest,
        files: [{ relativePath: entry, digest, byteSize: 1 }], executable: { exports: ['renderSurface'] },
        builtWith: { bundler: 'esbuild', version: '0.27.2' }, hostUiApiRange: '^1.0.0' });
    const projection = normalizePluginInstalledUiDeclarations(projectPluginPortableUiDeclarationsV1(manifest, [rendererGraph]), 'web',
        widgetInstalledPackage(manifest.id, resolvePluginLocalizedStringV2Text(manifest.displayName)));
    const viewer = 'telemetry-viewer';
    const projectSourceId = 'billing-source';
    const environments = [
        { id: 'environment-a', artifactId: '5c2fdf6e-d8a2-4c5d-8904-545ee9aef321', title: 'Production' },
        { id: 'environment-b', artifactId: '795083db-cbf4-40bf-9b09-eaf481e40321', title: 'Preview' },
    ];
    const shared = { id: 'environment-shared', artifactId: 'b98fa70e-9de1-4802-9b3c-285f0fe5247d', title: 'Private shared title' };
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => viewer, encryptionMode: 'plain' });
    for (const { artifactId, title } of [...environments, shared]) {
        artifacts.replaceStoredRow(createPlainArtifactHttpFixture({ id: artifactId, title,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title }, body: '{}',
            isDecrypted: true, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, viewer));
    }
    const http = createHomeHubArtifactHttpBoundary(viewer, undefined, { machines: [] });
    const deploymentPages: string[] = [];
    const artifactReads: unknown[] = [];
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://telemetry-picker.test', accountId: viewer,
        request: async (url, init) => {
            const { pathname, search, searchParams } = new URL(String(url));
            if (pathname === '/v1/deployments/environments') {
                const serverId = searchParams.get('serverId')!;
                deploymentPages.push(serverId);
                return Response.json({ ok: true, nextCursor: null, coverage: 'complete',
                    projectSources: [{ id: projectSourceId, name: 'billing-api' }],
                    items: [...environments, shared].map(({ id, artifactId }) => createDeploymentEnvironmentHeaderV1({
                        id, serverId, projectSourceId, contentArtifactId: artifactId,
                        owner: { kind: 'account', accountId: viewer }, telemetryMachineId: 'collector',
                        ...(id === shared.id ? { contentRedacted: true } : {}),
                    })),
                });
            }
            if (pathname === '/v1/artifacts/read' && typeof init?.body === 'string') {
                artifactReads.push(JSON.parse(init.body));
            }
            return artifacts.handle(`${pathname}${search}`, init) ?? http.request(url, init);
        } });
    const unpublish = publishCommittedAppShellPluginUiProjection(() => projection);
    const disposeExecutor = await installRealActionExecutorModuleLoader();
    try {
        const view = manifest.contributes.ui!.views!.find(candidate => candidate.id === 'app-vitals')!;
        const field = view.inputs!.fields!.find(candidate => candidate.path === 'environment')!;
        const surface = { serverId: connection.home.id, accountId: viewer, owner: { kind: 'home' as const } };
        const consumer = { kind: 'widget' as const, surface,
            definition: { kind: 'installed' as const, surface: { pluginId: manifest.id, localId: view.id } } };
        let state: InputFieldOptionsState | undefined;
        function PickerProbe() {
            const { binding } = useServerCredentialAccountScopeBinding(surface.serverId);
            const options = useInputFieldOptions({ requests: [{ consumer, field }],
                enabled: binding != null, accountLifetime: binding, serverId: surface.serverId });
            state = options.state(field);
            return null;
        }
        const mounted = await renderScreen(createElement(PickerProbe));
        try {
            await vi.waitFor(() => expect(state?.status).toMatch(/ready|failed/));
            expect(state, JSON.stringify(state)).toMatchObject({ status: 'ready', options: environments.map(({ id, title }) => ({
                value: { serverId: deploymentPages[0], environmentId: id }, label: `billing-api · ${title}`,
            })).concat({ value: { serverId: deploymentPages[0], environmentId: shared.id }, label: 'billing-api' }) });
            expect(deploymentPages).toHaveLength(1);
            expect(artifactReads).toEqual([{ artifactIds: environments.map(({ artifactId }) => artifactId), projection: 'headers' }]);
            const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
            const metadata = await createDefaultActionExecutor().execute('deployments.environments.list', { serverId: surface.serverId },
                { surface: 'ui', authority: 'present_user', serverId: surface.serverId, expectedAccountId: viewer });
            expect(metadata).toMatchObject({ ok: true, result: { ok: true, items: expect.arrayContaining([expect.objectContaining({ id: environments[0].id })]) } });
            expect(deploymentPages).toHaveLength(2);
            expect(artifactReads).toHaveLength(1);
        } finally {
            await mounted.unmount();
        }
    } finally {
        disposeExecutor();
        unpublish();
        await connection.dispose();
    }
});
