import { describe, expect, it } from 'vitest';

import type { WorkStatusPresentation } from '@/components/work/status/resolveWorkStatusTone';

import { describeWorkAgents } from './workAgentsLine';
import type { WorkItem } from './workProjection';

const WORKING: WorkStatusPresentation = { state: 'thinking', bucket: 'working', tone: 'neutral', attentionType: null, word: '' };
const STOPPED: WorkStatusPresentation = { state: 'stopped', bucket: 'idle', tone: 'neutral', attentionType: null, word: '' };
const QUESTION: WorkStatusPresentation = { state: 'action_required', bucket: 'needs_you', tone: 'attention', attentionType: 'decision', word: '' };
const LIMITED: WorkStatusPresentation = { state: 'usage_limited', bucket: 'idle', tone: 'neutral', attentionType: null, word: '' };
const READY: WorkStatusPresentation = { state: 'ready', bucket: 'finished', tone: 'neutral', attentionType: null, word: '' };

const helper = (key: string, status: WorkStatusPresentation, settled?: true): WorkItem => ({
    key, kind: 'session', title: key, agentId: null, facts: [], parentKey: null, level: 0, status, progress: null,
    open: { kind: 'session', sessionId: key }, ...(settled ? { settled } : {}),
});
const describeLine = (sessions: readonly WorkItem[], over: Partial<Parameters<typeof describeWorkAgents>[0]> = {}) => describeWorkAgents({
    projection: { sessions, backgroundRuns: [], agents: [], summary: { ready: { done: 9, total: 22 }, outstanding: 0, needsYou: 0, stalled: 0, sessions: sessions.length, runs: 0 } },
    leadStatus: WORKING, silentKeys: new Set(), stopped: false, ...over,
});
const facts = (line: ReturnType<typeof describeLine>) => line?.facts.map(({ key, text }) => [key, parseInt(text, 10)]);

describe('describeWorkAgents (lab agents-at-work, story 12)', () => {
    it('counts the lead with its helpers and names what asks for the person first', () => {
        const line = describeLine([helper('page', READY, true), helper('checkout', QUESTION), helper('email', WORKING), helper('codes', LIMITED)]);
        expect(line).toMatchObject({ agents: 5, pieces: { done: 9, total: 22 }, working: true });
        expect(facts(line)).toEqual([['question', 1], ['working', 2], ['waiting', 1], ['back', 1]]);
        expect(line?.facts.filter(fact => fact.asks).map(fact => fact.key)).toEqual(['question']);
    });

    it('is gone once every helper is settled', () => {
        expect(describeLine([helper('page', READY, true), helper('email', READY, true)])).toBeNull();
        expect(describeLine([helper('page', READY, true), helper('email', STOPPED)])).toBeNull();
        expect(describeLine([])).toBeNull();
    });

    it('stays after a Stop all and says who never answered, not that it works', () => {
        const line = describeLine([helper('page', READY, true), helper('email', STOPPED), helper('tests', WORKING)],
            { leadStatus: STOPPED, silentKeys: new Set(['tests']), stopped: true });
        expect(line?.working).toBe(false);
        expect(facts(line)).toEqual([['silent', 1], ['stopped', 2], ['back', 1]]);
    });

    it('says after a Stop that helpers go on, and once how many results wait for the next message', () => {
        const going = [helper('email', WORKING), helper('tests', WORKING)];
        const stopped = describeLine(going, { leadStatus: READY, turnStopped: true });
        expect(stopped).toMatchObject({ goesOnAfterStop: true });
        expect(facts(stopped)).toEqual([['working', 2]]);
        expect(stopped?.facts[0]?.text).not.toBe(describeLine(going, { leadStatus: READY })?.facts[0]?.text);

        const both = describeLine([helper('page', READY, true), helper('email', WORKING)], { leadStatus: READY, turnStopped: true, heldResults: 1 });
        expect(facts(both)).toEqual([['working', 1], ['results', 1]]);
        // Everyone is back: the line stays for what waits, and there is nobody to stop.
        const waiting = describeLine([helper('page', READY, true), helper('email', READY, true)], { leadStatus: READY, turnStopped: true, heldResults: 2 });
        expect(facts(waiting)).toEqual([['results', 2]]);
        expect(waiting?.goesOnAfterStop).toBe(false);
    });
});
