import * as React from 'react';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';

import { createCrewEditorActions } from './crewEditorActions';
import { readCrewReferencedDocuments, type CrewReferencedDocument } from './readCrewReferencedDocuments';

type Read = Readonly<{ status: 'loading' | 'ready' | 'failed'; documents: readonly CrewReferencedDocument[] }>;
const LOADING: Read = { status: 'loading', documents: [] };

/** The Roles, Session presets and Crews a saved Crew uses, read only while `crewId` is given. */
export function useCrewReferencedDocuments(scope: ServerAccountScope | null, crewId: string | null): Read & Readonly<{ retry(): void }> {
    const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);
    const [read, setRead] = React.useState<Read>(LOADING);
    React.useEffect(() => {
        setRead(LOADING);
        if (!scope || !crewId) return;
        const request = new AbortController();
        const { signal } = request;
        void (async () => {
            const opened = await createCrewEditorActions((id, input) => scopedHomeActionExecutor(scope)(id, input,
                { surface: 'ui', authority: 'present_user', signal })).get(crewId);
            if (!opened.ok) throw new Error(opened.errorCode);
            const documents = await readCrewReferencedDocuments(scope, opened.value.crew, signal);
            if (!signal.aborted) setRead({ status: 'ready', documents });
        })().catch(() => { if (!signal.aborted) setRead({ status: 'failed', documents: [] }); });
        return () => request.abort();
    }, [scope?.serverId, scope?.accountId, crewId, attempt]);
    return React.useMemo(() => ({ ...read, retry }), [read]);
}
