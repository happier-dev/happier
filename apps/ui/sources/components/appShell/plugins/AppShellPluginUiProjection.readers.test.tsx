// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { EMPTY_PLUGIN_UI_PROJECTION, normalizePluginInstalledUiDeclarations } from '@/sync/domains/plugins/ui/projection';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { useCollectionListExtensions } from '@/components/ui/lists/collection/useCollectionListExtensions';
import { useHomeWidgetCandidates } from '@/components/hub/layout/useHomeWidgetCandidates';
import { useConnectedServicesAgents } from '@/components/settings/connectedServices/model/useConnectedServicesAgents';
import {
    AppShellPluginUiProjectionValueProvider,
    type AppShellPluginUiProjectionValue,
} from './AppShellPluginUiProjection';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

/**
 * Always-mounted Home readers (the Home widget inventory and the Get set up block's connected-services
 * agents) consume the AppShell projection's declarations and placement facts only. Client-executable
 * activation is a diagnostic the AppShell republishes several times while plugins load at cold start;
 * it must not redraw these readers (iOS cold start: each such publication redrew Home's whole setup
 * block and widget section, ~600–1,150 components per publication).
 */
it('keeps Home readers quiet through executable-activation-only publications and delivers a declaration change', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const renders = { widgets: 0, agents: 0 };
    const WidgetProbe = React.memo(function WidgetProbe() {
        useHomeWidgetCandidates();
        renders.widgets += 1;
        return null;
    });
    const AgentsProbe = React.memo(function AgentsProbe() {
        useConnectedServicesAgents({ agents: 'cached' });
        renders.agents += 1;
        return null;
    });
    const value: AppShellPluginUiProjectionValue = {
        pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null,
        phase: 'current', interactionEnabled: true, machineId: null, serverId: null,
        platform: 'web', accountLifetime: null,
        reloadConnectedAccountProjection: () => {}, clientExecutableActivation: { status: 'establishing' },
        reloadClientExecutables: () => {},
    };
    const render = async (next: AppShellPluginUiProjectionValue) => {
        await act(async () => root.render(
            <AppShellPluginUiProjectionValueProvider value={next}><WidgetProbe /><AgentsProbe /></AppShellPluginUiProjectionValueProvider>,
        ));
    };
    try {
        await render(value);
        renders.widgets = 0;
        renders.agents = 0;
        for (const status of ['establishing', 'ready', 'establishing', 'ready'] as const) {
            await render({ ...value, clientExecutableActivation: { status } });
        }
        expect(renders).toEqual({ widgets: 0, agents: 0 });
        await render({ ...value, pluginUiProjection: { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 2 }, machineId: 'machine-a' });
        expect(renders.widgets).toBe(1);
        expect(renders.agents).toBeGreaterThan(0);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

function listProjection(entity: 'sessionWork' | 'discussion') {
    const manifest = PluginManifestV2Schema.parse({
        schemaVersion: 2, id: `com.acme.${entity.toLowerCase()}`, version: '1.0.0',
        displayName: 'List details', runtime: { apiVersion: 1 },
        contributes: { ui: { listExtensions: [{ id: 'list-details', entity,
            filterFields: [{ id: 'release-branch', title: 'Release branch', source: { factKey: 'branch' },
                value: { kind: 'set' } }],
            rowMark: { fieldId: 'release-branch', slot: 'context' },
        }] } },
    });
    return normalizePluginInstalledUiDeclarations(projectPluginPortableUiDeclarationsV1(manifest), 'web');
}

const COLLECTION_VALUE: AppShellPluginUiProjectionValue = {
    pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null,
    phase: 'current', interactionEnabled: true, machineId: null, serverId: null,
    platform: 'web', accountLifetime: null,
    reloadConnectedAccountProjection() {}, reloadClientExecutables() {},
    clientExecutableActivation: { status: 'establishing' },
};
const SESSION_FACTS = new Map([['branch', (row: string) => row]]);

it('does not render Session list extensions for a foreign entity publication', async () => {
    const root = createRoot(document.createElement('div'));
    const own = listProjection('sessionWork');
    const foreign = listProjection('discussion');
    const commits: (string | null)[] = [];
    const SessionFields = React.memo(function SessionFields() {
        const { details } = useCollectionListExtensions('sessionWork', SESSION_FACTS);
        React.useLayoutEffect(() => { commits.push(details[0]?.render('release/next') ?? null); });
        return null;
    });
    const render = async (pluginUiProjection: AppShellPluginUiProjectionValue['pluginUiProjection']) => {
        await act(async () => root.render(<AppShellPluginUiProjectionValueProvider value={{ ...COLLECTION_VALUE, pluginUiProjection }}>
            <SessionFields />
        </AppShellPluginUiProjectionValueProvider>));
    };
    try {
        await render(own);
        expect(commits.at(-1)).toBe('release/next');
        commits.length = 0;
        await render({ ...own, listExtensionsById: { ...own.listExtensionsById, ...foreign.listExtensionsById },
            installedPackagesById: { ...own.installedPackagesById, ...foreign.installedPackagesById } });
        expect(commits).toEqual([]);
        await render(foreign);
        expect(commits).toEqual([null]);
    } finally { await act(async () => root.unmount()); }
});

it('does not allocate number or date formatters for empty or set-only lists', async () => {
    const root = createRoot(document.createElement('div'));
    const projection = listProjection('sessionWork');
    const dates = vi.spyOn(Intl, 'DateTimeFormat');
    const numbers = vi.spyOn(Intl, 'NumberFormat');
    function Lists() {
        const empty = useCollectionListExtensions('workflow', SESSION_FACTS);
        const sets = useCollectionListExtensions('sessionWork', SESSION_FACTS);
        return <>{empty.details.length}:{sets.details[0]?.render('release/next')}</>;
    }
    try {
        await act(async () => root.render(<AppShellPluginUiProjectionValueProvider value={{ ...COLLECTION_VALUE, pluginUiProjection: projection }}>
            <Lists />
        </AppShellPluginUiProjectionValueProvider>));
        expect(dates).not.toHaveBeenCalled();
        expect(numbers).not.toHaveBeenCalled();
    } finally {
        await act(async () => root.unmount());
        dates.mockRestore();
        numbers.mockRestore();
    }
});

it('delivers the last Inbox section while the Machine catalog is still establishing', async () => {
    const { useAppShellMachinePresentationCoverage } = await import('./AppShellPluginUiProjection');
    const { createAppShellPluginUiProjectionPublication } = await import('./appShellPluginUiProjectionPublication');
    const { createPluginAccountAvailabilityReaderStore } = await import('@/sync/domains/plugins/availability/reader');
    const scope = { serverId: 'inbox-home', accountId: 'inbox-account' };
    const lifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const store = createPluginAccountAvailabilityReaderStore({ hostBundledUi: [] });
    store.replace({ scope, snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    const owner = createAppShellPluginUiProjectionPublication();
    const machineIds = ['inbox-machine'];
    const sections = ['resourcesById', 'actionsById', 'familiesById.pluginUi'] as const;
    owner.publishSources({ accountLifetime: lifetime, availabilityInputs: store.bind(scope).readUiProjectionInputs(),
        hostBundledUiEnabled: false, activeServerId: scope.serverId, serverProfilesGeneration: 1, activeInventoryLoaded: true,
        onlineMachineIds: machineIds, selectableMachineIds: machineIds });
    const report = { pluginUiProjection: null, pluginBrowserProjection: null, phase: 'establishing' as const,
        interactionEnabled: false, machineId: machineIds[0]!, serverId: scope.serverId, platform: 'web' as const,
        accountLifetime: lifetime };
    await act(async () => owner.publishMachineCurrentness(report.machineId, lifetime, {
        ...report, currentPresentationSections: sections.slice(0, -1),
    }));
    const committed = vi.fn();
    const release = owner.subscribe(committed, 'committed');
    function InboxCoverage() {
        return <span>{useAppShellMachinePresentationCoverage(lifetime, machineIds, sections)}</span>;
    }
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
        await act(async () => root.render(<AppShellPluginUiProjectionValueProvider
            value={{ ...COLLECTION_VALUE, accountLifetime: lifetime, serverId: scope.serverId }} publication={owner}>
            <InboxCoverage />
        </AppShellPluginUiProjectionValueProvider>));
        expect(container.textContent).toBe('pending');
        await act(async () => owner.publishMachineCurrentness(report.machineId, lifetime, {
            ...report, currentPresentationSections: sections,
        }));
        expect(owner.getSnapshot().projectionUnion.phase).toBe('establishing');
        expect(committed).toHaveBeenCalledTimes(0);
        expect(container.textContent).toBe('complete');
    } finally {
        await act(async () => root.unmount());
        release();
        owner.dispose();
        store.clear();
    }
});
