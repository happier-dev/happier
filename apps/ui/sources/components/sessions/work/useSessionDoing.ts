import * as React from 'react';

import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useStorage } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { bindSessionRelationRecordReader } from './reportSubtree';
import { toWorkReportSessionSource } from './sessionWorkSources';
import { readSessionWorkSteps } from './workProjection';

/** What a Session's Work card says of who works: what it waits for, else the step it is at; null while nobody says so. */
export function useSessionDoing(session: SessionAddress | null): string | null {
    const serverId = session?.serverId ?? null;
    const sessionId = session?.sessionId ?? null;
    const generation = useServerProfilesGeneration(session !== null);
    const scope = React.useMemo(() => ({
        sessions: sessionId === null ? [] : [sessionId],
        sessionListRowsByServerId: serverId === null ? [] : resolveSessionListHomeSubscriptionKeys(serverId),
    }), [generation, serverId, sessionId]);
    return useStorage((state) => {
        const record = serverId === null || sessionId === null ? undefined
            : bindSessionRelationRecordReader(state.sessions, serverId, state.sessionListRowsByServerId)(sessionId);
        if (!record) return null;
        const source = toWorkReportSessionSource(record, Date.now());
        const steps = readSessionWorkSteps(source);
        return source.activity ?? (steps ? t('stepIn.step', steps) : null);
    }, scope);
}
