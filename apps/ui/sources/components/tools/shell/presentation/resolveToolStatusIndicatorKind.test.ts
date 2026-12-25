import type { ToolCall } from "@happier-dev/session-core/messages";
import { describe, expect, it, vi } from 'vitest';

import { resolveToolStatusIndicatorKind } from './resolveToolStatusIndicatorKind';

function createCompletedTool(result: unknown): ToolCall {
    return {
        name: 'Bash',
        state: 'completed',
        input: {},
        createdAt: 1,
        startedAt: 1,
        completedAt: 2,
        description: null,
        result,
    };
}

describe('resolveToolStatusIndicatorKind', () => {
    it('parses an unchanged structured result once and recomputes after the result root changes', () => {
        const tool = createCompletedTool({
            content: [{
                type: 'text',
                text: '{"v":1,"ok":true,"kind":"tools_call","data":{"results":[{"ok":true}]}}',
            }],
        });
        const parseSpy = vi.spyOn(JSON, 'parse');

        expect(resolveToolStatusIndicatorKind(tool)).toBe('completed');
        expect(resolveToolStatusIndicatorKind(tool)).toBe('completed');
        expect(parseSpy).toHaveBeenCalledTimes(1);

        tool.result = {
            content: [{
                type: 'text',
                text: '{"v":1,"ok":false,"kind":"tools_call","error":{"message":"failed"}}',
            }],
        };

        expect(resolveToolStatusIndicatorKind(tool)).toBe('error');
        expect(parseSpy).toHaveBeenCalledTimes(2);

        parseSpy.mockRestore();
    });

    it('reads a completed call whose matched Action approval was declined as blocked, never as completed', () => {
        const tool = createCompletedTool({ content: [{ type: 'text', text: '' }] });
        expect(resolveToolStatusIndicatorKind(tool)).toBe('completed');
        expect(resolveToolStatusIndicatorKind(tool, 'rejected')).toBe('permission_blocked');
        expect(resolveToolStatusIndicatorKind(tool, 'canceled')).toBe('permission_blocked');
    });

    it('keeps a real execution failure an error even when its approval was declined', () => {
        const failed = createCompletedTool({ tool_use_result: 'Error: spawn failed' });
        expect(resolveToolStatusIndicatorKind(failed, 'rejected')).toBe('error');
        expect(resolveToolStatusIndicatorKind({ ...failed, state: 'error' }, 'canceled')).toBe('error');
    });

    it('reads a command that Stop ended as stopped when the Agent reports it through its background task', () => {
        const stopped = createCompletedTool({ content: 'Count', tool_use_result: { status: 'cancelled', result: 'Count' } });
        expect(resolveToolStatusIndicatorKind({ ...stopped, state: 'error' })).toBe('stopped');
        expect(resolveToolStatusIndicatorKind({ ...stopped, state: 'error', result: { tool_use_result: { status: 'failed' } } })).toBe('error');
    });

    it('claims no success for a subagent whose recorded outcome is unknown', () => {
        const unknown = { ...createCompletedTool({ sidechainId: 'child-session', status: 'unknown' }), name: 'SubAgent' };
        expect(resolveToolStatusIndicatorKind(unknown)).toBe('none');
        expect(resolveToolStatusIndicatorKind({ ...unknown, name: 'Bash' })).toBe('completed');
    });

    it('reads a subagent the person stopped as stopped, also when the stop arrives as a tool error', () => {
        const stopped = { ...createCompletedTool({ tool_use_result: { status: 'stopped' } }), name: 'Agent', state: 'error' as const };
        expect(resolveToolStatusIndicatorKind(stopped)).toBe('stopped');
        // Reopened from the transcript, the same result is the JSON text of the original one.
        expect(resolveToolStatusIndicatorKind({ ...stopped, result: '{"status":"killed"}' })).toBe('stopped');
        expect(resolveToolStatusIndicatorKind({ ...stopped, result: { tool_use_result: { status: 'failed' } } })).toBe('error');
        expect(resolveToolStatusIndicatorKind({ ...stopped, name: 'Bash' })).toBe('error');
    });
});
