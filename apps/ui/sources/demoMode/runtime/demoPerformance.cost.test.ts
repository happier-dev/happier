// @vitest-environment jsdom
import { afterAll, expect, it, vi } from 'vitest';
import { DaemonTerminalEnsureResponseSchema } from '@happier-dev/protocol/daemon/terminal';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { installBrowserStorageLockBoundary } from '@/dev/testkit/harness/browserStorageLockBoundary';
import { installDemoBrowserStorage } from './demoStorage';
import type { DemoClock } from './turnPlayer';

const realStorageWrite = vi.spyOn(Storage.prototype, 'setItem');
const realStorageRemove = vi.spyOn(Storage.prototype, 'removeItem');
const realStorageClear = vi.spyOn(Storage.prototype, 'clear');
installDemoBrowserStorage();
afterAll(installBrowserStorageLockBoundary());
afterAll(() => vi.restoreAllMocks());

const { bootDemoRuntime } = await import('./demoBoot');
const { storage } = await import('@/sync/domains/state/storage');
const syncRuntime = await import('@/sync/sync');
const { readDemoTryThisState, subscribeDemoTryThis } = await import('../ui/tryThisProgress');

it('publishes one seeded transcript per Session and only changed facts for each scripted arrival', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const pending = new Set<ReturnType<typeof setTimeout>>();
    const clock: DemoClock = {
        now: Date.now,
        setTimeout(callback, delay) {
            const timer = setTimeout(() => {
                pending.delete(timer);
                callback();
            }, delay);
            pending.add(timer);
            return timer;
        },
        clearTimeout(timer) {
            pending.delete(timer);
            clearTimeout(timer);
        },
    };
    type State = ReturnType<typeof storage.getState>;
    const updates: { state: State; previous: State }[] = [];
    const unsubscribe = storage.subscribe((state, previous) => updates.push({ state, previous }));
    const progress = readDemoTryThisState();
    const onProgress = vi.fn();
    const unsubscribeProgress = subscribeDemoTryThis(onProgress);
    try {
        const { backend, story, scope } = await bootDemoRuntime(new URL(location.href), clock);
        const featured = story.featuredSessionId;
        const boot = updates.splice(0);
        const changed = (id: string, field: 'messagesById' | 'session') => updates.filter(({ state, previous }) =>
            field === 'session' ? state.sessions[id] !== previous.sessions[id]
                : state.sessionMessages[id]?.messagesById !== previous.sessionMessages[id]?.messagesById).length;
        await vi.advanceTimersByTimeAsync(12_500);
        const arrival = updates.splice(0);
        expect(storage.getState().sessions[featured]).toMatchObject({ latestTurnStatus: 'waiting', seq: story.featuredTurn.at(-1)?.seq });
        expect(pending.size).toBe(0);

        const { sync } = syncRuntime;
        await sync.refreshSessions();
        await sync.resumeSync('app-foreground');
        sync.onSessionOpenRequested(featured);
        sync.onSessionVisible(featured);
        await sync.resumeSync('app-foreground');
        expect(updates).toHaveLength(0);
        expect(readDemoTryThisState()).toBe(progress);
        expect(onProgress).not.toHaveBeenCalled();
        updates.push(...arrival);
        // Permission ingestion also publishes the actionable tool row in the transcript.
        const transcriptSteps = story.arrival.filter(step => step.atMs > 0 && step.kind !== 'thinking').length;
        expect(changed(featured, 'messagesById')).toBe(transcriptSteps);
        for (const { session, message } of story.ambient) {
            expect(changed(session.id, 'messagesById')).toBe(1);
            expect(changed(session.id, 'session')).toBe(1);
            const published = arrival.find(({ state, previous }) =>
                state.sessions[session.id] !== previous.sessions[session.id]);
            expect(published?.state.sessions[session.id]).toMatchObject({
                seq: session.seq, meaningfulActivityAt: session.meaningfulActivityAt, latestTurnStatus: 'completed',
                lastViewedSessionSeq: session.lastViewedSessionSeq, unreadSince: session.unreadSince,
            });
            expect(Object.values(published?.state.sessionMessages[session.id]?.messagesById ?? {}))
                .toEqual(expect.arrayContaining([expect.objectContaining({ seq: message.seq })]));
        }
        // The bundled story advances the committed Session sequence four times after boot.
        // The fifth row change is the approval state. Content revisions remain transcript-only.
        expect(changed(featured, 'session')).toBe(5);
        expect(arrival).toHaveLength(transcriptSteps + story.ambient.length);

        const bootTranscriptPublications = story.sessionMessages.map(({ sessionId }) =>
            boot.filter(({ state, previous }) => state.sessionMessages[sessionId]?.messagesById !== previous.sessionMessages[sessionId]?.messagesById).length);
        expect(bootTranscriptPublications).toEqual(story.sessionMessages.map(({ messages }) => Number(messages.length > 0)));
        // One publication per fact before the Demo shows: among them each Session's messages, and once each that they reach
        // the start of the conversation, so no Session offers older messages.
        expect(boot.filter(({ state }) => !state.isDataReady)).toHaveLength(26);
        expect(boot.filter(({ state, previous }) => state.isDataReady && !previous.isDataReady)).toHaveLength(1);

        const machine = { kind: 'machine', id: story.plugins.machineId } as const;
        const opened = await backend.dispatchRpc({
            target: machine, method: RPC_METHODS.DAEMON_TERMINAL_ENSURE,
            payload: { terminalKey: 'cost-test', cwd: story.checkout.root },
        });
        const terminal = DaemonTerminalEnsureResponseSchema.parse(opened);
        if (!terminal.ok) throw new Error(terminal.error);
        expect(await backend.dispatchRpc({
            target: machine, method: RPC_METHODS.DAEMON_TERMINAL_CLOSE, payload: { terminalId: terminal.terminalId },
        })).toEqual({ ok: true });
        expect(pending.size).toBe(0);

        const runId = '88888888-8888-4888-8888-888888888888';
        const dispatch = (await import('@/sync/ops/actions/defaultActionExecutor')).createDefaultActionExecutor();
        const context = { surface: 'ui' as const, serverId: scope.serverId, expectedAccountId: scope.accountId };
        updates.length = 0;
        for (let visit = 0; visit < 2; visit++) {
            expect(await dispatch.execute('projects.list', { serverId: scope.serverId }, context))
                .toMatchObject({ ok: true, result: { coverage: 'complete', items: expect.arrayContaining([
                    expect.objectContaining({ rootPath: story.checkout.root }),
                ]) } });
        }
        expect(updates).toHaveLength(0);

        expect(await dispatch.execute('workflow.run.start', {
            runId, source: { kind: 'saved', definitionId: story.workflow.id, revision: { headerVersion: 1, bodyVersion: 1 } },
        }, context)).toMatchObject({ ok: true, result: { admission: 'created' } });
        expect(pending.size).toBe(1);
        await vi.advanceTimersByTimeAsync(story.workflow.runSteps.at(-1)!.atMs);
        expect(await dispatch.execute('workflow.run.get', { runId }, context))
            .toMatchObject({ ok: true, result: { run: { state: 'succeeded' } } });
        expect(pending.size).toBe(0);

        expect(await dispatch.execute('settings.set', { anchor: 'appearance.themeMode', value: 'dark' }, context))
            .toMatchObject({ ok: true, result: { value: 'dark' } });
        expect(realStorageWrite).not.toHaveBeenCalled();
        expect(realStorageRemove).not.toHaveBeenCalled();
        expect(realStorageClear).not.toHaveBeenCalled();
    } finally {
        unsubscribeProgress();
        unsubscribe();
        for (const timer of pending) clearTimeout(timer);
        vi.useRealTimers();
    }
});
