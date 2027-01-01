import * as React from 'react';
import { readSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import { prepareSessionCrewDraft, prepareUnsavedCrewCopy, readSessionCrewOrigin, readSessionCrewTitle } from '@/components/sessions/work/prepareSessionCrewDraft';
import { projectRunCrewDraft, runDraftName } from '@/components/workflows/run/projectRunSetup';
import { useRunDraftSource } from '@/components/workflows/run/useRunDraftSource';
import { useHydrateSession } from '@/hooks/session/useHydrateSessionForRoute';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { useSession } from '@/sync/store/hooks';
import { t } from '@/text';
import { getSessionName } from '@/utils/sessions/sessionUtils';

import { isCrewGone, type CrewEditorActions } from './crewEditorActions';
import { createCrewDraftSeed, type OpenedCrewDraft } from './useOpenCrewDraft';

type Restored = Readonly<{ status: 'loading' }> | Readonly<{ status: 'ready'; draft: OpenedCrewDraft }>
    | Readonly<{ status: 'unavailable'; title: string; reason?: string; retry: () => void }>;

/** The unsaved Crew of the Session or Run its address names: after a reload it is made from that Session again. */
export function useCrewDraftFromSource({ sessionId, runId, scope, api, ready }: Readonly<{
    sessionId: string | null; runId: string | null; scope: ServerAccountScope | null; api: Pick<CrewEditorActions, 'get'>; ready: boolean;
}>): Restored {
    const [made, setMade] = React.useState<Readonly<{ draft: OpenedCrewDraft }> | Readonly<{ failure: string }> | null>(null);
    const [attempt, again] = React.useReducer((value: number) => value + 1, 0);
    // Once made, the draft belongs to the person: its source no longer changes it.
    const open = scope && ready && !(made && 'draft' in made);
    const wanted = open && sessionId ? sessionId : '';
    const run = useRunDraftSource(open ? runId : null, scope);
    const hydration = useHydrateSession(wanted, 'crews.draftFromSession', { serverId: scope?.serverId, hydrateMessages: false });
    const session = useSession(wanted, scope?.serverId);
    const loaded = run.detail !== undefined || wanted !== '' && hydration.kind === 'available' && session !== null;

    const make = useEventCallback(async (signal: AbortSignal) => {
        if (!scope) return;
        try {
            if (run.detail) {
                const crew = projectRunCrewDraft(run.detail, scope.accountId);
                const copy = crew && await prepareUnsavedCrewCopy(crew, scope, signal);
                if (signal.aborted) return;
                setMade(copy ? { draft: createCrewDraftSeed(copy.draft, { runId: run.detail.run.id, name: runDraftName(run.detail) }, copy.portability) }
                    : { failure: t('crews.draftUnavailable') });
                return;
            }
            if (!session) return;
            const roles = readSessionRolesV1(readSessionOwnerMetadataView(session));
            const origin = readSessionCrewOrigin(roles);
            const saved = origin ? await api.get(origin.crewId) : null;
            if (saved && !saved.ok && !isCrewGone(saved)) requireActionSuccess(saved);
            if (signal.aborted) return;
            const prepared = await prepareSessionCrewDraft({ session, roles, title: readSessionCrewTitle(session, roles),
                opened: saved?.ok ? saved.value : null, scope, signal });
            if (!prepared || signal.aborted) return;
            setMade({ draft: createCrewDraftSeed(prepared.draft,
                { sessionId: session.id, name: getSessionName(session, scope.serverId) }, prepared.portability) });
        } catch (error) {
            if (!signal.aborted) setMade({ failure: resolveActionExecutionErrorMessage(error, t('crews.loadFailed')) });
        }
    });
    React.useEffect(() => {
        if (!loaded) return;
        const controller = new AbortController();
        void make(controller.signal);
        return () => controller.abort();
    }, [attempt, loaded, make]);

    if (made && 'draft' in made) return { status: 'ready', draft: made.draft };
    if (made) return { status: 'unavailable', title: made.failure, retry: () => { setMade(null); again(); } };
    if (run.failed) return { status: 'unavailable', title: t('crews.draftUnavailable'), retry: run.retry };
    if (wanted && hydration.kind === 'missing') return { status: 'unavailable', title: t('crews.draftUnavailable'),
        ...(hydration.cause === 'not_found' ? { reason: t('errors.sessionNotFound') } : {}), retry: hydration.retry };
    return { status: 'loading' };
}
