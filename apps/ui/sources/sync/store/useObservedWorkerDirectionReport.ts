import * as React from 'react';

import type { WorkerDirectionOccurrenceV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';

import { readStoredSessionTranscriptForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { normalizeSessionAddress, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useStorage } from '@/sync/domains/state/storageStore';

import { workerDirectionReportKey } from './latestWorkerUpdates';

const EMPTY_SCOPE = {};

/** A matching report in the delivered lead transcript is proof. Missing history stays unknown. */
export function useObservedWorkerDirectionReport(input: Readonly<{
    workerAddress: SessionAddress | null;
    leadSessionId: string;
    occurrence: WorkerDirectionOccurrenceV1 | null;
}>): 'reported' | null {
    const { workerAddress, leadSessionId, occurrence } = input;
    const leadAddress = normalizeSessionAddress(workerAddress?.serverId, leadSessionId);
    const reportKey = workerAddress && leadAddress && occurrence
        ? workerDirectionReportKey(leadAddress.sessionId, workerAddress.sessionId, occurrence) : null;
    const observedSessionId = reportKey ? leadAddress?.sessionId : undefined;
    const scope = React.useMemo(() => observedSessionId
        ? { sessions: [observedSessionId], sessionMessages: [observedSessionId] } : EMPTY_SCOPE, [observedSessionId]);
    return useStorage(state => reportKey !== null
        && readStoredSessionTranscriptForAddress(state, leadAddress)?.latestWorkerUpdates?.reportedDirections?.has(reportKey)
        ? 'reported' : null, scope);
}
