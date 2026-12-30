import { afterEach, expect, it, vi } from 'vitest';

import { readPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { INTERNAL_TASK_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1, buildTriageEntryPageV1 } from '@happier-dev/triage-protocol/v1';
import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginAppPageRoutePath';

afterEach(() => retirePresentationNotice());

it('links the pressed step to its Session and binds Open and Undo to the returned Task', async () => {
    const { makeSessionStepTask } = await import('./makeSessionStepTask');
    const scope = { serverId: 'home', accountId: 'person' };
    const localRef = internalTaskLocalRefV1('created-task');
    const execute = vi.fn(async (_id: string, input: unknown): Promise<unknown> => {
        if (typeof input === 'object' && input !== null && 'taskId' in input) {
            return { status: 'deleted', taskId: input.taskId, scope };
        }
        return { kind: 'createdAndLinkAttempted', sessionLink: 'linked',
            creation: { kind: 'applied', observation: {
                kind: 'present', localRef, locator: { v: 1 },
                snapshot: { v: 1, title: 'Snapshot', scopeLabel: 'Happier', state: { presentation: 'active' }, facts: [] },
                viewer: { involvement: [] },
            } } };
    });
    const open = vi.fn();
    await makeSessionStepTask({ scope, sessionId: 'origin-session', step: { title: 'Snapshot' }, execute, open, isCurrent: () => true });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]?.[1]).toMatchObject({
        action: { pluginId: INTERNAL_TASK_SOURCE_V1.pluginId },
        input: { fields: { title: 'Snapshot' },
            linkSession: { selector: 'sessions', addresses: [{ serverId: 'home', sessionId: 'origin-session' }] } },
    });
    const notice = readPresentationNotice();
    expect(notice).toMatchObject({ severity: 'info', undo: { run: expect.any(Function) }, action: { run: expect.any(Function) } });
    notice?.action?.run();
    expect(open).toHaveBeenCalledWith(buildPluginAppPageRoutePath(buildTriageEntryPageV1({ source: INTERNAL_TASK_SOURCE_V1, ...localRef })));
    notice?.undo?.run();
    await vi.waitFor(() => expect(execute.mock.calls[1]).toEqual([
        INTERNAL_TASK_DELETE_ACTION_ID_V1, { scope, taskId: 'created-task' },
    ]));
});
