import React from 'react';
import { afterEach, expect, it } from 'vitest';

import type { DecisionHistoryRow } from '@/activity/history/decisionHistoryTypes';
import { normalizeAskUserQuestionInput } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { DecisionDetail } from './DecisionDetail';
import { DecisionHistoryRow as HistoryRow } from './DecisionHistoryRow';

const original = storage.getState();
afterEach(() => {
    standardCleanup();
    storage.setState(original, true);
});

const scope = { serverId: 'home', accountId: 'person' };
const { questions } = normalizeAskUserQuestionInput({ questions: [{ question: 'When?', header: 'When',
    options: [{ label: 'Tuesday', description: '' }, { label: 'Thursday', description: '' }] }] })!;
const key = questions[0]!.answerKey;
const row = {
    key: 'row', kind: 'question', tool: 'AskUserQuestion', status: 'approved', questions, completedAt: 10,
    occurrence: { ...scope, sessionId: 'session', requestId: 'request' }, source: { scope, sessionId: 'session' },
    askingSession: { machineId: 'computer', canWrite: true }, sessionTitle: 'Release notes',
    answer: { values: { [key]: ['Thursday'] }, described: { [key]: 'Thursday' } },
    memorySeed: { kind: 'absent', reason: 'transcript_required' },
} satisfies DecisionHistoryRow;

it('exposes the selected decision on the rendered History row', async () => {
    const screen = await renderScreen(<HistoryRow row={row} selected leadTrigger={null} onOpen={() => {}} />);
    expect(screen.findHostByTestId('decision-history.row:row')?.props.accessibilityState?.selected).toBe(true);
});

it('says a correction waits for the computer only while that computer is away', async () => {
    const detail = async (active: boolean) => {
        const machine = createMachineFixture({ id: 'computer', active, activeAt: active ? Date.now() : 1 });
        storage.getState().applyMachines([machine], true, { sourceServerId: scope.serverId });
        const screen = await renderScreen(<DecisionDetail row={row} outcomes={{ status: 'ready', items: [] }} asPage={false}
            corrections={{ pending: false, eligibility: { ok: true }, corrections: [
                { status: 'waiting_for_computer', localId: 'correction', at: 20, draft: { answers: { [key]: ['Tuesday'] } } }] }}
            onSendCorrection={async () => ({ status: 'arrived', localId: 'correction' })}
            onOpenSource={() => {}} onOpenOutcome={() => {}} onClose={() => {}} />);
        const text = screen.getTextContent(screen.findByTestId('decision-history.arrival:waiting_for_computer')!);
        standardCleanup();
        return text;
    };
    expect(await detail(false)).toBe(t('inbox.work.history.waitsForComputer', { name: 'Release notes' }));
    expect(await detail(true)).toBe(t('inbox.work.history.onItsWay', { name: 'Release notes' }));
});

it('says why an answer can’t be corrected only where there is an answer to correct', async () => {
    const { questions: _questions, answer: _answer, ...withoutDetails } = row;
    const note = async (shown: DecisionHistoryRow, reason: 'source_unknown' | 'secret_answer') => {
        const screen = await renderScreen(<DecisionDetail row={shown} outcomes={{ status: 'ready', items: [] }} asPage={false}
            corrections={{ pending: false, eligibility: { ok: false, reason }, corrections: [] }}
            onSendCorrection={async () => ({ status: 'arrived', localId: 'correction' })}
            onOpenSource={() => {}} onOpenOutcome={() => {}} onClose={() => {}} />);
        const found = screen.findAllByTestId('decision-history.read-only').length > 0;
        standardCleanup();
        return found;
    };
    expect(await note(row, 'source_unknown')).toBe(true);
    expect(await note(withoutDetails, 'source_unknown')).toBe(false);
    expect(await note({ ...withoutDetails, questions }, 'secret_answer')).toBe(true);
});
