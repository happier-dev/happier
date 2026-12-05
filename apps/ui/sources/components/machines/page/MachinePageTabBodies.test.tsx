import * as React from 'react';
import { StyleSheet } from 'react-native';
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';

import { HappierSurfaceStateFrame } from '@happier-dev/plugin-ui/presentation';
import { renderScreen } from '@/dev/testkit';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { sessionListRuntimeClock } from '@/hooks/session/sessionListRuntimeClock';

import { MachinePageTabBodies } from './MachinePageTabBodies';
import { MachinePagePresenceProvider } from './machinePagePresence';
import type { MachinePageTabEntry } from './machinePageTabs';
import type { MachinePageTabBodyProps, MachinePageTabId, MachinePageTabParams } from './machinePageTabQuery';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

type Counts = { mounts: number; unmounts: number };
const counts = new Map<string, Counts>();
const presented = new Map<string, boolean>();
const lastParams = new Map<string, MachinePageTabParams>();

function useTracked(name: string) {
    const isPresented = useLayoutPresentationActive();
    presented.set(name, isPresented);
    React.useEffect(() => {
        const entry = counts.get(name) ?? { mounts: 0, unmounts: 0 };
        entry.mounts += 1;
        counts.set(name, entry);
        return () => { entry.unmounts += 1; };
    }, [name]);
}

function tabBody(id: MachinePageTabId) {
    return function TrackedBody(props: MachinePageTabBodyProps) {
        useTracked(id);
        lastParams.set(id, props.params);
        // Overview places its own Ask block inside its body; the other tabs' roots share the page's one.
        return id === 'overview' ? <TrackedAsk name="overview-ask" /> : null;
    };
}

function TrackedAsk(props: Readonly<{ name: string }>) {
    useTracked(props.name);
    return null;
}

const tabs: readonly MachinePageTabEntry[] = (['overview', 'processes', 'storage'] as const).map(id => ({
    id, titleKey: 'machineDetailPage.tabs.overview', Body: tabBody(id), suspendWhenHidden: id !== 'overview',
    parseParams: () => ({ id }) as MachinePageTabParams,
}));

function page(params: MachinePageTabParams, tabEntries = tabs) {
    const entry = tabEntries.find(tab => tab.id === params.id)!;
    const root = !('page' in params) || !params.page;
    return (
        <MachinePagePresenceProvider serverId="home-a" machineId="m1">
            <MachinePageTabBodies
                tabs={tabEntries}
                active={{ entry, params }}
                body={{ serverId: 'home-a', machineId: 'm1', machineName: 'Studio', setParams: () => {} }}
                barAccessoriesInBar={false}
                footer={<TrackedAsk name="page-ask" />}
                footerShown={params.id !== 'overview' && root}
            />
        </MachinePagePresenceProvider>
    );
}

function hostDisplay(tree: Awaited<ReturnType<typeof renderScreen>>, testID: string): unknown {
    const host = tree.findHostByTestId(testID);
    return host ? StyleSheet.flatten(host.props.style)?.display : 'absent';
}

describe('MachinePageTabBodies', () => {
    it('keeps one machine presence deadline subscriber as more tabs are visited', async () => {
        const activityTabs: readonly MachinePageTabEntry[] = tabs.map(tab => ({
            ...tab,
            suspendWhenHidden: undefined,
            hiddenMode: tab.id === 'overview' ? undefined : 'activity',
        }));
        const subscribe = vi.spyOn(sessionListRuntimeClock, 'subscribeWake');
        const tree = await renderScreen(page({ id: 'overview' }, activityTabs));
        try {
            expect(subscribe).toHaveBeenCalledTimes(1);
            await tree.update(page({ id: 'processes' }, activityTabs));
            await tree.update(page({ id: 'storage' }, activityTabs));
            await tree.update(page({ id: 'overview' }, activityTabs));
            expect(subscribe).toHaveBeenCalledTimes(1);
        } finally {
            await tree.unmount();
            subscribe.mockRestore();
        }
    });

    it.each([
        { id: 'processes', suspendWhenHidden: false },
        { id: 'overview', suspendWhenHidden: true },
    ] as const)('follows the $id declaration when hidden instead of choosing policy by tab id', async ({ id, suspendWhenHidden }) => {
        const store = createStore(() => ({ value: 0 }));
        let renders = 0;
        function LiveBody() {
            const value = useStore(store, state => state.value);
            renders += 1;
            return React.createElement('DeclaredTabValue', { value });
        }
        const entry: MachinePageTabEntry = {
            id, titleKey: 'machineDetailPage.tabs.overview', Body: LiveBody, suspendWhenHidden,
            parseParams: () => ({ id }) as MachinePageTabParams,
        };
        const other = tabs.find(tab => tab.id === 'storage')!;
        const render = (active: MachinePageTabEntry) => <MachinePageTabBodies
            tabs={[entry, other]} active={{ entry: active, params: active.parseParams({}) }}
            body={{ serverId: 'home-a', machineId: 'm1', machineName: 'Studio', setParams: () => {} }}
            barAccessoriesInBar={false} footer={null} footerShown={false}
        />;
        const tree = await renderScreen(render(entry));
        await tree.update(render(other));
        renders = 0;
        await act(async () => { store.setState({ value: 1 }); });
        expect(renders).toBe(suspendWhenHidden ? 0 : 1);
        await tree.update(render(entry));
        expect(tree.findByType('DeclaredTabValue').props.value).toBe(1);
        await tree.unmount();
    });

    // P03-ANDROID-FIX-2: a frozen (thrown-thenable) hidden body is re-attempted on every store update outside an
    // Offscreen render, and React 19.2 spawns a retry render each time; with updates landing during each retry
    // (an Android deep-link resume) that never settles. Tabs with nothing that must run while hidden use Activity.
    it.each(['processes', 'storage', 'guard'] as const)('commits nothing while the hidden %s tab body store updates', async id => {
        const { MACHINE_PAGE_TABS } = await import('./machinePageTabs');
        const store = createStore(() => ({ value: 0 }));
        function LiveBody() {
            return React.createElement('DeclaredTabValue', { value: useStore(store, state => state.value) });
        }
        const entry: MachinePageTabEntry = { ...MACHINE_PAGE_TABS.find(tab => tab.id === id)!, Body: LiveBody };
        const other = tabs.find(tab => tab.id === 'overview')!;
        let commits = 0;
        const render = (active: MachinePageTabEntry) => <React.Profiler id="tabs" onRender={() => { commits += 1; }}>
            <MachinePageTabBodies
                tabs={[entry, other]} active={{ entry: active, params: active.parseParams({}) }}
                body={{ serverId: 'home-a', machineId: 'm1', machineName: 'Studio', setParams: () => {} }}
                barAccessoriesInBar={false} footer={null} footerShown={false}
            />
        </React.Profiler>;
        const tree = await renderScreen(render(entry));
        await tree.update(render(other));
        commits = 0;
        for (let value = 1; value <= 3; value++) await act(async () => { store.setState({ value }); });
        expect(commits).toBe(0);
        await tree.update(render(entry));
        expect(tree.findByType('DeclaredTabValue').props.value).toBe(3);
        await tree.unmount();
    });

    it('keeps a visited tab and its Ask composer mounted across a tab round-trip, hidden and quiet while another tab shows', async () => {
        counts.clear();
        const tree = await renderScreen(page({ id: 'overview' }));
        await tree.update(page({ id: 'processes', sort: 'cpu' }));
        await tree.update(page({ id: 'overview' }));
        await tree.update(page({ id: 'processes', sort: 'cpu' }));

        expect(counts.get('overview')).toEqual({ mounts: 1, unmounts: 0 });
        expect(counts.get('overview-ask')).toEqual({ mounts: 1, unmounts: 0 });
        expect(counts.get('processes')).toEqual({ mounts: 1, unmounts: 0 });
        expect(counts.get('page-ask')).toEqual({ mounts: 1, unmounts: 0 });
        // The hidden Overview takes no space and stops its presentation work (vitals demand, composer).
        expect(presented.get('overview')).toBe(false);
        expect(presented.get('processes')).toBe(true);
        expect(hostDisplay(tree, 'machine-page-tab-body.overview')).toBe('none');
        expect(hostDisplay(tree, 'machine-page-tab-body.processes')).not.toBe('none');
        // A retained tab keeps the params it was left with.
        expect(lastParams.get('processes')).toEqual({ id: 'processes', sort: 'cpu' });

        await tree.update(page({ id: 'overview' }));
        expect(presented.get('overview')).toBe(true);
        expect(presented.get('page-ask')).toBe(false);
        await tree.unmount();
    });

    it('sizes the tab body and the page Ask block to their content, so the Ask closes the tab in the page scroll instead of splitting its height', async () => {
        const tree = await renderScreen(page({ id: 'processes' }));
        for (const testID of ['machine-page-tab-body.processes', 'machine-page-tab-footer']) {
            const style = StyleSheet.flatten(tree.findHostByTestId(testID)?.props.style) ?? {};
            expect(style.flex ?? 0).toBe(0);
            expect(style.flexGrow ?? 0).toBe(0);
        }
        await tree.unmount();
    });

    it.each([false, true])('lifts a sized state only when the body fills its height (scroll owned: %s), so no slack stands above Ask', async (scrollOwned) => {
        const entry: MachinePageTabEntry = {
            id: 'processes', titleKey: 'machineDetailPage.tabs.overview', parseParams: () => ({ id: 'processes' }) as MachinePageTabParams,
            Body: () => <HappierSurfaceStateFrame size="page" testID="tab-state">{null}</HappierSurfaceStateFrame>,
        };
        const tree = await renderScreen(<MachinePagePresenceProvider serverId="home-a" machineId="m1">
            <MachinePageTabBodies tabs={[entry]} active={{ entry, params: { id: 'processes' } }}
                body={{ serverId: 'home-a', machineId: 'm1', machineName: 'Studio', setParams: () => {} }}
                barAccessoriesInBar={false} footer={<TrackedAsk name="page-ask" />} footerShown scrollOwned={scrollOwned} />
        </MachinePagePresenceProvider>);
        try {
            const frame = StyleSheet.flatten(tree.findHostByTestId('tab-state')?.props.style) ?? {};
            // In the page scroll the body is its content's height: the state's room ends where it does, Ask right after.
            if (scrollOwned) expect(Number(frame.paddingBottom)).toBeGreaterThan(Number(frame.paddingTop));
            else expect(frame.paddingBottom).toBe(frame.paddingTop);
        } finally { await tree.unmount(); }
    });

    it('hides the page Ask block on a page a tab pushes without rebuilding it, and switching tabs keeps it', async () => {
        counts.clear();
        const tree = await renderScreen(page({ id: 'processes' }));
        await tree.update(page({ id: 'storage', page: 'worktrees' }));
        expect(presented.get('page-ask')).toBe(false);
        await tree.update(page({ id: 'storage' }));
        expect(presented.get('page-ask')).toBe(true);
        expect(counts.get('page-ask')).toEqual({ mounts: 1, unmounts: 0 });
        expect(counts.get('overview')).toBeUndefined();
        await tree.unmount();
    });
});
