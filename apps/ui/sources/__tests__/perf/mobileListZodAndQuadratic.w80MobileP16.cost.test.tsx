import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginUiTargetedContributionSurfaceV1Schema } from '@happier-dev/protocol/plugins/ui/targetedContributions';
import { ActionOperationGetV1RequestSchema } from '@happier-dev/protocol/actions/operations/v1';

import { renderScreen } from '@/dev/testkit';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const listSpy = vi.hoisted(() => ({
    headers: [] as unknown[],
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});

vi.mock('@/components/ui/lists/virtualized', () => ({
    VirtualizedList: (props: Record<string, unknown>) => {
        if ('ListHeaderComponent' in props) listSpy.headers.push(props.ListHeaderComponent);
        return React.createElement('VirtualizedList', props);
    },
}));

vi.mock('@/sync/api/supporters/fetchSupportersWall', () => ({
    fetchSupportersWall: () => Promise.resolve({
        entries: [{ number: 1, name: 'Alice', since: 2025 }],
    }),
}));

vi.mock('@/components/settings/shell/SettingsPageHeader', () => ({
    SettingsPageHeader: (props: Record<string, unknown>) => React.createElement('SettingsPageHeader', props),
}));

vi.mock('@/sync/domains/actionOperations/useActionOperations', () => ({
    useActionOperation: () => null,
}));

vi.mock('@/sync/domains/server/serverProfiles', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        resolveServerProfileScopeIdForIdentifier: (id: string) => id,
    };
});

import { TargetedPluginSurfaceHost } from '@/components/plugins/surfaces/TargetedPluginSurfaceHost';
import { ApprovalAcceptedOperationStatusRow } from '@/components/approvals/BrowserOpenOperationStatus';
import { CreditsScreen } from '@/components/settings/credits/CreditsScreen';
import { describeDeploymentEnvironmentUpdateFields } from '@/components/approvals/DeploymentReviewApprovalFacts';
import { machineServiceAdoptionMissing } from '@/components/machines/services/adoption/machineServiceAdoptionPresentation';

describe('W80 Mobile P16 — render-body Zod memoization, VirtualizedList prop stability, and O(N) scan cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        listSpy.headers.length = 0;
    });

    it('TargetedPluginSurfaceHost and ApprovalAcceptedOperationStatusRow perform 0 Zod safeParse calls on parent rerenders', async () => {
        const surfaceSpy = vi.spyOn(PluginUiTargetedContributionSurfaceV1Schema, 'safeParse');
        const opSpy = vi.spyOn(ActionOperationGetV1RequestSchema, 'safeParse');

        const presentation = {
            surface: 'plugin.demo.panel',
            input: { tab: 'overview' },
            instanceKey: 'inst-1',
        } as any;
        const mounts: readonly any[] = [];
        const target = { kind: 'session', sessionId: 's1' } as any;
        const renderMountedSurface = () => React.createElement('Mounted');

        const request = {
            status: 'executed',
            execution: {
                ok: true,
                result: { operation: { operationId: 'op-1', serverId: 'srv-1' } },
            },
        } as any;

        function Host(props: Readonly<{ tick: number }>) {
            return (
                <>
                    <TargetedPluginSurfaceHost
                        presentation={presentation}
                        mounts={mounts}
                        target={target}
                        renderMountedSurface={renderMountedSurface}
                    />
                    <ApprovalAcceptedOperationStatusRow
                        request={request}
                        serverId="srv-1"
                        testID="op-row"
                    />
                    {React.createElement('Tick', { tick: props.tick })}
                </>
            );
        }

        const screen = await renderScreen(<Host tick={0} />);
        expect(surfaceSpy).toHaveBeenCalledTimes(1);
        expect(opSpy).toHaveBeenCalledTimes(1);

        for (let tick = 1; tick <= 4; tick += 1) {
            await act(async () => {
                await screen.update(<Host tick={tick} />);
            });
        }

        expect(surfaceSpy).toHaveBeenCalledTimes(1);
        expect(opSpy).toHaveBeenCalledTimes(1);
        await screen.unmount();
    });

    it('CreditsScreen preserves stable ListHeaderComponent identity across rerenders', async () => {
        const CreditsInner = (CreditsScreen as unknown as { type: React.ComponentType }).type;

        function DirectHost(props: Readonly<{ tick: number }>) {
            return (
                <>
                    <CreditsInner />
                    {React.createElement('Tick', { tick: props.tick })}
                </>
            );
        }

        const direct = await renderScreen(<DirectHost tick={0} />);
        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(listSpy.headers.length).toBeGreaterThanOrEqual(1);

        for (let tick = 1; tick <= 3; tick += 1) {
            await act(async () => {
                await direct.update(<DirectHost tick={tick} />);
            });
        }
        expect(listSpy.headers.length).toBe(4);
        expect(new Set(listSpy.headers).size).toBe(1);

        await direct.unmount();
    });

    it('describeDeploymentEnvironmentUpdateFields and machineServiceAdoptionMissing use O(N) Set lookups with 0 quadratic Array.includes/some scans', () => {
        const currentServices = Array.from({ length: 200 }, (_, i) => `svc-${i}`);
        const nextServices = Array.from({ length: 200 }, (_, i) => `svc-${i + 50}`);
        const approval = {
            environmentId: 'env-1',
            definition: { services: nextServices },
        } as any;

        const includesSpy = vi.spyOn(Array.prototype, 'includes');
        const res = describeDeploymentEnvironmentUpdateFields(
            approval,
            { name: 'prod', services: currentServices },
            {},
        );
        expect(res.rows.length).toBeGreaterThan(0);
        expect(includesSpy.mock.calls.length).toBeLessThan(10);
        includesSpy.mockRestore();

        const variables = Array.from({ length: 200 }, (_, i) => ({
            name: `VAR_${i}`,
            phase: (i % 2 === 0 ? 'runtime' : 'build') as 'runtime' | 'build',
            required: true,
        })) as any;
        const bindings = Array.from({ length: 150 }, (_, i) => ({
            name: `VAR_${i}`,
            phase: (i % 2 === 0 ? 'runtime' : 'build') as 'runtime' | 'build',
        }));

        const someSpy = vi.spyOn(Array.prototype, 'some');
        const missing = machineServiceAdoptionMissing(variables, bindings);
        expect(missing).toBe(50);
        expect(someSpy).toHaveBeenCalledTimes(0);
    });
});
