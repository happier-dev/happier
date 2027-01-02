import { getStorage, selectSessionDisplayNameSource, useSessionDisplayNameProjections, type SessionDisplayNameSource } from '@/sync/domains/state/storage';
import { isSessionContentReadable, readSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';

import { getSessionName, isUntitledSessionName, readSessionOwnTitle, resolveLockedSessionTitle } from './sessionUtils';

function isSessionTitleReadable(source: SessionDisplayNameSource): boolean {
    // Layout-1 owner identity is opened with Account material, independently of
    // the Session DEK. A name in it is readable at once. Without one the title can still
    // wait in the shared content nobody has opened, so the Session isn't called untitled yet.
    return isSessionContentReadable(readSessionContentAvailability(source))
        || (source.metadataLayoutVersion === 1
            && isSessionAccessOwner(source.access, source.accessLevel)
            && readSessionOwnerMetadataView(source) !== null
            && readSessionOwnTitle(source) !== null);
}

/**
 * A session's name as every surface shows it (a tab, a drag preview, a chooser): the session title
 * owner's, locked titles included. One derivation, so a workspace tab and a drag preview
 * cannot name the same session differently.
 */
type SessionDisplayTitleOptions = Readonly<{ fallbackToWorkspace?: boolean }>;

export function sessionDisplayTitle(source: SessionDisplayNameSource, serverId?: string | null, options?: SessionDisplayTitleOptions): string;
export function sessionDisplayTitle(source: SessionDisplayNameSource | null, serverId?: string | null, options?: SessionDisplayTitleOptions): string | null;
export function sessionDisplayTitle(source: SessionDisplayNameSource | null, serverId?: string | null, options?: SessionDisplayTitleOptions): string | null {
    if (!source) return null;
    const title = getSessionName(source, serverId ?? source.serverId, options);
    return isSessionTitleReadable(source) ? title : resolveLockedSessionTitle(source, title);
}

export function sessionListDisplayTitle(
    source: SessionDisplayNameSource,
    serverId?: string | null,
    savedTitle = sessionDisplayTitle(source, serverId, { fallbackToWorkspace: false }),
): string {
    return isUntitledSessionName(savedTitle) ? sessionDisplayTitle(source, serverId) : savedTitle;
}

/** The title of one projected source. A projection's other arguments aren't this title's Home. */
export const projectSessionDisplayTitle = (source: SessionDisplayNameSource | null): string | null => sessionDisplayTitle(source);

/** A source byline may use a title only while its shared or Account-owned title view is readable. */
export function readableSessionDisplayTitle(source: SessionDisplayNameSource | null): string | null {
    return source && isSessionTitleReadable(source) ? sessionDisplayTitle(source) : null;
}

/** A Home-qualified session's name, read once without subscribing (words of a drag verdict). */
export function readSessionDisplayTitle(address: Readonly<{ sessionId: string; serverId?: string | null }>): string | null {
    return sessionDisplayTitle(selectSessionDisplayNameSource(getStorage().getState(), address.sessionId, address.serverId ?? null));
}

/**
 * Live names of Home-qualified sessions, in input order, through one store subscription. Naming a Session asks for
 * the content its title is in, so it doesn't stay unnamed until another surface happens to open it. For the Sessions
 * a surface shows; a whole list that is only searched or added up projects `sessionDisplayTitle` instead.
 */
export function useSessionDisplayTitles(
    addresses: ReadonlyArray<Readonly<{ sessionId: string; serverId?: string | null }>>,
    projectTitle: (source: SessionDisplayNameSource | null) => string | null = projectSessionDisplayTitle,
): readonly (string | null)[] {
    useSessionContentDemand(addresses.flatMap(({ sessionId, serverId }) => sessionId && serverId ? [{ sessionId, serverId }] : []),
        { tag: 'sessions.readTitles', hydrate: 'unsettled', contentDemand: 'list-display' });
    return useSessionDisplayNameProjections(addresses, projectTitle);
}
