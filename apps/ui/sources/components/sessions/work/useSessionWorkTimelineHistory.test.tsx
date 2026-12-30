import { afterEach, expect, it, vi } from 'vitest';
import type { UpdateBody } from '@happier-dev/protocol/updates';
import { SESSION_MESSAGE_USER_ATTENTION_IMPACT } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';

import { act, renderHook, standardCleanup } from '@/dev/testkit';
import { createSessionListQuerySourceHarness, waitForSessionListQueryState } from '@/dev/testkit/harness/sessionListQuerySourceHarness';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { publishHomeAccountChange, publishSessionRecordHistorySocketUpdate } from '@/sync/runtime/orchestration/homeAccountChange';

import { useSessionWorkTimelineHistory } from './useSessionWorkTimelineHistory';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

afterEach(() => standardCleanup());

it('reads retained history once per material Work change and skips ordinary output and closed views', async () => {
    const home = await createSessionListQuerySourceHarness({ serverIdentityId: 'srv_work_timeline_history' });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the signed-in Timeline Account');
    const { serverId, accountId } = lifetime.scope;
    let requests = 0;
    let memberIds = ['lead', 'helper'];
    home.http.answer(serverId, '/v2/sessions/lead/work-timeline', { select() {
        requests += 1;
        return { body: {
            nextCursor: null,
            members: memberIds.map(sessionId => ({
                sessionId, starterSessionId: sessionId === 'lead' ? null : 'lead', startedAt: requests,
                endedAt: null, turns: [], models: [],
            })),
            exchanges: [], personInputs: [],
        } };
    } });
    const work = (ids: readonly string[]) => ({
        sessions: ids.map(sessionId => ({ open: { kind: 'session' as const, sessionId } })),
        archivedSessions: [],
    });
    const hint = (seq: number, messageRole: 'agent' | 'user'): UpdateBody => ({
        t: 'new-message', sid: 'helper', delivery: 'hint',
        message: { id: `message-${seq}`, seq, localId: null, messageRole, attentionImpact: SESSION_MESSAGE_USER_ATTENTION_IMPACT, createdAt: seq, updatedAt: seq },
    });
    const terminal: UpdateBody = {
        t: 'update-session', id: 'helper', latestTurnStatus: 'completed', latestTurnStatusObservedAt: 12,
    };
    const publish = (body: UpdateBody) => publishSessionRecordHistorySocketUpdate(serverId, accountId, body);
    const reconnect = () => publishHomeAccountChange(serverId, undefined, { source: 'connected', changesCatchUp: true });
    const initialInput = { sessionId: 'lead', lifetime, projection: work(['helper']) };
    try {
        expect(requests).toBe(0);
        const hook = await renderHook(useSessionWorkTimelineHistory, { initialProps: initialInput });
        try {
            const expectRead = async (count: number) => {
                await waitForSessionListQueryState(() => {
                    expect(requests).toBe(count);
                    const { history } = hook.getCurrent();
                    expect(history).toMatchObject({ kind: 'ready', pages: [{ members: [{ startedAt: count }, ...memberIds.slice(1).map(() => expect.anything())] }] });
                });
            };
            await expectRead(1);

            await act(async () => {
                for (let seq = 1; seq <= 10; seq++) {
                    publish(hint(seq, 'agent'));
                    publishHomeAccountChange(serverId, ['helper'], { source: 'socket', changeKinds: ['session'] });
                }
            });
            expect(requests, 'ten ordinary messages do not reread Timeline history').toBe(1);

            await act(async () => publish(terminal));
            await expectRead(2);
            memberIds = ['lead', 'helper', 'new-helper'];
            await hook.rerender({ ...initialInput, projection: work(['helper', 'new-helper']) });
            await expectRead(3);
            await act(async () => publish(hint(13, 'user')));
            await expectRead(4);
            await act(async () => reconnect());
            await expectRead(5);

            await act(async () => {
                publish({ ...terminal, latestTurnStatusObservedAt: 15 });
                publish(hint(16, 'user'));
                reconnect();
            });
            await expectRead(6);
        } finally {
            await hook.unmount();
        }
        await act(async () => {
            publish(terminal);
            publish(hint(17, 'user'));
            reconnect();
        });
        expect(requests).toBe(6);
    } finally {
        await home.dispose();
    }
});
