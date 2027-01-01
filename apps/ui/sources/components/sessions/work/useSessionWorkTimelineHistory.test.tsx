import { afterEach, expect, it, vi } from 'vitest';
import type { UpdateBody } from '@happier-dev/protocol/updates';
import { SESSION_MESSAGE_USER_ATTENTION_IMPACT } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';

import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { storage } from '@/sync/domains/state/storage';
import { workflowRunRowFromSummary } from '@/sync/store/domains/workflowRuns';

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

it('reads a Run return when delivery to an outside Session is acknowledged while the lead Timeline is open', async () => {
    const home = await createSessionListQuerySourceHarness({ serverIdentityId: 'srv_work_timeline_return' });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the signed-in Timeline Account');
    const { serverId, accountId } = lifetime.scope;
    // The green proof returned to Postcard stock handoff, outside Postcard delivery desk's Work.
    const starter = '22ccd81d-d313-4334-9181-dac2bc45c03e';
    const recipient = 'ff20f30a-5ea8-4988-9b24-9ef19af49f8c';
    const runId = '72ba3009-50f1-4a67-9e17-18f4a24af52a';
    const run = createWorkflowRunSummaryFixture({
        id: runId, ownerAccountId: accountId, origin: { kind: 'direct', originSessionId: starter },
        state: 'succeeded', revision: 6, originDeliveryAckRevision: 6, workflowCustodyState: 'settled',
        finishedAt: '2027-01-01T15:31:00.000Z', resultRecipientSessionId: recipient, resultOutstanding: false,
    });
    let requests = 0;
    let returned = false;
    home.http.answer(serverId, `/v2/sessions/${starter}/work-timeline`, { select() {
        requests += 1;
        return { body: {
            nextCursor: null,
            members: [{ sessionId: starter, starterSessionId: null, startedAt: 1, endedAt: null, turns: [], models: [] }],
            exchanges: [], personInputs: [],
            workflowReturns: returned ? [{
                runId, starterSessionId: starter, recipientSessionId: recipient, startedAt: 2, observedAt: 3,
            }] : [],
        } };
    } });
    const publish = (summary: typeof run) => {
        storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(summary, null)], lifetime.scope);
        publishHomeAccountChange(serverId, [`workflow-run:${summary.id}`], {
            changeKinds: ['account'], workflowRunsMaterialized: true,
        });
    };
    try {
        const hook = await renderHook(useSessionWorkTimelineHistory, { initialProps: {
            sessionId: starter, lifetime, projection: { sessions: [], archivedSessions: [] },
        } });
        try {
            await waitForSessionListQueryState(() => expect(hook.getCurrent().history).toMatchObject({
                kind: 'ready', pages: [{ workflowReturns: [] }],
            }));
            await act(async () => publish({ ...run, originDeliveryAckRevision: 3, resultOutstanding: true }));
            await act(async () => publish({
                ...run, id: 'outside-work-run', origin: { kind: 'direct', originSessionId: 'outside-work' },
            }));
            expect(requests).toBe(1);

            returned = true;
            await act(async () => publish(run));
            await waitForSessionListQueryState(() => expect(hook.getCurrent().history).toMatchObject({
                kind: 'ready', pages: [{ workflowReturns: [{ runId, starterSessionId: starter, recipientSessionId: recipient }] }],
            }));
            expect(requests).toBe(2);
            await act(async () => publish(run));
            expect(requests).toBe(2);
        } finally {
            await hook.unmount();
        }
    } finally {
        await home.dispose();
    }
});
