import { describe, expect, it } from 'vitest';
import type { ToolCall } from '@happier-dev/session-core/messages';
import { installErrorUtilityCommonModuleMocks } from '@/utils/errors/errorUtilityTestHelpers';

installErrorUtilityCommonModuleMocks();
const { resolveToolErrorSummary } = await import('./resolveToolErrorSummary');
const { resolveToolInlineErrorDisplay } = await import('./resolveToolInlineErrorDisplay');

describe('resolveToolErrorSummary', () => {
    it.each([
        { success: false, errorCode: 'account_encryption_currentness_unavailable',
            errorMessage: 'account_encryption_currentness_unavailable' },
        { content: JSON.stringify({ errorCode: 'change_title_failed', error: 'account_encryption_currentness_unavailable' }) },
        'Error: account_encryption_currentness_unavailable',
    ])('presents an encryption verification failure as a readable reason in the canonical tool row', (result) => {
        const tool = {
            name: 'change_title', state: 'error', input: { title: 'Explore directory' },
            createdAt: 1, startedAt: 1, completedAt: 2, description: null,
            result,
        } satisfies ToolCall;
        expect(resolveToolErrorSummary(tool)).toBe('settingsAccount.encryptionFactUnread');
    });
    it.each(['failed', 'cancelled'])('says in the App language that a %s turn ended before the tool answered', (status) => {
        const tool = {
            name: 'Read', state: 'error', input: {}, createdAt: 1, startedAt: 1, completedAt: 2, description: null,
            result: { status, error: 'The turn ended before a tool result was received. The operation may have taken effect.' },
        } satisfies ToolCall;
        expect(resolveToolErrorSummary(tool)).toBe('toolView.turnEndedWithoutResult');
        if (status === 'cancelled') return;
        // The open body of a failure says the same sentence, not the stored object.
        expect(resolveToolInlineErrorDisplay({ tool, normalizedToolName: 'Read', metadata: null }))
            .toEqual({ override: null, append: 'toolView.turnEndedWithoutResult', reasonOnly: true });
    });
    const content = '{"errorCode":"change_title_failed","error":"target_unavailable"}';
    it.each([
        { errorMessage: 'target_unavailable', tool_use_result: `Error: ${content}` },
        // Stored native failure at seq 8 of cmv22orej0085tm3p0v0vi230.
        { content, tool_use_result: `Error: ${content}`, title: 'errorCode' },
    ])('uses the shared typed error instead of a native JSON report', (result) => {
        const tool = {
            name: 'change_title', state: 'error', input: { title: 'Explore directory' },
            createdAt: 1, startedAt: 1, completedAt: 2, description: null, result,
        } satisfies ToolCall;
        expect(resolveToolErrorSummary(tool)).toBe('target_unavailable');
    });
});
