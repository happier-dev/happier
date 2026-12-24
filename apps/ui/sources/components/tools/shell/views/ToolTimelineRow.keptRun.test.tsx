import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { createTestSessionTranscriptSource, createToolCallMessageFixture, flushHookEffects, renderWithSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
import { createTranscriptSessionCommonPropsFixture } from '@/components/sessions/transcript/toolCalls/units/toolCallsGroupUnitsTestFixtures';
import { installToolShellCommonModuleMocks } from './ToolView.testHelpers';

const rpc = vi.hoisted(() => vi.fn());
// The connection to the Home is the boundary: the Run list, its live updates and the rows stay real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc', () => ({
    sessionRpcWithServerScope: (params: unknown) => rpc(params),
    sessionRpcWithServerAccountScope: (params: unknown) => rpc(params),
} satisfies typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc')));
installToolShellCommonModuleMocks();

const { ToolTimelineRow } = await import('./ToolTimelineRow');
const { ToolView } = await import('./ToolView');
const { ToolCallsGroupUnitHeaderRowWithSessionCommon } = await import('@/components/sessions/transcript/toolCalls/units/ToolCallsGroupUnitHeaderRow');
const { ActivitySpinner } = await import('@/components/ui/feedback/ActivitySpinner');
const { notifyExecutionRunActivity } = await import('@/sync/runtime/executionRuns/executionRunActivityBus');

const run = { runId: 'run_1', callId: 'call_1', sidechainId: 'call_1', intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
    permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', status: 'running', startedAtMs: 1 };
const message = createToolCallMessageFixture({ id: 'm1', tool: { id: 'call_1', name: 'SubAgentRun', state: 'running', input: run,
    createdAt: 1, startedAt: 1, completedAt: null, description: null } });
const surfaces = {
    'activity row': <ToolTimelineRow tool={message.tool} metadata={null} sessionId="s1" messageId="m1" />,
    card: <ToolView tool={message.tool} metadata={null} sessionId="s1" messageId="m1" />,
    'closed group': <ToolCallsGroupUnitHeaderRowWithSessionCommon {...createTranscriptSessionCommonPropsFixture()} sessionId="s1" groupId="g1"
        metadata={null} interaction={{ canSendMessages: true, canApprovePermissions: true }} expanded={false} setExpanded={() => {}} toolMessages={[message]} />,
};

afterEach(standardCleanup);

it.each(Object.keys(surfaces) as (keyof typeof surfaces)[])('moves a kept Run’s call only while its Agent works (%s)', async surface => {
    const agentIs = async (state: 'working' | 'waiting') => {
        rpc.mockResolvedValue({ runs: [{ ...run, turnInFlight: state === 'working' }] });
        notifyExecutionRunActivity({ serverId: 'server-a', sessionId: 's1' }, { runId: run.runId });
        await flushHookEffects();
    };
    rpc.mockResolvedValue({ runs: [{ ...run, turnInFlight: true }] });
    const screen = await renderWithSessionTranscriptSource(surfaces[surface],
        { ...createTestSessionTranscriptSource({ sessionId: 's1', serverId: 'server-a' }), kind: 'app' });
    await flushHookEffects();
    const spinners = () => screen.findAllByType(ActivitySpinner).length;
    expect(spinners()).toBe(1);

    await act(async () => agentIs('waiting'));
    expect(spinners()).toBe(0);
    await act(async () => agentIs('working'));
    expect(spinners()).toBe(1);
});
