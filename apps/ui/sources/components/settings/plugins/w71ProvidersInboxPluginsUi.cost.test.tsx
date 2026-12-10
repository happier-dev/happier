import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';

const state = vi.hoisted(() => ({
    availabilityCalls: [] as Array<Readonly<{ fn: string; pluginId: string | undefined; options: unknown }>>,
}));

vi.mock('@/sync/domains/plugins/availability/projection', () => ({
    classifyUnavailablePluginRelease: () => ({ kind: 'unavailable', code: 'account_availability_not_loaded' }),
    useActivePluginAccountAvailabilityReader: (pluginId?: string, options?: unknown) => {
        state.availabilityCalls.push({ fn: 'useActivePluginAccountAvailabilityReader', pluginId, options });
        return null;
    },
    usePluginAccountAvailabilityReader: (_scope: unknown, pluginId?: string, options?: unknown) => {
        state.availabilityCalls.push({ fn: 'usePluginAccountAvailabilityReader', pluginId, options });
        return null;
    },
}));

vi.mock('@/sync/domains/plugins/availability/packageAssetSource', () => ({
    getActivePluginAccountPackageAssetSource: () => null,
}));

vi.mock('@/components/approvals/useMountedActionExecution', () => ({
    useMountedActionExecution: () => ({
        binding: { scope: { serverId: 'server-a', accountId: 'acct-a' }, isCurrent: () => true },
        ready: true,
        execute: vi.fn(),
        executeForPresentation: vi.fn(),
    }),
}));

vi.mock('@/sync/domains/machines/useMachineInventorySnapshots', () => ({
    useAllProfileMachineInventorySnapshots: () => [],
}));

vi.mock('@/sync/store/hooks', () => ({
    useActiveServerAccountScopeLifetime: () => ({
        scope: { serverId: 'server-a', accountId: 'acct-a' },
        isCurrent: () => true,
        onRetire: () => ({ dispose: () => {} }),
    }),
    useActiveServerAccountScope: () => ({ serverId: 'server-a', accountId: 'acct-a' }),
}));

vi.mock('@/components/ui/surfaces/SurfaceStateCard', () => ({
    SurfaceStateCard: () => null,
}));

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ getPreferredLanguage: () => 'en', translate: (k) => k });
});

import { usePluginMachineMatrix } from './machines/usePluginMachineMatrix';
import { usePluginProjectScopeControl } from './model/usePluginProjectScopeControl';
import { InboxPluginAvailability } from '@/components/inbox/InboxPluginAvailability';

afterEach(standardCleanup);

describe('W71 Item 3 (materializations/read): exact single-plugin availability demand', () => {
    beforeEach(() => {
        state.availabilityCalls.length = 0;
    });

    it('single-plugin availability callers pass exact: true so none escalate to 55 KB full inventory', async () => {
        await renderHook(() => usePluginMachineMatrix({ pluginId: 'happier.channels' }));
        await renderHook(() => usePluginProjectScopeControl('happier.channels'));
        await renderScreen(<InboxPluginAvailability serverId="server-a" pluginId="happier.channels" />);

        expect(state.availabilityCalls).toHaveLength(3);
        const unexactCalls = state.availabilityCalls.filter((c) => {
            const opts = c.options as { exact?: boolean; enabled?: boolean } | undefined;
            return opts?.enabled !== false && opts?.exact !== true;
        });
        console.info('W71_AVAILABILITY_EXACT_AUDIT', JSON.stringify({ total: state.availabilityCalls.length, unexact: unexactCalls.length }));
        expect(unexactCalls).toEqual([]);
    });

    it('usePluginMachineMatrix preserves Account-wide demand when pluginId is omitted', async () => {
        await renderHook(() => usePluginMachineMatrix({}));
        expect(state.availabilityCalls).toHaveLength(1);
        expect(state.availabilityCalls[0]!.pluginId).toBeUndefined();
        expect(state.availabilityCalls[0]!.options).toMatchObject({ enabled: true, exact: false });
    });
});
