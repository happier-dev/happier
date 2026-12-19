import { describe, expect, it } from 'vitest';

import {
    CLAUDE_DIALOG_RESOLVED_IN_TERMINAL_REASON,
    CLAUDE_RESUME_DIALOG_RESOLVED_IN_TERMINAL_REASON,
} from '@happier-dev/agents';

import { makeToolCall } from '@/dev/testkit';
import { installToolShellCommonModuleMocks } from '@/components/tools/shell/views/ToolView.testHelpers';

installToolShellCommonModuleMocks({
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key) => key });
    },
});

describe('resolveToolPermissionTerminalOutcome', () => {
    it.each([
        CLAUDE_DIALOG_RESOLVED_IN_TERMINAL_REASON,
        CLAUDE_RESUME_DIALOG_RESOLVED_IN_TERMINAL_REASON,
    ])('does not report a Claude dialog closed in the terminal as a canceled permission (%s)', async (reason) => {
        const { resolveToolPermissionTerminalOutcome } = await import('./resolveToolPermissionTerminalOutcome');

        const outcome = resolveToolPermissionTerminalOutcome({
            tool: makeToolCall({
                name: 'AskUserQuestion',
                state: 'error',
                result: { error: reason },
                permission: {
                    id: 'claude_dialog_choice_1',
                    status: 'canceled',
                    decision: 'abort',
                    reason,
                },
            }),
            metadata: null,
        });

        expect(outcome).toEqual({
            tone: 'neutral',
            message: 'tools.askUserQuestion.claudeDialogNotice.closedInTerminal',
        });
    });

    it('keeps reporting every other canceled permission as an error', async () => {
        const { resolveToolPermissionTerminalOutcome } = await import('./resolveToolPermissionTerminalOutcome');

        const outcome = resolveToolPermissionTerminalOutcome({
            tool: makeToolCall({
                name: 'AskUserQuestion',
                state: 'error',
                permission: {
                    id: 'claude_dialog_choice_2',
                    status: 'canceled',
                    decision: 'abort',
                    reason: 'claude_unified_dialog_choice_broker_disposed',
                },
            }),
            metadata: null,
        });

        expect(outcome).toEqual({ tone: 'error', message: 'errors.permissionCanceled' });
    });
});
