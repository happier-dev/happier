import * as React from 'react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { act, createMachineFixture, renderScreen } from '@/dev/testkit';
import { createRenderCommitCounter, useRenderCommitCounter } from '@/dev/testkit/performance/counts';
import { createPluginSurfaceContextFixture } from '@/dev/testkit/fixtures/pluginSurfaceContextFixture';
import { storage } from '@/sync/domains/state/storageStore';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { createPluginActionInputSelectionFactsPublication } from './pluginActionInputSelectionFacts';
import { useBoundPluginSurfaceController } from './boundPluginSurfaceController';
import { createCanonicalPluginReactNativeHostApiAdapter } from '../reactNative/hostApi';
import { createPluginUiPrivatePresentationHost } from './pluginUiPrivatePresentationHost';
import { PluginUiHostPresentationScope, PluginUiProvider } from '@happier-dev/plugin-ui/advanced';
import { projectHappierUiEnvironment } from '@happier-dev/plugin-ui/environment';
import { Collection, useHappierCollection, type CollectionAnatomy } from '@happier-dev/plugin-ui';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => {
    const base = await (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' });
    // The OS list/layout boundary mounts a fixed visible window. Internal
    // Collection cells, stage, row memoization and anatomy remain real.
    function FlatList(props: { data: readonly unknown[]; renderItem(input: { item: unknown; index: number }): React.ReactNode }) {
        return <>{props.data.slice(0, 16).map((item, index) => <React.Fragment key={index}>{props.renderItem({ item, index })}</React.Fragment>)}</>;
    }
    return { ...base, FlatList };
});

type Row = Readonly<{ id: string; title: string }>;
const keyOf = (row: Row) => row.id;
const noop = () => {};

describe('bound Collection consumer cost', () => {
    it.each([64, 256])('profiles a changed row, equal result and unrelated row in %i records', async size => {
        const previous = storage.getState();
        onTestFinished(() => storage.setState(previous, true));
        storage.setState({ machineListByServerId: { home: [createMachineFixture({ id: 'machine' })] }, machineListStatusByServerId: { home: 'idle' } });
        const lifetime = { scope: { serverId: 'home', accountId: 'viewer' }, isCurrent: () => true, onRetire: () => ({ dispose: noop }) };
        const surface = createPluginSurfaceContextFixture({ platform: 'ios', reducedMotion: true });
        const environment = projectHappierUiEnvironment(surface);
        const facts = { pluginId: 'acme.browser', contributionId: 'panel', surfaceId: 'profile', placement: 'browserSurface',
            platform: 'ios', channel: 'internal', machineId: 'machine', serverId: 'home', occurrenceId: 'profile:1',
            executionOrigin: { serverIdentityId: 'home-identity', materializationRef: { machineId: 'machine', materializationId: 'profile', pluginId: 'acme.browser' } },
            accountLifetime: lifetime, interactionEnabled: true, daemonInteractionEnabled: true,
            actionInputSelectionFactsKey: createPluginActionInputSelectionFactsPublication().publish({ targetPluginId: 'acme.browser' }),
        } as const;
        const collection = createRenderCommitCounter();
        const rows = new Map<string, number>();
        let augmentationAllocations = 0;
        let publish!: (next: readonly Row[]) => void;
        let current: readonly Row[] = Array.from({ length: size }, (_, index) => ({ id: String(index), title: `Relation ${index}` }));
        const anatomy: CollectionAnatomy<Row> = { glyph: () => null, title: row => {
            rows.set(row.id, (rows.get(row.id) ?? 0) + 1); return row.title;
        }, accessibilityLabel: row => row.title, testID: row => `profile:${row.id}`, columnTitles: { title: 'Relation' } };
        function Consumer({ items }: { items: readonly Row[] }) {
            useRenderCommitCounter(collection);
            const model = useHappierCollection({ items, keyOf, openKey: null, onOpenChange: noop });
            return <Collection model={model} anatomy={anatomy} presentation="table" detail="none" minListWidth={300}
                minDetailWidth={300} preferredListRatio={0.5} accessibilityLabel="Relations" />;
        }
        function BoundSurface() {
            const [items, setItems] = React.useState(current);
            publish = next => setItems(old => retainDeep(old, next));
            const controller = useBoundPluginSurfaceController({ facts });
            const adapter = React.useMemo(() => createCanonicalPluginReactNativeHostApiAdapter({ surface,
                requestSurface: controller.surfaceContext, handleRequest: controller.hostApi.handleRequest,
                installedMethods: controller.installedMethods, isCurrent: controller.isCurrent }), [controller]);
            React.useEffect(() => () => adapter.dispose(), [adapter]);
            // Same route-scoped factory lifetime as PluginSurfaceHost's
            // canonicalPrivatePresentationHost: row data is not a dependency.
            const host = React.useMemo(() => {
                augmentationAllocations++;
                return createPluginUiPrivatePresentationHost(undefined, { pluginId: facts.pluginId,
                    automations: { accountLifetime: lifetime, target: { kind: 'app' }, isCurrent: controller.isCurrent } });
            }, [controller]);
            return <PluginUiProvider context={surface} hostApi={adapter.api}><PluginUiHostPresentationScope environment={environment} presentationHost={host}>
                <Consumer items={items} />
            </PluginUiHostPresentationScope></PluginUiProvider>;
        }
        const screen = await renderScreen(<BoundSurface />);
        onTestFinished(() => screen.unmount());
        expect(rows.size).toBe(16);
        const samples: Record<string, unknown> = {};
        for (const [label, index] of [['changed', 0], ['equal', null], ['unrelated', size - 1]] as const) {
            collection.reset(); rows.clear(); augmentationAllocations = 0;
            current = current.map((row, i) => ({ ...row, ...(i === index ? { title: `${row.title} updated` } : {}) }));
            await act(async () => publish(current));
            samples[label] = { ...collection.read(), rowRenders: [...rows.values()].reduce((a, b) => a + b, 0), changedKeys: [...rows.keys()], augmentationAllocations };
        }
        console.log('BOUND_COLLECTION_PROFILE', size, JSON.stringify(samples));
        expect(samples).toEqual({
            changed: { renders: expect.any(Number), commits: 1, rowRenders: expect.any(Number), changedKeys: ['0'], augmentationAllocations: 0 },
            equal: { renders: 0, commits: 0, rowRenders: 0, changedKeys: [], augmentationAllocations: 0 },
            unrelated: { renders: 1, commits: 1, rowRenders: 0, changedKeys: [], augmentationAllocations: 0 },
        });
    });
});
