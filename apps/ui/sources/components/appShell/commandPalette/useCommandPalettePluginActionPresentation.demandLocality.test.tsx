import * as React from 'react';
import { expect, it, onTestFinished } from 'vitest';
import { renderHook } from '@/dev/testkit';

const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
const { CommandPalettePluginActionProjectionDemand } = await import('./useCommandPalettePluginActionPresentation');
type ShellValue = import('@/components/appShell/plugins/AppShellPluginUiProjection').AppShellPluginUiProjectionValue;

// The open palette acquires each Machine's projection, and every answer republishes the AppShell
// projection. The demand reads only the Account lifetime, so those republishes must not redraw it.
it('does not redraw the open palette Machine demand when the AppShell projection republishes for the same Account', async () => {
    let shell: ShellValue = { pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null,
        phase: 'establishing', interactionEnabled: false, machineId: null, serverId: null, platform: 'web', accountLifetime: null,
        reloadConnectedAccountProjection() {}, clientExecutableActivation: { status: 'establishing' }, reloadClientExecutables() {} };
    let demandCommits = 0;
    const demand = React.createElement(React.Profiler, { id: 'demand', onRender: () => { demandCommits += 1; } },
        React.createElement(CommandPalettePluginActionProjectionDemand));
    const wrapper = ({ children }: React.PropsWithChildren) => React.createElement(AppShellPluginUiProjectionValueProvider,
        { value: shell, children: React.createElement(React.Fragment, null, demand, children) });
    const hook = await renderHook(() => null, { wrapper });
    onTestFinished(() => hook.unmount());
    const baseline = demandCommits;
    for (let generation = 1; generation <= 5; generation += 1) {
        shell = { ...shell, phase: generation % 2 ? 'current' : 'establishing', interactionEnabled: generation % 2 === 1,
            connectedAccountProjectionRevision: generation, clientExecutableActivation: { status: generation % 2 ? 'ready' : 'establishing' },
            pluginUiProjection: { ...EMPTY_PLUGIN_UI_PROJECTION, generation } };
        await hook.rerender();
    }
    expect(demandCommits - baseline).toBe(0);
});

// Entering and leaving a Session must not rebuild the app-scope Action presentation (a pass over every
// projected Action's fields) while the app projection itself is unchanged.
it('builds the app-scope Action presentation once per app projection across Session entries and exits', async () => {
    const { vi } = await import('vitest');
    const { parseDaemonContributionRegistryProjectionDescribeResponse } = await import('@/sync/api/daemon/daemonContributionRegistryProjectionProtocol');
    const { publishDaemonMergedProjectionInputs } = await import('@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters');
    const { useCommandPalettePluginActionPresentation } = await import('./useCommandPalettePluginActionPresentation');
    const parsed = parseDaemonContributionRegistryProjectionDescribeResponse({ protocolVersion: 1, projectionDigest: 'd', projection: {
        v: 2, generation: 3,
        installedPackagesById: { 'acme.review': { id: 'acme.review', displayName: 'Review', enabled: true, source: { kind: 'local', locator: '/plugins/review' } } },
        actionsById: { 'acme.review/refresh': { id: 'refresh', pluginId: 'acme.review', occurrenceId: 'review-current',
            title: 'Refresh', scopes: ['global'], surfaces: ['plugin'], execution: { target: 'daemon' }, dangerLevel: 'safe',
            inputHints: { title: 'Refresh', submitLabel: 'Refresh', fields: [{ path: 'reason', title: 'Reason', widget: 'textarea' }] } } },
        familiesById: {},
    } });
    if (!parsed) throw new Error('Expected an admitted describe answer');
    const appProjection = publishDaemonMergedProjectionInputs({ projection: parsed.projection, resourceDeclarations: 'complete' }).pluginUiProjection;
    const hints = appProjection.actionsById['acme.review/refresh']!.inputHints!;
    const fields = vi.fn(() => hints.fields);
    const counted = { ...appProjection.actionsById['acme.review/refresh']!, inputHints: Object.defineProperty({ ...hints }, 'fields', { get: fields, enumerable: true }) };
    const shell: ShellValue = { pluginUiProjection: { ...appProjection, actionsById: { ...appProjection.actionsById, 'acme.review/refresh': counted } }, pluginBrowserProjection: null,
        phase: 'current', interactionEnabled: true, machineId: null, serverId: null, platform: 'web', accountLifetime: null,
        reloadConnectedAccountProjection() {}, clientExecutableActivation: { status: 'ready' }, reloadClientExecutables() {} };
    const wrapper = ({ children }: React.PropsWithChildren) => React.createElement(AppShellPluginUiProjectionValueProvider, { value: shell, children });
    const hook = await renderHook(({ sessionId }: { sessionId: string | null }) => useCommandPalettePluginActionPresentation(sessionId, false, true),
        { wrapper, initialProps: { sessionId: null as string | null } });
    onTestFinished(() => hook.unmount());
    const first = fields.mock.calls.length;
    for (const sessionId of ['session-a', null, 'session-b', null]) await hook.rerender({ sessionId });
    expect(first).toBeGreaterThan(0);
    expect(fields.mock.calls.length - first).toBe(0);
});

// X4 (COMPETITOR W8): a closed palette with no bound plugin Action shortcut demands nothing. The AppShell root must not
// follow the projection's republishes nor build an Action presentation it will never run.
it('stays still and builds nothing while the palette is closed and no plugin Action shortcut is bound', async () => {
    const { useCommandPalettePluginActionPresentation } = await import('./useCommandPalettePluginActionPresentation');
    let shell: ShellValue = { pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null,
        phase: 'current', interactionEnabled: true, machineId: null, serverId: null, platform: 'web', accountLifetime: null,
        reloadConnectedAccountProjection() {}, clientExecutableActivation: { status: 'ready' }, reloadClientExecutables() {} };
    let renders = 0;
    let latest: ReturnType<typeof useCommandPalettePluginActionPresentation> | 'unset' = 'unset';
    function Probe() { renders += 1; latest = useCommandPalettePluginActionPresentation(null, false, false); return null; }
    // One element across wrapper renders: only a subscription or context change can redraw it.
    const probe = React.createElement(Probe);
    const wrapper = ({ children }: React.PropsWithChildren) => React.createElement(AppShellPluginUiProjectionValueProvider,
        { value: shell, children: React.createElement(React.Fragment, null, probe, children) });
    const hook = await renderHook(() => null, { wrapper });
    onTestFinished(() => hook.unmount());
    const baseline = renders;
    for (let generation = 1; generation <= 5; generation += 1) {
        shell = { ...shell, pluginUiProjection: { ...EMPTY_PLUGIN_UI_PROJECTION, generation } };
        await hook.rerender();
    }
    expect(renders - baseline).toBe(0);
    expect(latest).toBeUndefined();
});

// UN P1-2: the closed palette must not walk the Home's Machine list (manage affordances) on each inventory publication.
it('reads no Machine manage facts while the palette is closed and no plugin Action shortcut is bound', async () => {
    const { useCommandPalettePluginActionPresentation } = await import('./useCommandPalettePluginActionPresentation');
    const { createHydratedPlainMachineFixture } = await import('@/dev/testkit');
    const { storage } = await import('@/sync/domains/state/storage');
    const initial = storage.getState();
    onTestFinished(() => storage.setState(initial, true));
    let accessReads = 0;
    const machine = () => {
        const fixture = createHydratedPlainMachineFixture({ id: 'machine-a', accountId: 'account-a' });
        const access = fixture.access;
        return Object.defineProperty(fixture, 'access', { get: () => { accessReads += 1; return access; } });
    };
    storage.setState({ machineListByServerId: { 'server-a': [machine()] } });
    const shell: ShellValue = { pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null,
        phase: 'current', interactionEnabled: true, machineId: null, serverId: 'server-a', platform: 'web', accountLifetime: null,
        reloadConnectedAccountProjection() {}, clientExecutableActivation: { status: 'ready' }, reloadClientExecutables() {} };
    const wrapper = ({ children }: React.PropsWithChildren) => React.createElement(AppShellPluginUiProjectionValueProvider, { value: shell, children });
    const hook = await renderHook(() => useCommandPalettePluginActionPresentation(null, false, false), { wrapper });
    onTestFinished(() => hook.unmount());
    for (let publication = 1; publication <= 3; publication += 1) {
        storage.setState({ machineListByServerId: { 'server-a': [machine()] } });
        await hook.rerender();
    }
    expect(accessReads).toBe(0);
});
