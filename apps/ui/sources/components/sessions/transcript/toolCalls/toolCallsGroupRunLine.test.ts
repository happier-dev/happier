import { describe, expect, it, vi } from 'vitest';
import type { ToolCall } from '@happier-dev/session-core/messages';

import { createToolCallMessageFixture, renderHook, act, standardCleanup } from '@/dev/testkit';
import { installToolShellPresentationCommonModuleMocks } from '@/components/tools/shell/presentation/toolShellPresentationTestHelpers';

// Platform boundaries only; the words are the real English catalog.
installToolShellPresentationCommonModuleMocks({ text: () => vi.importActual('@/text') });

const { resolveToolCallsDigest, resolveToolCallsGroupRunLine, useHeldRunningCall, RUNNING_CALL_MIN_HOLD_MS } = await import('./toolCallsGroupRunLine');

function call(id: string, tool: Partial<ToolCall>) {
    return createToolCallMessageFixture({ id, tool: { name: 'Read', state: 'completed', input: {}, createdAt: 1, startedAt: 1, completedAt: 2, description: null, ...tool } as ToolCall });
}

describe('Tool calls run line (#996)', () => {
    it('digests the calls by kind in the order they first ran: the first clause names its things, later ones count', () => {
        const calls = [
            call('r1', { name: 'Read', input: { file_path: '/a.ts' } }),
            call('r2', { name: 'Read', input: { file_path: '/b.ts' } }),
            call('e1', { name: 'Edit', input: { file_path: '/a.ts' } }),
            call('r3', { name: 'Read', input: { file_path: '/c.ts' } }),
            call('e2', { name: 'Write', input: { file_path: '/d.ts' } }),
            call('b1', { name: 'Bash', input: { command: 'yarn test' } }),
        ];
        expect(resolveToolCallsDigest(calls)).toBe('Read 3 files, edited 2, ran a command');
        expect(resolveToolCallsDigest([call('e1', { name: 'Edit' })])).toBe('Edited a file');
        expect(resolveToolCallsDigest([])).toBeNull();
    });

    it('never says a call did what the person refused: such calls are counted as not run', () => {
        const refused = (id: string, tool: Partial<ToolCall>, status: 'denied' | 'canceled' = 'denied') =>
            call(id, { state: 'error', permission: { id, status }, ...tool });
        const command = refused('b1', { name: 'Bash', input: { command: 'rm notes.txt' } });
        expect(resolveToolCallsDigest([command])).toBeNull();
        expect(resolveToolCallsDigest([
            command,
            call('r1', { name: 'Read', input: { file_path: '/a.ts' } }),
            refused('e1', { name: 'Edit', input: { file_path: '/a.ts' } }, 'canceled'),
        ])).toBe('Read a file, 2 not run');
    });

    it('in Compact titles the group with the digest of what finished and names the call in flight; Full is unchanged', () => {
        const calls = [
            call('e1', { name: 'Edit', input: { file_path: '/a.ts' } }),
            call('b1', { name: 'Bash', state: 'running', startedAt: 500, completedAt: null, input: { command: 'yarn test settings' }, description: 'Run the settings suite' }),
        ];
        const base = { toolMessages: calls, metadata: null, expanded: false, previewCount: 0, showToolCalls: true } as const;
        // The header counts what its title summarizes: the call in flight is the live line's, not the header's (lab r3).
        expect(resolveToolCallsGroupRunLine({ ...base, density: 'compact' })).toEqual({
            title: 'Edited a file',
            count: 1,
            running: { id: 'b1', name: 'Run the settings suite', startedAt: 500 },
        });
        expect(resolveToolCallsGroupRunLine({ ...base, density: 'full' }).title).toBeNull();
        // Once a row shows the call in flight, the header counts it with the rest.
        expect(resolveToolCallsGroupRunLine({ ...base, density: 'compact', expanded: true }).count).toBe(2);
        expect(resolveToolCallsGroupRunLine({ ...base, density: 'full', previewCount: 3 }).count).toBe(2);
        // Shown as a row already (a preview or the opened group), or hidden with the tools: no separate line.
        expect(resolveToolCallsGroupRunLine({ ...base, density: 'compact', previewCount: 3 }).running).toBeNull();
        expect(resolveToolCallsGroupRunLine({ ...base, density: 'compact', expanded: true }).running).toBeNull();
        expect(resolveToolCallsGroupRunLine({ ...base, density: 'compact', showToolCalls: false }).running).toBeNull();
    });

    it('keeps the tool group label for questions while waiting and after their answers', () => {
        const input = {
            metadata: null, density: 'compact', expanded: false, previewCount: 0, showToolCalls: true,
        } as const;
        const waiting = call('q1', { name: 'AskUserQuestion', state: 'running' });
        const answered = call('q1', { name: 'AskUserQuestion' });
        expect(resolveToolCallsGroupRunLine({ ...input, toolMessages: [waiting] }).title).toBeNull();
        expect(resolveToolCallsGroupRunLine({ ...input, toolMessages: [answered] }).title).toBeNull();
    });

    it('holds each named call for at least 300 ms so fast calls do not flicker', async () => {
        vi.useFakeTimers();
        try {
            const first = { id: 'a', name: 'Read a.ts', startedAt: 1 };
            const second = { id: 'b', name: 'Read b.ts', startedAt: 2 };
            const hook = await renderHook((running: typeof first | null) => useHeldRunningCall(running), { initialProps: first as typeof first | null });
            expect(hook.getCurrent()?.id).toBe('a');
            await hook.rerender(second);
            expect(hook.getCurrent()?.id).toBe('a');
            await act(async () => { vi.advanceTimersByTime(RUNNING_CALL_MIN_HOLD_MS - 1); });
            expect(hook.getCurrent()?.id).toBe('a');
            await act(async () => { vi.advanceTimersByTime(1); });
            expect(hook.getCurrent()?.id).toBe('b');
            // Settling also waits out the hold, then the line goes.
            await hook.rerender(null);
            expect(hook.getCurrent()?.id).toBe('b');
            await act(async () => { vi.advanceTimersByTime(RUNNING_CALL_MIN_HOLD_MS); });
            expect(hook.getCurrent()).toBeNull();
            expect(RUNNING_CALL_MIN_HOLD_MS).toBeGreaterThanOrEqual(300);
        } finally {
            standardCleanup();
            vi.useRealTimers();
        }
    });
});
