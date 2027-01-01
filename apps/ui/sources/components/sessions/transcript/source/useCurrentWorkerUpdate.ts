import * as React from 'react';
import type { Message } from '@happier-dev/session-core/messages';
import type { WorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';

import { useStorage } from '@/sync/domains/state/storage';
import type { StorageState } from '@/sync/store/types';
import { readStoredSessionTranscriptForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { buildLatestWorkerUpdates } from '@/sync/store/latestWorkerUpdates';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useSessionTranscriptSource } from './SessionTranscriptSourceContext';

const EMPTY_WORKER_UPDATE_SCOPE = Object.freeze({});

type ReadNotice = (messageId: string, message: Message | undefined) => boolean;

/** Reads the latest notice of one worker in this exact transcript. A null worker reads nothing; `read` must be stable. */
function useLatestWorkerNotice(workerKind: WorkerUpdateV1['workerKind'], workerId: string | null, read: ReadNotice): boolean {
    const source = useSessionTranscriptSource();
    if (source.kind !== 'app') {
        const ids = source.useMessageIdsOldestFirst();
        const byId = source.useMessagesById();
        if (workerId === null) return false;
        const latest = buildLatestWorkerUpdates(ids.flatMap(id => byId[id] ? [byId[id]] : []))[workerKind]?.[workerId];
        return latest !== undefined && read(latest.messageId, byId[latest.messageId]);
    }
    const activeServerId = useActiveServerSnapshot(Boolean(source.serverId)).serverId;
    const normalizedSessionId = normalizeSessionAddress(source.serverId, source.sessionId)?.sessionId ?? '';
    const subscriptionScope = React.useMemo(
        () => (workerId === null || !normalizedSessionId
            ? EMPTY_WORKER_UPDATE_SCOPE
            : { sessions: [normalizedSessionId] as const, sessionMessages: [normalizedSessionId] as const }),
        [workerId, normalizedSessionId],
    );
    const selector = React.useMemo(() => {
        const address = normalizeSessionAddress(source.serverId, source.sessionId);
        return (state: StorageState) => {
            if (workerId === null) return false;
            const transcript = readStoredSessionTranscriptForAddress(state, address, { activeServerId });
            const latest = transcript?.latestWorkerUpdates?.[workerKind]?.[workerId];
            return latest !== undefined && read(latest.messageId, transcript?.messagesById[latest.messageId]);
        };
    }, [source, activeServerId, workerId, workerKind, read]);
    return useStorage(selector, subscriptionScope);
}

/** Historical notices keep their result; only the latest notice in this exact transcript owns live answers. A null message reads nothing. */
export function useCurrentWorkerUpdate(update: WorkerUpdateV1, messageId: string | null, serverId: string | null | undefined): boolean {
    const source = useSessionTranscriptSource();
    const history = source.history.useState();
    const sameHome = areServerProfileIdentifiersEquivalent(source.serverId, serverId);
    const read = React.useCallback<ReadNotice>(latestMessageId => latestMessageId === messageId, [messageId]);
    const current = useLatestWorkerNotice(update.workerKind, messageId === null ? null : update.workerId, read);
    return sameHome && !history.hasNewer && current;
}

const carriesReport: ReadNotice = (_messageId, message) => message?.kind === 'agent-event'
    && message.event.type === 'worker-update' && message.event.update.ownerState === 'succeeded' && Boolean(message.event.update.result?.trim());

/** Whether the Run's latest notice in this transcript shows the report itself, where the Run came back. */
export function useReturnedRunReport(runId: string): boolean {
    return useLatestWorkerNotice('execution_run', runId, carriesReport);
}
