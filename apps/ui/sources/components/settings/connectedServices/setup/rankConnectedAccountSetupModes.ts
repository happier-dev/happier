import type { ConnectedServiceCredentialKind } from '@happier-dev/protocol/connect/connectedServiceCredentialKind';
import type { PluginConnectedAccountAuthenticationModeV2 } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';

type RankableMode = Pick<PluginConnectedAccountAuthenticationModeV2, 'id' | 'kind'>;

/** The ways that make a credential the use accepts (an Agent's cloud takes a pasted key, not a sign-in); all of them when none would be left. */
export function filterConnectedAccountSetupModesByKind<M extends RankableMode & Readonly<{ credentialOrigin?: string; credentialKind?: ConnectedServiceCredentialKind }>>(
    modes: readonly M[],
    credentialKinds: readonly ConnectedServiceCredentialKind[] | undefined,
): readonly M[] {
    if (!credentialKinds?.length) return modes;
    const fitting = modes.filter(mode =>
        credentialKinds.includes(mode.credentialKind
            ?? (mode.kind === 'manual' && mode.credentialOrigin !== 'native_import' ? 'token' : 'oauth')));
    return fitting.length > 0 ? fitting : modes;
}

/** A code works from any device and needs nothing pasted back; a browser sign-in next; a pasted key last. */
const KIND_RANK: Readonly<Record<string, number>> = {
    oauthDeviceCode: 0,
    oauthAuthorizationCode: 1,
    manual: 2,
};

/**
 * The ways to sign in to a service in the order the setup panel offers them (lab A2/A3): the first
 * is selected by default and marked recommended when there is a choice. Issuing a device code still
 * requires the person's explicit action. Ranked by what the way asks of
 * the person, never by service or mode id; the declared order breaks ties.
 */
export function rankConnectedAccountSetupModes<M extends RankableMode>(
    modes: readonly M[],
    /** The method the caller's use needs (a repository's previews: the service's declared default), led and recommended. */
    leadModeId?: string | null,
): readonly Readonly<{ mode: M; recommended: boolean }>[] {
    const ranked = modes
        .map((mode, index) => ({ mode, index, rank: mode.id === leadModeId ? -1 : KIND_RANK[mode.kind] ?? 3 }))
        .sort((left, right) => left.rank - right.rank || left.index - right.index);
    return ranked.map((entry, position) => ({
        mode: entry.mode,
        recommended: position === 0 && modes.length > 1,
    }));
}

/**
 * The method that leads. A sign-in that first needs the person's own OAuth client doesn't lead while another method
 * can start at once: the service's declared default does, else the next in rank.
 */
export function resolveConnectedAccountLeadModeId<M extends RankableMode>(modes: readonly M[], leadModeId: string | null,
    defaultModeId: string | null, needsOwnClient: (mode: M) => boolean): string | null {
    const lead = resolveConnectedAccountSetupMode(modes, null, leadModeId);
    if (!lead || !needsOwnClient(lead)) return leadModeId;
    return resolveConnectedAccountSetupMode(modes.filter(mode => !needsOwnClient(mode)), null, defaultModeId)?.id ?? leadModeId;
}

export function resolveConnectedAccountSetupMode<M extends RankableMode>(modes: readonly M[], selectedId?: string | null,
    leadModeId?: string | null): M | null {
    return modes.find(mode => mode.id === selectedId) ?? rankConnectedAccountSetupModes(modes, leadModeId)[0]?.mode ?? null;
}
