import * as React from 'react';
import renderer, { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { createSessionAgentActivityRowForTest, createUnloadedRunHelperForTest, installSessionSubagentCommonModuleMocks } from '@/components/sessions/agents/sessionSubagentTestHelpers';
import type { SessionSubagent } from '@/sync/domains/session/subagents/types';
import { renderScreen } from '@/dev/testkit';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { serveSessionActionHome } from '@/dev/testkit/harness/sessionActionHome';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installSessionSubagentCommonModuleMocks({
    storage: () => vi.importActual('@/sync/domains/state/storage'),
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            View: ({ children, ...props }: { children?: React.ReactNode }) => React.createElement('View', props, children),
            Pressable: ({ children, ...props }: { children?: React.ReactNode }) => React.createElement('Pressable', props, children),
        });
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key: string, values?: Record<string, unknown>) => {
            if (key === 'sessionAgentActivity.roster.teamLabel' && typeof values?.count === 'number') {
                return `Team ${String(values.team)} · ${values.count} agents`;
            }
            return key;
        } });
    },
});

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

describe('SessionSubagentGroup', () => {
    it('offers one Run details route and keeps Shutdown for a teammate without a route', async () => {
        const { SessionSubagentGroup } = await import('./SessionSubagentGroup');
        const { useSessionWorkOpeners } = await import('@/components/sessions/work/useSessionWorkOpeners');
        const run = createSessionAgentActivityRowForTest({
            id: 'execution_run:review', kind: 'execution_run', status: 'running', display: { title: 'Review' },
            transcript: {}, runRef: { runId: 'review' }, recipient: null, timestamps: {},
            capabilities: { canOpen: true, canSend: false, canStop: true, canLaunchChild: false, canDelete: false, canOpenAdvancedRun: true },
        });
        const teammate = createSessionAgentActivityRowForTest({
            id: 'agent_team_member:qa-team:alpha', kind: 'agent_team_member', status: 'running',
            display: { title: 'alpha', groupKey: 'qa-team' }, transcript: {}, timestamps: {},
            recipient: { kind: 'agent_team_member', teamId: 'qa-team', memberId: 'alpha@qa-team' },
            capabilities: { canOpen: false, canSend: true, canStop: false, canLaunchChild: false, canDelete: true, canOpenAdvancedRun: false },
        });
        const rows = [run, teammate];
        function WorkRoster() {
            const openers = useSessionWorkOpeners({
                sessionId: 's1', serverId: 'work-home', scopeId: 'session:s1', subagents: rows.map(row => row.subagent),
            });
            return <SessionSubagentGroup sessionId="s1" serverId="work-home" label="qa-team"
                rows={rows} activityPreviewById={new Map()} onOpenPreview={openers.openSubagentPreview}
                readFullPress={openers.readSubagentFullPress} />;
        }
        const screen = await renderScreen(<WorkRoster />);
        try {
            const menuItems = (id: string) => screen.tree.findAllByProps({ testID: `session-subagent-actions:${id}` })
                .find(node => typeof node.props.onSelect === 'function')?.props.items;
            expect(menuItems(run.subagent.id)).toEqual([
                expect.objectContaining({ id: 'open-full', title: 'session.subagents.panel.openAdvancedRun' }),
                expect.objectContaining({ id: 'stop' }),
            ]);
            expect(menuItems(teammate.subagent.id)).toEqual([expect.objectContaining({ id: 'delete' })]);
        } finally { await screen.unmount(); }
    });

    describe.each([
        { command: 'delete', menuId: 'session-subagent-actions:agent_team_member:qa-team:alpha', kind: 'agent_team_member_delete' },
        { command: 'delete-team', menuId: 'session-subagent-team-actions:qa-team', kind: 'agent_team_delete' },
    ] as const)('$kind menu command', ({ command, menuId, kind }) => {
        it.each([
            { outcome: 'accepted', message: null },
            { outcome: 'outcomeUnknown', message: 'errors.scmOutcomeUnknown' },
            { outcome: 'archived', message: 'session.pendingMessages.admissionRejected.archived' },
        ] as const)('presents the Session outcome $outcome', async ({ outcome, message }) => {
            const { SessionSubagentGroup } = await import('./SessionSubagentGroup');
            const { Modal } = await import('@/modal');
            const alert = vi.mocked(Modal.alert);
            const received: unknown[] = [];
            const session = createSessionFixture({ id: 's1', active: true, archivedAt: outcome === 'archived' ? 10 : null });
            const detail = createPlainSessionByIdResponseFixture(session);
            const record = { ...detail.session, runtimePlacement: { kind: 'home' } };
            const sessionReads = createSessionReadBatchHttpBoundary(request => {
                if (request.path === '/v2/sessions/s1') return Response.json({ session: record });
                if (request.path === '/v2/sessions' || request.path === '/v2/sessions/active') {
                    return Response.json({ sessions: [record], nextCursor: null, hasNext: false });
                }
                if (request.path === '/v1/sessions/s1/turns') {
                    return Response.json({ v: 1, sessionId: 's1', updatedAt: session.updatedAt, turns: [] });
                }
                if (request.method !== 'POST' || request.path !== '/v1/actions/session.message.send') return;
                const { requestId, input } = ExternalActionRequestEnvelopeV1Schema.parse(request.body);
                received.push(input);
                const result = SessionMessageSendResultV1Schema.parse(outcome === 'outcomeUnknown'
                    ? { status: outcome, localId: 'issued-command', code: 'session_input_outcome_unknown' }
                    : { status: 'accepted', localId: 'issued-command' });
                return Response.json({ v: 1, actionId: 'session.message.send', requestId, execution: { ok: true, result } });
            });
            const disposeLoader = await installRealActionExecutorModuleLoader();
            try {
                const home = await serveSessionActionHome({
                    homes: [{ key: 'team', serverUrl: 'https://team-commands.test', accountId: 'team-account', currentAccount: true }],
                    route: sessionReads.handle,
                });
                try {
                    const row = createSessionAgentActivityRowForTest({
                        id: 'agent_team_member:qa-team:alpha',
                        kind: 'agent_team_member',
                        status: 'running',
                        display: { title: 'alpha', groupKey: 'qa-team' },
                        transcript: {},
                        recipient: { kind: 'agent_team_member', teamId: 'qa-team', memberId: 'alpha@qa-team' },
                        capabilities: { canOpen: true, canSend: true, canStop: false, canLaunchChild: false, canDelete: true, canOpenAdvancedRun: false },
                        timestamps: {},
                    });
                    const screen = await renderScreen(<SessionSubagentGroup
                        sessionId="s1" serverId={home.serverId} label="qa-team" rows={[row]} activityPreviewById={new Map()}
                        onOpenPreview={vi.fn()} readFullPress={() => null} />);
                    try {
                        alert.mockClear();
                        const menu = screen.tree.findAllByProps({ testID: menuId })
                            .find(node => typeof node.props.onSelect === 'function');
                        expect(menu?.props.items).toContainEqual(expect.objectContaining({ id: command }));
                        await act(async () => { menu?.props.onSelect(command); });
                        if (outcome !== 'archived') {
                            await vi.waitFor(() => expect(received).toEqual([
                                expect.objectContaining({ sessionId: 's1', kind: 'sessionSubagentCommand',
                                    command: expect.objectContaining({ kind, teamId: 'qa-team' }) }),
                            ]));
                        }
                        if (message) {
                            await vi.waitFor(() => expect(alert.mock.calls.map(call => call[1]))
                                .toEqual([expect.stringContaining(message)]));
                        } else {
                            expect(alert).not.toHaveBeenCalled();
                        }
                        if (outcome === 'archived') expect(received).toEqual([]);
                    } finally {
                        await screen.unmount();
                    }
                } finally {
                    await home.dispose();
                }
            } finally {
                disposeLoader();
            }
        });
    });
    it('opens the Run for an unloaded helper in the list', async () => {
        const { SessionSubagentGroup } = await import('./SessionSubagentGroup');
        const openRun = vi.fn();
        const openHelper = vi.fn();
        const screen = await renderScreen(<SessionSubagentGroup
            sessionId="s1" label={null} rows={[createUnloadedRunHelperForTest()]} activityPreviewById={new Map()}
            onOpenPreview={openHelper} readFullPress={() => openHelper}
            readParentRunPress={runId => runId === 'run_parent' ? openRun : undefined} />);

        await screen.pressByTestIdAsync('session-subagent-row:subagent:helper');
        expect(openRun).toHaveBeenCalledTimes(1);
        expect(openHelper).not.toHaveBeenCalled();
    });

    it('withholds team shutdown without an exact Home', async () => {
        const { SessionSubagentGroup } = await import('./SessionSubagentGroup');

        const subagents: readonly SessionSubagent[] = [{
            id: 'agent_team_member:qa-team:alpha',
            kind: 'agent_team_member',
            status: 'running',
            display: {
                title: 'alpha',
                providerLabel: 'Claude',
                groupKey: 'qa-team',
                groupLabel: 'qa-team',
            },
            transcript: { toolId: 'toolu_1', toolMessageRouteId: 'tool-msg-1', sidechainId: 'toolu_1' },
            recipient: {
                kind: 'agent_team_member',
                teamId: 'qa-team',
                memberId: 'alpha@qa-team',
                memberLabel: 'alpha',
            },
            capabilities: { canOpen: true, canSend: true, canStop: false, canLaunchChild: false, canDelete: true, canOpenAdvancedRun: false },
            timestamps: {},
        }];

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<SessionSubagentGroup
                    sessionId="s1"
                    label="qa-team"
                    rows={subagents.map((subagent) => createSessionAgentActivityRowForTest(subagent))}
                    activityPreviewById={new Map()}
                    onOpenPreview={vi.fn()}
                    readFullPress={() => null}
                />)).tree;

        // Team operations live in the team's quiet menu, not as buttons on its label (lab AG1).
        expect(tree!.findAllByProps({ testID: 'session-subagent-team-actions:qa-team' })).toEqual([]);
    });

    it('renders a group count alongside the group label', async () => {
        const { SessionSubagentGroup } = await import('./SessionSubagentGroup');

        const subagents: readonly SessionSubagent[] = [
            {
                id: 'agent_team_member:qa-team:alpha',
                kind: 'agent_team_member',
                status: 'running',
                display: { title: 'alpha', providerLabel: 'Claude', groupKey: 'qa-team', groupLabel: 'qa-team' },
                transcript: { toolId: 'toolu_1', toolMessageRouteId: 'tool-msg-1', sidechainId: 'toolu_1' },
                recipient: {
                    kind: 'agent_team_member',
                    teamId: 'qa-team',
                    memberId: 'alpha@qa-team',
                    memberLabel: 'alpha',
                },
                capabilities: { canOpen: true, canSend: true, canStop: false, canLaunchChild: false, canDelete: true, canOpenAdvancedRun: false },
                timestamps: {},
            },
            {
                id: 'agent_team_member:qa-team:beta',
                kind: 'agent_team_member',
                status: 'running',
                display: { title: 'beta', providerLabel: 'Claude', groupKey: 'qa-team', groupLabel: 'qa-team' },
                transcript: { toolId: 'toolu_2', toolMessageRouteId: 'tool-msg-2', sidechainId: 'toolu_2' },
                recipient: {
                    kind: 'agent_team_member',
                    teamId: 'qa-team',
                    memberId: 'beta@qa-team',
                    memberLabel: 'beta',
                },
                capabilities: { canOpen: true, canSend: true, canStop: false, canLaunchChild: false, canDelete: true, canOpenAdvancedRun: false },
                timestamps: {},
            },
        ];

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<SessionSubagentGroup
                    sessionId="s1"
                    label="qa-team"
                    rows={subagents.map((subagent) => createSessionAgentActivityRowForTest(subagent))}
                    activityPreviewById={new Map()}
                    onOpenPreview={vi.fn()}
                    readFullPress={() => null}
                />)).tree;

        const text = JSON.stringify(tree!.toJSON());
        expect(text).toContain('Team qa-team · 2 agents');
        // The heading has said that they are a team's agents and which team.
        expect(text).not.toContain('session.subagents.kind.agent_team_member');
        expect(text.split('qa-team · 2 agents')[1]).toContain('Claude');
    });

    it('can request launching a teammate for an existing Claude team group', async () => {
        const { SessionSubagentGroup } = await import('./SessionSubagentGroup');
        const launchTeammateSpy = vi.fn();

        const subagents: readonly SessionSubagent[] = [{
            id: 'agent_team_member:qa-team:alpha',
            kind: 'agent_team_member',
            status: 'running',
            display: { title: 'alpha', providerLabel: 'Claude', groupKey: 'qa-team', groupLabel: 'qa-team' },
            transcript: { toolId: 'toolu_1', toolMessageRouteId: 'tool-msg-1', sidechainId: 'toolu_1' },
            recipient: {
                kind: 'agent_team_member',
                teamId: 'qa-team',
                memberId: 'alpha@qa-team',
                memberLabel: 'alpha',
            },
            capabilities: { canOpen: true, canSend: true, canStop: false, canLaunchChild: false, canDelete: true, canOpenAdvancedRun: false },
            timestamps: {},
        }];

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<SessionSubagentGroup
                    sessionId="s1"
                    label="qa-team"
                    rows={subagents.map((subagent) => createSessionAgentActivityRowForTest(subagent))}
                    activityPreviewById={new Map()}
                    onOpenPreview={vi.fn()}
                    readFullPress={() => null}
                    onLaunchTeammate={launchTeammateSpy}
                />)).tree;

        const [menu] = tree!.findAllByProps({ testID: 'session-subagent-team-actions:qa-team' });
        expect(menu.props.items.map((item: { id: string }) => item.id)).toEqual(['add-teammate']);

        await act(async () => {
            menu.props.onSelect('add-teammate');
        });

        expect(launchTeammateSpy).toHaveBeenCalledWith('qa-team');
    });
});
