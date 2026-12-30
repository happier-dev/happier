import { expect, it } from 'vitest';
import { createActivitySurfaceSessionTarget, createLiveActivityAskTarget } from './activitySurfaceTargets';
import { resolveActivityInteractionCommand } from './resolveActivityInteractionCommand';

it('routes a two-string LiveActivityIntent to the current permission or reply', () => {
    const source = 'HappierFocusLiveActivity';
    const sessionTarget = createActivitySurfaceSessionTarget('session', 'home');
    const resolve = (requestId: string, choiceId: string | null, serverId = 'home', requestCreatedAt?: number) => resolveActivityInteractionCommand({
        actionIdentifier: createLiveActivityAskTarget(createActivitySurfaceSessionTarget('session', serverId), requestId, choiceId, requestCreatedAt),
        defaultActionIdentifier: 'open-inbox',
        data: {},
        surfaceName: source,
        knownIdentities: [{ serverId: 'home', sessionId: 'session', activityName: source }],
        resolveLiveActivityAsk: (_identity, requestId) => requestId === 'ask' ? {
            kind: 'permission', turnId: 'turn', choices: new Map([
                ['one', { nativeChoice: { requirementId: 'ask', choiceId: 'one' } }],
                ['deny', { decision: 'denied' }],
            ]),
        } : requestId === 'question' ? { kind: 'question', choices: new Map() } : null,
    });
    expect(resolve('ask', 'one')).toMatchObject({
        kind: 'executeAction', actionId: 'session.permission.respond',
        payload: { sessionId: 'session', requestId: 'ask', turnId: 'turn', nativeChoice: { requirementId: 'ask', choiceId: 'one' } },
        surface: { interaction: createLiveActivityAskTarget(sessionTarget, 'ask', 'one') },
    });
    expect(resolve('ask', 'deny', 'home', 4321)).toMatchObject({
        kind: 'executeAction', payload: { decision: 'denied', requestCreatedAt: 4321 },
    });
    expect(resolve('question', null)).toMatchObject({ kind: 'focusComposer', sessionId: 'session', serverId: 'home' });
    expect(resolve('old', 'one')).toEqual({ kind: 'ignore', reason: 'stale' });
    expect(resolve('ask', 'forged')).toEqual({ kind: 'ignore', reason: 'stale' });
    expect(resolve('ask', 'one', 'another-home')).toEqual({ kind: 'ignore', reason: 'stale' });
});
