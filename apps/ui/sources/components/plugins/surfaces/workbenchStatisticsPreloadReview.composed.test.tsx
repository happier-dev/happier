/** @vitest-environment jsdom */
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { PluginHostApiProvider, PluginUiHostPresentationScope } from '@happier-dev/plugin-ui/advanced';
import { projectHappierUiEnvironment } from '@happier-dev/plugin-ui/environment';
import type { PluginUiSurfaceContextV1 } from '@happier-dev/protocol/plugins/ui';
import { WorkbenchProvider } from '../../../../../../packages/plugins/database-workbench/src/ui/hooks';
import { createHostWorkbenchClient } from '../../../../../../packages/plugins/database-workbench/src/ui/surface/hostClient';
import { InsightsSetup } from '../../../../../../packages/plugins/database-workbench/src/ui/surface/insights/InsightsSetup';
import { createWorkbenchInstance, workbenchTargetKey } from '../../../../../../packages/plugins/database-workbench/src/ui/workbench';
import { createCanonicalPluginReactNativeHostApiAdapter } from '@/components/plugins/reactNative/hostApi';
import { DeploymentProposedServiceEditReview } from '@/components/projects/deployments/DeploymentProposedServiceEditReview';
import { readDeploymentProposedServiceEditDraft } from '@/components/projects/deployments/deploymentNavigation';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createPluginSurfaceContextFixture } from '@/dev/testkit/fixtures/pluginSurfaceContextFixture';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { createPluginSurfaceHostApi } from './createPluginSurfaceHostApi';
import { createPluginSurfaceActionControls } from './pluginSurfaceActionControls';
import { createPluginUiPrivatePresentationHost } from './pluginUiPrivatePresentationHost';
import { createPluginSurfaceOpenDeploymentHandler } from './pluginSurfaceOpenDeployment';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

afterEach(() => standardCleanup());

it('opens the existing Environment review for the selected database on Enable after a missing-preload diagnosis', async () => {
    const lifetime = { scope: { serverId: 'home', accountId: 'account' }, isCurrent: () => true,
        onRetire: () => ({ dispose() {} }) };
    const base = createDeploymentEnvironmentDetailV1();
    const environment = { ...base.environment, id: 'database-environment', serverId: 'home',
        projectSourceId: 'database-project', revision: 17 };
    const detail = { ...base, environment, content: { ...base.content, definition: {
        kind: 'stored' as const, contentRevision: 4, profiles: [], services: ['ledger-db', 'web'],
        composeDigest: `sha256:${'1'.repeat(64)}`,
        document: 'services:\n  ledger-db:\n    image: postgres:17\n  web:\n    image: nginx:1\n',
    } } };
    const read = vi.fn(async () => ({ ok: true as const, result: { ok: true as const, environment, targetLinks: [] } }));
    const execute = createFrontDoorActionExecute({ execute: read });
    const navigate = vi.fn<Parameters<typeof createPluginSurfaceOpenDeploymentHandler>[0]['navigate']>();
    const requestSurface = { pluginId: 'happier.database', contributionId: 'database-workbench',
        surfaceId: 'workbench-statistics', placement: 'appSurface', platform: 'web', channel: 'internal',
        resourceScope: [], diagnostics: [] } satisfies PluginUiSurfaceContextV1;
    const target = { kind: 'deployment_service' as const, environment: { serverId: environment.serverId,
        environmentId: environment.id, projectSourceId: environment.projectSourceId }, deploymentId: 'release-7',
        targetLinkId: 'machine-link', serviceId: 'ledger-db', database: 'ledger' };
    const nativeSetup = vi.fn(async () => ({ ok: true as const,
        result: { ok: true, operation: 'stats.enable', status: 'restart_required' } }));
    const mountLifetime = new AbortController();
    const controls = createPluginSurfaceActionControls({ pluginId: requestSurface.pluginId, surfaceId: requestSurface.surfaceId,
        hostAction: { execute: nativeSetup, context: { serverId: environment.serverId } },
        environmentDatabaseTarget: { kind: 'deploymentEnvironment', ...target.environment, controllerMachineId: 'machine' },
        resolveContributedAction: () => null, signal: mountLifetime.signal, isPageFromOwnComputer: () => true, isCurrent: lifetime.isCurrent,
        captureCurrentBinding: () => lifetime.isCurrent,
    });
    const host = createPluginSurfaceHostApi({ surfaceContext: requestSurface,
        handlers: { actionControl: controls.handleRequest, openDeployment: createPluginSurfaceOpenDeploymentHandler({
            accountLifetime: lifetime, isCurrent: lifetime.isCurrent, navigate, execute,
        }) },
    });
    const surface = createPluginSurfaceContextFixture({ mount: { kind: 'destination', container: 'appPage',
        destination: { pluginId: requestSurface.pluginId, localId: requestSurface.contributionId } }, target: { kind: 'app' } });
    const adapter = createCanonicalPluginReactNativeHostApiAdapter({ surface, requestSurface,
        installedMethods: [...host.admissionMethods], isCurrent: lifetime.isCurrent, handleRequest: host.handleRequest });
    const descriptor = { ...createDatabaseDescriptorV1Fixture(), target,
        capabilities: [{ operation: 'stats.enable' as const, available: true }] };
    const client = createHostWorkbenchClient(adapter.api, { pageLocation: true, pageTarget: target });
    const instance = createWorkbenchInstance({ client, scope: { kind: 'environment', environment: target.environment },
        selectedTarget: descriptor, cataloguePageRows: 40, statementRanges: () => [],
        consoleStorage: () => ({ read: async () => null, write: async () => {} }),
        location: { targetKey: workbenchTargetKey(target), mode: 'insights', sort: [], columns: [], page: { rows: 40, offset: 0 }, fkTrail: [] },
    });
    const mounted = await renderScreen(<PluginHostApiProvider hostApi={adapter.api}>
        <PluginUiHostPresentationScope environment={projectHappierUiEnvironment(surface)}
            presentationHost={createPluginUiPrivatePresentationHost(undefined, { actionControls: controls })}>
            <WorkbenchProvider instance={instance}>
                <InsightsSetup observation={{ status: 'unavailable', engineId: 'postgresql', group: 'statements', reason: 'preload_restart_required' }}
                    descriptor={descriptor} />
            </WorkbenchProvider>
        </PluginUiHostPresentationScope>
    </PluginHostApiProvider>);
    try {
        const enableId = 'database-insights.review-statistics-preload';
        expect(mounted.findByTestId(enableId)).toBeTruthy();
        await mounted.pressByTestIdAsync(enableId);
        expect(nativeSetup).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());
        const [[route]] = navigate.mock.calls;
        expect(route.params.deploymentEnvironment).toBe(environment.id);
        const proposedEdit = readDeploymentProposedServiceEditDraft({ draftId: route.params.deploymentServiceEditDraftId, serverId: environment.serverId, environmentId: environment.id });
        expect(proposedEdit).toEqual({ expectedRevision: 17, redeploy: true,
            edit: { service: 'ledger-db', change: { kind: 'postgresSharedPreloadLibraries', add: ['pg_stat_statements'] } } });
        if (!proposedEdit) throw new Error('Expected the proposed edit from the Workbench');
        const updateEnvironment = vi.fn(async () => ({ ok: true as const, environmentId: environment.id, revision: 18 }));
        const onDeploy = vi.fn(async () => {});
        const review = await renderScreen(<DeploymentProposedServiceEditReview detail={detail} proposedEdit={proposedEdit}
            updateEnvironment={updateEnvironment} onDeploy={onDeploy} review={{ request: vi.fn(), pendingId: null, open: vi.fn() }}
            machine="Database Machine" onDismiss={vi.fn()} />);
        try {
            await vi.waitFor(() => expect(review.findByTestId('project-deployments.environment.proposedServiceEdit.diff')).toBeTruthy());
            expect(updateEnvironment).not.toHaveBeenCalled();
            expect(onDeploy).not.toHaveBeenCalled();
        } finally {
            await review.unmount();
        }
    } finally {
        await mounted.unmount();
        instance.close();
        client.dispose();
        mountLifetime.abort();
        adapter.retire();
        host.dispose?.();
        controls.dispose();
    }
});
