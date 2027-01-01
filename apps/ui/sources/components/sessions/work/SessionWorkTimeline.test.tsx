import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { installSessionSubagentCommonModuleMocks } from '@/components/sessions/agents/sessionSubagentTestHelpers';
import { readSessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { NO_SESSION_AGENT_ACTIVITY_ATTENTION, type AgentActivityEntry } from '@/sync/domains/session/agentActivity';
import type { SessionWorkTimelineHistory } from '@/sync/domains/session/listing/workTimelineHistory';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installSessionSubagentCommonModuleMocks({
    storage: () => vi.importActual<typeof import('@/sync/domains/state/storage')>('@/sync/domains/state/storage'),
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: () => '/session/lead' }).module;
});
afterEach(async () => { await standardCleanup(); });

type Page = Extract<SessionWorkTimelineHistory, { kind: 'ready' }>['pages'][number];
type Turn = Page['members'][number]['turns'][number];

describe('the Timeline of a Session’s work', () => {
    it('says at a helper’s line why it stood still and when it went on, and nothing where the Home gives no cause', async () => {
        const { projectWork } = await import('./workProjection');
        const { SessionWorkTimelineContent } = await import('./SessionWorkTimeline');
        const projection = projectWork({
            sessionId: 'lead', workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(), agentEntries: [],
            reportSessions: [{ sessionId: 'helper', managerSessionId: 'lead', title: 'Checkout', agentId: null, facts: [], stalled: false, archived: false,
                statusFacts: readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({ active: true }), 100) }],
            describeAgentStatus: entry => entry.status, describeProgress: () => '',
        });
        const turn = (turnId: string, status: Turn['status'], startedAt: number, endedAt: number, lastRuntimeIssue?: Turn['lastRuntimeIssue']): Turn =>
            ({ turnId, agentId: 'claude', initiator: null, status, startedAt, endedAt, ...(lastRuntimeIssue ? { lastRuntimeIssue } : {}) });
        const history = (turns: Turn[]): SessionWorkTimelineHistory => ({ kind: 'ready', pages: [{ nextCursor: null, exchanges: [], personInputs: [], members: [
            { sessionId: 'lead', starterSessionId: null, startedAt: 0, endedAt: null, turns: [], models: [] },
            { sessionId: 'helper', starterSessionId: 'lead', startedAt: 5, endedAt: null, turns, models: [] },
        ] }] });
        const onOpenItem = vi.fn();
        const stands = projection.sessions[0]!.status.word;
        const timeline = (turns: Turn[]) => <SessionWorkTimelineContent serverId="home" onRetry={() => {}} live size="phone" projection={projection}
            lead={{ key: 'session:lead', title: 'Gift cards', agentId: 'claude', startedAtMs: 0 }} onOpenItem={onOpenItem} history={history(turns)} />;
        const screen = await renderScreen(timeline([
            turn('limit', 'failed', 6, 10, { source: 'usage_limit', occurredAt: 9 }), turn('stopped', 'cancelled', 20, 30),
        ]));
        await React.act(async () => screen.findHostByTestId('session-work-timeline-scope')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 600 } } }));
        const said = (key: string) => screen.findByTestId(`session-work-timeline-row:event:${key}`)?.props.accessibilityLabel;
        expect(said('halt:session:helper:limit')).toContain('sessionWork.timeline.atLimit');
        expect(said('resumed:session:helper:stopped')).toContain('sessionWork.timeline.wentOn');
        expect(said('halt:session:helper:stopped')).toContain('sessionWork.timeline.wasStopped');
        // A row that opens something is one button, so how the helper stands is read out with its name.
        expect(stands).toBeTruthy();
        expect(screen.findByTestId('session-work-timeline-row:now:session:helper')?.props.accessibilityLabel).toBe(`Checkout, ${stands}`);
        await pressTestInstanceAsync(screen.findByTestId('session-work-timeline-row:event:halt:session:helper:stopped')!);
        expect(onOpenItem).toHaveBeenCalledWith(projection.sessions[0]);

        await screen.update(timeline([turn('untold', 'failed', 6, 10), turn('next', 'completed', 20, 30)]));
        expect(said('halt:session:helper:untold')).toBeUndefined();
        expect(said('resumed:session:helper:next')).toBeUndefined();
        await screen.unmount();
    }, 180_000);

    it('says what the lead was told about a helper without a word of the helper, beside what a helper told it', async () => {
        const { projectWork } = await import('./workProjection');
        const { SessionWorkTimelineContent } = await import('./SessionWorkTimeline');
        const names = ['Page', 'Codes', 'Email', 'Checkout'];
        const projection = projectWork({
            sessionId: 'lead', workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(), agentEntries: [],
            reportSessions: names.map(sessionId => ({ sessionId, managerSessionId: 'lead', title: sessionId, agentId: null, facts: [], stalled: false, archived: false,
                statusFacts: readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({ active: true }), 100) })),
            describeAgentStatus: entry => entry.status, describeProgress: () => '',
        });
        const delivered = (senderSessionId: string, messageId: string, observedAt: number, notice?: 'helper_quiet' | 'failed_or_stopped') =>
            ({ kind: 'delivered' as const, senderSessionId, recipient: { sessionId: 'lead', messageId, seq: observedAt }, observedAt, returned: false, ...(notice ? { notice } : {}) });
        const stopped: Turn = { turnId: 'one', agentId: 'claude', initiator: null, status: 'cancelled', startedAt: 6, endedAt: 20 };
        const history: SessionWorkTimelineHistory = { kind: 'ready', pages: [{ nextCursor: null, personInputs: [],
            exchanges: [delivered('Page', 'quiet', 10, 'helper_quiet'), delivered('Codes', 'stop', 30, 'failed_or_stopped'),
                delivered('Email', 'fail', 40, 'failed_or_stopped'), delivered('Checkout', 'words', 50)],
            members: ['lead', ...names].map((sessionId, at) => ({ sessionId, starterSessionId: at ? 'lead' : null, startedAt: at, endedAt: null, turns: sessionId === 'Codes' ? [stopped] : [], models: [] })) }] };
        const screen = await renderScreen(<SessionWorkTimelineContent serverId="home" onRetry={() => {}} live size="page" projection={projection}
            lead={{ key: 'session:lead', title: 'Gift vouchers', agentId: 'claude', startedAtMs: 0 }} onOpenItem={() => {}} history={history} />);
        await React.act(async () => screen.findHostByTestId('session-work-timeline-scope')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 1000, height: 600 } } }));
        const said = (key: string) => screen.findByTestId(`session-work-timeline-row:event:${key}`)?.props.accessibilityLabel;
        expect(said('notice:quiet')).toContain('sessionWork.timeline.heardQuiet');
        expect(said('notice:stop')).toContain('sessionWork.timeline.heardStopped');
        expect(said('notice:fail')).toContain('sessionWork.timeline.heardNoResult');
        expect(said('exchange:words')).toContain('sessionWork.timeline.wrote');
        await screen.unmount();
    }, 180_000);

    it('says of a stopped agent that it was stopped, not that it finished', async () => {
        const { projectWork } = await import('./workProjection');
        const { SessionWorkTimelineContent } = await import('./SessionWorkTimeline');
        const agent = (id: string, status: AgentActivityEntry['status']): AgentActivityEntry => ({
            id, status, title: id, kind: 'subagent', metaDetail: null, startedAtMs: 5, endedAtMs: status === 'cancelled' ? 40 : 30,
            provenance: 'local', detailState: 'loaded', parentId: null, runId: null, sidechainId: null,
            subagentId: id, attentionKinds: NO_SESSION_AGENT_ACTIVITY_ATTENTION,
        });
        const projection = projectWork({
            sessionId: 'lead', workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(), reportSessions: [],
            agentEntries: [agent('Read the terms', 'cancelled'), agent('Compare other shops', 'succeeded')],
            describeAgentStatus: entry => entry.status, describeProgress: () => '',
        });
        const history: SessionWorkTimelineHistory = { kind: 'ready', pages: [{ nextCursor: null, exchanges: [], personInputs: [], members: [
            { sessionId: 'lead', starterSessionId: null, startedAt: 0, endedAt: null, turns: [], models: [] },
        ] }] };
        const screen = await renderScreen(<SessionWorkTimelineContent serverId="home" onRetry={() => {}} live={false} size="page" projection={projection}
            lead={{ key: 'session:lead', title: 'Gift vouchers', agentId: 'claude', startedAtMs: 0 }} onOpenItem={() => {}} history={history} />);
        await React.act(async () => screen.findHostByTestId('session-work-timeline-scope')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 1000, height: 600 } } }));
        const said = (name: string) => screen.findByTestId(`session-work-timeline-row:end:agent:${name}`)?.props.accessibilityLabel;
        expect(said('Read the terms')).toContain('sessionWork.timeline.wasStopped');
        expect(said('Compare other shops')).toContain('sessionWork.timeline.finished');
        await screen.unmount();
    }, 180_000);

    it('draws the lead and one branch on a phone, folds the rest and opens it in place, and follows whoever is chosen', async () => {
        const { projectWork } = await import('./workProjection');
        const { SessionWorkTimelineContent } = await import('./SessionWorkTimeline');
        const names = ['page', 'email', 'codes'];
        const projection = projectWork({
            sessionId: 'lead', workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(), agentEntries: [],
            reportSessions: names.map(sessionId => ({ sessionId, managerSessionId: 'lead', title: sessionId, agentId: null, facts: [], stalled: false, archived: false,
                statusFacts: readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({ active: true }), 100) })),
            describeAgentStatus: entry => entry.status, describeProgress: () => '',
        });
        const told = (messageId: string, senderSessionId: string, sessionId: string, observedAt: number) =>
            ({ kind: 'delivered' as const, senderSessionId, recipient: { sessionId, messageId }, observedAt, returned: false });
        const history = { kind: 'ready', pages: [{ nextCursor: null, personInputs: [], exchanges: [told('a', 'codes', 'email', 20), told('b', 'email', 'page', 30)],
            members: ['lead', ...names].map((sessionId, at) => ({ sessionId, starterSessionId: at ? 'lead' : null, startedAt: at, endedAt: null, turns: [], models: [] })) }] } as unknown as SessionWorkTimelineHistory;
        const screen = await renderScreen(<SessionWorkTimelineContent serverId="home" onRetry={() => {}} live size="phone" projection={projection}
            lead={{ key: 'session:lead', title: 'Gift cards', agentId: 'claude', startedAtMs: 0 }} onOpenItem={() => {}} history={history} />);
        await React.act(async () => screen.findHostByTestId('session-work-timeline-scope')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 600 } } }));
        const row = (key: string) => screen.findByTestId(`session-work-timeline-row:${key}`);
        // The last message was Email's, so its line is the one that is drawn.
        expect(row('start:session:email')).toBeTruthy();
        expect(row('start:session:page')).toBeNull();
        expect(row('event:exchange:b')).toBeTruthy();
        const fold = row('event:others:start:session:page')!;
        expect(fold.props.accessibilityState).toMatchObject({ expanded: false });
        await pressTestInstanceAsync(fold);
        expect(row('event:others:start:session:page')!.props.accessibilityState).toMatchObject({ expanded: true });

        await pressTestInstanceAsync(screen.findByTestId('session-work-timeline-follow:session:codes')!);
        expect(row('start:session:codes')).toBeTruthy();
        expect(row('start:session:email')).toBeNull();
        expect(row('event:exchange:a')).toBeTruthy();
        await pressTestInstanceAsync(screen.findByTestId('session-work-timeline-messages')!);
        expect(row('event:exchange:a')).toBeNull();
        await screen.unmount();
    }, 180_000);

    it('keeps now in view while helpers still arrive, until the reader looks back', async () => {
        const { projectWork } = await import('./workProjection');
        const { SessionWorkTimelineContent } = await import('./SessionWorkTimeline');
        const projection = projectWork({
            sessionId: 'lead', workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(), agentEntries: [],
            reportSessions: [{ sessionId: 'page', managerSessionId: 'lead', title: 'Page', agentId: null, facts: [], stalled: false, archived: false,
                statusFacts: readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({ active: true }), 100) }],
            describeAgentStatus: entry => entry.status, describeProgress: () => '',
        });
        const history: SessionWorkTimelineHistory = { kind: 'ready', pages: [{ nextCursor: null, exchanges: [], personInputs: [],
            members: ['lead', 'page'].map((sessionId, at) => ({ sessionId, starterSessionId: at ? 'lead' : null, startedAt: at, endedAt: null, turns: [], models: [] })) }] };
        let [height, y] = [600, 0];
        const timeline = (live: boolean) => <SessionWorkTimelineContent fills serverId="home" onRetry={() => {}} live={live} size="phone" projection={projection}
            lead={{ key: 'session:lead', title: 'Gift cards', agentId: 'claude', startedAtMs: 0 }} onOpenItem={() => {}} history={history} />;
        const screen = await renderScreen(timeline(false), { createNodeMock: () => ({ scrollToEnd: () => { y = height; } }) });
        await React.act(async () => screen.findHostByTestId('session-work-timeline-scope')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 600 } } }));
        const scroll = () => screen.findHostByTestId('session-work-timeline-scroll')!.props;
        const grow = (to: number) => { height = to; scroll().onContentSizeChange(390, to); };
        const moved = (to: number) => { y = to; scroll().onScroll({ nativeEvent: { contentOffset: { x: 0, y }, contentSize: { width: 390, height } } }); };
        grow(878);
        expect(y).toBe(0);
        await screen.update(timeline(true));
        grow(1123);
        expect(y).toBe(1123);
        moved(y);
        grow(1235);
        expect(y).toBe(1235);
        moved(y);
        moved(400);
        grow(1300);
        expect(y).toBe(400);
        await screen.unmount();
    }, 180_000);
});
