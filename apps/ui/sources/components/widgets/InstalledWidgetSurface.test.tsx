import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { normalizePluginUiInlineSurfaceBindingV1 } from '@happier-dev/protocol/plugins/ui';
import { ANALYTICS_VIEW_WIDGET_ID, ANALYTICS_VIEWS_PLUGIN_ID } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';

import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import { normalizePluginUiProjection } from '@/sync/domains/plugins/ui/projection';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { SessionPluginRuntimeState } from '@/components/sessions/plugins/useSessionPluginRuntime';
import { widgetExecutionOrigin, widgetInstalledPackage, widgetProjectionOf } from '@/dev/testkit/fixtures/pluginWidgetProjectionFixtures';
import { unionPluginUiProjections } from '@/sync/domains/plugins/ui/projectionUnion';
import { WIDGET_ROLE } from '@/sync/domains/plugins/ui/widgetContract';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { resolveWidgetViewerPurposeValuesV1, type WidgetInstanceV1, type WidgetInputDescriptorV1 } from '@happier-dev/protocol/widgets';
import { resolveConfiguredWidgetTarget, withWidgetInputRepairOutcome } from '@/sync/domains/widgets/widgetBinding';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { ConfiguredWidgetRefusal, InstalledWidgetSurface, UnavailableInstalledWidget, WidgetAboutContext } from './InstalledWidgetSurface';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';

/**
 * The installed arm every widget host shares (Board and Home).
 *
 * These adapter checks capture the forwarded mount props; they do not prove
 * controller admission, Host API execution, or renderer lifecycle. The composed
 * public-widget case in `PluginSurfaceHost.test.tsx` exercises this component
 * through the real inline host, controller, and public native renderer.
 *
 * The three failures pinned here are all silent in the product: a widget that
 * loses the bounded input the person saved, two placements that collapse onto one
 * physical mount, and a Session widget evaluated with weaker policy facts than
 * the equivalent Agent inline surface.
 */

const state = vi.hoisted(() => ({
    mounts: [] as Record<string, unknown>[],
    legacyIdOnlySession: null as ReturnType<typeof createSessionFixture> | null,
    push: vi.fn(),
}));

const placementAction = vi.hoisted(() => ({
    pending: [] as Array<(value: unknown) => void>,
    wake: 0,
    presented: true,
}));

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: state.push } }).module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

vi.mock('@/components/plugins/surfaces', () => ({
    PluginInlineSurfaceHost: (props: Record<string, unknown>) => {
        state.mounts.push(props);
        return React.createElement('PluginInlineSurfaceHost');
    },
}));
vi.mock('@/components/artifacts/useArtifactAudience', () => ({
    useArtifactAudienceWake: () => placementAction.wake,
}));
vi.mock('@/components/ui/presentation/PluginSurfaceFocusEligibility', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/components/ui/presentation/PluginSurfaceFocusEligibility')>()),
    useLayoutPresentationActive: () => placementAction.presented,
}));
vi.mock('@/components/appShell/currentUiContext/contributedActionInvocation', () => ({
    executeCapturedScopeContributedAction: vi.fn(() => new Promise(resolve => {
        placementAction.pending.push(resolve);
    })),
}));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', () => ({
    createFrontDoorActionExecute: vi.fn(() => ({})),
}));
vi.mock('@/sync/domains/server/resolvePortableServerIdentityForRoutingId', () => ({
    resolvePortableServerIdentityForRoutingId: () => 'server-identity-a',
}));

// Store hooks are a process boundary for this focused mount test. Keep the mock
// closed so importing an unrelated generated Artifact inventory cannot decide
// whether the Session-widget lifecycle test can run on a remote executor.
vi.mock('@/sync/store/hooks', () => ({
    useSession: () => state.legacyIdOnlySession,
    useSessionOpenApproval: () => null,
    useSessionServerId: () => state.legacyIdOnlySession?.serverId ?? 'home-a',
    useSettings: () => ({}),
    // Local settings answer with their registry defaults where a rendered row reads one (row density).
    useLocalSetting: (key: string) => (key === 'uiItemDensity' ? 'cozy' : null),
}));

vi.mock('@/utils/sessions/sessionUtils', () => ({
    useSessionStatus: () => ({ state: 'waiting' }),
}));

vi.mock('@/sync/domains/features/featureDecisionRuntime', () => ({
    useServerFeaturesSnapshotForServerId: () => ({ status: 'ready', features: {} }),
    resolveRuntimeFeatureDecisionFromSnapshot: () => ({ state: 'enabled' }),
}));

function projection() {
    const binding = normalizePluginUiInlineSurfaceBindingV1({
        pluginId: 'acme.review',
        surfaceId: 'review-status-widget',
        rendererId: 'review-native',
        role: WIDGET_ROLE,
        target: { kind: 'session' },
    });
    if (!binding) throw new Error('fixture must use an admitted inline binding');
    const entry = {
        id: 'surfacePlacement:acme.review:review-status-widget',
        pluginId: 'acme.review',
        occurrenceId: 'acme-review-widget-occurrence-a',
        contributionKind: 'surfacePlacement',
        descriptorId: 'review-status-widget',
        binding,
        target: binding.target,
        renderer: { kind: 'declarative', contributionId: 'review-native' },
        display: { title: 'Review status' },
        availability: { state: 'available', reason: 'available', diagnostics: [] },
    };
    return normalizePluginUiProjection({
        v: 2,
        generation: 1,
        installedPackagesById: {
            'acme.review': {
                id: 'acme.review',
                occurrenceId: 'acme-review-widget-occurrence-a',
                displayName: 'Review Assistant',
                enabled: true,
                source: { kind: 'local', path: '/plugins/acme.review' },
            },
        },
        actionsById: {},
        familiesById: { pluginUi: { entriesById: { [entry.id]: entry } } },
    } as unknown as PluginProjectionV2);
}

function runtime(overrides: Partial<SessionPluginRuntimeState> = {}): SessionPluginRuntimeState {
    return {
        pluginUiProjection: projection(),
        pluginBrowserProjection: null,
        phase: 'current',
        interactionEnabled: true,
        machineId: 'machine-a',
        serverId: 'home-a',
        platform: 'web',
        accountLifetime: null,
        ...overrides,
    } as SessionPluginRuntimeState;
}

const source = {
    kind: 'installedSurface' as const,
    surface: { pluginId: 'acme.review', localId: 'review-status-widget' },
};

describe('InstalledWidgetSurface', () => {
    it('applies the same disabled policy to an inert widget reference as to its executable body', async () => {
        const pluginUiProjection = widgetProjectionOf([{ pluginId: 'acme.review', localId: source.surface.localId,
            target: 'app', disabledWhen: { fact: 'project.exists', operator: 'equals', value: true } }],
        { 'acme.review': widgetInstalledPackage('acme.review', 'Review Assistant') });
        const screen = await renderScreen(<InstalledWidgetSurface target={{ kind: 'app' }} recordRevision="revision-a"
            source={source} presentation="content" runtime={runtime({ pluginUiProjection })} testID="policy-widget"
            reference={React.createElement('Reference', { testID: 'widget-reference' })} />);
        expect(screen.findByTestId('widget-reference')).toBeNull();
        expect(screen.tree.findByType(SurfaceStateCard).props.diagnosticCode).toBe('policy_disabled');
        expect(state.mounts).toEqual([]);
    });

    it('keeps an inert widget reference loading while its execution origin resolves', async () => {
        // Only the fleet union produces resolving; daemon wire availability cannot.
        const pluginUiProjection = unionPluginUiProjections(['machine-a', 'machine-b'].map((machineId, index) => {
            const executionOrigin = widgetExecutionOrigin('acme.review', machineId);
            if (!('materializationRef' in executionOrigin)) throw new Error('Fixture must name an installation');
            return { machineId, serverId: 'home-a', phase: 'current' as const, interactionEnabled: true,
                selectableExecutionOrigins: [executionOrigin],
                materializationsByPluginId: { 'acme.review': { ...executionOrigin.materializationRef,
                    serverIdentityId: executionOrigin.serverIdentityId, version: '1.0.0', sourceClass: 'registryPackage' as const,
                    portableRelease: true, archiveDigestSha256: `sha256:${String(index + 1).repeat(64)}` as const,
                    uiArtifacts: [], enabled: true, trustState: 'trusted' as const, observedAt: 1 } },
                projection: widgetProjectionOf([{ pluginId: 'acme.review', localId: source.surface.localId,
                    target: 'app', executionOrigin }],
                { 'acme.review': { ...widgetInstalledPackage('acme.review', 'Review Assistant'), version: '1.0.0' } }),
            };
        })).pluginUiProjection;
        expect(pluginUiProjection?.surfacePlacementsById['surfacePlacement:acme.review:review-status-widget']?.availability.state).toBe('resolving');
        const screen = await renderScreen(<InstalledWidgetSurface target={{ kind: 'app' }} recordRevision="revision-a"
            source={source} presentation="content" runtime={runtime({ pluginUiProjection })} testID="resolving-widget"
            reference={React.createElement('Reference', { testID: 'widget-reference' })} />);
        expect(screen.findByTestId('widget-reference')).toBeNull();
        expect(screen.findByTestId('resolving-widget-state-rows')).toBeTruthy();
        expect(screen.tree.findAllByType(SurfaceStateCard)).toEqual([]);
    });

    it('offers current-viewer Connect on a readable shared widget without an inputs writer', async () => {
        const consumer = { pluginId: 'acme.metrics', localId: 'metrics' };
        const instance: WidgetInstanceV1 = { v: 1, id: 'shared-copy', definition: { kind: 'installed', surface: source.surface },
            bindings: { connection: { kind: 'viewer', purpose: 'read' } } };
        const descriptor: WidgetInputDescriptorV1 & { resources: typeof consumer[] } = {
            resources: [consumer], connectedAccountPurposeBindings: [{ path: 'connection', purpose: 'read', consumer }],
            inputs: { fields: [{ path: 'connection', title: 'Cloud account', widget: 'select', connectedAccountOptions: true }] },
            inputSchema: { type: 'object', properties: { connection: { type: 'object', properties: {
                service: { type: 'object', properties: { pluginId: { type: 'string' }, localId: { type: 'string' } }, required: ['pluginId', 'localId'], additionalProperties: false },
                accountId: { type: 'string' } }, required: ['service', 'accountId'], additionalProperties: false } }, additionalProperties: false },
        };
        const resources = [{ id: consumer.localId, pluginId: consumer.pluginId,
            resourceKind: 'config' as const, scope: 'global' as const, connectedAccountPurposes: [{ purpose: 'read', serviceRefs: [{ pluginId: consumer.pluginId, localId: 'cloud' }] }] }];
        const scope = { serverId: 'home-a', accountId: 'viewer', owner: { kind: 'sessionBoard' as const, sessionId: 'shared' } };
        const selection = resolveWidgetViewerPurposeValuesV1({ instance, descriptor, profile: AccountProfileSchema.parse({ id: 'viewer' }),
            purposeBindings: { v: 1, bindings: [] }, resources, now: 1 });
        expect(selection.fields).toMatchObject([{ reasonCode: 'widget_viewer_connection_missing' }]);
        const resolution = resolveConfiguredWidgetTarget({ scope: { serverId: 'home-a', accountId: 'viewer', owner: { kind: 'sessionBoard', sessionId: 'shared' } },
            descriptor, resolvedInput: { status: 'selection_required', fields: selection.fields }, targetKind: 'app', appRuntime: runtime(),
            repairContext: { instance, descriptor, connection: { scope, machineId: 'machine-a', resources } }, readSession: () => { throw new Error('missing connection must not execute'); } });
        if (resolution.status === 'ready') throw new Error('the viewer has no connection');
        const screen = await renderScreen(<ConfiguredWidgetRefusal resolution={resolution} testID="shared-widget" />);
        const trigger = { getBoundingClientRect: () => ({ left: 80, top: 40, width: 120, height: 32 }) };
        await act(async () => screen.findHostByTestId('shared-widget-connect')!.props.onPress({ currentTarget: trigger }));
        const { Modal } = await import('@/modal');
        expect(vi.mocked(Modal.show).mock.calls.at(-1)?.[0].props?.request).toMatchObject({
            purposeRequest: { scope: { serverId: scope.serverId, accountId: scope.accountId }, machineId: 'machine-a',
                purpose: { consumer, purpose: 'read' } },
            purposeSettlement: 'resourceDefault',
        });
        expect(state.push).not.toHaveBeenCalled();
        expect(screen.findByTestId('shared-widget-inputs-repair')).toBeNull();
        expect(instance.bindings).toEqual({ connection: { kind: 'viewer', purpose: 'read' } });
        expect(state.mounts).toHaveLength(0);
        const sharedInputsWriter = vi.fn();
        await act(async () => { screen.tree.update(<ConfiguredWidgetRefusal resolution={resolution} testID="shared-widget" onRepairInputs={sharedInputsWriter} />); });
        await screen.pressByTestIdAsync('shared-widget-connect');
        expect(sharedInputsWriter).not.toHaveBeenCalled();
        const withoutCurrentPurpose = resolveConfiguredWidgetTarget({ scope, resolvedInput: { status: 'selection_required', fields: selection.fields },
            descriptor, targetKind: 'app', appRuntime: runtime(), repairContext: { instance, descriptor },
            readSession: () => { throw new Error('missing connection must not execute'); } });
        if (withoutCurrentPurpose.status === 'ready') throw new Error('the viewer has no connection');
        await act(async () => { screen.tree.update(<ConfiguredWidgetRefusal resolution={withoutCurrentPurpose} testID="shared-widget" onRepairInputs={sharedInputsWriter} />); });
        expect(screen.findByTestId('shared-widget-inputs-repair')).toBeNull();
        expect(screen.findByTestId('shared-widget-connect')).toBeNull();
    });

    it('keeps Session access loss and removed input types distinct from editable invalid inputs', async () => {
        const instance: WidgetInstanceV1 = { v: 1, id: 'copy', definition: { kind: 'installed', surface: source.surface },
            bindings: { source: { kind: 'value', value: 'old' } } };
        const descriptor = { inputs: { fields: [{ path: 'source', title: 'Repository', widget: 'select' as const,
            options: [{ value: 'old', label: 'Old repository' }] }] } };
        const repair = vi.fn();
        const manage = vi.fn();
        for (const [reasonCode, status] of [['widget_session_access_denied', 'denied'], ['widget_session_unavailable', 'unavailable'], ['input_type_unavailable', 'unavailable']] as const) {
            const resolution = withWidgetInputRepairOutcome({ status, reasonCode, fields: [{ path: 'source', status, reasonCode }] }, { instance, descriptor });
            const screen = await renderScreen(<ConfiguredWidgetRefusal resolution={resolution} testID={reasonCode} onRepairInputs={repair} onManagePlugin={manage} />);
            expect(screen.tree.findByType(SurfaceStateCard).props.diagnosticCode).toBe(reasonCode);
            expect(screen.tree.findByType(SurfaceStateCard).props.title).toContain(reasonCode === 'input_type_unavailable' ? 'Repository' : 'Old repository');
            if (reasonCode === 'input_type_unavailable') {
                expect(screen.findByTestId(`${reasonCode}-inputs-repair`)).toBeNull();
                await screen.pressByTestIdAsync(`${reasonCode}-manage-plugin`);
                expect(manage).toHaveBeenCalled();
            } else {
                await screen.pressByTestIdAsync(`${reasonCode}-inputs-repair`);
                expect(repair).toHaveBeenLastCalledWith(resolution.repair);
            }
            expect(screen.findByTestId(`${reasonCode}-connect`)).toBeNull();
        }
        expect(state.mounts).toHaveLength(0);
    });
    it('says once, neutrally, that a widget whose plugin is missing keeps its place, with Manage and the host\u2019s About', async () => {
        const manage = vi.fn();
        const about = vi.fn();
        const screen = await renderScreen(<WidgetAboutContext.Provider value={about}><ConfiguredWidgetRefusal resolution={{ status: 'unavailable', reasonCode: 'widget_type_unavailable',
            repair: { kind: 'type_unavailable' } }} testID="gone" onManagePlugin={manage} /></WidgetAboutContext.Provider>);
        const card = screen.tree.findByType(SurfaceStateCard);
        // Nothing here needs the viewer: an unavailable fact, not an amber warning (lab p-overview TEAM).
        // The shared replacement state keeps the fact and its next steps together.
        expect(card.props).toMatchObject({ kind: 'unavailable', replacesContent: true, title: t('projects.widgets.pluginUnavailable') });
        expect(card.props.reason).toBeUndefined();
        expect(screen.getTextContent()).not.toContain('Widgets');
        await screen.pressByTestIdAsync('gone-manage-plugin');
        await screen.pressByTestIdAsync('gone-about');
        expect(manage).toHaveBeenCalledTimes(1);
        expect(about).toHaveBeenCalledTimes(1);
    });
    it('repairs a lost pinned reference without exposing its raw value, and offers that field’s own choice', async () => {
        const instance: WidgetInstanceV1 = { v: 1, id: 'copy', definition: { kind: 'installed', surface: source.surface },
            bindings: { repo: { kind: 'value', value: 'opaque-repository-id' } } };
        const descriptor = { inputs: { fields: [{ path: 'repo', title: 'Repository', widget: 'select' as const, optionsSourceId: 'repositories' }] } };
        const resolution = withWidgetInputRepairOutcome({ status: 'invalid', reasonCode: 'widget_input_option_unavailable',
            fields: [{ path: 'repo', status: 'invalid', reasonCode: 'widget_input_option_unavailable' }] }, { instance, descriptor });
        const repair = vi.fn();
        const screen = await renderScreen(<ConfiguredWidgetRefusal resolution={resolution} testID="lost" onRepairInputs={repair} />);
        const card = screen.tree.findByType(SurfaceStateCard).props;
        const { t } = await import('@/text');
        expect(card.title).toBe(t('widgetAdd.inputUnavailable', { field: 'Repository' }));
        expect(card.reason).toBe(t('widgetAdd.invalidReason'));
        expect(card.action?.label).toBe(t('widgetAdd.chooseAnother', { field: 'Repository' }));
        await screen.pressByTestIdAsync('lost-inputs-repair');
        expect(repair).toHaveBeenCalledWith(expect.objectContaining({ kind: 'input', field: expect.objectContaining({ path: 'repo' }) }));
        expect(state.mounts).toHaveLength(0);
    });

    it('retires the mounted lifetime when an exact Session target changes under the same instance revision', async () => {
        const current = runtime();
        const render = (sessionId: string) => React.createElement(InstalledWidgetSurface, {
            target: { kind: 'session' as const, sessionId, session: createSessionFixture({ id: sessionId, serverId: 'home-a' }) },
            recordRevision: 'same-instance-revision', source, presentation: 'content' as const,
            runtime: current, testID: 'widget',
        });
        const screen = await renderScreen(render('session-a'));
        const firstKey = state.mounts.at(-1)!.mountInstanceKey;
        await screen.update(render('session-b'));
        const mountedB = state.mounts.at(-1)!;
        expect(mountedB.sessionId).toBe('session-b');
        expect(mountedB.mountInstanceKey).not.toBe(firstKey);
    });

    it('mounts an App widget with the app target and no Session facts', async () => {
        const appProjection = widgetProjectionOf(
            [{ pluginId: 'acme.review', localId: 'latest', title: 'Latest', target: 'app', homeDefault: 'shown' }],
            { 'acme.review': widgetInstalledPackage('acme.review', 'Review Assistant') },
        );
        await renderScreen(React.createElement(InstalledWidgetSurface, {
            target: { kind: 'app' as const },
            recordRevision: 'acme.review/latest',
            source: { kind: 'installedSurface' as const, surface: { pluginId: 'acme.review', localId: 'latest' } },
            presentation: 'content' as const,
            runtime: runtime({ pluginUiProjection: appProjection }),
            testID: 'widget',
        }));

        expect(state.mounts).toHaveLength(1);
        expect(state.mounts[0]!.sessionId).toBeUndefined();
        expect(state.mounts[0]!.policyContext).toBeUndefined();
        expect(state.mounts[0]!.inlineMount).toEqual({ role: WIDGET_ROLE, presentation: 'content' });
    });

    it('waits for saved View placement before mounting, then uses the hosted resource', async () => {
        const accountLifetime = {
            scope: { serverId: 'home-a', accountId: 'account-a' },
            isCurrent: () => true,
            onRetire: () => ({ dispose() {} }),
        } satisfies ServerAccountScopeLifetime;
        const appProjection = widgetProjectionOf(
            [{ pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_WIDGET_ID, title: 'Latest', target: 'app' }],
            { [ANALYTICS_VIEWS_PLUGIN_ID]: widgetInstalledPackage(ANALYTICS_VIEWS_PLUGIN_ID, 'Review Assistant') },
        );
        const screen = await renderScreen(React.createElement(InstalledWidgetSurface, {
            target: { kind: 'app' as const }, recordRevision: 'r',
            source: { kind: 'installedSurface' as const, surface: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_WIDGET_ID } },
            input: { artifactId: 'artifact-1' }, presentation: 'content' as const,
            runtime: runtime({ pluginUiProjection: appProjection, accountLifetime }), testID: 'saved-view-widget',
        }));

        expect(state.mounts).toHaveLength(0);
        expect(screen.findByTestId('widget-source-loading')).toBeTruthy();
        expect(placementAction.pending).toHaveLength(1);

        await act(async () => {
            placementAction.pending.shift()?.({ ok: true, result: { kind: 'hosted' } });
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(state.mounts).toHaveLength(1);
        expect(state.mounts[0]!.hostedSavedView).toBe(true);
        expect(screen.findByTestId('saved-view-widget')).toBeTruthy();
    });

    it('keeps a database View on its admitted computer placement', async () => {
        const accountLifetime = {
            scope: { serverId: 'home-a', accountId: 'account-a' },
            isCurrent: () => true,
            onRetire: () => ({ dispose() {} }),
        } satisfies ServerAccountScopeLifetime;
        const appProjection = widgetProjectionOf(
            [{ pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_WIDGET_ID, title: 'Latest', target: 'app' }],
            { [ANALYTICS_VIEWS_PLUGIN_ID]: widgetInstalledPackage(ANALYTICS_VIEWS_PLUGIN_ID, 'Review Assistant') },
        );
        await renderScreen(React.createElement(InstalledWidgetSurface, {
            target: { kind: 'app' as const }, recordRevision: 'r',
            source: { kind: 'installedSurface' as const, surface: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_WIDGET_ID } },
            input: { artifactId: 'artifact-2' }, presentation: 'content' as const,
            runtime: runtime({ pluginUiProjection: appProjection, accountLifetime }), testID: 'database-view-widget',
        }));

        expect(state.mounts).toHaveLength(0);
        await act(async () => {
            placementAction.pending.shift()?.({ ok: true, result: { machineId: 'machine-1', installationId: 'installation-1' } });
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(state.mounts).toHaveLength(1);
        expect(state.mounts[0]!.hostedSavedView).toBe(false);
        expect(state.mounts[0]!.automaticPlacement).toEqual({
            serverIdentityId: 'server-identity-a', machineId: 'machine-1', installationId: 'installation-1',
        });
    });

    it('keeps the settled hosted placement mounted while a View record update resolves again', async () => {
        const accountLifetime = {
            scope: { serverId: 'home-a', accountId: 'account-a' },
            isCurrent: () => true,
            onRetire: () => ({ dispose() {} }),
        } satisfies ServerAccountScopeLifetime;
        const appProjection = widgetProjectionOf(
            [{ pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_WIDGET_ID, title: 'Latest', target: 'app' }],
            { [ANALYTICS_VIEWS_PLUGIN_ID]: widgetInstalledPackage(ANALYTICS_VIEWS_PLUGIN_ID, 'Review Assistant') },
        );
        const props = {
            target: { kind: 'app' as const }, recordRevision: 'r',
            source: { kind: 'installedSurface' as const, surface: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_WIDGET_ID } },
            input: { artifactId: 'artifact-retained' }, presentation: 'content' as const,
            runtime: runtime({ pluginUiProjection: appProjection, accountLifetime }), testID: 'retained-view-widget',
        };
        const screen = await renderScreen(React.createElement(InstalledWidgetSurface, props));
        await act(async () => {
            placementAction.pending.shift()?.({ ok: true, result: { kind: 'hosted' } });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(screen.findByTestId('widget-source-loading')).toBeNull();
        placementAction.wake = 1;
        await screen.update(React.createElement(InstalledWidgetSurface, props));
        expect(screen.findByTestId('widget-source-loading')).toBeNull();
        expect(state.mounts.at(-1)?.hostedSavedView).toBe(true);
        expect(placementAction.pending).toHaveLength(1);
        await act(async () => {
            placementAction.pending.shift()?.({ ok: true, result: { kind: 'hosted' } });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(screen.findByTestId('widget-source-loading')).toBeNull();
        expect(state.mounts.at(-1)?.hostedSavedView).toBe(true);
    });

    it('does not reuse a settled placement for another Account', async () => {
        const accountA = {
            scope: { serverId: 'home-a', accountId: 'account-a' },
            isCurrent: () => true,
            onRetire: () => ({ dispose() {} }),
        } satisfies ServerAccountScopeLifetime;
        const accountB = {
            scope: { serverId: 'home-a', accountId: 'account-b' },
            isCurrent: () => true,
            onRetire: () => ({ dispose() {} }),
        } satisfies ServerAccountScopeLifetime;
        const appProjection = widgetProjectionOf(
            [{ pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_WIDGET_ID, title: 'Latest', target: 'app' }],
            { [ANALYTICS_VIEWS_PLUGIN_ID]: widgetInstalledPackage(ANALYTICS_VIEWS_PLUGIN_ID, 'Review Assistant') },
        );
        const props = {
            target: { kind: 'app' as const }, recordRevision: 'account-change',
            source: { kind: 'installedSurface' as const, surface: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_WIDGET_ID } },
            input: { artifactId: 'artifact-account-isolation' }, presentation: 'content' as const,
            runtime: runtime({ pluginUiProjection: appProjection, accountLifetime: accountA }), testID: 'account-isolation-widget',
        };
        const screen = await renderScreen(React.createElement(InstalledWidgetSurface, props));
        await act(async () => {
            placementAction.pending.shift()?.({ ok: true, result: { kind: 'hosted' } });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(state.mounts.at(-1)?.hostedSavedView).toBe(true);

        await screen.update(React.createElement(InstalledWidgetSurface, {
            ...props, runtime: runtime({ pluginUiProjection: appProjection, accountLifetime: accountB }),
        }));
        expect(screen.findByTestId('widget-source-loading')).toBeTruthy();
        expect(placementAction.pending).toHaveLength(1);
    });

    it('keeps an unopened View tab on the existing ordinary host while inactive', async () => {
        const accountLifetime = {
            scope: { serverId: 'home-a', accountId: 'account-a' },
            isCurrent: () => true,
            onRetire: () => ({ dispose() {} }),
        } satisfies ServerAccountScopeLifetime;
        placementAction.presented = false;
        const appProjection = widgetProjectionOf(
            [{ pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_WIDGET_ID, title: 'Latest', target: 'app' }],
            { [ANALYTICS_VIEWS_PLUGIN_ID]: widgetInstalledPackage(ANALYTICS_VIEWS_PLUGIN_ID, 'Review Assistant') },
        );
        const screen = await renderScreen(React.createElement(InstalledWidgetSurface, {
            target: { kind: 'app' as const }, recordRevision: 'inactive',
            source: { kind: 'installedSurface' as const, surface: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_WIDGET_ID } },
            input: { artifactId: 'artifact-inactive' }, presentation: 'content' as const,
            runtime: runtime({ pluginUiProjection: appProjection, accountLifetime }), testID: 'inactive-view-widget',
        }));
        expect(screen.findByTestId('widget-source-loading')).toBeNull();
        expect(placementAction.pending).toHaveLength(0);
        expect(state.mounts.at(-1)?.hostedSavedView).toBe(false);
    });

    it('never mounts a Session widget on the App host, or an App widget on a Session', async () => {
        const appProjection = widgetProjectionOf(
            [{ pluginId: 'acme.review', localId: 'latest', title: 'Latest', target: 'app' }],
            { 'acme.review': widgetInstalledPackage('acme.review', 'Review Assistant') },
        );
        const onApp = await renderScreen(React.createElement(InstalledWidgetSurface, {
            target: { kind: 'app' as const },
            recordRevision: 'r',
            source,
            presentation: 'content' as const,
            runtime: runtime(),
            testID: 'app-widget',
        }));
        const onSession = await renderScreen(React.createElement(InstalledWidgetSurface, {
            target: { kind: 'session' as const, sessionId: 'session-1', session: createSessionFixture({ id: 'session-1', serverId: 'home-a' }) },
            recordRevision: 'r',
            source: { kind: 'installedSurface' as const, surface: { pluginId: 'acme.review', localId: 'latest' } },
            presentation: 'content' as const,
            runtime: runtime({ pluginUiProjection: appProjection }),
            testID: 'session-widget',
        }));

        expect(state.mounts).toHaveLength(0);
        expect(onApp.findByTestId('app-widget-state')).toBeTruthy();
        expect(onSession.findByTestId('session-widget-state')).toBeTruthy();
    });

    beforeEach(() => {
        standardCleanup();
        state.mounts = [];
        state.legacyIdOnlySession = createSessionFixture({ id: 'session-1', serverId: 'home-a' });
        placementAction.pending = [];
        placementAction.wake = 0;
        placementAction.presented = true;
    });

    it('forwards the item\'s exact persisted bounded input as the plugin launch input', async () => {
        const onIntrinsicHeightChange = vi.fn();
        await renderScreen(React.createElement(InstalledWidgetSurface, {
            target: { kind: 'session' as const, sessionId: 'session-1', session: createSessionFixture({ id: 'session-1', serverId: 'home-a' }) },
            recordRevision: 'revision-a',
            source,
            input: { view: 'summary', limit: 5 },
            presentation: 'content' as const,
            runtime: runtime(),
            onIntrinsicHeightChange,
            testID: 'widget',
        }));

        expect(state.mounts).toHaveLength(1);
        // Verbatim: recomputing or substituting host metadata would silently change
        // what the person saved on the Board.
        expect(state.mounts[0]!.launchInput).toEqual({ view: 'summary', limit: 5 });
        expect(state.mounts[0]!.sessionId).toBe('session-1');
        expect(state.mounts[0]!.inlineMount).toEqual({ role: WIDGET_ROLE, presentation: 'content' });
        expect(state.mounts[0]!.onIntrinsicHeightChange).toBe(onIntrinsicHeightChange);
    });

    it('gives two simultaneous physical placements distinct mount identities', async () => {
        const current = runtime();
        await renderScreen(React.createElement(React.Fragment, null,
            React.createElement(InstalledWidgetSurface, {
                key: 'board',
                target: { kind: 'session' as const, sessionId: 'session-1', session: createSessionFixture({ id: 'session-1', serverId: 'home-a' }) },
                recordRevision: 'revision-a',
                source,
                presentation: 'content' as const,
                runtime: current,
                testID: 'widget-board',
            }),
            React.createElement(InstalledWidgetSurface, {
                key: 'companion',
                target: { kind: 'session' as const, sessionId: 'session-1', session: createSessionFixture({ id: 'session-1', serverId: 'home-a' }) },
                recordRevision: 'revision-a',
                source,
                presentation: 'fill' as const,
                runtime: current,
                testID: 'widget-companion',
            }),
        ));

        expect(state.mounts).toHaveLength(2);
        const keys = state.mounts.map((mount) => mount.mountInstanceKey);
        expect(keys.every((key) => typeof key === 'string' && key.length > 0)).toBe(true);
        // Reusing one key is how simultaneous placements collapse onto the legacy
        // singleton mount and start cancelling each other's lifetime.
        expect(new Set(keys).size).toBe(2);
    });

    it('allocates a fresh physical mount identity after availability retires the prior mount', async () => {
        const renderWidget = (current: SessionPluginRuntimeState) => React.createElement(InstalledWidgetSurface, {
            target: { kind: 'session' as const, sessionId: 'session-1', session: createSessionFixture({ id: 'session-1', serverId: 'home-a' }) },
            recordRevision: 'revision-a',
            source,
            presentation: 'content' as const,
            runtime: current,
            testID: 'widget',
        });
        const screen = await renderScreen(renderWidget(runtime()));
        const firstMountKey = state.mounts[0]!.mountInstanceKey;

        await screen.update(renderWidget(runtime({ pluginUiProjection: null, phase: 'establishing' })));
        expect(state.mounts).toHaveLength(1);

        await screen.update(renderWidget(runtime()));
        expect(state.mounts).toHaveLength(2);
        expect(state.mounts[1]!.mountInstanceKey).not.toBe(firstMountKey);
    });

    it('retires the physical mount identity when the persisted item revision changes', async () => {
        const renderWidget = (recordRevision: string) => React.createElement(InstalledWidgetSurface, {
            target: { kind: 'session' as const, sessionId: 'session-1', session: createSessionFixture({ id: 'session-1', serverId: 'home-a' }) },
            recordRevision,
            source,
            input: { view: recordRevision },
            presentation: 'content' as const,
            runtime: runtime(),
            testID: 'widget',
        });
        const screen = await renderScreen(renderWidget('revision-a'));
        const firstMountKey = state.mounts[0]!.mountInstanceKey;

        await screen.update(renderWidget('revision-b'));

        expect(state.mounts).toHaveLength(2);
        expect(state.mounts[1]!.launchInput).toEqual({ view: 'revision-b' });
        expect(state.mounts[1]!.mountInstanceKey).not.toBe(firstMountKey);
    });

    it('keeps the physical mount across unrelated projection and custody changes and remounts only on its own occurrence', async () => {
        const projectionWithExact = (coarseGeneration: number, exactGeneration: string, occurrenceId: string) => {
            const binding = normalizePluginUiInlineSurfaceBindingV1({
                pluginId: 'acme.review',
                surfaceId: 'review-status-widget',
                rendererId: 'review-native',
                role: WIDGET_ROLE,
                target: { kind: 'session' },
            });
            if (!binding) throw new Error('fixture must use an admitted inline binding');
            const entry = {
                id: 'surfacePlacement:acme.review:review-status-widget',
                pluginId: 'acme.review',
                occurrenceId,
                contributionKind: 'surfacePlacement',
                descriptorId: 'review-status-widget',
                binding,
                target: binding.target,
                renderer: { kind: 'declarative', contributionId: 'review-native' },
                display: { title: 'Review status' },
                availability: { state: 'available', reason: 'available', diagnostics: [] },
            };
            return normalizePluginUiProjection({
                v: 2,
                generation: coarseGeneration,
                installedPackagesById: {
                    'acme.review': {
                        id: 'acme.review',
                        displayName: 'Review Assistant',
                        enabled: true,
                        immutableGenerationId: exactGeneration,
                        occurrenceId,
                        source: { kind: 'local', path: '/plugins/acme.review' },
                    },
                },
                actionsById: {},
                familiesById: { pluginUi: { entriesById: { [entry.id]: entry } } },
            } as unknown as PluginProjectionV2);
        };
        const renderWidget = (current: SessionPluginRuntimeState) => React.createElement(InstalledWidgetSurface, {
            target: { kind: 'session' as const, sessionId: 'session-1', session: createSessionFixture({ id: 'session-1', serverId: 'home-a' }) },
            recordRevision: 'revision-a',
            source,
            presentation: 'content' as const,
            runtime: current,
            testID: 'widget',
        });
        const screen = await renderScreen(renderWidget(runtime({
            pluginUiProjection: projectionWithExact(7, 'gen-exact-1', 'occurrence-1'),
        })));
        const firstMountKey = state.mounts[0]!.mountInstanceKey;
        expect(state.mounts).toHaveLength(1);

        // Projection and custody generations change while this widget's installed
        // occurrence is unchanged: the live mount must survive
        // without losing transient plugin state. The host re-renders (so the
        // mount spy observes another render) but the physical lifetime key must
        // stay identical.
        await screen.update(renderWidget(runtime({
            pluginUiProjection: projectionWithExact(8, 'gen-exact-2', 'occurrence-1'),
        })));
        expect(state.mounts.at(-1)!.mountInstanceKey).toBe(firstMountKey);

        await screen.update(renderWidget(runtime({
            pluginUiProjection: projectionWithExact(9, 'gen-exact-2', 'occurrence-2'),
        })));
        expect(state.mounts.at(-1)!.mountInstanceKey).not.toBe(firstMountKey);

    });

    it('mounts with a real Session policy context rather than none', async () => {
        await renderScreen(React.createElement(InstalledWidgetSurface, {
            target: { kind: 'session' as const, sessionId: 'session-1', session: createSessionFixture({ id: 'session-1', serverId: 'home-a' }) },
            recordRevision: 'revision-a',
            source,
            presentation: 'content' as const,
            runtime: runtime(),
            testID: 'widget',
        }));

        const policyContext = state.mounts[0]!.policyContext as Record<string, unknown> | undefined;
        expect(policyContext).toBeDefined();
        expect(typeof policyContext!.isFeatureEnabled).toBe('function');
    });

    it('renders a typed state instead of mounting when no exact placement resolves', async () => {
        const screen = await renderScreen(React.createElement(InstalledWidgetSurface, {
            target: { kind: 'session' as const, sessionId: 'session-1', session: createSessionFixture({ id: 'session-1', serverId: 'home-a' }) },
            recordRevision: 'revision-a',
            source: {
                kind: 'installedSurface' as const,
                surface: { pluginId: 'acme.review', localId: 'removed-widget' },
            },
            presentation: 'content' as const,
            runtime: runtime(),
            testID: 'widget',
        }));

        expect(state.mounts).toHaveLength(0);
        expect(screen.findByTestId('widget-state')).toBeTruthy();
    });

    it('uses the admitted runtime Home for a legacy-shaped Session instead of a same-id store entry', async () => {
        state.legacyIdOnlySession = createSessionFixture({ id: 'session-1', serverId: 'home-b' });
        const exactSession = createSessionFixture({ id: 'session-1', serverId: undefined });
        await renderScreen(React.createElement(InstalledWidgetSurface, {
            target: { kind: 'session' as const, sessionId: 'session-1', session: exactSession },
            recordRevision: 'revision-a',
            source,
            presentation: 'content' as const,
            runtime: runtime({ serverId: 'home-a' }),
            testID: 'widget',
        }));

        expect(state.mounts).toHaveLength(1);
        expect(state.mounts[0]!.serverId).toBe('home-a');
    });

    it('fails closed when the shell Session projection belongs to another Home', async () => {
        const screen = await renderScreen(React.createElement(InstalledWidgetSurface, {
            target: { kind: 'session' as const, sessionId: 'session-1', session: createSessionFixture({ id: 'session-1', serverId: 'home-b' }) },
            recordRevision: 'revision-a',
            source,
            presentation: 'content' as const,
            runtime: runtime({ serverId: 'home-a' }),
            testID: 'widget',
        }));

        expect(state.mounts).toHaveLength(0);
        expect(screen.findByTestId('widget-state')).toBeTruthy();
    });
});

describe('UnavailableInstalledWidget', () => {
    // Lab dashboards ST "Loading · first time only": the header shows at once and the body keeps the
    // card's room with the widget skeleton, never a sentence about loading.
    it('reserves a first-time loading body with the widget skeleton, keeping the reason only for QA', async () => {
        const screen = await renderScreen(<UnavailableInstalledWidget unresolved={{ state: 'loading', reasonCode: 'widget_session_hydrating' }} testID="widget" />);
        expect(screen.findAllByType(SurfaceStateCard)).toHaveLength(0);
        expect(screen.findAllByType(ItemLoadStateRows)).toHaveLength(1);
        const coded = screen.root.findAll(node => (node.props as { diagnosticCode?: unknown }).diagnosticCode === 'widget_session_hydrating');
        expect(coded.length).toBeGreaterThan(0);
    });

    it('keeps the unavailable card with its cause', async () => {
        const screen = await renderScreen(<UnavailableInstalledWidget unresolved={{ state: 'unavailable', reasonCode: 'widget_type_unavailable' }} testID="widget" />);
        expect(screen.findAllByType(SurfaceStateCard)).toHaveLength(1);
        expect(screen.findAllByType(ItemLoadStateRows)).toHaveLength(0);
    });
});
