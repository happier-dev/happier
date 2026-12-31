import { expect, it } from 'vitest';

import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storageStore';
import {
    getAppliedActiveServerSnapshot,
    isAppliedActiveServerRuntimeAvailable,
    publishAppliedActiveServerSnapshot,
} from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

import { createPageEditorSessionBinding } from './sessionBinding';
import type { PageEditorAgentTurn } from './types';

it('continues the Session identified by the composer receipt and retires its feed when the Account changes', async () => {
    const previousState = storage.getState();
    const previousHome = getAppliedActiveServerSnapshot();
    const wasAvailable = isAppliedActiveServerRuntimeAvailable();
    const scope = { serverId: 'editor-home', accountId: 'editor-requester' };
    const sessionId = 'created-session';
    const otherSessionId = 'unrelated-session';
    const pageAddress = 'https://page.example/editor';
    const submissions: Array<{ sessionId: string | null; pageAddress: string; text: string }> = [];
    const composerReceipt = createDeferred<{ kind: 'sent'; sessionId: string }>();
    let unsubscribe: (() => void) | undefined;
    try {
        publishAppliedActiveServerSnapshot({ ...scope, serverUrl: 'https://home.example', generation: 1 });
        storage.getState().activateProfileScope(scope);
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('The active Account is required by the test');
        const draftKey = 'editor-draft';
        const binding = createPageEditorSessionBinding({ lifetime, draftKey, readPageAddress: () => pageAddress,
            submit: async ({ sessionId: target, pageAddress, text }) => {
                // The composer is the boundary that produces the created Session's receipt.
                submissions.push({ sessionId: target, pageAddress, text });
                return target ? { kind: 'sent', sessionId: target } : composerReceipt.promise;
            },
        });
        const observations: (PageEditorAgentTurn | null)[] = [];
        unsubscribe = binding.subscribe(() => observations.push(binding.getSnapshot()));
        const first = binding.say('Change the heading', null);
        const second = binding.say('Adjust it again', null);
        await Promise.resolve();
        expect(submissions).toEqual([{ sessionId: null, pageAddress, text: 'Change the heading' }]);

        const workingSession = (id: string) => {
            const turnId = `${id}-turn`;
            return createSessionFixture({ id, serverId: scope.serverId, latestTurnId: turnId,
                latestTurnStatus: 'in_progress', sessionTurns: { v: 1, sessionId: id, latestTurnId: turnId,
                    updatedAt: 20, turns: [{ turnId, agentId: 'codex', status: 'in_progress', startedAt: 11, updatedAt: 20 }] },
            });
        };
        storage.getState().applySessions([workingSession(otherSessionId)]);
        expect(binding.getSnapshot()).toBeNull();
        composerReceipt.resolve({ kind: 'sent', sessionId });
        await expect(Promise.all([first, second])).resolves.toEqual([{ sessionId }, { sessionId }]);
        expect(submissions[1]).toEqual({ sessionId, pageAddress, text: 'Adjust it again' });

        storage.getState().applySessions([workingSession(sessionId)]);
        expect(observations.at(-1)).toMatchObject({ sessionId, agentId: 'codex', state: 'working' });

        const working = workingSession(sessionId);
        storage.getState().applySessions([{ ...working, latestTurnStatus: 'completed',
            sessionTurns: { ...working.sessionTurns!, turns: [{ ...working.sessionTurns!.turns[0]!, status: 'completed',
                transcriptAnchors: { finalAssistantMessageSeq: 13 } }] } }]);
        storage.getState().applyMessages(sessionId, [{
            id: 'editor-answer', localId: null, seq: 13, createdAt: 21, isSidechain: false, role: 'agent',
            content: [{ type: 'text', text: 'I left the draft as it is.\n<needs_code>Add server validation.</needs_code>',
                uuid: 'editor-answer', parentUUID: null }],
        }]);
        const closed = { sessionId, pageAddress, state: 'needsCode', wish: 'Add server validation.', answer: 'I left the draft as it is.' };
        expect(observations.at(-1)).toMatchObject(closed);
        unsubscribe();
        const reopened = createPageEditorSessionBinding({ lifetime, draftKey, readPageAddress: () => 'https://other.example',
            submit: async () => ({ kind: 'sent', sessionId }),
        });
        expect(reopened.getSnapshot()).toMatchObject(closed);
        reopened.putAwayTurn(`${sessionId}-turn`);
        expect(reopened.getSnapshot()).toBeNull();
        expect(createPageEditorSessionBinding({ lifetime, draftKey, readPageAddress: () => pageAddress,
            submit: async () => ({ kind: 'sent', sessionId }) }).getSnapshot()).toBeNull();

        const nextTurnId = 'another-turn';
        storage.getState().applySessions([{ ...working, latestTurnId: nextTurnId,
            sessionTurns: { ...working.sessionTurns!, latestTurnId: nextTurnId, updatedAt: 22,
                turns: [{ turnId: nextTurnId, agentId: 'codex', status: 'in_progress', startedAt: 22, updatedAt: 22 }] } }]);
        expect(reopened.getSnapshot()).toMatchObject({ sessionId, turnId: nextTurnId, state: 'working', answer: null });
        expect(reopened.getSnapshot()?.wish).toBeUndefined();
        unsubscribe = reopened.subscribe(() => observations.push(reopened.getSnapshot()));
        storage.getState().activateProfileScope({ ...scope, accountId: 'different-requester' });
        expect(observations.at(-1)).toBeNull();
        await expect(reopened.say('A different Account cannot continue this Session', null))
            .rejects.toMatchObject({ code: 'action_account_scope_changed' });
    } finally {
        unsubscribe?.();
        storage.getState().clearProfileScope();
        storage.setState(previousState, true);
        publishAppliedActiveServerSnapshot(previousHome, wasAvailable);
    }
});
