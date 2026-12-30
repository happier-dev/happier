import type { SessionOpenDestination } from '@happier-dev/protocol/actions/sessionOpenDestination';
import { sessionExecutionRunRouteSuffix } from '@/components/sessions/agents/navigation/buildSessionExecutionRunRouteHref';
import { serializeSessionPaneUrlState } from '@/components/sessions/panes/url/sessionPaneUrlState';
import { scmReviewComparisonOfSource } from '@/sync/domains/scm/diffSummary/selection';

/** Where a Session-open destination lives below its Session's route, for the main app and a desktop window alike. */
export function resolveSessionOpenDestinationRoute(destination: SessionOpenDestination):
    Readonly<{ suffix?: string; query?: Readonly<Record<string, string>> }> | null {
    if (destination.kind === 'work') return {
        query: { mobileSurface: 'agents', ...serializeSessionPaneUrlState({ rightTabId: 'agents' }) },
    };
    if (destination.kind === 'run') return { suffix: sessionExecutionRunRouteSuffix(destination.runId) };
    if (destination.kind === 'message') return { query: { jumpSeq: String(destination.seq) } };
    const comparison = scmReviewComparisonOfSource(destination.comparison, destination.comparisonId);
    return comparison && { query: serializeSessionPaneUrlState({ details: {
        kind: 'scmReview', comparison, view: destination.view,
        ...(typeof destination.explain === 'boolean' ? { explain: destination.explain } : {}),
    } }) };
}
