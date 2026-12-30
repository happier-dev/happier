import * as React from 'react';
import { projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';

import { createActivitySurfaceSessionRoute } from '@/activity/actions/activitySurfaceTargets';
import type { DecisionHistoryRow, DecisionOutcomeItem, SessionDecisionHistoryRow } from '@/activity/history/decisionHistoryTypes';
import { useDecisionHistory } from '@/activity/history/useDecisionHistory';
import { useDecisionOutcomes } from '@/activity/history/useDecisionOutcomes';
import { usePersonalDecisionHistoryPage, type DecisionHistorySubject } from '@/activity/history/usePersonalDecisionHistoryPage';
import { LeadAnswerRead } from '@/components/inbox/lead/LeadAnswerRead';
import { describeLeadAnswerRule } from '@/components/inbox/lead/leadAnswerPresentation';
import { LeadAnswerSection } from '@/components/inbox/lead/LeadAnswerSection';
import { useIsFocused, useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useAddressedWorkspaceRefResolutionById } from '@/components/projects/detail/useWorkspaceRefById';
import { resolveWorkspaceRefDisplayName } from '@/components/projects/resolveWorkspaceRefDisplayName';
import { useConversationName } from '@/components/sessions/presentation/useConversationName';
import { useStorage } from '@/sync/domains/state/storage';
import { createWorkflowDefinitionRoute, createWorkflowInvocationRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { send as sendQuestionCorrection, useQuestionCorrections } from '@/sync/ops/questionCorrection/questionCorrection';
import { t } from '@/text';
import { isLeadAnswer, useAnsweringAgentName, useAutomationAnswererName, type LeadTrigger } from './automationAnswerer';
import { DecisionDetail } from './DecisionDetail';
import { wasAnsweredForPerson } from './decisionPresentation';
import { DecisionHistoryView, type DecisionHistoryShow } from './DecisionHistoryView';

/** `/inbox/history`: the open decision is the route's `decision`, so a link, Back and a reload land on the same one. */
export const DecisionHistoryPage = React.memo(function DecisionHistoryPage() {
    const router = useRouter();
    const params = useLocalSearchParams<{ decision?: string | string[]; show?: string | string[] } & Record<keyof ScopeParams, string | string[] | undefined>>();
    const { params: scopeParams, subject, name } = useHistoryScope(params);
    const show = params.show === 'forYou' ? 'forYou' : 'all';
    const selectedKey = (Array.isArray(params.decision) ? params.decision[0] : params.decision) ?? null;
    const shown = useIsFocused();
    const page = usePersonalDecisionHistoryPage(shown && subject !== null, subject ?? undefined);
    const history = useDecisionHistory({ enabled: shown, page });
    const openedHere = React.useRef(false);
    React.useEffect(() => { if (!selectedKey) openedHere.current = false; }, [selectedKey]);
    const select = React.useCallback((key: string) => {
        const row = history.rows.find(candidate => candidate.key === key);
        if (row?.workflowReview) {
            const { runId, invocationId, attempt } = row.workflowReview.review;
            return router.push(createWorkflowInvocationRoute(runId, invocationId, row.source.scope.serverId, attempt) as never);
        }
        const route = { pathname: '/inbox/history', params: { ...scopeParams, decision: key, ...(show === 'forYou' ? { show } : {}) } } as never;
        if (selectedKey) return router.replace(route);
        openedHere.current = true;
        router.push(route);
    }, [history.rows, router, scopeParams, selectedKey, show]);
    const close = React.useCallback(() => {
        if (openedHere.current) router.back();
        else router.replace({ pathname: '/inbox/history', params: { ...scopeParams, ...(show === 'forYou' ? { show } : {}) } } as never);
    }, [router, scopeParams, show]);
    const setShow = React.useCallback((next: DecisionHistoryShow) => {
        router.replace({ pathname: '/inbox/history', params: { ...scopeParams, ...(next === 'forYou' ? { show: next } : {}) } } as never);
    }, [router, scopeParams]);
    const canFilter = show === 'forYou' || history.rows.some(wasAnsweredForPerson);
    const activeScope = useStorage(state => state.profileScope);
    const questionsLoading = history.status === 'loading' || history.status === 'idle';
    const renderDetail = React.useCallback((row: DecisionHistoryRow, asPage: boolean) => (
        row.workflowReview ? null : <OpenDecision key={row.key} row={row} asPage={asPage} onClose={close} decisions={history.rows} questionsLoading={questionsLoading} />
    ), [close, history.rows, questionsLoading]);
    if (!activeScope) return <DecisionHistoryView history={history} selectedKey={selectedKey} onSelect={select} renderDetail={renderDetail}
        subject={name} show={show} onShow={canFilter ? setShow : undefined} leadTrigger={null} />;
    return (
        <LeadAnswerRead scope={activeScope} decisions={history.rows} questionsLoading={questionsLoading}>
            {read => <DecisionHistoryView history={history} selectedKey={selectedKey} onSelect={select} renderDetail={renderDetail}
                subject={name} show={show} onShow={canFilter ? setShow : undefined} leadTrigger={read.lead ? read.lead.triggerId ?? null : undefined}
                lead={subject === undefined ? <LeadAnswerSection lead={read.lead} reading={read.reading} onOpen={read.open} onReadAgain={read.readAgain} /> : undefined} />}
        </LeadAnswerRead>
    );
});

type ScopeParams = Readonly<{ workspaceRefId?: string; sessionId?: string; serverId?: string }>;

const readParam = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) || undefined;

/** Whose decisions the address asks for (`decisionHistoryRoute`). `subject`: undefined for everything, null while its Project isn't known. */
function useHistoryScope(params: Readonly<Record<keyof ScopeParams, string | string[] | undefined>>) {
    const serverId = readParam(params.serverId);
    const sessionId = readParam(params.sessionId);
    const workspaceRefId = sessionId ? undefined : readParam(params.workspaceRefId);
    const project = useAddressedWorkspaceRefResolutionById(workspaceRefId ?? null, serverId ?? null);
    const ref = project.kind === 'resolved' ? project.ref : null;
    const checkouts = project.kind === 'resolved' ? project.checkoutSelection : undefined;
    const sessionName = useConversationName(serverId ?? '', serverId ? sessionId : null);
    const projectKey = ref ? projectWorkspaceRefV1(ref).projectKey : null;
    const subject = React.useMemo((): DecisionHistorySubject | null | undefined => {
        if (!serverId || !(sessionId || workspaceRefId)) return undefined;
        if (sessionId) return { serverId, sessionId };
        if (!projectKey) return null;
        return { serverId, projectKey, ...(checkouts?.addressedLifetime ? {
            addressedCheckouts: { lifetime: checkouts.addressedLifetime, refs: checkouts.workspaceRefs },
        } : {}) };
    }, [checkouts, projectKey, serverId, sessionId, workspaceRefId]);
    const kept = React.useMemo((): ScopeParams => subject === undefined ? {}
        : { serverId, ...(sessionId ? { sessionId } : { workspaceRefId }) }, [serverId, sessionId, subject, workspaceRefId]);
    return { params: kept, subject, name: subject === undefined ? undefined : ref ? resolveWorkspaceRefDisplayName(ref) : sessionName ?? undefined };
}

type OpenDecisionProps = Readonly<{
    row: SessionDecisionHistoryRow;
    asPage: boolean;
    onClose: () => void;
    decisions: readonly DecisionHistoryRow[];
    questionsLoading: boolean;
}>;

/** An answer a rule let through also reads that rule: what it says now, and the way to change it. */
const OpenDecision = React.memo(function OpenDecision(props: OpenDecisionProps) {
    const router = useRouter();
    const { row } = props;
    const { answeredThrough } = row;
    const { scope } = row.source;
    if (!answeredThrough) return <OpenDecisionDetail {...props} leadTrigger={null} />;
    return (
        <LeadAnswerRead scope={scope} decisions={props.decisions} questionsLoading={props.questionsLoading}>
            {({ lead, open }) => {
                const leadTrigger = lead ? lead.triggerId ?? null : undefined;
                if (lead && isLeadAnswer(row, leadTrigger)) {
                    return <OpenDecisionDetail {...props} leadTrigger={leadTrigger} rule={describeLeadAnswerRule(lead) ?? t('inbox.work.lead.ruleOff')} onChangeRule={open} />;
                }
                // Another Workflow's own trigger answered: its rule is changed in that Workflow.
                const definitionId = lead ? answeredThrough.workflowDefinitionId : undefined;
                return <OpenDecisionDetail {...props} leadTrigger={leadTrigger} onChangeRule={definitionId
                    ? () => router.push(createWorkflowDefinitionRoute(definitionId, scope.serverId) as never) : undefined} />;
            }}
        </LeadAnswerRead>
    );
});

/** One open decision with its own reads: only what the person looks at asks what came of it. */
function OpenDecisionDetail(props: OpenDecisionProps & Readonly<{ leadTrigger: LeadTrigger; rule?: string; onChangeRule?: () => void }>) {
    const router = useRouter();
    const { row } = props;
    const outcomes = useDecisionOutcomes(row, true);
    const corrections = useQuestionCorrections(row);
    const name = useAutomationAnswererName(row, props.leadTrigger);
    const automationName = useAnsweringAgentName(row, props.leadTrigger) ?? name;
    const { sessionId, scope } = row.source;
    const openSource = React.useCallback(() => { router.push(createActivitySurfaceSessionRoute(sessionId, scope.serverId) as never); }, [router, scope.serverId, sessionId]);
    const openOutcome = React.useCallback((item: DecisionOutcomeItem) => {
        const target = item.open;
        if (target?.kind === 'session') {
            router.push(`/session/${encodeURIComponent(target.session.sessionId)}/message/${encodeURIComponent(target.messageId)}?serverId=${encodeURIComponent(target.session.serverId)}` as never);
        } else openSource();
    }, [openSource, router]);
    const runId = row.answeredBy?.kind === 'automation' ? row.answeredBy.workflowRunId : undefined;
    const openRun = React.useCallback(() => { router.push(`/workflows/runs/${encodeURIComponent(runId!)}?serverId=${encodeURIComponent(scope.serverId)}` as never); }, [router, runId, scope.serverId]);
    return <DecisionDetail row={row} outcomes={outcomes} corrections={corrections} onSendCorrection={sendQuestionCorrection}
        onOpenSource={openSource} onOpenOutcome={openOutcome} onOpenRun={runId ? openRun : undefined}
        automationName={automationName} rule={props.rule} onChangeRule={props.onChangeRule} onClose={props.onClose} asPage={props.asPage} />;
}
