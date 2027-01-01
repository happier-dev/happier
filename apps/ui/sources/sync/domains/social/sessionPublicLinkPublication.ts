import type { SessionPublicLinkSettingsV1 } from '@happier-dev/protocol/sessions/access/sessionAccessActionsV1';

/**
 * The canonical publication projection plus the bearer this device generated.
 *
 * The Home stores only the bearer's hash and never returns it, so the
 * generating device is the one place a usable link can be assembled. Every
 * other field is the Protocol-owned public projection; this module adds no
 * second shape for publication settings.
 */
export type SessionPublicLinkPublication = SessionPublicLinkSettingsV1 & Readonly<{
    token: string | null;
    /** Current viewer link, kept solely by the generating host. */
    publicUrl?: string | null;
}>;

export type SessionPublicLinkReadOutcome =
    | Readonly<{ ok: true; publication: SessionPublicLinkSettingsV1 | null }>
    | Readonly<{ ok: false }>;

/**
 * A failed read preserves the last known publication rather than flashing an
 * empty link. A successful read keeps the local bearer when the Home still
 * reports the same address.
 */
export function mergeSessionPublicLinkWithCachedBearer(params: Readonly<{
    previousPublication: SessionPublicLinkPublication | null;
    cachedToken: string | null;
    outcome: SessionPublicLinkReadOutcome;
}>): Readonly<{ publication: SessionPublicLinkPublication | null; cachedToken: string | null }> {
    if (!params.outcome.ok) {
        return { publication: params.previousPublication, cachedToken: params.cachedToken };
    }
    if (!params.outcome.publication) {
        return { publication: null, cachedToken: null };
    }
    const previous = params.previousPublication;
    const refreshed = params.outcome.publication;
    if (previous !== null
        && refreshed.addressRevision !== undefined
        && previous.id === refreshed.id
        && previous.keyDerivation === refreshed.keyDerivation
        && previous.viewerOrigin === refreshed.viewerOrigin
        && previous.addressRevision === refreshed.addressRevision) {
        return {
            publication: { ...refreshed, token: params.cachedToken, ...(previous.publicUrl ? { publicUrl: previous.publicUrl } : {}) },
            cachedToken: params.cachedToken,
        };
    }
    return {
        publication: { ...refreshed, token: null },
        cachedToken: null,
    };
}
