import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const capturedListProps = vi.hoisted(() => ({
    entries: [] as Array<{
        data: unknown;
        renderItem: unknown;
        ListHeaderComponent: unknown;
        ListFooterComponent: unknown;
        ListEmptyComponent: unknown;
    }>,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: {
            OS: 'ios',
            select: (options: any) => options?.ios ?? options?.native ?? options?.default,
        },
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});

vi.mock('@/components/ui/lists/virtualized', () => ({
    VirtualizedList: (props: any) => {
        capturedListProps.entries.push({
            data: props.data,
            renderItem: props.renderItem,
            ListHeaderComponent: props.ListHeaderComponent,
            ListFooterComponent: props.ListFooterComponent,
            ListEmptyComponent: props.ListEmptyComponent,
        });
        return React.createElement('VirtualizedList', { count: Array.isArray(props.data) ? props.data.length : 0 });
    },
}));

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub, createStorageStoreMock } = await import('@/dev/testkit/mocks/storage');
    const { settingsParse } = await import('@/sync/domains/settings/settings');
    return createStorageModuleStub({
        storage: createStorageStoreMock({ settings: settingsParse({}) }),
        useSetting: () => 'standard',
        useLocalSetting: () => true,
    });
});

import { WorkflowAuthoredInputV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WorkflowReviewValue } from '@/components/workflows/run/WorkflowReviewCard';

describe('W84 Mobile P17 — VirtualizedList prop/data stability, render-body Zod memoization, and Hermes RegExp elimination', () => {
    afterEach(() => {
        capturedListProps.entries.length = 0;
        vi.restoreAllMocks();
    });

    it('WorkflowReviewValue keeps VirtualizedList data and ListFooterComponent identities stable and runs <= 1 Zod safeParse across 5 identical re-renders', async () => {
        const safeParseSpy = vi.spyOn(WorkflowAuthoredInputV1Schema, 'safeParse');

        const structuredResult: Record<string, string> = {
            commitId: 'a1b2c3d4e5f6789012345678901234567890abcd',
            requestId: 'cm123456789012345678901234',
        };
        for (let i = 0; i < 40; i += 1) {
            structuredResult[`field_${i}`] = `value_${i}`;
        }

        function Host(props: Readonly<{ tick: number }>) {
            return React.createElement(
                'Host',
                { tick: props.tick },
                <WorkflowReviewValue value={structuredResult} contract={undefined} testIDPrefix="wf-review" />,
            );
        }

        const screen = await renderScreen(<Host tick={0} />);
        expect(capturedListProps.entries.length).toBe(1);
        const firstData = capturedListProps.entries[0]!.data;
        const firstFooter = capturedListProps.entries[0]!.ListFooterComponent;
        const firstSafeParseCount = safeParseSpy.mock.calls.length;
        expect(firstSafeParseCount).toBeLessThanOrEqual(1);

        for (let tick = 1; tick <= 5; tick += 1) {
            await act(async () => {
                await screen.update(<Host tick={tick} />);
            });
        }

        expect(capturedListProps.entries.length).toBe(6);
        for (const entry of capturedListProps.entries) {
            expect(entry.data).toBe(firstData);
            expect(entry.ListFooterComponent).toBe(firstFooter);
        }
        expect(safeParseSpy.mock.calls.length).toBe(firstSafeParseCount);

        await screen.unmount();
    });

    it('ActionApprovalFieldsCard summary matching compiles 0 RegExps per match across 200 Unicode boundary checks', async () => {
        const mod = await import('@/components/approvals/ActionApprovalFieldsCard') as Record<string, unknown>;
        expect(typeof mod.isValueNamedBySummary).toBe('function');
        const isValueNamedBySummary = mod.isValueNamedBySummary as (summary: string, value: string) => boolean;

        expect(isValueNamedBySummary('Deploy to prod on eu-west-1', 'prod')).toBe(true);
        expect(isValueNamedBySummary('Deploy to production on eu-west-1', 'prod')).toBe(false);
        expect(isValueNamedBySummary('prod', 'prod')).toBe(true);
        expect(isValueNamedBySummary('Delete résumé (draft)', 'résumé')).toBe(true);
        expect(isValueNamedBySummary('Delete résumés (draft)', 'résumé')).toBe(false);
        expect(isValueNamedBySummary('Run step [a+b]*c now', '[a+b]*c')).toBe(true);

        const OrigRegExp = globalThis.RegExp;
        let regexpConstructions = 0;
        const TrackedRegExp = function (pattern: string | RegExp, flags?: string) {
            regexpConstructions += 1;
            return new OrigRegExp(pattern, flags);
        } as unknown as RegExpConstructor;
        (TrackedRegExp as any).prototype = OrigRegExp.prototype;
        (globalThis as any).RegExp = TrackedRegExp;
        try {
            for (let i = 0; i < 200; i += 1) {
                expect(isValueNamedBySummary('Deploy service api-gateway to prod-eu-1', 'api-gateway')).toBe(true);
                expect(isValueNamedBySummary('Deploy service api-gateway-v2 to prod-eu-1', 'api-gateway')).toBe(true);
                expect(isValueNamedBySummary('Deploy service api-gateway2 to prod-eu-1', 'api-gateway')).toBe(false);
            }
        } finally {
            (globalThis as any).RegExp = OrigRegExp;
        }
        expect(regexpConstructions).toBe(0);
    });
});
