import { TeamSignInDraftIntentSchema, type TeamSignInDraftIntent } from '@/components/sessions/access/teamSignInDraftIntent';
import { admitOpaqueInternalReturnPath } from '@/utils/path/routeUtils';
import { getTempData, peekTempData, storeTempData } from '@/utils/sessions/tempDataStore';

/**
 * The URL that returns to this exact page after an external round trip.
 *
 * The caller's own carrier is preserved verbatim rather than rewritten to the
 * resolved profile id, so a link opened on a device that later adopts the Home
 * still returns to the Home the link named.
 */
export function teamSignInReturnPath(params: Readonly<{
    teamId: string;
    carrier?: string | null;
    serverId?: string | null;
    postAuthInvitation?: boolean;
    /**
     * The in-app page that asked this member to meet the Team's sign-in rule. Only an in-app path is carried
     * (never an address or another origin); it is where a successful sign-in returns.
     */
    returnTo?: string | null;
}>): `/teams/${string}/sign-in` | `/teams/${string}/sign-in?${string}` {
    const query = new URLSearchParams();
    const carrier = String(params.carrier ?? '').trim();
    const serverId = String(params.serverId ?? '').trim();
    const returnTo = admitOpaqueInternalReturnPath(params.returnTo);
    if (carrier) query.set('target', carrier);
    if (serverId) query.set('serverId', serverId);
    if (params.postAuthInvitation) query.set('postAuthInvitation', '1');
    if (returnTo) query.set('returnTo', returnTo);
    const search = query.toString();
    const pathname: `/teams/${string}/sign-in` = `/teams/${encodeURIComponent(params.teamId)}/sign-in`;
    return search ? `${pathname}?${search}` : pathname;
}

type TeamSignInContinuationOrigin = Readonly<{ returnTo?: string; draftIntent?: TeamSignInDraftIntent }>;

function readDraftIntentAddress(returnTo: string) {
    const route = new URL(returnTo, 'https://app.invalid');
    const intentId = route.searchParams.get('teamSignInIntentId');
    return route.pathname === '/new' && intentId ? { route, intentId } : null;
}

export function matchesTeamSignInDraftIntent(returnTo: string, teamId: string, intent: TeamSignInDraftIntent): boolean {
    const address = readDraftIntentAddress(returnTo);
    return address !== null && intent.teamId === teamId
        && address.route.searchParams.get('draftId') === intent.draftId
        && address.route.searchParams.get('draftServerId') === intent.draftScope.serverId
        && address.route.searchParams.get('draftAccountId') === intent.draftScope.accountId
        && address.route.searchParams.get('spawnServerId') === intent.scope.serverId;
}

/** Carry the originating path and, for a draft, the admitted choice behind its one-use key. */
export function readTeamSignInContinuationOrigin(teamId: string, entryPath: string): TeamSignInContinuationOrigin {
    const admitted = admitOpaqueInternalReturnPath(entryPath);
    if (!admitted) return {};
    const entry = new URL(admitted, 'https://app.invalid');
    if (entry.pathname !== teamSignInReturnPath({ teamId })) return {};
    const returnTo = admitOpaqueInternalReturnPath(entry.searchParams.get('returnTo'));
    if (!returnTo) return {};
    const address = readDraftIntentAddress(returnTo);
    if (!address) return { returnTo };
    const draftIntent = TeamSignInDraftIntentSchema.safeParse(peekTempData<unknown>(address.intentId));
    return draftIntent.success && matchesTeamSignInDraftIntent(returnTo, teamId, draftIntent.data)
        ? { returnTo, draftIntent: draftIntent.data }
        : { returnTo };
}

/** A successful callback transfers the stored choice to the draft's existing one-use reader. */
export function completeTeamSignInBrowserReturn(continuation: TeamSignInContinuationOrigin & Readonly<{
    teamId: string;
    homeServerIdentityId: string;
}>, options: Readonly<{ postAuthInvitation: boolean; transferDraftIntent: boolean }>) {
    let returnTo = continuation.returnTo;
    if (returnTo && continuation.draftIntent && options.transferDraftIntent) {
        const address = readDraftIntentAddress(returnTo);
        if (address) {
            getTempData(address.intentId);
            address.route.searchParams.set('teamSignInIntentId', storeTempData(continuation.draftIntent));
            returnTo = address.route.pathname + address.route.search + address.route.hash;
        }
    }
    return teamSignInReturnPath({
        teamId: continuation.teamId, carrier: continuation.homeServerIdentityId,
        postAuthInvitation: options.postAuthInvitation, returnTo,
    });
}
