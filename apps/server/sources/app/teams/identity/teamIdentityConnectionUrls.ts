import { resolveEffectiveWebappBaseUrl } from "@/app/serverUrls/effectiveServerUrls";

export function resolveTeamIdentityConnectionReturnUrl(input: Readonly<{
    env: NodeJS.ProcessEnv;
    homeServerIdentityId: string;
    teamId: string | null;
    connectionId: string;
    directory?: Readonly<{ sourceId?: string }>;
    purpose?: 'workos_admin_portal';
}>): string | null {
    const url = new URL(resolveEffectiveWebappBaseUrl(input.env));
    if (url.protocol !== "https:") return null;
    const prefix = url.pathname.replace(/\/+$/, "");
    const home = encodeURIComponent(input.homeServerIdentityId);
    if (input.teamId === null) {
        url.pathname = `${prefix}/settings/home/${home}/sign-in-providers/connections/${encodeURIComponent(input.connectionId)}`;
    } else {
        const authentication = `${prefix}/settings/teams/${home}/${encodeURIComponent(input.teamId)}/authentication`;
        const sourceId = input.directory?.sourceId;
        url.pathname = input.directory
            ? `${authentication}/directory${sourceId === undefined ? "" : `/${encodeURIComponent(sourceId)}`}`
            : `${authentication}/${encodeURIComponent(input.connectionId)}`;
    }
    url.search = "";
    if (input.purpose) url.searchParams.set('purpose', input.purpose);
    url.hash = "";
    return url.toString();
}
