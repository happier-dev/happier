import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { getAgentInputActionShortcutDefinition } from './agentInputActionShortcutPlacements';
import { createAgentInputActionShortcutChip } from './createAgentInputActionShortcutChip';
import { createWorkflowRunActionChip } from './createWorkflowRunActionChip';
import { buildAgentInputActionMenuActions } from '../actionMenuActions';
import { buildAgentInputPlacementDescriptors } from '../controls/buildAgentInputPlacementDescriptors';
import { buildCollapsedExtraControlActions } from '../controls/buildCollapsedExtraControlActions';
import { resolveAgentInputControlLines } from '../controls/resolveAgentInputControlLines';
import { AgentInputRailChip } from '../definitions/agentInputChipRowReach';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock(
        {
                                    Pressable: 'Pressable',
                                    View: 'View',
                                }
    );
});

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));

vi.mock('@/components/ui/rendering/normalizeNodeForView', () => ({
    normalizeNodeForView: (node: React.ReactNode) => node,
}));

vi.mock('@/components/ui/text/Text', () => ({
    Text: 'Text',
}));

describe('createAgentInputActionShortcutChip', () => {
    it('keeps the Workflow descriptor cold and shares one demand/content owner for chip and overflow', () => {
        const detailRead = vi.fn(() => null);
        const demand = vi.fn();
        const chip = createWorkflowRunActionChip({ label: 'Run…', title: 'Run…', testID: 'run-pattern',
            onIntent: demand, renderContent: detailRead });
        const opened = vi.fn();
        const render = chip.render({ chipStyle: () => null, showLabel: true, iconColor: '#000', textStyle: {},
            countTextStyle: {}, popoverAnchorRef: { current: null }, toggleCollapsedPopover: opened }) as React.ReactElement<{ onPress: () => void }>;
        expect(render).toBeTruthy();
        expect(chip.controlId).toBe('workflow');
        expect(chip.placement).toMatchObject({ id: 'workflow', defaultPlacement: 'overflow', pending: false });
        expect(detailRead).not.toHaveBeenCalled();
        expect(demand).not.toHaveBeenCalled();
        render.props.onPress();
        expect(demand).toHaveBeenCalledOnce();
        expect(opened).toHaveBeenCalledWith(chip.key);
        const actions = buildCollapsedExtraControlActions({ chips: [chip], tint: '#000', dismiss: () => {},
            blurInput: () => {}, openCollapsedOptionsPopover: opened });
        expect(detailRead).not.toHaveBeenCalled();
        actions.workflow?.[0]?.onPress?.();
        expect(demand).toHaveBeenCalledTimes(2);
        expect(opened).toHaveBeenCalledTimes(2);
        // Both chip and overflow use the composer's existing collapsed-content slot.
        const content = chip.collapsedContentPopover?.renderContent;
        if (typeof content !== 'function') throw new Error('Workflow detail must be demand-rendered');
        content({ requestClose: () => {}, maxHeight: 320 });
        expect(detailRead).toHaveBeenCalledOnce();
    });

    it('shows the Review Action icon on the pill and its overflow row and invokes both press handlers', () => {
        const onPress = vi.fn();
        const dismiss = vi.fn();
        const chip = createAgentInputActionShortcutChip({
            ...getAgentInputActionShortcutDefinition('newSession', 'review.start'),
            onPress,
            layout: 'row',
        });

        const rendered = chip.render({
            chipStyle: () => null,
            showLabel: true,
            iconColor: '#000',
            textStyle: {},
            countTextStyle: {},
            popoverAnchorRef: { current: null },
        }) as React.ReactElement<{ onPress?: () => void; children?: React.ReactNode }>;

        expect(chip.key).toBe('new-session-action:review.start');
        expect(rendered.type).toBe(AgentInputRailChip);

        const children = React.Children.toArray(rendered.props.children);
        const contentRow = children[0] as React.ReactElement<{ children?: React.ReactNode }>;
        expect(contentRow.type).toBe('View');
        expect(chip.controlId).toBe('shortcuts');
        const placementId = 'shortcuts:new-session-action:review.start';
        const actions = buildCollapsedExtraControlActions({
            chips: [chip],
            tint: '#000',
            dismiss,
            blurInput: () => {},
            openCollapsedOptionsPopover: () => {},
        });
        const controls = buildAgentInputPlacementDescriptors({ coreControls: [], chips: [chip] });
        const [overflowRow] = buildAgentInputActionMenuActions({
            resolvedControls: resolveAgentInputControlLines({ controls }),
            tint: '#000',
            agentId: 'codex',
            profileLabel: null,
            profileIcon: 'user-circle',
            dismiss,
            blurInput: () => {},
            extraControlActions: actions,
        });
        expect(overflowRow?.icon).toMatchObject({ props: { name: 'shield-check' } });
        expect(React.Children.toArray(contentRow.props.children)[0]).toMatchObject({ props: { name: 'shield-check' } });
        expect(chip.placement).toMatchObject({ id: placementId, icon: 'shield-check' });
        overflowRow?.onPress?.();
        rendered.props.onPress?.();

        expect(dismiss).toHaveBeenCalledTimes(1);
        expect(onPress).toHaveBeenCalledTimes(2);
    });
});
