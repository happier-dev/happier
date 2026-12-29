import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import type { ToolCallMessage } from '@happier-dev/session-core/messages';
import { deriveSessionSubagents } from '@/sync/domains/session/subagents/deriveSessionSubagents';
import { resolveSessionSubagentFullRoute } from '@/components/sessions/agents/navigation/resolveSessionSubagentFullRoute';
import type { SessionSubagent } from '@/sync/domains/session/subagents/types';
import { createSessionAgentActivityRowForTest, createUnloadedRunHelperForTest, installSessionSubagentCommonModuleMocks } from '@/components/sessions/agents/sessionSubagentTestHelpers';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installSessionSubagentCommonModuleMocks({
    storage: async () => {
        const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
        const { useSessionListRowAndDetailSelector } = await vi.importActual<typeof import('@/sync/domains/state/storage')>('@/sync/domains/state/storage');
        return createStorageModuleStub({ useSessionListRowAndDetailSelector });
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key: string, values?: Record<string, unknown>) => {
            if (key === 'session.subagents.kind.execution_run') return 'Subagent';
            if (key === 'session.subagents.kind.agent_team_member') return 'Team agent';
            if (key === 'session.subagents.intent.review') return 'Review';
            if (key === 'session.subagents.panel.typeFact' && values?.value) return `Type: ${values.value}`;
            if (key === 'session.subagents.panel.providerFact' && values?.value) return `Provider: ${values.value}`;
            if (key === 'session.subagents.panel.intentFact' && values?.value) return `Intent: ${values.value}`;
            return key;
        } });
    },
});
const { renderScreen } = await import('@/dev/testkit/render/renderScreen');
// Load the real row graph during collection, not inside a per-assertion deadline.
const { SessionSubagentRow } = await import('./SessionSubagentRow');

describe('SessionSubagentRow', () => {
    it.each(['bounded', 'long_lived'] as const)('shows the limited answer and its warning on a %s Run row', async (runClass) => {
        const error = { code: 'agent_turn_output_limit' };
        const answer = 'Only the first part arrived.';
        const sameSessionRun = {
            runId: 'run_limited', intent: 'agent', runClass, status: runClass === 'bounded' ? 'failed' : 'running',
            turnInFlight: false,
            ...(runClass === 'bounded' ? { error } : { inputTurns: { occurrenceId: 'run-instance', last: {
                turnId: 'limited-turn', inputIds: ['sent-input'], state: 'completed' as const,
                result: { kind: 'text' as const, value: answer }, error,
            } } }),
        };
        const [subagent] = deriveSessionSubagents({
            session: { metadata: { flavor: 'opencode' } } as Parameters<typeof deriveSessionSubagents>[0]['session'],
            messages: [], activeExecutionRuns: [sameSessionRun],
        });
        expect(subagent).toBeDefined();
        const screen = await renderScreen(<SessionSubagentRow sessionId="s1"
            row={createSessionAgentActivityRowForTest(subagent)}
            activityPreview={runClass === 'bounded' ? answer : 'An earlier activity line'}
            onPress={vi.fn()} onOpenFull={null} onOpenAdvanced={null} />);
        expect(screen.findByTestId('session-subagent-activity:execution_run:run_limited')?.props.children).toBe(answer);
        expect(screen.findByTestId('session-subagent-notice:execution_run:run_limited')?.props.children)
            .toBe('The agent stopped at its output limit.');
    });

    it.each([false, true])('opens the original text-only teammate transcript (shut down: %s)', async (terminated) => {
        const spawn: ToolCallMessage = {
            kind: 'tool-call', id: 'spawn', localId: null, createdAt: 1, seq: 1,
            children: terminated ? [{ kind: 'agent-text', id: 'shutdown', localId: null, createdAt: 2,
                text: '{"type":"shutdown_approved","from":"beta"}' }] : [],
            tool: {
                id: 'toolu_spawn', name: 'Agent', state: 'completed', createdAt: 1,
                startedAt: 1, completedAt: 2, description: null, input: { description: 'Investigate' },
                result: { content: [{ type: 'text', text: 'Spawned successfully. agent_id: beta@probe name: beta team_name: probe The agent is now running.' }] },
            },
        };
        const later: ToolCallMessage = {
            ...spawn, id: 'later', createdAt: 3, seq: 2, children: [],
            tool: { ...spawn.tool, id: 'toolu_later', input: { name: 'beta', team_name: 'probe' }, result: undefined },
        };
        const subagent = deriveSessionSubagents({
            session: { metadata: { flavor: 'claude' } } as Parameters<typeof deriveSessionSubagents>[0]['session'],
            messages: [spawn, later],
        }).find((item) => item.kind === 'agent_team_member');
        if (!subagent) throw new Error('Expected the spawned teammate');
        expect(subagent.capabilities.canSend).toBe(!terminated);
        const navigate = vi.fn();
        const open = () => navigate(resolveSessionSubagentFullRoute({ sessionId: 's1', subagent }));
        const screen = await renderScreen(<SessionSubagentRow sessionId="s1"
            row={createSessionAgentActivityRowForTest(subagent)}
            onPress={open} onOpenFull={open} onOpenAdvanced={null} />);
        const menu = screen.findByTestId(`session-subagent-actions:${subagent.id}`);
        expect(menu).toBeTruthy();
        await act(async () => { menu?.props.onSelect('open-full'); });
        expect(navigate).toHaveBeenCalledWith('/session/s1/message/spawn');
        expect(subagent.transcript.sidechainId).toBe('toolu_spawn');
    });

    it('opens the parent Run from the unloaded helper and its menu', async () => {
        const openRun = vi.fn();
        const openHelper = vi.fn();
        const row = createUnloadedRunHelperForTest();
        const screen = await renderScreen(<SessionSubagentRow sessionId="s1" row={row}
            onPress={openHelper} onOpenFull={openHelper} onOpenAdvanced={null}
            readParentRunPress={runId => runId === 'run_parent' ? openRun : undefined} />);

        await screen.pressByTestIdAsync('session-subagent-row:subagent:helper');
        expect(openRun).toHaveBeenCalledTimes(1);

        const menu = screen.findByTestId('session-subagent-actions:subagent:helper');
        expect(menu?.props.items.map((item: { id: string }) => item.id)).toEqual(['open-full']);
        await act(async () => { menu?.props.onSelect('open-full'); });
        expect(openRun).toHaveBeenCalledTimes(2);
        expect(openHelper).not.toHaveBeenCalled();
    });

    it('shows an unloaded helper as a summary when the parent Run is gone', async () => {
        const screen = await renderScreen(<SessionSubagentRow sessionId="s1" row={createUnloadedRunHelperForTest()}
            onPress={vi.fn()} onOpenFull={vi.fn()} onOpenAdvanced={null} />);
        const row = screen.findByTestId('session-subagent-row:subagent:helper');
        expect(row).toBeTruthy();
        expect(row?.props.role).not.toBe('button');
        expect(row?.props.onPress).toBeUndefined();
        expect(screen.findByTestId('session-subagent-summary:subagent:helper')).toBeTruthy();
        expect(screen.findByTestId('session-subagent-actions:subagent:helper')).toBeNull();
    });

    it('announces a selectable disclosure through the shared button row', async () => {
        const onOpenPreview = vi.fn();

        const subagent: SessionSubagent = {
            id: 'execution_run:run_web',
            kind: 'execution_run',
            status: 'running',
            display: { title: 'run_web', providerLabel: 'Codex' },
            transcript: { toolMessageRouteId: 'message_web', sidechainId: 'toolu_web', toolId: 'toolu_web' },
            runRef: { runId: 'run_web', backendId: 'codex', intent: 'review' },
            recipient: { kind: 'execution_run', runId: 'run_web', label: 'Web review' },
            capabilities: { canOpen: true, canSend: true, canStop: true, canLaunchChild: false, canDelete: false, canOpenAdvancedRun: true },
            timestamps: {},
        };

        const screen = await renderScreen(<SessionSubagentRow
                    sessionId="s1"
                    serverId="server-a"
                    row={createSessionAgentActivityRowForTest(subagent)}
                    onPress={onOpenPreview}
                    expanded
                    onOpenFull={vi.fn()}
                    onOpenAdvanced={vi.fn()}
                />);

        const row = screen.findHostByTestId('session-subagent-row:execution_run:run_web');
        expect(row).toBeTruthy();
        if (!row) {
            throw new Error('Expected execution-run row to be present');
        }
        // The shared row names its role in the platform's own form.
        expect(row.props.role ?? row.props.accessibilityRole).toBe('button');
        expect(row.props.accessibilityState).toMatchObject({ expanded: true });

        await screen.pressByTestIdAsync('session-subagent-row:execution_run:run_web');

        expect(onOpenPreview).toHaveBeenCalledTimes(1);
    });

    it('keeps a row to its summary and offers its operations from the row menu (right-click / long-press)', async () => {
        const onOpenPreview = vi.fn();
        const onOpenFull = vi.fn();
        const onOpenAdvanced = vi.fn();

        const subagent: SessionSubagent = {
            id: 'execution_run:run_1',
            kind: 'execution_run',
            status: 'running',
            display: { title: 'run_1', providerLabel: 'Codex' },
            transcript: { toolMessageRouteId: 'message_1', sidechainId: 'toolu_1', toolId: 'toolu_1' },
            runRef: { runId: 'run_1', backendId: 'codex', intent: 'review' },
            recipient: { kind: 'execution_run', runId: 'run_1', label: 'Code review' },
            capabilities: { canOpen: true, canSend: true, canStop: true, canLaunchChild: false, canDelete: false, canOpenAdvancedRun: true },
            timestamps: {},
        };

        const screen = await renderScreen(<SessionSubagentRow
                    sessionId="s1"
                    serverId="server-a"
                    row={createSessionAgentActivityRowForTest(subagent)}
                    onPress={onOpenPreview}
                    onOpenFull={onOpenFull}
                    onOpenAdvanced={onOpenAdvanced}
                />);

        // No strip of buttons on the row: the summary is the row (agents lab AG1), and its
        // operations wait, closed, in the row's menu.
        expect(screen.findByTestId('session-subagent-stop:execution_run:run_1')).toBeNull();
        const menu = screen.findByTestId('session-subagent-actions:execution_run:run_1');
        expect(menu?.props.open).toBe(false);
        expect(menu?.props.items.map((item: { id: string }) => item.id)).toEqual(['open-full', 'advanced', 'stop']);

        await act(async () => { menu?.props.onSelect('advanced'); });
        expect(onOpenAdvanced).toHaveBeenCalledTimes(1);
        expect(onOpenPreview).not.toHaveBeenCalled();

    });

    it('does not expose Run stop without an exact Home', async () => {
        const subagent: SessionSubagent = {
            id: 'execution_run:unqualified',
            kind: 'execution_run',
            status: 'running',
            display: { title: 'unqualified', providerLabel: 'Codex' },
            transcript: { toolMessageRouteId: 'message_1', sidechainId: 'toolu_1', toolId: 'toolu_1' },
            runRef: { runId: 'run_unqualified', backendId: 'codex', intent: 'review' },
            recipient: { kind: 'execution_run', runId: 'run_unqualified', label: 'Unqualified run' },
            capabilities: { canOpen: true, canSend: true, canStop: true, canLaunchChild: false, canDelete: false, canOpenAdvancedRun: true },
            timestamps: {},
        };

        const screen = await renderScreen(<SessionSubagentRow
            sessionId="s1"
            row={createSessionAgentActivityRowForTest(subagent)}
            onPress={vi.fn()}
            onOpenFull={vi.fn()}
            onOpenAdvanced={vi.fn()}
        />);

        const ids = screen.findByTestId('session-subagent-actions:execution_run:unqualified')?.props.items.map((item: { id: string }) => item.id);
        expect(ids).not.toContain('stop');
    });

    it('withholds teammate shutdown without an exact Home', async () => {

        const subagent: SessionSubagent = {
            id: 'agent_team_member:qa-team:alpha',
            kind: 'agent_team_member',
            status: 'running',
            display: { title: 'alpha', providerLabel: 'Claude', groupKey: 'qa-team', groupLabel: 'qa-team' },
            transcript: { toolMessageRouteId: 'message_2', sidechainId: 'toolu_2', toolId: 'toolu_2' },
            recipient: { kind: 'agent_team_member', teamId: 'qa-team', memberId: 'alpha@qa-team', memberLabel: 'alpha' },
            capabilities: { canOpen: true, canSend: true, canStop: false, canLaunchChild: false, canDelete: true, canOpenAdvancedRun: false },
            timestamps: {},
        };

        const screen = await renderScreen(<SessionSubagentRow
                    sessionId="s1"
                    row={createSessionAgentActivityRowForTest(subagent)}
                    onPress={vi.fn()}
                    onOpenFull={vi.fn()}
                    onOpenAdvanced={null}
                />);

        const ids = screen.findByTestId('session-subagent-actions:agent_team_member:qa-team:alpha')?.props.items.map((item: { id: string }) => item.id);
        expect(ids).not.toContain('delete');
    });
});
