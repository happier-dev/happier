import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit';

import type { TranscriptRowLayoutMutation } from '@/components/sessions/transcript/measurement/TranscriptRowLayoutMutationContext';

import { useTranscriptExpansionState } from './useTranscriptExpansionState';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

describe('useTranscriptExpansionState', () => {
    it('collapses existing disclosure when tools are hidden and permits local reveal afterwards', async () => {
        const mutations: TranscriptRowLayoutMutation[] = [];
        const params = { showToolCalls: true, recordLocalTranscriptInteractionIntent: () => {},
            prepareLocalHeightChange: (mutation: TranscriptRowLayoutMutation) => { mutations.push(mutation); return 'none' as const; } };
        const hook = await renderHook((input: typeof params) => useTranscriptExpansionState(input), { initialProps: params });
        await act(async () => { hook.getCurrent().applyToolCallsGroupExpanded({
            toolCallsGroupId: 'tools', toolMessageIds: ['tool-1', 'tool-2'], expanded: true,
        }); });
        expect(hook.getCurrent().expandedToolCallsAnchorMessageIds.size).toBe(1);
        await hook.rerender({ ...params, showToolCalls: false });
        expect(hook.getCurrent().expandedToolCallsAnchorMessageIds.size).toBe(0);
        expect(mutations.some((mutation) => mutation.reason === 'collapse')).toBe(true);
        await act(async () => { hook.getCurrent().setToolCallsGroupExpanded({
            toolCallsGroupId: 'tools', toolMessageIds: ['tool-1', 'tool-2'], expanded: true,
        }); });
        expect(hook.getCurrent().expandedToolCallsAnchorMessageIds.has('tool-2')).toBe(true);
        await hook.unmount();
    });
    it('prepares detached visible-anchor ownership before rendering controlled thinking expanded', async () => {
        const ordering: string[] = [];
        const recordLocalTranscriptInteractionIntent = vi.fn();
        const armVisibleAnchorHold = vi.fn(() => {
            ordering.push('arm-visible-anchor-hold');
        });
        const prepareLocalHeightChange = vi.fn((_mutation: TranscriptRowLayoutMutation) => {
            armVisibleAnchorHold();
            return 'anchor' as const;
        });
        const params = {
            recordLocalTranscriptInteractionIntent,
            prepareLocalHeightChange,
        };
        const hook = await renderHook(() => {
            const expansionState = useTranscriptExpansionState(params);
            ordering.push(
                expansionState.resolveThinkingExpanded('thinking-1')
                    ? 'expanded-state-render'
                    : 'collapsed-state-render',
            );
            return expansionState;
        });
        ordering.length = 0;

        await act(async () => {
            hook.getCurrent().setThinkingExpanded('thinking-1', true);
        });

        expect(prepareLocalHeightChange).toHaveBeenCalledWith({
            reason: 'expand',
            sourceId: 'thinking-1',
        });
        expect(ordering.slice(0, 2)).toEqual([
            'arm-visible-anchor-hold',
            'expanded-state-render',
        ]);
        expect(recordLocalTranscriptInteractionIntent).toHaveBeenCalledTimes(1);

        ordering.length = 0;
        recordLocalTranscriptInteractionIntent.mockClear();
        prepareLocalHeightChange.mockClear();
        await act(async () => {
            hook.getCurrent().setThinkingExpanded('thinking-1', false);
        });

        expect(prepareLocalHeightChange).toHaveBeenCalledWith({
            reason: 'collapse',
            sourceId: 'thinking-1',
        });
        expect(ordering.slice(0, 2)).toEqual([
            'arm-visible-anchor-hold',
            'collapsed-state-render',
        ]);
        expect(recordLocalTranscriptInteractionIntent).toHaveBeenCalledTimes(1);

        await hook.unmount();
    });

    it('keeps pinned-tail ownership across thinking and tool expansion at web bottom', async () => {
        const recordLocalTranscriptInteractionIntent = vi.fn();
        const hook = await renderHook(() => useTranscriptExpansionState({
            recordLocalTranscriptInteractionIntent,
            prepareLocalHeightChange: vi.fn(() => 'bottom' as const),
        }));

        await act(async () => {
            hook.getCurrent().setThinkingExpanded('thinking-1', true);
            hook.getCurrent().setToolCallsGroupExpanded({
                expanded: true,
                toolCallsGroupId: 'tool-group-1',
                toolMessageIds: ['tool-1', 'tool-2'],
            });
        });

        expect(hook.getCurrent().resolveThinkingExpanded('thinking-1')).toBe(true);
        expect(hook.getCurrent().expandedToolCallsAnchorMessageIds.has('tool-2')).toBe(true);
        expect(recordLocalTranscriptInteractionIntent).not.toHaveBeenCalled();

        await hook.unmount();
    });

    it('preserves tool-group expansion through the shared pre-commit preparation seam', async () => {
        const ordering: string[] = [];
        const recordLocalTranscriptInteractionIntent = vi.fn();
        const prepareLocalHeightChange = vi.fn((_mutation: TranscriptRowLayoutMutation) => {
            ordering.push('prepare-local-height-change');
            return 'none' as const;
        });
        const hook = await renderHook(() => {
            const expansionState = useTranscriptExpansionState({
                recordLocalTranscriptInteractionIntent,
                prepareLocalHeightChange,
            });
            if (expansionState.expandedToolCallsAnchorMessageIds.has('tool-2')) {
                ordering.push('expanded-tool-state-render');
            }
            return expansionState;
        });
        ordering.length = 0;

        await act(async () => {
            hook.getCurrent().setToolCallsGroupExpanded({
                expanded: true,
                toolCallsGroupId: 'tool-group-1',
                toolMessageIds: ['tool-1', 'tool-2'],
            });
        });

        expect(prepareLocalHeightChange).toHaveBeenCalledWith({
            reason: 'expand',
            sourceId: 'tool-group-1',
        });
        expect(recordLocalTranscriptInteractionIntent).toHaveBeenCalledTimes(1);
        expect(ordering.slice(0, 2)).toEqual([
            'prepare-local-height-change',
            'expanded-tool-state-render',
        ]);

        await hook.unmount();
    });
});

describe('plan step disclosure', () => {
    const facts = { active: false, holdsUnread: false, awaitsApproval: false };
    const params = { recordLocalTranscriptInteractionIntent: () => {}, prepareLocalHeightChange: () => 'none' as const };

    it('opens a step while it is active and folds it when done, unless it still holds unread rows', async () => {
        const hook = await renderHook(() => useTranscriptExpansionState(params));
        const resolve = hook.getCurrent().resolvePlanStepDisclosure;
        expect(resolve('s1', { ...facts, active: true })).toEqual({ expanded: true, foldable: true });
        expect(resolve('s1', facts)).toEqual({ expanded: false, foldable: true });
        expect(resolve('s1', { ...facts, holdsUnread: true })).toEqual({ expanded: true, foldable: true });
        await hook.unmount();
    });

    it("keeps a person's open or close for the visit, through the step finishing and unread rows", async () => {
        const mutations: TranscriptRowLayoutMutation[] = [];
        const hook = await renderHook(() => useTranscriptExpansionState({ ...params,
            prepareLocalHeightChange: (mutation: TranscriptRowLayoutMutation) => { mutations.push(mutation); return 'none' as const; } }));
        await act(async () => { hook.getCurrent().setPlanStepExpanded('active', false); });
        await act(async () => { hook.getCurrent().setPlanStepExpanded('done', true); });
        const resolve = hook.getCurrent().resolvePlanStepDisclosure;
        expect(resolve('active', { ...facts, active: true }).expanded).toBe(false);
        expect(resolve('active', facts).expanded).toBe(false);
        expect(resolve('done', facts).expanded).toBe(true);
        await act(async () => { hook.getCurrent().setPlanStepExpanded('unread', false); });
        expect(hook.getCurrent().resolvePlanStepDisclosure('unread', { ...facts, holdsUnread: true }).expanded).toBe(false);
        expect(mutations).toEqual([
            { reason: 'collapse', sourceId: 'active' },
            { reason: 'expand', sourceId: 'done' },
            { reason: 'collapse', sourceId: 'unread' },
        ]);
        await hook.unmount();
    });

    it('cannot fold a step while one of its calls waits for approval', async () => {
        const hook = await renderHook(() => useTranscriptExpansionState(params));
        await act(async () => { hook.getCurrent().setPlanStepExpanded('s1', false); });
        expect(hook.getCurrent().resolvePlanStepDisclosure('s1', { ...facts, awaitsApproval: true }))
            .toEqual({ expanded: true, foldable: false });
        await hook.unmount();
    });
});
