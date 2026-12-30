import { describe, expect, it, vi } from 'vitest';

import { createTaskPersonAnswer } from './taskPersonAnswer';

describe('answering a Task', () => {
    it('saves one line before returning responsibility, and reuses its ID after a conflict', async () => {
        const calls: unknown[] = [];
        const answer = createTaskPersonAnswer({
            post: async (_line, localId) => { calls.push(['post', localId]); return null; },
            set: async request => {
                calls.push(request);
                return { status: 'refused', reason: 'task_changed' };
            },
            open: vi.fn(),
            localId: () => 'one-line',
        });
        const first = answer({ kind: 'not_now', line: 'Tomorrow' });
        const second = answer({ kind: 'not_now', line: 'Tomorrow' });

        expect(await first).toEqual({ status: 'refused', reason: 'task_changed' });
        await second;
        expect(calls).toEqual([['post', 'one-line'], 'not_now']);
        await answer({ kind: 'not_now', line: 'Tomorrow' });
        expect(calls[2]).toEqual(['post', 'one-line']);
    });
});
