import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginServiceListFieldResourceResultV1Schema } from '@happier-dev/plugin-sdk/ui';
import { createPluginMountedResourceDemand } from '@/components/plugins/surfaces/pluginMountedResourceDemand';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import * as contextualStore from '@/components/plugins/surfaces/PluginContextualResourceStoreProvider';
import { ServiceColumnResourceBatch, type ServiceColumnDemand, type ServiceColumnValue } from './ServiceColumnResources';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

afterEach(() => {
    vi.restoreAllMocks();
    standardCleanup();
});

describe('ServiceColumnResources performance (D3)', () => {
    it('does not re-decode or re-run Zod safeParse when demands change with an identical snapshot', async () => {
        const payload = new TextEncoder().encode(JSON.stringify({
            v: 1,
            items: [
                { environmentId: 'env-1', value: '12 ms' },
                { environmentId: 'env-2', value: '18 ms' },
            ],
        }));
        const snapshot = {
            value: { contentType: 'application/json', bytes: payload },
            freshness: 'fresh' as const,
            error: null,
        };
        vi.spyOn(contextualStore, 'PluginContextualResourceState').mockImplementation((props: any) =>
            props.children(snapshot, { refresh: async () => {} }),
        );

        const safeParseSpy = vi.spyOn(PluginServiceListFieldResourceResultV1Schema, 'safeParse');
        const owner = createPluginMountedResourceDemand<ServiceColumnDemand, ServiceColumnValue>();
        const field = {
            id: 'latency',
            declaration: {
                id: 'latency',
                title: 'Latency',
                source: { kind: 'resource', resource: 'service-metrics' },
            },
        } as any;
        const resource = { pluginId: 'plugin-a', localId: 'service-metrics' };
        const binding = { kind: 'test' } as any;
        const demand1: ServiceColumnDemand = {
            key: 'k1',
            environmentId: 'env-1',
            collectorMachineId: 'm1',
            field,
            resource,
            includeTrend: true,
        };
        const demand2: ServiceColumnDemand = {
            key: 'k2',
            environmentId: 'env-2',
            collectorMachineId: 'm1',
            field,
            resource,
            includeTrend: true,
        };

        const screen = await renderScreen(
            React.createElement(ServiceColumnResourceBatch, {
                owner,
                demands: [demand1],
                binding,
                resource,
            }),
        );
        try {
            expect(safeParseSpy).toHaveBeenCalledTimes(1);

            // Simulate scroll mounting/unmounting cells with the exact same snapshot -> 0 extra Zod parses!
            await act(async () => {
                await screen.update(
                    React.createElement(ServiceColumnResourceBatch, {
                        owner,
                        demands: [demand1, demand2],
                        binding,
                        resource,
                    }),
                );
            });
            await act(async () => {
                await screen.update(
                    React.createElement(ServiceColumnResourceBatch, {
                        owner,
                        demands: [demand2],
                        binding,
                        resource,
                    }),
                );
            });
            expect(safeParseSpy).toHaveBeenCalledTimes(1);
        } finally {
            await screen.unmount();
        }
    });
});
