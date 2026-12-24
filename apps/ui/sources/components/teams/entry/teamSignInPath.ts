import { admitOpaqueInternalReturnPath } from '@/utils/path/routeUtils';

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
