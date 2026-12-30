import { expect, it } from 'vitest';

import { ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, SESSION_MODEL_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import { SESSION_COMPOSER_OPTIONS_SOURCE_ID_V1 } from '@happier-dev/protocol/embed';

import { reconcileExternalActionTarget } from './reconcileExternalActionTarget';

it('keeps an Account-placed title write bound to the exact Session addressed by MCP', () => {
    const request = {
        actionId: 'session.title.set',
        rawInput: { sessionId: 'reviewed-session', serverId: 'home', title: 'Reviewed change' },
        currentMachineId: 'owned-machine',
        context: { surface: 'mcp' },
    } as const;
    const target = { kind: 'session', sessionId: 'reviewed-session' } as const;

    expect(reconcileExternalActionTarget({ ...request, target })).toMatchObject({ kind: 'ready', target });
    expect(reconcileExternalActionTarget({ ...request, target: { ...target, sessionId: 'other-session' } }))
        .toMatchObject({ kind: 'rejected', execution: { errorCode: 'target_not_local' } });
});

it('routes composer choices only to the exact Session addressed by the request', () => {
    const request = {
        actionId: ACTION_OPTIONS_RESOLVE_ACTION_ID_V1,
        rawInput: { actionId: SESSION_MODEL_SET_ACTION_ID_V1, fieldPath: 'modelId', sessionId: 'reviewed-session', optionsSourceId: SESSION_COMPOSER_OPTIONS_SOURCE_ID_V1 },
        currentMachineId: 'owned-machine',
    } as const;
    const target = { kind: 'session', sessionId: 'reviewed-session' } as const;

    expect(reconcileExternalActionTarget({ ...request, target })).toMatchObject({ kind: 'ready', target });
    expect(reconcileExternalActionTarget({ ...request, target: { ...target, sessionId: 'other-session' } }))
        .toMatchObject({ kind: 'rejected', execution: { errorCode: 'target_not_local' } });
});

it.each([
    { actionId: 'follow.list', rawInput: { direction: 'following', receiver: { kind: 'session', sessionId: 'named-session' } } },
    { actionId: 'follow.list', rawInput: { direction: 'followers', source: { kind: 'session', sessionId: 'named-session' } } },
    { actionId: 'session.delivery.mute.list', rawInput: { receiver: { kind: 'session', sessionId: 'named-session' } } },
] as const)('keeps $actionId bound to the named Session', ({ actionId, rawInput }) => {
    const request = { actionId, rawInput, currentMachineId: 'owned-machine' };
    const target = { kind: 'session', sessionId: 'named-session' } as const;

    expect(reconcileExternalActionTarget({ ...request, target })).toMatchObject({ kind: 'ready', target });
    expect(reconcileExternalActionTarget({ ...request, target: { ...target, sessionId: 'other-session' } }))
        .toMatchObject({ kind: 'rejected', execution: { errorCode: 'target_not_local' } });
});
