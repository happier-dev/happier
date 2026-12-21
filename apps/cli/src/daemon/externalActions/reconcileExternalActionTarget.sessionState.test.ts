import { expect, it } from 'vitest';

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
