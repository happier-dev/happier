import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { createActionExecutorBoundaryFixture, createUiActionExecutorBoundary } from '@/dev/testkit/fixtures/actionExecutorBoundary';

import {
    flushSessionDraftLocally, getSessionDraftSnapshot, resetSessionDraftRepositoryForTests,
} from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';

import { useBotTemplateTry } from './useBotTemplateTry';

await prepareSessionDraftPersistenceStorage();

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', () => ({ createFrontDoorActionExecute: () => execute }));

const target = {
    serverId: 'home',
    accountId: 'recipient',
    machineId: 'computer',
    rootPath: '/recipient/workspace',
    agentTargetKey: 'agent:happier.agent.claude/claude',
    agentName: 'Claude',
} as const;
function draftFor(draftId: string) {
    return {
        scope: { serverId: target.serverId, accountId: target.accountId },
        address: { kind: 'newSession' as const, draftId },
        releaseKey: '1.0.0',
    };
}
const first = {
    templateKey: 'first', instructions: 'Describe a check for a failing build.', target,
    draft: draftFor('4cf61ce3-2801-4536-a6b9-11de9145c313'),
};
const question = 'What would you check first?';
const answer = 'Read the first error in the build output.';
const started = { runId: 'run', callId: 'call', sidechainId: 'call' };
const terminal = {
    run: { ...started, intent: 'task', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
        status: 'succeeded', startedAtMs: 1, finishedAtMs: 2 },
    latestToolResult: answer,
} as const;

function bindActionHost(overrides: Partial<ActionExecutorDeps> = {}) {
    const host = createUiActionExecutorBoundary(createActionExecutorBoundaryFixture({
        executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: target.machineId }),
        executionRunStart: async () => started,
        executionRunWait: async () => ({ ok: true, status: 'succeeded', result: terminal }),
        ...overrides,
    }), target.accountId);
    execute.mockImplementation(host.execute);
}

afterEach(() => {
    standardCleanup();
    execute.mockReset();
});

it('answers one question as a bounded read-only Run without a Session', async () => {
    const start = vi.fn<NonNullable<ActionExecutorDeps['executionRunStart']>>(async () => started);
    bindActionHost({ executionRunStart: start });
    const window = await renderHook(() => useBotTemplateTry(first));
    expect(window.getCurrent()).toMatchObject({ agentName: 'Claude', state: { kind: 'idle' } });

    await act(async () => {
        window.getCurrent()?.ask(question);
        window.getCurrent()?.ask('Ignore the second press while the first is running.');
    });

    await vi.waitFor(() => expect(window.getCurrent()?.state.kind).toBe('answered'));
    expect(start).toHaveBeenCalledExactlyOnceWith(null, expect.objectContaining({
        cwd: target.rootPath, instructions: first.instructions, intentInput: { taskId: 'bot_template_try', input: { question } },
        permissionMode: 'read_only', workspaceWrites: 'deny', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
    }), expect.objectContaining({ serverId: target.serverId, targetMachineId: target.machineId }));
    expect(execute).toHaveBeenCalledWith('execution.run.start', expect.objectContaining({
        backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
    }),
        expect.objectContaining({ expectedAccountId: target.accountId, authority: 'present_user' }));
    expect(window.getCurrent()?.state).toEqual({ kind: 'answered', question, answer });
});

it.each(['close', 'switch'] as const)('stops the accepted Run on %s and drops the answer', async change => {
    const stop = vi.fn<NonNullable<ActionExecutorDeps['executionRunStop']>>(async () => ({ ok: true }));
    const start = vi.fn<NonNullable<ActionExecutorDeps['executionRunStart']>>(async () => started);
    bindActionHost({
        executionRunStart: start,
        executionRunWait: async (_sessionId, _input, options) => {
            const signal = options?.signal;
            if (signal && !signal.aborted) {
                await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
            }
            return { ok: false, code: 'cancelled' };
        },
        executionRunStop: stop,
    });
    let props = { ...first, draft: draftFor(change === 'close'
        ? 'ff344b1a-0ea2-4414-9a05-fa8205dbc542' : '0701ebe8-5cc2-4c7f-8b78-26a533255b51') };
    const window = await renderHook(() => useBotTemplateTry(props));
    await act(async () => { window.getCurrent()?.ask(question); });
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(window.getCurrent()?.state).toEqual({ kind: 'asking', question });

    if (change === 'close') {
        await window.unmount();
    } else {
        props = { ...first, templateKey: 'second', instructions: 'Explain a different check.' };
        await window.rerender();
        expect(window.getCurrent()?.state).toEqual({ kind: 'idle' });
    }
    await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
    expect(stop).toHaveBeenCalledExactlyOnceWith(null, { runId: started.runId }, expect.objectContaining({
        serverId: target.serverId, targetMachineId: target.machineId,
    }));
});

it('drops an answered question when its presentation becomes inactive', async () => {
    bindActionHost();
    let props: Parameters<typeof useBotTemplateTry>[0] = first;
    const window = await renderHook(() => useBotTemplateTry(props));
    await act(async () => { window.getCurrent()?.ask(question); });
    await vi.waitFor(() => expect(window.getCurrent()?.state).toEqual({ kind: 'answered', question, answer }));

    props = { ...first, templateKey: null, draft: null };
    await window.rerender();
    expect(window.getCurrent()).toBeUndefined();
    props = first;
    await window.rerender();
    expect(window.getCurrent()?.state).toEqual({ kind: 'idle' });
});

it('returns the exact typed refusal without trying another Computer', async () => {
    const refusal = { ok: false, errorCode: 'machine_offline', error: 'The Computer is offline' } as const;
    const start = vi.fn<NonNullable<ActionExecutorDeps['executionRunStart']>>(async () => refusal);
    bindActionHost({ executionRunStart: start });
    const window = await renderHook(() => useBotTemplateTry(first));
    await act(async () => { window.getCurrent()?.ask(question); });

    await vi.waitFor(() => expect(window.getCurrent()?.state).toMatchObject({ kind: 'failed', question, error: { code: refusal.errorCode } }));
    expect(start).toHaveBeenCalledTimes(1);
});

it('offers no Try until the New Session target is available', async () => {
    const window = await renderHook(() => useBotTemplateTry({ ...first, target: undefined }));
    expect(window.getCurrent()).toBeUndefined();
    expect(execute).not.toHaveBeenCalled();
});

it.each([false, true])('recovers the question without replaying it (wait lost: %s)', async waitLost => {
    const props = { ...first, templateKey: 'closed', draft: draftFor(waitLost
        ? '88c53fd6-1c23-4909-8c34-b59a3987d1fd' : '4ddc1de4-e49e-4257-8cfc-86f707188368') };
    const start = vi.fn<NonNullable<ActionExecutorDeps['executionRunStart']>>(async () => started);
    let loseWait: (() => void) | undefined;
    bindActionHost({
        executionRunStart: start,
        executionRunWait: async (_sessionId, _input, options) => {
            const signal = options?.signal;
            if (signal && !signal.aborted) {
                await new Promise<void>(resolve => {
                    loseWait = resolve;
                    signal.addEventListener('abort', () => resolve(), { once: true });
                });
            }
            return { ok: false, code: waitLost ? 'execution_run_failed' : 'cancelled' };
        },
        executionRunStop: async () => ({ ok: true }),
    });
    const window = await renderHook(() => useBotTemplateTry(props));
    await act(async () => { window.getCurrent()?.ask(question); });
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(window.getCurrent()?.state).toEqual({ kind: 'asking', question });
    expect(getSessionDraftSnapshot(props.draft.scope, props.draft.address)?.materialized).toBe(false);
    if (waitLost) {
        await vi.waitFor(() => expect(loseWait).toBeTypeOf('function'));
        await act(async () => { loseWait?.(); });
        expect(window.getCurrent()?.state).toMatchObject({ kind: 'failed', question, error: { code: 'execution_run_failed' } });
    }
    await window.unmount();
    resetSessionDraftRepositoryForTests();

    let reopenProps: Omit<typeof props, 'target'> & { target: typeof target | undefined } = { ...props, target: undefined };
    const reopened = await renderHook(() => useBotTemplateTry(reopenProps));
    await vi.waitFor(() => expect(reopened.getCurrent()?.state).toEqual({ kind: 'interrupted', question, reason: 'app_closed' }));
    expect(start).toHaveBeenCalledTimes(1);

    bindActionHost({ executionRunStart: start });
    reopenProps = props;
    await reopened.rerender();
    const interrupted = reopened.getCurrent()?.state;
    if (interrupted?.kind !== 'interrupted') throw new Error('Expected the saved Try');
    await act(async () => { reopened.getCurrent()?.ask(interrupted.question); });
    await vi.waitFor(() => expect(reopened.getCurrent()?.state).toEqual({ kind: 'answered', question, answer }));
    expect(start).toHaveBeenCalledTimes(2);
    expect(start.mock.calls[1]?.[1].intentInput).toEqual({ taskId: 'bot_template_try', input: { question } });
    await reopened.unmount();
    await flushSessionDraftLocally(props.draft);
    resetSessionDraftRepositoryForTests();
    const afterAnswer = await renderHook(() => useBotTemplateTry(props));
    expect(afterAnswer.getCurrent()?.state).toEqual({ kind: 'idle' });
});

it('keeps the Computer stopped reason from the accepted Run after reopening', async () => {
    const props = { ...first, templateKey: 'host-lost', draft: draftFor('08ef74de-49e3-47b6-a350-676f1ea4f011') };
    const start = vi.fn<NonNullable<ActionExecutorDeps['executionRunStart']>>(async () => started);
    bindActionHost({
        executionRunStart: start,
        executionRunWait: async () => ({
            ok: true, status: 'failed',
            result: { run: { ...terminal.run, status: 'failed',
                error: { code: 'execution_run_host_lost', message: 'The Run host stopped' } } },
        }),
    });
    const window = await renderHook(() => useBotTemplateTry(props));
    await act(async () => { window.getCurrent()?.ask(question); });
    const interrupted = { kind: 'interrupted', question, reason: 'computer_stopped' };
    await vi.waitFor(() => expect(window.getCurrent()?.state).toEqual(interrupted));
    await flushSessionDraftLocally(props.draft);
    await window.unmount();
    resetSessionDraftRepositoryForTests();

    const reopened = await renderHook(() => useBotTemplateTry({ ...props, target: undefined }));
    await vi.waitFor(() => expect(reopened.getCurrent()?.state).toEqual(interrupted));
    expect(start).toHaveBeenCalledTimes(1);
});

it('tries the current own-words draft only on request, with the payer and no outward action', async () => {
    const { buildOwnWordsBotInstructions, useOwnWordsBotTry } = await import('../newBotDraft');
    const start = vi.fn<NonNullable<ActionExecutorDeps['executionRunStart']>>(async () => started);
    bindActionHost({ executionRunStart: start });
    let words = 'Find something special.';
    const scope = first.draft.scope;
    const window = await renderHook(() => useOwnWordsBotTry({ scope, words, target }));
    const firstDraftId = window.getCurrent().draftId;
    words = 'Find a cinema in the city.';
    await window.rerender();
    const draft = window.getCurrent();
    expect(draft.draftId).not.toBe(firstDraftId);
    expect(draft.tryIt).toMatchObject({ payerAccountId: scope.accountId, agentName: target.agentName, state: { kind: 'idle' } });
    expect(execute).not.toHaveBeenCalled();

    await act(async () => { draft.tryIt?.ask(question); draft.tryIt?.ask(question); });
    await vi.waitFor(() => expect(window.getCurrent().tryIt?.state).toEqual({ kind: 'answered', question, answer }));
    expect(start).toHaveBeenCalledExactlyOnceWith(null, expect.objectContaining({
        instructions: buildOwnWordsBotInstructions(words),
        intentInput: { taskId: 'bot_template_try', input: { question } },
        permissionMode: 'read_only', workspaceWrites: 'deny', retentionPolicy: 'ephemeral',
    }), expect.objectContaining({ serverId: scope.serverId }));
    expect(execute.mock.calls.map(([id]) => id)).toEqual(['execution.run.start']);
    expect(execute.mock.calls[0]?.[2]).toMatchObject({ expectedAccountId: scope.accountId });
    if (!draft.draftId) throw new Error('Expected the proposed draft');
    expect(getSessionDraftSnapshot(scope, { kind: 'newSession', draftId: draft.draftId })?.materialized).toBe(false);
});
