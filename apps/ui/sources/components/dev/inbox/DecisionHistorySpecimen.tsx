import * as React from 'react';

import type { DecisionHistoryResult, DecisionHistoryRow, DecisionOutcomesResult } from '@/activity/history/decisionHistoryTypes';
import { DecisionDetail } from '@/components/inbox/history/DecisionDetail';
import { DecisionHistoryView, type DecisionHistoryShow } from '@/components/inbox/history/DecisionHistoryView';
import type { Question } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import type { QuestionCorrection, QuestionCorrectionsResult } from '@/sync/ops/questionCorrection/questionCorrectionTypes';

export type DecisionHistorySpecimenState = 'populated' | 'partial' | 'empty' | 'loading';

const SCOPE = { serverId: 'specimen-home', accountId: 'account-you' } as const;
const MINUTE = 60_000;

function question(text: string, options: readonly (readonly [string, string])[]): Question {
    return { canonical: true, answerKey: 'answer', question: text, multiSelect: false, required: true, selection: 'single',
        options: options.map(([label, description]) => ({ answerValue: label, label, description })) };
}

function decision(id: string, at: number, sessionTitle: string, facts: Partial<DecisionHistoryRow> & Pick<DecisionHistoryRow, 'kind'>, answer?: string): DecisionHistoryRow {
    return {
        key: id, occurrence: { ...SCOPE, sessionId: id, requestId: id, requestCreatedAt: at - MINUTE }, source: { scope: SCOPE, sessionId: id },
        tool: 'AskUserQuestion', status: 'approved', completedAt: at, sessionTitle, projectName: 'Spring sale', agentId: 'claude',
        answeredBy: { kind: 'person', accountId: SCOPE.accountId }, askingSession: { canWrite: true, machineId: 'studio' },
        memorySeed: { kind: 'available', seed: { sourceMessageRef: { kind: 'session', session: { serverId: SCOPE.serverId, sessionId: id }, messageId: id }, text: answer ?? '' } },
        ...(answer ? { answer: { values: { answer: [answer] }, described: { answer } } } : {}),
        ...facts,
    } as DecisionHistoryRow;
}

function rowsAt(now: number): DecisionHistoryRow[] {
    return [
        decision('photo', now - 12 * MINUTE, 'Spring landing page', { kind: 'question', questions: [question('Which photo should lead the Spring sale page?', [
            ['The garden table', 'Warm light, shows three of the products.'],
            ['The empty chair', 'Calmer, but only one product.'],
            ['The picnic', 'People in it. The licence ends in May.'],
        ])] }, 'The garden table'),
        decision('spelling', now - 41 * MINUTE, 'Catalogue texts', { kind: 'question', answeredBy: { kind: 'automation', workflowRunId: 'run-1' },
            reason: 'You chose the British spelling for the winter catalogue too.',
            questions: [question('“Colour” or “color” in the catalogue?', [['Colour', 'As on the shop’s other pages.'], ['Color', 'As in the supplier’s texts.']])] }, 'Colour'),
        decision('push', now - 64 * MINUTE, 'Spring landing page', { kind: 'approval', tool: 'Bash', approvalSubject: 'Push the branch spring-sale to GitHub', approvalChange: 'unrecorded', answeredBy: undefined }),
        decision('discount', now - 27 * 60 * MINUTE, 'Newsletter to 4,200 customers', { kind: 'question', askingSession: { canWrite: true, workEnded: true, machineId: 'studio' },
            questions: [question('How much off in the first newsletter?', [['20 %', 'The margin holds on everything but the lamps.'], ['30 %', 'Lamps would sell at a loss.']])] }, '20 %'),
        decision('delete', now - 28 * 60 * MINUTE, 'Tidy the photo folder', { kind: 'approval', tool: 'Bash', status: 'denied', approvalSubject: 'Delete 212 original photos', approvalChange: 'unrecorded', agentId: 'codex' }),
        decision('old', now - 6 * 24 * 60 * MINUTE, 'Winter returns', { kind: 'question', questions: undefined, prompt: undefined }),
    ];
}

const OUTCOMES: Readonly<Record<string, DecisionOutcomesResult['items']>> = {
    photo: [
        { key: 'o1', kind: 'file', at: Date.now() - 9 * MINUTE, title: 'spring-sale/hero.jpg', open: { kind: 'session', session: { serverId: SCOPE.serverId, sessionId: 'photo' }, messageId: 'm1' } },
        { key: 'o2', kind: 'ended', at: Date.now() - 5 * MINUTE },
    ],
    discount: [{ key: 'o3', kind: 'message', at: Date.now() - 26 * 60 * MINUTE, title: 'Newsletter sent to 4,200 customers', open: { kind: 'session', session: { serverId: SCOPE.serverId, sessionId: 'discount' }, messageId: 'm2' } }],
};

/** Dev-only: the Inbox's History through its real view and detail. Fixture facts; a correction settles in this page only. */
export function DecisionHistorySpecimen(props: Readonly<{ state: DecisionHistorySpecimenState; decision: string | null }>) {
    const [show, setShow] = React.useState<DecisionHistoryShow>('all');
    const [rows] = React.useState(() => rowsAt(Date.now()));
    const [selected, setSelected] = React.useState(props.decision);
    const [corrections, setCorrections] = React.useState<Readonly<Record<string, readonly QuestionCorrection[]>>>({});
    const history: DecisionHistoryResult = {
        rows: props.state === 'empty' || props.state === 'loading' ? [] : rows,
        unavailable: props.state === 'partial' ? [{ source: { scope: SCOPE, sessionId: 'gone' }, reason: 'content_unavailable' }] : [],
        status: props.state === 'loading' ? 'loading' : props.state === 'partial' ? 'partial' : 'ready',
        refreshing: false, hasMore: false, loadMore: () => undefined, refresh: () => undefined,
    };
    const renderDetail = (row: DecisionHistoryRow, asPage: boolean) => {
        const held: QuestionCorrectionsResult = {
            corrections: corrections[row.key] ?? [], pending: false,
            eligibility: row.askingSession.workEnded ? { ok: false, reason: 'work_over' } : { ok: true },
        };
        return <DecisionDetail key={row.key} row={row} asPage={asPage} corrections={held}
            outcomes={{ status: 'ready', items: OUTCOMES[row.key] ?? [] }}
            onSendCorrection={async (sent, draft) => {
                const localId = `correction-${(corrections[sent.key]?.length ?? 0) + 1}`;
                const put = (status: 'sending' | 'arrived') => setCorrections(current => ({ ...current,
                    [sent.key]: [...(current[sent.key] ?? []).filter(entry => entry.localId !== localId), { localId, status, draft, at: Date.now() }] }));
                put('sending');
                setTimeout(() => put('arrived'), 2_500);
                return { localId, status: 'sending' };
            }}
            onOpenSource={() => undefined} onOpenOutcome={() => undefined} onOpenRun={() => undefined} />;
    };
    return <DecisionHistoryView history={history} selectedKey={selected} onSelect={setSelected} renderDetail={renderDetail}
        show={show} onShow={setShow} />;
}
