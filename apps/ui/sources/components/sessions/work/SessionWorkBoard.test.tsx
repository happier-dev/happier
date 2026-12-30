import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { installSessionSubagentCommonModuleMocks } from '@/components/sessions/agents/sessionSubagentTestHelpers';
import { NO_SESSION_AGENT_ACTIVITY_ATTENTION, type AgentActivityEntry } from '@/sync/domains/session/agentActivity';

import type { SessionWorkSources } from './sessionWorkSources';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

installSessionSubagentCommonModuleMocks({
    storage: () => vi.importActual<typeof import('@/sync/domains/state/storage')>('@/sync/domains/state/storage'),
});
afterEach(standardCleanup);

const agent = (id: string, status: AgentActivityEntry['status']): AgentActivityEntry => ({
    id, status, title: id, kind: 'subagent', metaDetail: null, startedAtMs: null, endedAtMs: null,
    provenance: 'local', detailState: 'loaded', parentId: null, runId: null, sidechainId: null,
    subagentId: id, attentionKinds: NO_SESSION_AGENT_ACTIVITY_ATTENTION,
});

describe('SessionWorkBoard', () => {
    it('stacks only the groups that hold work, keeps the lasting columns on a wide page, and opens the pressed work', async () => {
        const { SessionWorkBoard } = await import('./SessionWorkBoard');
        const { projectWork } = await import('./workProjection');
        const projection = projectWork({
            sessionId: 'lead', reportSessions: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
            agentEntries: [agent('live', 'running'), agent('asks', 'waiting'), agent('broke', 'failed')],
            describeAgentStatus: entry => entry.status, describeProgress: () => '',
        });
        const onOpenItem = vi.fn();
        const screen = await renderScreen(<SessionWorkBoard projection={projection} layout="stacked" onOpenItem={onOpenItem} />);
        const text = () => screen.getTextContent();
        expect(['workStatus.pieces.needs_you', 'workStatus.pieces.working', 'workStatus.pieces.waiting'].map(word => text().indexOf(word)).every(index => index >= 0)).toBe(true);
        expect(text()).not.toContain('workStatus.pieces.done');
        // What failed waits like the rest; its own card says that it failed.
        expect(screen.getTextContent(screen.findHostByTestId('session-work-board:column:waiting')!)).toMatch(/broke.*failed/);

        const asks = projection.agents.find(item => item.title === 'asks')!;
        await pressTestInstanceAsync(screen.findByTestId(`session-work-board-card:${asks.key}`)!);
        expect(onOpenItem).toHaveBeenCalledWith(asks);

        await screen.update(<SessionWorkBoard projection={projection} layout="columns" onOpenItem={onOpenItem} />);
        expect(text()).toContain('workStatus.pieces.done');
        expect(text()).not.toContain('workStatus.pieces.can_start');
        await screen.unmount();
    }, 180_000);

    it('says whole hours on a card once somebody is at it for longer than one', async () => {
        const { SessionWorkBoard } = await import('./SessionWorkBoard');
        const { projectWork } = await import('./workProjection');
        const projection = projectWork({
            sessionId: 'lead', reportSessions: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
            agentEntries: [{ ...agent('long', 'running'), startedAtMs: Date.now() - 142 * 60_000 }, { ...agent('short', 'running'), startedAtMs: Date.now() - 24 * 60_000 }],
            describeAgentStatus: entry => entry.status, describeProgress: () => '',
        });
        const screen = await renderScreen(<SessionWorkBoard projection={projection} layout="stacked" onOpenItem={vi.fn()} />);
        const card = (id: string) => screen.getTextContent(screen.findHostByTestId(`session-work-board-card:agent:${id}:chrome`)!);
        expect(card('long')).toMatch(/durations\.hours(?!Minutes)/);
        expect(card('short')).toContain('durations.minutes');
        await screen.unmount();
    }, 180_000);

    it('shows the first of a full column and stacks the finished ones, and opens the whole column from either', async () => {
        const { SessionWorkBoard } = await import('./SessionWorkBoard');
        const { projectWork } = await import('./workProjection');
        const named = (state: string, count: number, status: AgentActivityEntry['status']) => Array.from({ length: count }, (_, i) => agent(`${state}-${i + 1}`, status));
        const projection = projectWork({
            sessionId: 'lead', reportSessions: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
            agentEntries: [...named('live', 14, 'running'), ...named('done', 8, 'succeeded')],
            describeAgentStatus: entry => entry.status, describeProgress: () => '',
        });
        // Columns scroll their cards by themselves and draw none in this environment: their heads are read here, the cards below.
        const screen = await renderScreen(<SessionWorkBoard projection={projection} layout="columns" onOpenItem={vi.fn()} />);
        expect(screen.getTextContent()).toContain('sessionWork.board.nobodyNeeds');
        await screen.update(<SessionWorkBoard projection={projection} layout="stacked" onOpenItem={vi.fn()} />);
        const cards = (title: string) => projection.agents.filter(item => item.title.startsWith(title)
            && screen.findByTestId(`session-work-board-card:${item.key}`) !== null).length;
        expect([cards('live'), cards('done')]).toEqual([5, 0]);

        await pressTestInstanceAsync(screen.findByTestId('session-work-board-more:working:')!);
        expect([cards('live'), cards('done')]).toEqual([14, 0]);
        await pressTestInstanceAsync(screen.findByTestId('session-work-board-all-columns')!);
        await pressTestInstanceAsync(screen.findByTestId('session-work-board-stack:done::false')!);
        expect([cards('live'), cards('done')]).toEqual([0, 8]);
        await screen.unmount();
    }, 180_000);

    it('chooses a whole part with those it does not show; its checks choose, and a press opens unless several are being chosen', async () => {
        const { SessionWorkBoard } = await import('./SessionWorkBoard');
        const { projectWork } = await import('./workProjection');
        const { WorkSelectionProvider, useWorkSelection } = await import('./workSelection');
        const projection = projectWork({
            sessionId: 'lead', reportSessions: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
            agentEntries: [...Array.from({ length: 14 }, (_, i) => agent(`live-${i + 1}`, 'running')), agent('ready', 'succeeded')],
            describeAgentStatus: entry => entry.status, describeProgress: () => '',
        });
        const onOpenItem = vi.fn();
        let selection!: ReturnType<typeof useWorkSelection>;
        const Chosen = () => { selection = useWorkSelection(); return null; };
        const screen = await renderScreen(<WorkSelectionProvider rowKeys={new Set(projection.agents.map(({ key }) => key))}>
            <Chosen /><SessionWorkBoard projection={projection} layout="stacked" onOpenItem={onOpenItem} />
        </WorkSelectionProvider>);
        const live = projection.agents.filter(item => item.title.startsWith('live')).map(({ key }) => key);
        const card = (key: string) => screen.findByTestId(`session-work-board-card:${key}`)!;
        await pressTestInstanceAsync(screen.findByTestId('session-work-board-more:working::choose')!);
        expect([...selection.keys]).toEqual(live);
        await pressTestInstanceAsync(card(live[0]!));
        expect(onOpenItem).toHaveBeenLastCalledWith(projection.agents.find(({ key }) => key === live[0]));
        await pressTestInstanceAsync(screen.findByTestId(`session-work-board-choose:${live[0]}`)!);
        expect([...selection.keys]).toEqual(live.slice(1));
        // A screen reader hears which are chosen.
        const checked = (key: string) => screen.findHostByTestId(`session-work-board-choose:${key}`)!.props.accessibilityState?.checked;
        expect(live.slice(0, 2).map(checked)).toEqual([false, true]);
        onOpenItem.mockClear();
        await act(async () => selection.chooseSeveral());
        await pressTestInstanceAsync(card(live[0]!));
        expect(selection.keys.size).toBe(14);
        expect(onOpenItem).not.toHaveBeenCalled();
        // What is done isn't chosen: it opens as always.
        const done = projection.agents.find(item => item.title === 'ready')!;
        await pressTestInstanceAsync(card(done.key));
        expect(onOpenItem).toHaveBeenCalledWith(done);
        await screen.unmount();
    }, 180_000);

    it('opens over the page with every agent in one picture, and takes the narrow form beside an open chat', async () => {
        const { SessionWorkMapDetailsView } = await import('./SessionWorkMapDetailsView');
        const { SessionWorkSourcesProvider } = await import('./sessionWorkSources');
        const { projectWork } = await import('./workProjection');
        const entries = [agent('live', 'running'), agent('asks', 'waiting'), agent('broke', 'failed'),
            ...['a', 'b', 'c', 'd'].map(id => agent(id, 'succeeded'))];
        const projection = projectWork({
            sessionId: 'lead', reportSessions: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
            agentEntries: entries, describeAgentStatus: entry => entry.status, describeProgress: () => '',
        });
        const sources = { sessionId: 'lead', serverId: 'home', projection, agentActivity: { subagents: [] } } as unknown as SessionWorkSources;
        const screen = await renderScreen(<SessionWorkSourcesProvider value={sources}>
            <SessionWorkMapDetailsView sessionId="lead" serverId="home" scopeId="scope" />
        </SessionWorkSourcesProvider>);
        const resize = (width: number) => act(async () => {
            screen.findHostByTestId('session-work-wide-width')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 0 } } });
        });
        await resize(900);
        const overview = screen.getTextContent(screen.findHostByTestId('session-work-overview')!);
        // Four of seven are done; the one that failed is not among them.
        expect(overview).toContain('4');
        expect(screen.findHostByTestId('session-work-board:column:ready_for_review')).not.toBeNull();
        await resize(360);
        expect(screen.findHostByTestId('session-work-board:column:ready_for_review')).toBeNull();
        expect(screen.findHostByTestId('session-work-board:column:needs_you')).not.toBeNull();
        await screen.unmount();
    }, 180_000);
});
