import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());

vi.mock('@/hooks/ui/useKeyboardHeight', () => ({
    useKeyboardHeight: () => 312,
}));

// The overlay that positions the popover is the boundary; the popover and its content are real.
vi.mock('@/components/sessions/agentInput/selection/AgentInputSelectionPopover', () => ({
    AgentInputSelectionPopover: (props: Record<string, any>) => props.children({ maxHeight: 400 }),
}));

const { SessionWorkStatePopover } = await import('./SessionWorkStatePopover');

describe('SessionWorkStatePopover with the software keyboard open', () => {
    afterEach(() => standardCleanup());

    it.each([
        { shows: 'a goal the reader can edit', kind: 'goal', spacers: 1 },
        { shows: 'only a task list', kind: 'todo', spacers: 0 },
    ] as const)('leaves room for the keyboard only below a text field ($shows)', async ({ kind, spacers }) => {
        const screen = await renderScreen(
            <SessionWorkStatePopover
                sessionId="sess_1"
                open
                anchorRef={{ current: null }}
                snapshot={{
                    v: 1,
                    backendId: 'codex',
                    updatedAt: 10,
                    items: [{ id: `${kind}:1`, kind, origin: 'vendor', status: 'active', title: 'Ship it', updatedAt: 8 }],
                }}
                editableGoal
                onRequestClose={vi.fn()}
                onSetGoal={vi.fn()}
                onClearGoal={vi.fn()}
            />,
        );

        expect(screen.getTextContent()).toContain('Ship it');
        expect(screen.findAllByTestId('agent-input-popover-keyboard-inset')).toHaveLength(spacers);
    });
});
