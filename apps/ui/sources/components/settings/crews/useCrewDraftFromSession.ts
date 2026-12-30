import * as React from 'react';
import { readSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import { prepareSessionCrewDraft, readSessionCrewOrigin, readSessionCrewTitle } from '@/components/sessions/work/prepareSessionCrewDraft';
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

/** After a reload the unsaved draft is gone; the address still names its Session, so it is made from that Session again. */
export function useCrewDraftFromSession({ sessionId, scope, api, ready }: Readonly<{
    sessionId: string | null; scope: ServerAccountScope | null; api: Pick<CrewEditorActions, 'get'>; ready: boolean;
}>): Restored {
    const [made, setMade] = React.useState<Readonly<{ draft: OpenedCrewDraft }> | Readonly<{ failure: string }> | null>(null);
    const [attempt, again] = React.useReducer((value: number) => value + 1, 0);
    // Once made, the draft belongs to the person: the Session no longer changes it.
    const wanted = scope && ready && sessionId && !(made && 'draft' in made) ? sessionId : '';
    const hydration = useHydrateSession(wanted, 'crews.draftFromSession', { serverId: scope?.serverId, hydrateMessages: false });
    const session = useSession(wanted, scope?.serverId);
    const loaded = wanted !== '' && hydration.kind === 'available' && session !== null;

    const make = useEventCallback(async (signal: AbortSignal) => {
        if (!scope || !session) return;
        try {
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
    if (wanted && hydration.kind === 'missing') return { status: 'unavailable', title: t('crews.draftUnavailable'),
        ...(hydration.cause === 'not_found' ? { reason: t('errors.sessionNotFound') } : {}), retry: hydration.retry };
    return { status: 'loading' };
}
