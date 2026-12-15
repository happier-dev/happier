import { describe, expect, it } from 'vitest';

import { buildNewSessionInitialAutomation, newSessionAutomationWhenKinds } from './newSessionAutomationWhen';

describe('New Session automation targets', () => {
    it('offers turn completion only to this session and produces a session-birth trigger', () => {
        expect(newSessionAutomationWhenKinds('newSession')).toEqual(['schedule']);
        expect(newSessionAutomationWhenKinds('thisSession')).toContain('turnEnds');
        const trigger = buildNewSessionInitialAutomation({ kind: 'turnEnds' }, 'Review the changes again');
        expect(trigger).toMatchObject({
            trigger: { kind: 'sessionLifecycle', events: expect.arrayContaining(['parentTurnCompleted']), enabled: true },
            target: { kind: 'inline', definition: {
                defaults: { conversation: { kind: 'origin_session' } },
                blocks: [{ document: { text: 'Review the changes again' } }],
            } },
        });
        expect(buildNewSessionInitialAutomation({ kind: 'turnEnds' }, '')).toBeNull();
    });
});
