import { createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { buildWorkBoardArtifactHeaderV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import type { WorkBoardV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarationProjection';
import { publishCommittedAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { useInputFieldOptions } from '@/components/sessions/actions/useInputFieldOptions';
import type { InputFieldOptionsState } from '@/components/sessions/actions/inputFieldOptionsStore';
import { createArtifactStoreBoundary, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { widgetInstalledPackage } from '@/dev/testkit/fixtures/pluginWidgetProjectionFixtures';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { normalizePluginInstalledUiDeclarations } from '@/sync/domains/plugins/ui/projection';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { readIndexedBundledDeclarationManifest } from '../../../../../cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { ANALYTICS_VIEW_WIDGET_ID, ANALYTICS_VIEWS_PLUGIN_ID } from '../../../../../../packages/plugins/analytics-views/src/actionIds';

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

it('lists and validates saved Analytics Views from the bundled Board picker on a Home with no Machine', async () => {
    const viewer = 'board-viewer';
    const artifactId = 'c0aecc53-6cca-4a2d-b103-f3d0947abedf';
    const secondViewId = '411341b3-0dd1-4860-947a-a7756a713cad';
    const wrongKindId = 'fa23cbbb-40a9-4c55-8189-3acdb9a03f4e';
    const title = 'Checkout conversion';
    const secondTitle = 'New users';
    const boardId = '22222222-2222-4222-8222-222222222227';
    const board: WorkBoardV1 = { id: boardId, name: 'Checkout', source: { picked: [] }, mode: 'canvas',
        snap: true, positionsByItemRef: {}, pinnedInSessions: false };
    const artifactStore = createArtifactStoreBoundary({ ownerAccountId: () => viewer, encryptionMode: 'plain' });
    artifactStore.replaceStoredRow(createPlainArtifactHttpFixture({ id: boardId, title: board.name,
        header: buildWorkBoardArtifactHeaderV1(board), body: JSON.stringify(board),
        isDecrypted: true, headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, viewer));
    for (const [id, kind, name] of [[artifactId, ANALYTICS_VIEW_ARTIFACT_KIND_V1, title],
        [secondViewId, ANALYTICS_VIEW_ARTIFACT_KIND_V1, secondTitle], [wrongKindId, 'review.v1', 'A review']] as const) {
        artifactStore.replaceStoredRow(createPlainArtifactHttpFixture({ id, title: name, header: { kind, title: name },
            isDecrypted: true, headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, viewer));
    }
    const http = createHomeHubArtifactHttpBoundary(viewer, undefined, { machines: [] });
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://analytics-board-options.test', accountId: viewer,
        request: async (url, init) => {
            const { pathname, search } = new URL(String(url));
            return artifactStore.handle(`${pathname}${search}`, init) ?? http.request(url, init);
        } });
    const pluginId = ANALYTICS_VIEWS_PLUGIN_ID;
    const manifest = PluginPortableReleaseManifestV1Schema.parse(readIndexedBundledDeclarationManifest(
        new URL('../../../../../cli/assets/bundled-plugin-manifests/analytics-views.json', import.meta.url),
    ));
    const projection = normalizePluginInstalledUiDeclarations(projectPluginPortableUiDeclarationsV1(manifest), 'web',
        widgetInstalledPackage(pluginId, resolvePluginLocalizedStringV2Text(manifest.displayName)));
    const unpublish = publishCommittedAppShellPluginUiProjection(() => projection);
    const disposeExecutor = await installRealActionExecutorModuleLoader();
    try {
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const surface = { serverId: connection.home.id, accountId: viewer, owner: { kind: 'workBoard' as const, boardId } };
        const definition = { kind: 'installed' as const, surface: { pluginId, localId: ANALYTICS_VIEW_WIDGET_ID } };
        const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: surface.serverId, expectedAccountId: viewer };
        const input = { consumer: { kind: 'widget' as const, surface, definition }, fieldPath: 'artifactId' };
        const page = await executor.execute('action.options.resolve', { ...input, limit: 1 }, context);
        expect(page, JSON.stringify(page)).toMatchObject({ ok: true, result: {
            options: [{ value: artifactId, label: title }], nextCursor: expect.any(String),
        } });
        if (!page.ok) throw new Error('Expected the first page of saved Views');
        expect(await executor.execute('action.options.resolve', { ...input, limit: 1, cursor: page.result.nextCursor }, context))
            .toMatchObject({ ok: true, result: { options: [{ value: secondViewId, label: secondTitle }] } });
        expect(await executor.execute('action.options.resolve', { ...input, values: [secondViewId, wrongKindId] }, context))
            .toMatchObject({ ok: true, result: { options: [{ value: secondViewId, label: secondTitle }] } });
        expect(await executor.execute('action.options.resolve', input, { ...context, expectedAccountId: 'different-viewer' }))
            .toMatchObject({ ok: false, errorCode: 'action_account_scope_changed' });

        const field = manifest.contributes.ui!.views!.find(view => view.id === ANALYTICS_VIEW_WIDGET_ID)!
            .inputs!.fields!.find(field => field.path === input.fieldPath)!;
        const agentContext = { ...context, surface: 'agent' as const, authority: 'account_automation' as const,
            bypassApprovals: true, externalActionCredential: { accountId: viewer, principalId: 'board-agent', credentialId: 'board-agent-credential',
                grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['action.options.resolve', 'widgets.catalog.list', 'artifact.list'] } } } };
        expect(await executor.execute('action.options.resolve', input, agentContext))
            .toMatchObject({ ok: true, result: { options: expect.arrayContaining([{ value: artifactId, label: title }]) } });
        const credential = agentContext.externalActionCredential;
        expect(await executor.execute('action.options.resolve', input, { ...agentContext,
            externalActionCredential: { ...credential, grant: { ...credential.grant,
                actions: { families: [], ids: ['widgets.catalog.list'] } } } }))
            .toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
        expect(await executor.execute('action.options.resolve', { optionsSourceId: field.optionsSourceId }, agentContext))
            .toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
        expect(await executor.execute('action.options.resolve', { ...input, optionsSourceId: 'unrelated-options-source' }, agentContext))
            .toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
        let state: InputFieldOptionsState | undefined;
        function PickerProbe() {
            const { binding } = useServerCredentialAccountScopeBinding(surface.serverId);
            const options = useInputFieldOptions({ requests: [{ consumer: input.consumer, field }],
                enabled: binding != null, accountLifetime: binding, serverId: surface.serverId, initialCallerContext: agentContext });
            state = options.state(field);
            return null;
        }
        const mounted = await renderScreen(createElement(PickerProbe));
        try {
            await vi.waitFor(() => expect(state?.status).toMatch(/ready|failed/));
            expect(state, JSON.stringify(state)).toMatchObject({ status: 'ready', options: expect.arrayContaining([{ value: artifactId, label: title }]) });
        } finally {
            await mounted.unmount();
        }
    } finally {
        disposeExecutor();
        unpublish();
        await connection.dispose();
    }
});
