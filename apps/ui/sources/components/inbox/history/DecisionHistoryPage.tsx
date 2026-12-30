import * as React from 'react';

import { createActivitySurfaceSessionRoute } from '@/activity/actions/activitySurfaceTargets';
import type { DecisionHistoryRow, DecisionOutcomeItem } from '@/activity/history/decisionHistoryTypes';
import { useDecisionHistory } from '@/activity/history/useDecisionHistory';
import { useDecisionOutcomes } from '@/activity/history/useDecisionOutcomes';
import { usePersonalDecisionHistoryPage } from '@/activity/history/usePersonalDecisionHistoryPage';
import { useIsFocused, useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { send as sendQuestionCorrection, useQuestionCorrections } from '@/sync/ops/questionCorrection/questionCorrection';
import { DecisionDetail } from './DecisionDetail';
import { wasAnsweredForPerson } from './decisionPresentation';
import { DecisionHistoryView, type DecisionHistoryShow } from './DecisionHistoryView';

/** `/inbox/history`: the open decision is the route's `decision`, so a link, Back and a reload land on the same one. */
export const DecisionHistoryPage = React.memo(function DecisionHistoryPage() {
    const router = useRouter();
    const params = useLocalSearchParams<{ decision?: string | string[]; show?: string | string[] }>();
    const show = params.show === 'forYou' ? 'forYou' : 'all';
    const selectedKey = (Array.isArray(params.decision) ? params.decision[0] : params.decision) ?? null;
    const shown = useIsFocused();
    const page = usePersonalDecisionHistoryPage(shown);
    const history = useDecisionHistory({ enabled: shown, page });
    const openedHere = React.useRef(false);
    React.useEffect(() => { if (!selectedKey) openedHere.current = false; }, [selectedKey]);
    const select = React.useCallback((key: string) => {
        const route = { pathname: '/inbox/history', params: { decision: key, ...(show === 'forYou' ? { show } : {}) } } as never;
        if (selectedKey) return router.replace(route);
        openedHere.current = true;
        router.push(route);
    }, [router, selectedKey, show]);
    const close = React.useCallback(() => {
        if (openedHere.current) router.back();
        else router.replace({ pathname: '/inbox/history', params: show === 'forYou' ? { show } : {} } as never);
    }, [router, show]);
    const setShow = React.useCallback((next: DecisionHistoryShow) => {
        router.replace({ pathname: '/inbox/history', params: next === 'forYou' ? { show: next } : {} } as never);
    }, [router]);
    const canFilter = show === 'forYou' || history.rows.some(wasAnsweredForPerson);
    const renderDetail = React.useCallback((row: DecisionHistoryRow, asPage: boolean) => (
        <OpenDecision key={row.key} row={row} asPage={asPage} onClose={close} />
    ), [close]);
    return <DecisionHistoryView history={history} selectedKey={selectedKey} onSelect={select} renderDetail={renderDetail}
        show={show} onShow={canFilter ? setShow : undefined} />;
});

/** One open decision with its own reads: only what the person looks at asks what came of it. */
const OpenDecision = React.memo(function OpenDecision(props: Readonly<{ row: DecisionHistoryRow; asPage: boolean; onClose: () => void }>) {
    const router = useRouter();
    const { row } = props;
    const outcomes = useDecisionOutcomes(row, true);
    const corrections = useQuestionCorrections(row);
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
        onOpenSource={openSource} onOpenOutcome={openOutcome} onOpenRun={runId ? openRun : undefined} onClose={props.onClose} asPage={props.asPage} />;
});
