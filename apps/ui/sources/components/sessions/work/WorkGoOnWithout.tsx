import * as React from 'react';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionSessionAddressV1 } from '@happier-dev/protocol/actions/sessionAddressV1';

import type { BulkRunMessageTarget, BulkSessionChangeRow } from '@/components/sessions/authoring/bulk/executeBulkSessionChanges';
import { useBulkSessionComposer } from '@/components/sessions/authoring/bulk/useBulkSessionComposer';
import { useHydratedBulkSessionAuthoringFacts } from '@/components/sessions/authoring/bulk/useHydratedBulkSessionAuthoringFacts';
import { describeBulkRowReason, formatBulkSummary, summarizeBulkRows } from '@/components/sessions/bulkCompose/bulkSessionComposePresentation';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { projectSelectedWorkChanges } from './selectedWorkChanges';
import type { SelectedWorkStopLead } from './selectedWorkStop';
import type { WorkPiece } from './workPieces';
import type { WorkItem } from './workProjection';
import { useWorkStops } from './workStops';

type ButtonSize = React.ComponentProps<typeof RoundButton>['size'];
type Asked = Readonly<{ lead: SelectedWorkStopLead; sessionTargets: readonly ActionSessionAddressV1[]; runMessageTargets: readonly BulkRunMessageTarget[] }>;

/**
 * Tells everybody who waits for `source` to go on without it: the ordinary message to several, one for each agent.
 * Only where a message reaches every one of these pieces. The card itself goes once their own state changes.
 */
export function WorkGoOnWithout({ onSaid, pieces, size, source, workers }: Readonly<{
    source: string; pieces: readonly WorkPiece[]; workers: readonly WorkItem[]; size: ButtonSize;
    /** Whom it didn't reach and why, for the line under the card's buttons. */
    onSaid: (said: string) => void;
}>) {
    const { lead } = useWorkStops();
    const [asked, setAsked] = React.useState<Asked | null>(null);
    const reached = React.useMemo(() => lead && projectSelectedWorkChanges({ lead, workers, pieces, selection: new Set(pieces.map(({ key }) => key)) }), [lead, pieces, workers]);
    if (asked) return <GoOnMessage {...asked} message={t('sessionWork.waitingTogether.withoutMessage', { source })} told={t('sessionWork.waitingTogether.withoutTold', { count: pieces.length, source })} size={size} onSaid={onSaid} />;
    if (!lead || !reached || reached.workSelection.targetsByRow.some(targets => targets.length === 0)) return null;
    const { runMessageTargets, sessionTargets } = reached;
    return <RoundButton testID="session-work-go-without" size={size} display="ghost" title={t('sessionWork.waitingTogether.without')}
        accessibilityLabel={t('sessionWork.waitingTogether.withoutMessage', { source })} onPress={() => setAsked({ lead, runMessageTargets, sessionTargets })} />;
}

/** Mounted by the press: reads those Sessions, sends once, and offers it again to those it didn't reach. That it reached them all is a notice. */
function GoOnMessage({ lead, message, onSaid, runMessageTargets, sessionTargets, size, told }: Asked & Readonly<{ message: string; told: string; size: ButtonSize; onSaid: (said: string) => void }>) {
    const { facts } = useHydratedBulkSessionAuthoringFacts(sessionTargets);
    const read = facts.every(({ reason }) => reason !== 'session_not_hydrated');
    const targets = React.useMemo(() => facts.flatMap(({ planningTarget }) => planningTarget ?? []), [facts]);
    const skippedTargets = React.useMemo(() => facts.flatMap(({ address, planningTarget, reason }) => planningTarget ? [] : [{ address, reason: reason ?? 'target_unavailable' }]), [facts]);
    const { failedTargets, retryFailed, rows, send, submitting } = useBulkSessionComposer({ targets, runMessageTargets, skippedTargets, initialText: message,
        context: { surface: 'ui', serverId: lead.serverId, expectedAccountId: lead.expectedAccountId } });
    const sent = React.useRef(false);
    React.useEffect(() => {
        if (!read || sent.current) return;
        sent.current = true;
        fireAndForget(send(), { tag: 'WorkGoOnWithout.send' });
    }, [read, send]);
    const nobody = read && targets.length + runMessageTargets.length === 0;
    const outcomes = React.useMemo((): readonly BulkSessionChangeRow[] => nobody
        ? skippedTargets.map(({ address, reason }) => ({ target: address, actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, state: 'skipped', code: reason })) : rows, [nobody, rows, skippedTargets]);
    const done = !submitting && outcomes.length > 0;
    const reachedAll = done && outcomes.every(({ state }) => state === 'sent');
    const said = React.useMemo(() => {
        if (!done || reachedAll) return '';
        const counts = summarizeBulkRows(outcomes);
        return [formatBulkSummary(counts), counts.unconfirmed > 0 ? t('stepIn.pieces.countUnknown', { count: counts.unconfirmed }) : null,
            ...new Set(outcomes.map(row => describeBulkRowReason(row)))].filter(Boolean).join('\n');
    }, [done, outcomes, reachedAll]);
    React.useEffect(() => { onSaid(said); }, [onSaid, said]);
    const announced = React.useRef(false);
    React.useEffect(() => {
        if (!reachedAll || announced.current) return;
        announced.current = true;
        publishPresentationNotice({ key: 'sessionWork.goOnWithout', severity: 'info', message: told });
    }, [reachedAll, told]);
    const again = rows.length > 0;
    if (!submitting && (again || nobody) && failedTargets.length === 0) return null;
    return <RoundButton testID={again ? 'session-work-go-without-retry' : 'session-work-go-without'} size={size} display="ghost" loading={submitting || !again}
        title={failedTargets.length > 0 ? t('sessionWork.workflowCapacity.retry') : t('sessionWork.waitingTogether.without')}
        onPress={() => fireAndForget(retryFailed(), { tag: 'WorkGoOnWithout.retry' })} />;
}
