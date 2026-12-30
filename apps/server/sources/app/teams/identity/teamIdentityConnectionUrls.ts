import { resolveWorkosAdminPortalReturnUrl } from "@happier-dev/protocol/teams";
import { resolveEffectiveWebappBaseUrl } from "@/app/serverUrls/effectiveServerUrls";

export function resolveTeamIdentityConnectionReturnUrl(
    input: Omit<Parameters<typeof resolveWorkosAdminPortalReturnUrl>[0], 'webappBaseUrl'> & { env: NodeJS.ProcessEnv },
): string | null {
    return resolveWorkosAdminPortalReturnUrl({ ...input, webappBaseUrl: resolveEffectiveWebappBaseUrl(input.env) });
}
