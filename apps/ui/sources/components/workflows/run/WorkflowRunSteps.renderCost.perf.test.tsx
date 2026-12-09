import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { WorkflowRunInvocationIndexV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const telemetry = vi.hoisted(() => ({
    dropdownItemCounts: [] as number[],
    lifecycleStatusRenders: 0,
    lastOnOpenChange: null as null | ((open: boolean) => void),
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
    return createTextModuleMock();
});
vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: Readonly<{
        open: boolean;
        onOpenChange: (open: boolean) => void;
        items: readonly { id: string; title: string; rightElement?: React.ReactNode }[];
        selectedId: string | null;
        trigger: (args: { toggle: () => void; selectedItem?: { id: string; title: string } }) => React.ReactNode;
    }>) => {
        telemetry.dropdownItemCounts.push(props.items.length);
        telemetry.lastOnOpenChange = props.onOpenChange;
        const selectedItem = props.items.find((item) => item.id === props.selectedId);
        return (
            <>
                {props.trigger({ toggle: () => props.onOpenChange(!props.open), selectedItem })}
                {props.open ? props.items.map((item) => <React.Fragment key={item.id}>{item.rightElement}</React.Fragment>) : null}
            </>
        );
    },
}));
vi.mock('@/components/workflows/presentation/WorkflowLifecycleStatus', () => ({
    WorkflowLifecycleStatus: () => {
        telemetry.lifecycleStatusRenders += 1;
        return null;
    },
}));

const { WorkflowRunOccurrenceSelector } = await import('./WorkflowRunSteps');

function makeInvocations(count: number): WorkflowRunInvocationIndexV1[] {
    return Array.from({ length: count }, (_, i) => ({
        id: `inv-${i}`,
        runId: 'run-1',
        parentRecordId: 'root',
        memberOrdinal: String(i),
        attempt: '0',
        contentRevision: '1',
        sequence: String(i),
        createdAt: '2026-12-08T00:00:00.000Z',
        updatedAt: '2026-12-08T00:00:00.000Z',
        lifecycle: 'completed',
    }));
}

describe('WorkflowRunOccurrenceSelector closed-dropdown render cost contract', () => {
    it('builds O(1) items instead of O(N) dropdown items and labels while closed, then expands all N items when opened', async () => {
        telemetry.dropdownItemCounts = [];
        telemetry.lifecycleStatusRenders = 0;
        telemetry.lastOnOpenChange = null;

        const invocations = makeInvocations(120);
        let labelCalls = 0;
        const label = (inv: WorkflowRunInvocationIndexV1) => {
            labelCalls += 1;
            return `Iteration ${inv.memberOrdinal}`;
        };

        const screen = await renderScreen(
            <WorkflowRunOccurrenceSelector
                invocations={invocations}
                selectedInvocationId="inv-42"
                onSelectInvocation={() => {}}
                label={label}
                blockKind="step"
                testIDPrefix="test"
            />,
        );

        // Before fix: closed dropdown eagerly mapped all 120 invocations (120 label calls + 120 DropdownMenu items + 120 JSX elements).
        // After fix: while closed, only the single selected occurrence is projected (<= 1 item, <= 1 label call).
        expect(telemetry.dropdownItemCounts.at(-1)).toBeLessThanOrEqual(1);
        expect(labelCalls).toBeLessThanOrEqual(1);

        // Opening the dropdown expands all 120 items faithfully.
        await screen.pressByTestIdAsync('test-select-occurrence');
        expect(telemetry.dropdownItemCounts.at(-1)).toBe(120);
        expect(telemetry.lifecycleStatusRenders).toBe(120);

        standardCleanup();
    });
});
