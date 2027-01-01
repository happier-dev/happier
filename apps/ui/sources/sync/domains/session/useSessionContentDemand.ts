import * as React from 'react';

import { isSessionContentUnsettled as isSessionRowContentUnsettled, readSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { hasCurrentSessionListDisplayMetadata, hasNewerObservedSessionMetadata } from '@/sync/domains/session/sessionDocumentAdmission';
import { retainVisibleSessionListSurfaces, type SessionListContentDemand } from '@/sync/domains/session/sessionSurfaceVisibility';
import { readRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import { sync } from '@/sync/sync';
import { fireAndForget } from '@/utils/system/fireAndForget';

/**
 * Whether a Session's content is still waiting for a decision: an encrypted row no decryption owner
 * has settled yet (neither readable nor blocked). Surfaces reading shared display fields also need
 * evidence that the shared display was opened at the latest observed revision.
 */
function isSessionContentUnsettled(
    address: SessionAddress,
    demand: SessionListContentDemand,
    requireSharedDisplay = false,
): boolean {
    const row = readSessionListRowForServerId(
        readRegisteredStorageState()?.sessionListRowsByServerId, address.serverId, address.sessionId,
    );
    if (row === null || isSessionRowContentUnsettled(row)) return true;
    if (demand !== 'list-display' || readSessionContentAvailability(row) !== 'ready') return false;
    return row.metadata === null || (requireSharedDisplay
        && (!hasCurrentSessionListDisplayMetadata(row) || hasNewerObservedSessionMetadata(row)));
}

/**
 * The same demand for Sessions a result names before it is shown (a transcript hit is titled by its Session):
 * the ones this device has not decided are retained as displayed, read once together, and released.
 */
export async function demandSessionListContent(addresses: readonly SessionAddress[]): Promise<void> {
    const undecided = addresses.filter(address => isSessionContentUnsettled(address, 'list-display'));
    if (undecided.length === 0) return;
    const release = retainVisibleSessionListSurfaces(undecided, 'list-display');
    try { await sync.hydrateSessionListRows(undecided, { contentDemand: 'list-display' }); } finally { release(); }
}

/**
 * The one owner of "a surface that shows a Session demands its content". A Session shown anywhere
 * outside its own page names itself from encrypted content, and an encrypted row nobody has decided is
 * only unsettled, not locked: without this demand it reads as "Encrypted session" until some other
 * surface happens to hydrate it. Every such surface passes the Sessions it shows right now; this retains
 * them as visible, hydrates the ones that entered the demand, and releases them when the surface
 * hides, unmounts or its Home scope resets.
 *
 * - `viewport` hydrates every Session that enters (a scrolling list refreshes each row it reveals).
 * - `unsettled` hydrates only entered Sessions whose content is still undecided.
 */
export function useSessionContentDemand(
    addresses: readonly SessionAddress[],
    options: Readonly<{
        tag: string;
        hydrate: 'viewport' | 'unsettled';
        /** Naming chrome needs the admitted display row, without a full Session carrier. */
        contentDemand?: SessionListContentDemand;
        /** A list-display surface reads shared fields beyond an Account-owned name. */
        requireSharedDisplay?: boolean;
        /** The surface is not showing its Sessions (inactive pane): nothing is demanded. */
        active?: boolean;
        /** Defer new reads during a scroll while keeping currently visible rows registered. */
        pauseHydration?: boolean;
        /** A server-scope reset releases every retained row; re-entry then hydrates again. */
        resetVersion?: number;
        /** Reports completion of this entry's acquisition, including a settled refusal. */
        onSettled?: () => void;
        /** A visible result row also consumes its selected Turn's final reply. */
        resultTurnId?: string;
    }>,
): React.RefObject<Promise<void> | null> {
    const pending = React.useRef<Promise<void> | null>(null);
    const { tag, hydrate, active = true, pauseHydration = false, resetVersion = 0, onSettled, resultTurnId } = options;
    const contentDemand = resultTurnId ? 'session' : options.contentDemand ?? 'session';
    const requireSharedDisplay = contentDemand === 'list-display' && options.requireSharedDisplay === true;
    const previous = React.useRef<Readonly<{ keys: ReadonlySet<string>; resetVersion: number }>>({ keys: new Set(), resetVersion });
    // Callers rebuild their arrays freely; the demand follows the Sessions, not the array identity.
    const demandKey = (address: SessionAddress) => JSON.stringify([sessionAddressKey(address), resultTurnId, contentDemand, requireSharedDisplay]);
    const identity = addresses.map(demandKey).join('\u0000');
    React.useEffect(() => {
        if (!active || addresses.length === 0) return;
        return retainVisibleSessionListSurfaces(addresses, contentDemand);
        // The addresses are fully described by their identity key.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [identity, active, resetVersion, contentDemand]);
    React.useEffect(() => {
        const demanded = active ? addresses : [];
        const earlier = previous.current.resetVersion === resetVersion ? previous.current.keys : new Set<string>();
        const keys = new Set(demanded.map(demandKey));
        if (pauseHydration) {
            // Retire keys that left the viewport, but leave pending entries eligible at settle.
            for (const key of keys) if (!earlier.has(key)) keys.delete(key);
        }
        previous.current = { keys, resetVersion };
        if (pauseHydration || demanded.length === 0) return;
        const entered = demanded.filter(address => !earlier.has(demandKey(address)));
        const toHydrate = hydrate === 'unsettled' && !resultTurnId
            ? entered.filter(address => isSessionContentUnsettled(address, contentDemand, requireSharedDisplay))
            : entered;
        let current = true;
        const settled = () => { if (current) onSettled?.(); };
        if (toHydrate.length > 0) {
            const acquisition = (resultTurnId
            ? sync.hydrateSessionListRows(toHydrate, { resultTurnId })
            : contentDemand === 'list-display'
                ? sync.hydrateSessionListRows(toHydrate, { contentDemand })
                : sync.hydrateSessionListRows(toHydrate)).finally(settled);
            pending.current = acquisition;
            fireAndForget(acquisition, { tag });
        } else settled();
        return () => { current = false; };
        // The addresses are fully described by their identity key.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [identity, active, pauseHydration, resetVersion, hydrate, contentDemand, requireSharedDisplay, tag, onSettled]);
    return pending;
}
