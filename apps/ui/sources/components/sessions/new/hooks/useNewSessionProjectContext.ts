import type { NewSessionDraft } from '@/sync/domains/state/persistence';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { NewSessionData } from '@/utils/sessions/tempDataStore';
import { useProjectSessionDefaultsSelectionForOrigin } from '@/hooks/projects/useProjectSessionDefaults';

/** The Project a draft starts in: the one it was opened with, else its checkout's, else the one it saved. `null` is no Project. */
export function useNewSessionProjectContext(supplied: NewSessionData['projectContext'],
    draft: Pick<NewSessionDraft, 'authoringOrigin' | 'projectContext'> | null, scope: ServerAccountScope | null): NewSessionData['projectContext'] {
    const origin = useProjectSessionDefaultsSelectionForOrigin(supplied === undefined ? draft?.authoringOrigin : undefined, scope);
    return supplied !== undefined ? supplied : origin ?? draft?.projectContext;
}
