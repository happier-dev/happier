import * as React from 'react';

import type { DecisionHistoryResult, DecisionHistoryRow, DecisionOutcomesResult, WorkflowDecisionHistoryRow } from '@/activity/history/decisionHistoryTypes';
import { DecisionDetail } from '@/components/inbox/history/DecisionDetail';
import { DecisionHistoryView, type DecisionHistoryShow } from '@/components/inbox/history/DecisionHistoryView';
import { LeadAnswerSection } from '@/components/inbox/lead/LeadAnswerSection';
import { describeLeadAnswerRule } from '@/components/inbox/lead/leadAnswerPresentation';
import { LEAD_ANSWER_WINDOW_CHROME, LeadAnswerWindow } from '@/components/inbox/lead/LeadAnswerWindow';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import type { LeadAnswerRule, LeadAnswers, LeadAnswerStays } from '@/activity/leadAnswers/leadAnswerTypes';
import type { Question } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import type { QuestionCorrection, QuestionCorrectionsResult } from '@/sync/ops/questionCorrection/questionCorrectionTypes';

export type DecisionHistorySpecimenState = 'populated' | 'partial' | 'empty' | 'loading';
/** `fails`: a change switches the rule off and then can't be saved. */
export type LeadAnswerSpecimenState = 'off' | 'on' | 'loading' | 'unavailable' | 'fails';

const SCOPE = { serverId: 'specimen-home', accountId: 'account-you' } as const;
const MINUTE = 60_000;
const LEAD_TRIGGER = 'specimen-lead';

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

/** A question of a Workflow's own step, answered in the Inbox or on the Run's page. */
function review(id: string, at: number, workflowName: string, text: string, answers: readonly string[], accountId: string): WorkflowDecisionHistoryRow {
    return {
        key: id, occurrence: { ...SCOPE, runId: id, requestId: id }, kind: 'question', status: 'approved', tool: 'wait', completedAt: at,
        source: { scope: SCOPE }, sessionTitle: workflowName, projectName: 'Spring sale', askingSession: {}, memorySeed: { kind: 'absent', reason: 'transcript_required' },
        questions: [question(text, answers.map(answer => [answer, ''] as const))], answer: { values: { answer: answers[0] }, described: { answer: answers[0]! } },
        workflowReview: { workflowName, lifetime: { scope: SCOPE, isCurrent: () => true, onRetire: () => ({ dispose: () => undefined }) }, review: { runId: id, invocationId: id, attempt: '1', question: text,
            answer: answers[0]!, resultSource: { kind: 'human', accountId }, completedAt: new Date(at).toISOString() } },
    };
}

function rowsAt(now: number): DecisionHistoryRow[] {
    return [
        decision('photo', now - 12 * MINUTE, 'Spring landing page', { kind: 'question', questions: [question('Which photo should lead the Spring sale page?', [
            ['The garden table', 'Warm light, shows three of the products.'],
            ['The empty chair', 'Calmer, but only one product.'],
            ['The picnic', 'People in it. The licence ends in May.'],
        ])] }, 'The garden table'),
        decision('spelling', now - 41 * MINUTE, 'Catalogue texts', { kind: 'question', answeredBy: { kind: 'automation', workflowRunId: 'run-1' }, answeredThrough: { triggerId: LEAD_TRIGGER },
            reason: 'You chose the British spelling for the winter catalogue too.',
            questions: [question('“Colour” or “color” in the catalogue?', [['Colour', 'As on the shop’s other pages.'], ['Color', 'As in the supplier’s texts.']])] }, 'Colour'),
        review('announcement', now - 52 * MINUTE, 'Announce every release', 'May we publish the test announcement?', ['Approve', 'Not yet'], SCOPE.accountId),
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

const LEAD_FACTS: Readonly<Record<string, Readonly<{ kind: 'wording' | 'pictures' | 'money'; project: string }>>> = {
    bowl: { kind: 'wording', project: 'shop' }, order: { kind: 'pictures', project: 'shop' }, fair: { kind: 'wording', project: 'office' },
    swiss: { kind: 'money', project: 'shop' }, photographer: { kind: 'money', project: 'office' },
};
const LEAD_QUESTIONS = ([
    ['bowl', 'Is it “soup bowl” or “deep plate” in the catalogue?', 'Soup bowl', 'Catalogue texts'],
    ['order', 'Teapot before the mugs, or after?', 'Before, like last year', 'Spring landing page'],
    ['fair', 'What do we call the craft fair in the report?', 'Spring fair', 'February numbers'],
    ['swiss', 'Should Switzerland pay more for delivery?', 'Yes, €4 more', 'Delivery prices 2026'],
    ['photographer', 'Pay the photographer now or in April?', 'In April', 'February numbers'],
] as const).map(([id, text, answer, session], index) => decision(id, Date.now() - (index + 1) * 90 * MINUTE, session,
    { kind: 'question', projectName: LEAD_FACTS[id]!.project, questions: [question(text, [[answer, '']])] }, answer));

function useSpecimenLead(state: LeadAnswerSpecimenState | null, agent: string | null): LeadAnswers {
    const [rule, setRule] = React.useState<LeadAnswerRule | null>(state === 'on' || state === 'fails' ? { kinds: ['wording', 'pictures'], projectIds: ['shop'] } : null);
    return React.useMemo(() => ({
        status: state === 'loading' || state === 'unavailable' ? state : 'ready', failure: state === 'unavailable' ? { ok: false, errorCode: 'signed_out', error: 'signed_out' } : undefined,
        handler: agent ? { name: agent } : null, rule, suggested: { kinds: ['wording'], projectIds: ['shop'] },
        projects: [{ id: 'shop', name: 'shop' }, { id: 'office', name: 'office' }],
        preview: (tried, row) => {
            const facts = LEAD_FACTS[row.key]!;
            const because: LeadAnswerStays | null = facts.kind === 'money' ? 'money' : !tried.projectIds.includes(facts.project) ? 'project'
                : !tried.kinds.includes(facts.kind) ? 'kind' : null;
            return because ? { row, goesTo: 'person', because } : { row, goesTo: 'lead' };
        },
        save: async next => {
            if (state === 'fails') { setRule(null); return { kind: 'failed', failure: { ok: false, errorCode: 'currentness_conflict', error: 'currentness_conflict' } }; }
            setRule(next);
            return { kind: 'saved' };
        },
        turnOff: async () => { setRule(null); return { kind: 'saved' }; },
    }), [agent, rule, state]);
}

function SpecimenLeadWindow(props: Readonly<{ state: LeadAnswerSpecimenState | null; agent: string | null }> & CustomModalInjectedProps) {
    const lead = useSpecimenLead(props.state, props.agent);
    return <LeadAnswerWindow {...props} lead={lead} questions={LEAD_QUESTIONS} questionsLoading={false} onReadAgain={() => undefined} />;
}

/** Dev-only: the Inbox's History through its real view and detail. Fixture facts; a correction settles in this page only. */
export function DecisionHistorySpecimen(props: Readonly<{ state: DecisionHistorySpecimenState; decision: string | null; lead?: LeadAnswerSpecimenState | null;
    /** The Agent the rule names; most rules name none. */
    leadAgent?: string | null }>) {
    const [show, setShow] = React.useState<DecisionHistoryShow>('all');
    const lead = useSpecimenLead(props.lead ?? null, props.leadAgent ?? null);
    const openLead = () => Modal.show({ component: SpecimenLeadWindow, props: { state: props.lead ?? null, agent: props.leadAgent ?? null }, chrome: LEAD_ANSWER_WINDOW_CHROME });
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
            onOpenSource={() => undefined} onOpenOutcome={() => undefined} onOpenRun={() => undefined} automationName={row.answeredThrough ? 'Claude' : undefined} rule={row.answeredThrough ? describeLeadAnswerRule(lead) ?? undefined : undefined} onChangeRule={openLead} onClose={() => setSelected(null)} />;
    };
    return <DecisionHistoryView history={history} selectedKey={selected} onSelect={setSelected} renderDetail={renderDetail}
        show={show} onShow={setShow} leadTrigger={LEAD_TRIGGER} lead={props.lead ? <LeadAnswerSection lead={props.lead === 'loading' ? null : lead} reading={props.lead === 'loading'} onOpen={openLead} onReadAgain={() => undefined} /> : null} />;
}
