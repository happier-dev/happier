import * as React from 'react';

import { buildHomeQuestionFacts, type HomeQuestionFacts } from '@/activity/presentation/homeQuestionFacts';
import { useActivityBoundaryRefresh } from '@/activity/source/useActivityBoundaryRefresh';
import { usePendingNavigationProjection } from '@/activity/source/usePendingNavigationOverview';
import { isInboxSessionStatusOnly } from '@/components/inbox/sessionAttention/inboxSessionPrivacy';
import { normalizeCredentialScopeServerId, useServerCredentialAccountScopeBindings, type ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { isHydratedSessionCurrentForListState } from '@/sync/domains/session/hasAuthoritativeSessionRouteData';
import { listSessionListPresentationUserActionRequests, readSessionPresentationInputDisplay } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { readSessionSnooze } from '@/sync/domains/session/organization/readSessionSnooze';
import { listPendingUserActionRequestsFromSession } from '@/sync/domains/session/pending/listPendingSessionRequests';
import { areSessionAddressesEqual, normalizeSessionAddress, sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { useStorage } from '@/sync/domains/state/storageStore';
import { useSession, useSessionListRowSelector } from '@/sync/store/hooks';
import { readSessionRecordingVisibility, subscribeSessionRecordingVisibility } from '@/sync/store/sessionRecordingVisibility';
import { pendingRequestDetailRevision, usePendingRequestDetails, type PendingRequestDetailTarget } from './usePendingRequestDetails';

export type BoundHomeQuestion = HomeQuestionFacts & Readonly<{
    binding: ServerCredentialAccountScopeBinding;
    revision: string;
}>;

export function useHomeAttentionCandidates(presented: boolean, held: BoundHomeQuestion | null) {
    const projection = usePendingNavigationProjection(presented);
    const standings = useStorage(state => state.sessionOrganizationAttentionStandingsBySessionKey);
    const recordingVisibility = React.useSyncExternalStore(subscribeSessionRecordingVisibility, readSessionRecordingVisibility, readSessionRecordingVisibility);
    const heldServer = held?.address.serverId;
    const heldId = held?.address.sessionId ?? '';
    const heldRow = useSessionListRowSelector(heldServer, heldId, readRow);
    const heldSession = useSession(heldId, heldServer);
    const heldRevision = heldRow ? pendingRequestDetailRevision(heldRow) : held?.revision;
    const refreshHeld = Boolean(presented && held && heldRow && heldRevision !== held.revision && held.binding.isCurrent()
        && recordingVisibility(held.address) && !isInboxSessionStatusOnly(heldRow, heldServer)
        && (!heldSession || !isHydratedSessionCurrentForListState(heldSession, () => heldRow)));
    const [clock, refreshAtBoundary] = React.useReducer((revision: number) => revision + 1, 0);
    const input = React.useMemo(() => {
        const now = Date.now();
        let nextReminder: number | null = null;
        const targets: PendingRequestDetailTarget[] = [];
        const rows = [];
        for (const candidate of presented ? projection.candidates : []) {
            if (!candidate.hasPendingInput) continue;
            const { address, session, presentationSource } = candidate;
            if (!recordingVisibility(address)) continue;
            const input = { record: session, baseSession: presentationSource?.baseSession, serverId: address.serverId };
            if (isInboxSessionStatusOnly(readSessionPresentationInputDisplay(input), address.serverId)) continue;
            const remindAt = readSessionSnooze(standings, address, now);
            if (remindAt !== null) {
                nextReminder = nextReminder === null ? remindAt : Math.min(nextReminder, remindAt);
                continue;
            }
            const requests = presentationSource ? listSessionListPresentationUserActionRequests(presentationSource, [])
                : 'agentState' in session ? listPendingUserActionRequestsFromSession(session, []) : [];
            const count = presentationSource?.pending.projected?.userActionCount ?? ('agentState' in session ? session.pendingUserActionRequestCount : null);
            const revision = pendingRequestDetailRevision(session);
            const needsDetails = requests.length === 0 || (count != null && requests.length < count);
            if (needsDetails) targets.push([address.serverId, address.sessionId, revision]);
            rows.push({ candidate, requests, needsDetails, revision, input });
        }
        if (refreshHeld && heldServer && heldRevision && !targets.some(([home, id]) => home === heldServer && id === heldId)) {
            targets.push([heldServer, heldId, heldRevision]);
        }
        return { rows, nextReminder, detailKey: JSON.stringify(targets) };
    }, [presented, projection, standings, clock, recordingVisibility, refreshHeld, heldServer, heldId, heldRevision]);
    useActivityBoundaryRefresh(input.nextReminder, refreshAtBoundary);

    const homes = React.useMemo(() => [
        ...input.rows.map(row => row.candidate.address.serverId), ...(presented && heldServer ? [heldServer] : []),
    ], [input.rows, presented, heldServer]);
    const bindings = useServerCredentialAccountScopeBindings(homes);
    const reads = usePendingRequestDetails(input.detailKey, bindings);
    return React.useMemo(() => {
        const questions: BoundHomeQuestion[] = [];
        let incomplete = false;
        for (const row of input.rows) {
            const { address, presentationSource } = row.candidate;
            const binding = bindings.get(normalizeCredentialScopeServerId(address.serverId));
            if (!binding?.isCurrent()) { incomplete = true; continue; }
            let requests: Readonly<typeof row.requests> = row.requests;
            let session = row.input;
            if (row.needsDetails) {
                const read = reads.get(sessionAddressKey(address));
                if (read?.binding.isCurrent() && read.revision === row.revision && read.result.kind === 'available'
                    && areSessionAddressesEqual(address, normalizeSessionAddress(read.result.session.serverId, read.result.session.id))
                    && isHydratedSessionCurrentForListState(read.result.session, presentationSource ? () => presentationSource.row : undefined)) {
                    requests = read.result.requests;
                    session = { record: read.result.session, baseSession: undefined, serverId: address.serverId };
                } else {
                    incomplete = true;
                }
            }
            for (const request of requests) {
                const facts = buildHomeQuestionFacts(address, binding.accountId, session, request);
                if (facts) questions.push({ ...facts, binding, revision: row.revision });
            }
        }
        const heldRead = held ? reads.get(sessionAddressKey(held.address)) : undefined;
        const heldDetail = refreshHeld && heldRead && heldRead.binding === held?.binding && heldRead.revision === heldRevision
            && heldRead.result.kind === 'available' ? heldRead.result.session : null;
        return { questions, incomplete, heldDetail, standings };
    }, [bindings, input, reads, held, heldRevision, refreshHeld, standings]);
}

function readRow<T>(row: T) { return row; }
