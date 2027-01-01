import { describe, expect, it } from 'vitest';

import { taskAskNoticeTitle } from './taskAskNoticeTitle';

describe('taskAskNoticeTitle', () => {
    it.each([
        { event: 'asked', name: 'Nora', title: 'Nora asks you to take a Task' },
        { event: 'taken', name: 'Sam', title: 'Sam took your Task' },
        { event: 'taken_back', name: 'Nora', title: 'Nora took the Task back' },
        { event: 'not_now', name: 'Sam', title: 'Sam can’t take your Task now' },
    ] as const)('presents the localized $event notice', ({ event, name, title }) => {
        expect(taskAskNoticeTitle({
            kind: 'host',
            topic: 'task_ask',
            event,
            actorName: name,
            actorAccountId: 'actor',
            task: { ownerAccountId: 'owner', taskId: 'task' },
        })).toBe(title);
    });
});
