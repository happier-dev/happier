/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from 'vitest';

import { act, renderHook, standardCleanup } from '@/dev/testkit';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useAssignmentStartDecision } from './useAssignmentStartDecision';

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock('@/sync/ops/actions/scopedHomeActionExecutor', () => ({ scopedHomeActionExecutor: () => execute }));
afterEach(() => standardCleanup());

const lifetime: ServerAccountScopeLifetime = {
    scope: { serverId: 'home', accountId: 'person' },
    isCurrent: () => true,
    onRetire: () => ({ dispose() {} }),
};
const project = { machineId: 'computer', directory: '/shop', sourceId: '00000000-0000-4000-8000-000000000001' };
const snapshot = { rows: [], sources: [], choices: undefined };
const claude = 'agent:happier.claude/claude';
const codex = 'agent:happier.codex/codex';

function answer(agentId: string) {
    return { ok: true, result: { v: 1, kind: 'choices', actions: [], defaultActionId: null,
        assignment: { placements: [], responders: [], startDecision: { agentId, mode: 'default', outgoingAllowed: false } } } };
}

it.each(['ready', 'failed', 'mismatched'] as const)('hides Claude while the Codex read is pending and %s', async final => {
    execute.mockReset().mockResolvedValueOnce(answer('claude'));
    let finish!: (value: unknown) => void;
    execute.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const hook = await renderHook(({ targetKey, agentId }) =>
        useAssignmentStartDecision(lifetime, snapshot, project, targetKey, agentId),
    { initialProps: { targetKey: claude, agentId: 'claude' } });

    expect(hook.getCurrent()?.agentId).toBe('claude');
    await hook.rerender({ targetKey: codex, agentId: 'codex' });
    expect(hook.getCurrent()).toBeUndefined();
    await act(async () => finish(final === 'failed' ? { ok: false } : answer(final === 'mismatched' ? 'claude' : 'codex')));
    expect(hook.getCurrent()?.agentId).toBe(final === 'ready' ? 'codex' : undefined);
});
