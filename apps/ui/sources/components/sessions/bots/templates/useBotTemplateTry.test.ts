import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { createActionExecutorBoundaryFixture, createUiActionExecutorBoundary } from '@/dev/testkit/fixtures/actionExecutorBoundary';

import { useBotTemplateTry } from './useBotTemplateTry';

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
const first = { templateKey: 'first', instructions: 'Describe a check for a failing build.', target };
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
    bindActionHost({
        executionRunWait: async (_sessionId, _input, options) => {
            const signal = options?.signal;
            if (signal && !signal.aborted) {
                await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
            }
            return { ok: false, code: 'cancelled' };
        },
        executionRunStop: stop,
    });
    let props = first;
    const window = await renderHook(() => useBotTemplateTry(props));
    await act(async () => { window.getCurrent()?.ask(question); });
    expect(window.getCurrent()?.state).toEqual({ kind: 'asking', question });

    if (change === 'close') {
        await window.unmount();
    } else {
        props = { ...first, templateKey: 'second', instructions: 'Explain a different check.' };
        await window.rerender();
        expect(window.getCurrent()?.state).toEqual({ kind: 'idle' });
    }
    expect(stop).toHaveBeenCalledExactlyOnceWith(null, { runId: started.runId }, expect.objectContaining({
        serverId: target.serverId, targetMachineId: target.machineId,
    }));
});

it('drops an answered question when its presentation becomes inactive', async () => {
    bindActionHost();
    let props: Parameters<typeof useBotTemplateTry>[0] = first;
    const window = await renderHook(() => useBotTemplateTry(props));
    await act(async () => { window.getCurrent()?.ask(question); });
    expect(window.getCurrent()?.state).toEqual({ kind: 'answered', question, answer });

    props = { ...first, templateKey: null };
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

    expect(start).toHaveBeenCalledTimes(1);
    expect(window.getCurrent()?.state).toEqual({ kind: 'failed', question, reason: refusal.errorCode });
});

it('offers no Try until the New Session target is available', async () => {
    const window = await renderHook(() => useBotTemplateTry({ ...first, target: undefined }));
    expect(window.getCurrent()).toBeUndefined();
    expect(execute).not.toHaveBeenCalled();
});
