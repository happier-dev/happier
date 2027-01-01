import * as React from 'react';
import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { Session } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';

import { SessionWorkAgentsLine } from './SessionWorkAgentsLine';
import { toWorkReportSessionSource } from './sessionWorkSources';
import { describeWorkAgents } from './workAgentsLine';
import { projectWork } from './workProjection';

const view = vi.hoisted(() => ({ width: 1440, height: 900 }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({ useWindowDimensions: () => ({ ...view }) }));
beforeEach(() => { view.width = 1440; view.height = 900; });
afterEach(standardCleanup);

const NOW = Date.now();
const helper = (id: string, name: string | undefined, over: Partial<Session> = {}): Session => createSessionFixture({
    id, serverId: 'home', manager: { sessionId: 'lead' }, active: true, activeAt: NOW, presence: 'online',
    latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: NOW, metadata: { path: '/work/shop', host: 'laptop', ...(name ? { name } : {}) }, ...over,
});
const ASKS: Partial<Session> = { agentState: { requests: { ask: {
    tool: 'AskUserQuestion', kind: 'user_action', source: 'session.needs_you.raise', turnId: 'turn', createdAt: NOW,
    questionV1: { mode: 'wait', type: 'decision', lasting: false }, currentHandler: { kind: 'person' },
    arguments: { questions: [{ id: 'q', question: 'Existing customers too?', selection: 'single', options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] }] },
} } } };
const DONE: Partial<Session> = { latestTurnStatus: 'completed' };

async function renderLine(helpers: readonly Session[], over: Partial<Parameters<typeof describeWorkAgents>[0]> = {}, stopAll?: React.ReactNode) {
    const projection = projectWork({
        sessionId: 'lead', serverId: 'home', accountId: 'person', reportSessions: helpers.map(session => toWorkReportSessionSource(session, NOW)),
        agentEntries: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
        describeAgentStatus: entry => entry.status, describeProgress: () => '',
    });
    const leadStatus = { state: 'thinking', bucket: 'working', tone: 'neutral', attentionType: null, word: '' } as const;
    const line = describeWorkAgents({ projection, leadStatus, silentKeys: new Set(), stopped: false, ...over });
    const open = vi.fn();
    const openItem = vi.fn();
    const screen = await renderScreen(<SessionWorkAgentsLine line={line!} onOpen={open} onOpenItem={openItem} stopAll={stopAll} />);
    return { screen, open, openItem, text: () => screen.getTextContent() };
}
const inOrder = (text: string, words: readonly string[]) => words.map(word => text.indexOf(word));

describe('SessionWorkAgentsLine (lab agents-at-work, story 2)', () => {
    it('names the helpers that have a name, counts the one that has none, and opens the one that is pressed', async () => {
        const { screen, open, openItem, text } = await renderLine([
            helper('page', 'Sale page'), helper('email', 'Email'), helper('other', undefined), helper('pictures', 'Pictures')]);
        const places = inOrder(text(), ['Sale page', 'Email', 'Pictures', t('sessionWork.list.reportsWorking', { count: 1 }), t('stepIn.line.agents', { count: 5 })]);
        expect(places).not.toContain(-1);
        expect(places).toEqual([...places].sort((a, b) => a - b));
        // The folder it works in isn't its name.
        expect(text()).not.toContain('shop');

        await screen.pressByTestIdAsync('session-work-line-name:session:email');
        expect(openItem).toHaveBeenCalledWith(expect.objectContaining({ key: 'session:email' }));
        expect(open).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('session-work-line-agents');
        await screen.pressByTestIdAsync('session-work-line');
        expect(open).toHaveBeenCalledTimes(2);
    });

    it('names everyone in the order of the list and says a question at the end, in place of how many agents there are', async () => {
        const { text } = await renderLine([helper('article', 'Help article', DONE), helper('page', 'Sale page'), helper('email', 'Email', ASKS)]);
        const places = inOrder(text(), ['Help article', 'Sale page', 'Email', t('sessionWork.needsYou.questions', { count: 1 })]);
        expect(places).not.toContain(-1);
        expect(places).toEqual([...places].sort((a, b) => a - b));
        expect(text()).not.toContain(t('stepIn.line.back', { count: 1 }));
        expect(text()).not.toContain(t('stepIn.line.agents', { count: 4 }));
    });

    it('says after a Stop how many go on and what waits before it names them, with the Stop beside it', async () => {
        const { screen, text } = await renderLine([helper('page', 'Sale page'), helper('email', 'Email'), helper('article', 'Help article', DONE)],
            { leadStatus: null, turnStopped: true, heldResults: 1 }, <>Stop them</>);
        const places = inOrder(text(), [t('sessionWork.strip.stillWorking', { count: 2 }), t('stepIn.line.results', { count: 1 }), 'Sale page', 'Email', 'Stop them']);
        expect(places).not.toContain(-1);
        expect(places).toEqual([...places].sort((a, b) => a - b));
        expect(text()).not.toContain('Help article');
        expect(screen.findHostByTestId('session-work-line')).not.toBeNull();
    });

    it('keeps the numbers alone on a phone', async () => {
        view.width = 390; view.height = 844;
        const { screen, text } = await renderLine([helper('page', 'Sale page'), helper('email', 'Email', ASKS)]);
        expect(text()).toContain(t('sessionWork.needsYou.questions', { count: 1 }));
        expect(text()).toContain(t('sessionWork.list.reportsWorking', { count: 2 }));
        expect(text()).not.toContain('Sale page');
        expect(screen.findHostByTestId('session-work-line-agents')).toBeNull();
    });
});
