import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';

const windowState = vi.hoisted(() => ({ width: 800, keyboardHeight: 0 }));

// The soft keyboard is the platform's; its settled height is read through this one adapter.
vi.mock('@/hooks/ui/useKeyboardHeight', () => ({ useKeyboardHeight: () => windowState.keyboardHeight }));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Pressable: 'Pressable',
        View: 'View',
        useWindowDimensions: () => ({ width: windowState.width, height: 600, scale: 1, fontScale: 1 }),
    });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', () => ({ t: (key: string) => key }));
vi.mock('@/components/ui/icons/Icon', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/components/ui/icons/Icon')>()),
    Icon: (props: Record<string, unknown>) => React.createElement('Icon', props),
}));
vi.mock('@/components/ui/text/Text', () => ({
    Text: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
        React.createElement('Text', props, props.children),
}));
vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: Record<string, unknown> & {
        trigger: (args: { toggle: () => void }) => React.ReactNode;
    }) => React.createElement('DropdownMenu', props, props.trigger({ toggle: vi.fn() })),
}));

import {
    NEW_SESSION_DRAFT_COMPOSER_ACTION_SIZE,
    NewSessionDraftComposerActions,
} from './NewSessionDraftComposerActions';
import { StatusRowLineLeadsContext } from '@/components/sessions/agentInput/instrumentStrip/statusRowTrailingActions';

function flattenStyle(style: unknown): Record<string, unknown> {
    if (!style) return {};
    if (Array.isArray(style)) {
        return style.reduce<Record<string, unknown>>((result, entry) => ({ ...result, ...flattenStyle(entry) }), {});
    }
    return typeof style === 'object' ? style as Record<string, unknown> : {};
}

describe('NewSessionDraftComposerActions', () => {
    beforeEach(() => {
        windowState.width = 800;
        windowState.keyboardHeight = 0;
    });
    afterEach(() => standardCleanup());

    it('keeps Start another labelled and Delete a named icon on wide layouts', async () => {
        const onStartAnother = vi.fn();
        const onDelete = vi.fn(async () => undefined);
        const screen = await renderScreen(
            <NewSessionDraftComposerActions
                deleteDisabled={false}
                onStartAnother={onStartAnother}
                onDelete={onDelete}
            />,
        );

        const startAnother = screen.findByTestId('new-session-draft-start-another');
        const deleteAction = screen.findByTestId('new-session-draft-delete');
        if (!startAnother || !deleteAction) throw new Error('Expected both wide draft actions');
        expect(flattenStyle(startAnother.props.style).minHeight).toBe(NEW_SESSION_DRAFT_COMPOSER_ACTION_SIZE);
        expect(deleteAction.props.accessibilityLabel).toBe('sessionDrafts.delete.action');
        expect(screen.getTextContent()).toContain('sessionDrafts.startAnother');
        expect(screen.getTextContent()).not.toContain('sessionDrafts.delete.action');
        await pressTestInstanceAsync(startAnother);
        await pressTestInstanceAsync(deleteAction);
        expect(onStartAnother).toHaveBeenCalledOnce();
        expect(onDelete).toHaveBeenCalledOnce();
        await screen.unmount();
    });

    // Owner 2026-11-11 (phone 05–07): with the keyboard up the composer's keyboard accessory joins the status row,
    // and a labelled Start another squeezed the machine line to "Machine i…".
    it('draws Start another as its quiet icon on compact layouts while the soft keyboard is up', async () => {
        windowState.width = 390;
        windowState.keyboardHeight = 291;
        const onStartAnother = vi.fn();
        const screen = await renderScreen(
            <NewSessionDraftComposerActions deleteDisabled={false} onStartAnother={onStartAnother} onDelete={vi.fn(async () => undefined)} />,
        );
        const startAnother = screen.findByTestId('new-session-draft-start-another');
        if (!startAnother) throw new Error('Expected Start another');
        expect(startAnother.props.accessibilityLabel).toBe('sessionDrafts.startAnother');
        expect(screen.findAll((node) => String(node.type) === 'Text' && node.props.children === 'sessionDrafts.startAnother')).toHaveLength(0);
        await pressTestInstanceAsync(startAnother);
        expect(onStartAnother).toHaveBeenCalledOnce();
        await screen.unmount();
    });

    // DESIGN-ACCEPT-4 R3: at 390 'Claude need… Sign in' truncated beside a full '+ Start another'.
    it('draws both actions as named quiet icons while the status line carries a blocker', async () => {
        windowState.width = 390;
        const onStartAnother = vi.fn();
        const screen = await renderScreen(
            <StatusRowLineLeadsContext.Provider value>
                <NewSessionDraftComposerActions deleteDisabled={false} onStartAnother={onStartAnother} onDelete={vi.fn(async () => undefined)} />
            </StatusRowLineLeadsContext.Provider>,
        );
        const startAnother = screen.findByTestId('new-session-draft-start-another');
        const deleteAction = screen.findByTestId('new-session-draft-delete');
        if (!startAnother || !deleteAction) throw new Error('Expected both draft actions');
        expect(startAnother.props.accessibilityLabel).toBe('sessionDrafts.startAnother');
        expect(deleteAction.props.accessibilityLabel).toBe('sessionDrafts.delete.action');
        expect(screen.findAll((node) => String(node.type) === 'Text'
            && (node.props.children === 'sessionDrafts.startAnother' || node.props.children === 'sessionDrafts.delete.action'))).toHaveLength(0);
        await pressTestInstanceAsync(startAnother);
        expect(onStartAnother).toHaveBeenCalledOnce();
        await screen.unmount();
    });

    it('keeps Start another labelled and Delete a direct icon action, with no overflow, on compact layouts', async () => {
        windowState.width = 390;
        const onDelete = vi.fn(async () => undefined);
        const screen = await renderScreen(
            <NewSessionDraftComposerActions
                deleteDisabled={false}
                onStartAnother={vi.fn()}
                onDelete={onDelete}
            />,
        );

        expect(screen.findByTestId('new-session-draft-start-another')).toBeTruthy();
        expect(screen.findAllByType('DropdownMenu' as React.ElementType)).toHaveLength(0);
        expect(screen.findByTestId('new-session-draft-actions-menu')).toBeFalsy();
        const deleteAction = screen.findByTestId('new-session-draft-delete');
        if (!deleteAction) throw new Error('Expected the compact Delete draft action');
        expect(deleteAction.props.accessibilityLabel).toBe('sessionDrafts.delete.action');
        expect(screen.findAll((node) => String(node.type) === 'Text' && node.props.children === 'sessionDrafts.delete.action')).toHaveLength(0);
        await pressTestInstanceAsync(deleteAction);
        expect(onDelete).toHaveBeenCalledOnce();
        await screen.unmount();
    });
});
