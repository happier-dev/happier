import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { PluginSurfacePageHeaderContext } from '@/components/plugins/shared/pluginSurfaceInteractionAvailability';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { OS: 'web', select: (options: any) => options.web ?? options.default },
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

const observedHeaderValues: unknown[] = [];

vi.mock('@/components/sessions/panes/PluginSurfaceFallback', () => ({
    PluginSurfaceFallback: () => {
        const value = React.useContext(PluginSurfacePageHeaderContext);
        observedHeaderValues.push(value);
        return React.createElement('PluginSurfaceFallback');
    },
}));

const STABLE_LAYERS = Object.freeze({
    status: 'ready' as const,
    layers: [],
    refresh: () => {},
});

vi.mock('@/components/sessions/work/context/useSessionContextLayers', () => ({
    useSessionContextLayers: () => STABLE_LAYERS,
}));

const { PluginAppPageLoadingFrame } = await import('@/components/plugins/shared/PluginPageIdentityHeader');
const { SessionContextLayersScope, SessionContextLayersObservation } = await import(
    '@/components/sessions/work/context/SessionContextLayersScope'
);

describe('whole-UI inline context provider stability pass 2 cost contracts', () => {
    afterEach(() => {
        standardCleanup();
        observedHeaderValues.length = 0;
    });

    it('keeps PluginSurfacePageHeaderContext value referentially stable across 10 unrelated PluginAppPageLoadingFrame parent re-renders', async () => {
        let bumpParent!: React.Dispatch<React.SetStateAction<number>>;

        function Harness() {
            const [, setTick] = React.useState(0);
            bumpParent = setTick;
            return <PluginAppPageLoadingFrame testID="plugin-loading-test" entryDetail={false} />;
        }

        const screen = await renderScreen(<Harness />);
        try {
            for (let i = 0; i < 10; i += 1) {
                await act(async () => {
                    bumpParent(v => v + 1);
                });
            }
            const distinctValues = new Set(observedHeaderValues);
            expect(distinctValues.size).toBe(1);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps LayerObservation context stable across 10 unrelated SessionContextLayersScope parent re-renders without re-rendering memoized consumers', async () => {
        let bumpParent!: React.Dispatch<React.SetStateAction<number>>;
        let consumerRenders = 0;
        const session = createSessionFixture({
            id: 'sess-layers-1',
            metadataVersion: 1,
            metadata: { path: '/repo', host: 'HostA', flavor: 'claude' } as any,
        });
        const stableParams = {
            sessionId: session.id,
            serverId: 'srv-1',
            ownerMetadata: session.metadata,
            metadataVersion: session.metadataVersion,
        } as any;

        const ConsumerLeaf = React.memo(function ConsumerLeaf() {
            return (
                <SessionContextLayersObservation params={stableParams}>
                    {(layers) => {
                        consumerRenders += 1;
                        return React.createElement('LayersConsumer', { status: layers.accountStatus });
                    }}
                </SessionContextLayersObservation>
            );
        });

        function Harness() {
            const [, setTick] = React.useState(0);
            bumpParent = setTick;
            const child = React.useMemo(() => <ConsumerLeaf />, []);
            return (
                <SessionContextLayersScope session={session} serverId="srv-1">
                    {child}
                </SessionContextLayersScope>
            );
        }

        const screen = await renderScreen(<Harness />);
        try {
            expect(consumerRenders).toBe(1);
            consumerRenders = 0;

            for (let i = 0; i < 10; i += 1) {
                await act(async () => {
                    bumpParent(v => v + 1);
                });
            }
            expect(consumerRenders).toBe(0);
        } finally {
            await screen.unmount();
        }
    });
});
