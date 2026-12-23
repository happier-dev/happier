import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import type { ReadableApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';

import { readApiTokenGrantComputerReach, type ApiTokenGrantComputerReach } from '@/components/settings/apiTokens/grant/apiTokenGrantComputerReach';
import { API_TOKEN_READ_ONLY_GRANT_V1, resolveApiTokenGrantDraftIssues, setApiTokenGrantProfile } from '@/components/settings/apiTokens/grant/apiTokenGrantDraft';

/** The three answers the consent sheet offers (lab r4 `a-read`). Limited is a grant of the person's own making. */
export type McpOAuthConsentAccess = 'read_only' | 'full' | 'limited';

/** The saved profile a Limited answer names, when it names one of the person's (Read only is built in). */
export function readMcpOAuthConsentProfileId(limited: ApiTokenGrantV1): string | null {
    const id = limited.approvalProfile?.profileId ?? null;
    return id === READ_ONLY_APPROVAL_PROFILE_ID ? null : id;
}

type McpOAuthConsentAnswer = Readonly<{
    access: McpOAuthConsentAccess;
    limited: ApiTokenGrantV1;
    /** The row behind `limited`'s saved profile once the Home said it can decide here; null until then. */
    profile: ReadableApprovalProfileV1 | null;
}>;

/**
 * Previews the person's draft and supplies the grant when all required choices are ready to submit.
 * A saved profile is bound at the exact revision they saw.
 */
export function resolveMcpOAuthConsentGrant({ access, limited, profile, approve }: McpOAuthConsentAnswer & Readonly<{ approve: boolean }>): Readonly<{
    grant: ApiTokenGrantV1 | null;
    computerReach: ApiTokenGrantComputerReach;
}> {
    let draft: ApiTokenGrantV1;
    if (access === 'full') draft = API_TOKEN_FULL_GRANT_V1;
    else if (access === 'read_only') draft = API_TOKEN_READ_ONLY_GRANT_V1;
    else if (readMcpOAuthConsentProfileId(limited) === null) draft = limited;
    else if (profile) draft = setApiTokenGrantProfile(limited, profile);
    else return { grant: null, computerReach: 'unknown' };

    const computerReach = readApiTokenGrantComputerReach(draft, 'mcp');
    const grant = access === 'limited' && resolveApiTokenGrantDraftIssues(limited).length > 0 ? null : { ...draft, approve };
    return { grant, computerReach };
}
