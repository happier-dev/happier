import { createActionExecutor } from '@happier-dev/protocol/actions';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { beforeEach, expect, it, vi } from 'vitest';

import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const { execute, home, chosen } = vi.hoisted(() => ({
    execute: vi.fn(),
    home: { answers: true, listening: 0 },
    chosen: { v: 1, modelSelection: { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId: 'haiku' } } as const,
}));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', () => ({ createFrontDoorActionExecute: () => execute }));
// What the page's Home keeps for this Account.
vi.mock('@/sync/ops/account/scopedAccountSettings', () => ({ subscribeScopedAccountSettings: (_lifetime: unknown, _keys: unknown, listener: (settings: unknown) => void) => {
    home.listening += 1;
    if (home.answers) listener({ backgroundTasksDefaultRunnerV1: chosen });
    return () => { home.listening -= 1; };
} }));

const { findPagePart } = await import('./findPagePart');

const lifetime: ServerAccountScopeLifetime = { scope: { serverId: 'home_page', accountId: 'requester' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
const parts = [{ kind: 'link', name: 'Basket', under: null }, { kind: 'button', name: 'Ask about this piece', under: 'Teapot' }] as const;

/** The computer with an Agent that gives this answer. */
function find(answer: unknown) {
    const leaving = new AbortController();
    const listed: unknown[] = [];
    const started: Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[] = [];
    execute.mockImplementation(createActionExecutor(createActionExecutorBoundaryFixture({
        agentsModelsList: async (input) => { listed.push(input); return { items: [], llmTaskRunner: { ok: true, source: 'explicit', runner: { ...chosen, permissionMode: 'no_tools' } } }; },
        executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'machine_checkout' }),
        executionRunStart: async (...input) => { started.push(input); return { runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }; },
        executionRunWait: async () => ({ ok: true, status: 'succeeded', result: { run: { runId: 'run_1', callId: 'call_1', sidechainId: 'call_1', intent: 'task',
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'no_tools', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
            status: 'succeeded', startedAtMs: 1, finishedAtMs: 2 }, latestToolResult: answer } }),
    })).execute);
    const found = findPagePart({ lifetime, workspace: { serverId: 'home_page', machineId: 'machine_checkout', rootPath: '/projects/shop' },
        sentence: 'When somebody asks about a piece', parts, title: 'Looking for it on the page', signal: leaving.signal });
    return { found, listed, started, leaving };
}

beforeEach(() => { execute.mockReset(); Object.assign(home, { answers: true, listening: 0 }); });

it('lets the chosen background Agent, without tools, choose among the parts of the page', async () => {
    const { found, listed, started } = find({ part: 1, counts: 'press' });
    await expect(found).resolves.toEqual({ kind: 'part', listed: 1, seen: false, agent: 'Claude' });
    expect(listed).toEqual([expect.objectContaining({ task: 'page_part', machineId: 'machine_checkout', choice: expect.objectContaining({ modelSelection: chosen.modelSelection }) })]);
    expect(started).toHaveLength(1);
    expect(home.listening).toBe(0);
    expect(started[0]?.[1]).toMatchObject({ permissionMode: 'no_tools', cwd: '/projects/shop', intentInput: { input: {
        sentence: 'When somebody asks about a piece', parts: [{ part: 0, name: 'Basket' }, { part: 1, name: 'Ask about this piece', under: 'Teapot' }] } } });
});

it.each([
    [{ part: 1, counts: 'see' }, { kind: 'part', listed: 1, seen: true, agent: 'Claude' }],
    [{ part: null, counts: 'open' }, { kind: 'pageOpen' }],
    [{ part: null, counts: 'none' }, { kind: 'notFound' }],
    // A number that is not on the page is no answer to act on.
    [{ part: 9, counts: 'press' }, { kind: 'notFound' }],
    ['Ask about this piece', { kind: 'failed' }],
])('reads the answer %j', async (answer, expected) => {
    await expect(find(answer).found).resolves.toEqual(expected);
});

it('stops waiting for a Home that does not answer when the person leaves', async () => {
    home.answers = false;
    const { found, listed, leaving } = find({ part: 1, counts: 'press' });
    leaving.abort();
    await expect(found).resolves.toEqual({ kind: 'failed' });
    expect(home.listening).toBe(0);
    expect(listed).toEqual([]);
});
