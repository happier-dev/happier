import React from 'react';
import { afterEach, expect, it } from 'vitest';

import { createSessionFixture, createTestSessionTranscriptSource, createToolCallMessageFixture, flushHookEffects, renderWithSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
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
const waitingMessage = createToolCallMessageFixture({ id: 'm1', tool: { id: 'call_2', name: 'Bash', state: 'running', input: { command: 'date' },
    createdAt: 1, startedAt: 1, completedAt: null, description: null, permission: { id: 'perm_1', status: 'pending' } } });
const surfaces = ['activity row', 'card', 'group'] as const;

afterEach(standardCleanup);

async function renderInactiveSession(surface: typeof surfaces[number], reachability: SessionMachineReachability, powerWord?: string, call = message, archivedAt: number | null = null) {
    const interaction = deriveTranscriptInteractionFromSession({ access: createSessionFixture({}).access, active: false, archivedAt }, reachability, powerWord);
    const screen = await renderWithSessionTranscriptSource(
        (surface === 'activity row' ? <ToolTimelineRow tool={call.tool} metadata={null} sessionId="s1" messageId="m1" />
            : surface === 'card' ? <ToolView tool={call.tool} metadata={null} sessionId="s1" messageId="m1" /> : null) ?? <ToolCallsGroupUnitHeaderRowWithSessionCommon {...createTranscriptSessionCommonPropsFixture()} sessionId="s1" groupId="g1"
            metadata={null} interaction={interaction} expanded={true} setExpanded={() => {}} toolMessages={[call]} />,
        createTestSessionTranscriptSource({ sessionId: 's1', serverId: 'server-a', interaction, actions: {} as never }));
    await flushHookEffects();
    return { text: screen.getTextContent(), spinners: screen.findAllByType(ActivitySpinner).length,
        icons: screen.findAllByType(Icon).map(icon => icon.props.name) };
}

it.each(surfaces)('says the Machine is offline, not that an open Run failed (%s)', async surface => {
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

it.each(surfaces)('keeps a command that waits for permission open while its computer is away (%s)', async surface => {
    const asleep = await renderInactiveSession(surface, 'unreachable', 'Asleep', waitingMessage);
    expect(asleep.text).toContain('Asleep');
    expect(asleep.text).not.toContain('sessionWork.workerFollow.offline');
    expect(asleep.text).not.toContain('approvals.status.canceled');
    // It can be answered while the computer is away, but no longer once its Session was archived.
    if (surface !== 'group') expect(asleep.text).toContain('session.transcriptNavigation.waitingForYou');
    const archived = await renderInactiveSession(surface, 'unreachable', 'Asleep', waitingMessage, 5);
    expect(archived.text).not.toContain('session.transcriptNavigation.waitingForYou');
    expect(asleep.spinners).toBe(0);

    const offline = await renderInactiveSession(surface, 'unreachable', undefined, waitingMessage);
    expect(offline.text).toContain('sessionWork.workerFollow.offline');

    // The Session really ended with its question open.
    const ended = await renderInactiveSession(surface, 'reachable', undefined, waitingMessage);
    expect(ended.text).not.toContain('sessionWork.workerFollow.offline');
    if (surface !== 'card') expect(ended.text).toContain('approvals.status.canceled');
});
