import React from 'react';
import { afterEach, expect, it } from 'vitest';

import { createTestSessionTranscriptSource, createToolCallMessageFixture, flushHookEffects, renderWithSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
import { createTranscriptSessionCommonPropsFixture } from '@/components/sessions/transcript/toolCalls/units/toolCallsGroupUnitsTestFixtures';
import type { SessionMachineReachability } from '@/sync/domains/machines/reachability/resolveSessionMachineReachability';
import { deriveTranscriptInteractionFromSession } from '@/utils/sessions/deriveTranscriptInteraction';
import { installToolShellCommonModuleMocks } from './ToolView.testHelpers';

installToolShellCommonModuleMocks();

const { ToolTimelineRow } = await import('./ToolTimelineRow');
const { ToolView } = await import('./ToolView');
const { ToolCallsGroupUnitHeaderRowWithSessionCommon } = await import('@/components/sessions/transcript/toolCalls/units/ToolCallsGroupUnitHeaderRow');
const { Icon } = await import('@/components/ui/icons/Icon');
const { ActivitySpinner } = await import('@/components/ui/feedback/ActivitySpinner');

const run = { runId: 'run_1', callId: 'call_1', sidechainId: 'call_1', intent: 'delegate', runClass: 'bounded', status: 'running' };
const message = createToolCallMessageFixture({ id: 'm1', tool: { id: 'call_1', name: 'SubAgentRun', state: 'running', input: run,
    createdAt: 1, startedAt: 1, completedAt: null, description: null } });
const surfaces = {
    'activity row': <ToolTimelineRow tool={message.tool} metadata={null} sessionId="s1" messageId="m1" />,
    card: <ToolView tool={message.tool} metadata={null} sessionId="s1" messageId="m1" />,
    group: null,
};

afterEach(standardCleanup);

async function renderInactiveSession(surface: keyof typeof surfaces, reachability: SessionMachineReachability) {
    const interaction = deriveTranscriptInteractionFromSession({ active: false }, reachability);
    const screen = await renderWithSessionTranscriptSource(
        surfaces[surface] ?? <ToolCallsGroupUnitHeaderRowWithSessionCommon {...createTranscriptSessionCommonPropsFixture()} sessionId="s1" groupId="g1"
            metadata={null} interaction={interaction} expanded={true} setExpanded={() => {}} toolMessages={[message]} />,
        createTestSessionTranscriptSource({ sessionId: 's1', serverId: 'server-a', interaction }));
    await flushHookEffects();
    return { text: screen.getTextContent(), spinners: screen.findAllByType(ActivitySpinner).length,
        icons: screen.findAllByType(Icon).map(icon => icon.props.name) };
}

it.each(Object.keys(surfaces) as (keyof typeof surfaces)[])('says the Machine is offline, not that an open Run failed (%s)', async surface => {
    const away = await renderInactiveSession(surface, 'unreachable');
    expect(away.text).toContain('sessionWork.workerFollow.offline');
    expect(away.text).not.toContain('common.error');
    expect(away.spinners).toBe(0);

    // The Machine is there and its Session has ended: the open call stopped with it, and nothing failed.
    const ended = await renderInactiveSession(surface, 'reachable');
    expect(ended.icons).toContain('minus-circle');
    if (surface !== 'card') expect(ended.text).toContain('machineGuard.session.stopped');
    expect(ended.text).not.toContain('common.error');
    expect(ended.text).not.toContain('sessionWork.workerFollow.offline');
});
