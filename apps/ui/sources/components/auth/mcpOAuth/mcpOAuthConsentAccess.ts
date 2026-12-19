import { isReadOnlyProfileActionDefinitionV1 } from '@happier-dev/protocol/actions/actionReadOnlyProfile';
import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import type { ReadableApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import {
    API_TOKEN_FULL_GRANT_V1,
    materializeApiTokenApprovalProfileGrantV1,
    type ApiTokenGrantV1,
} from '@happier-dev/protocol/auth/apiTokenGrant';

/** The three answers the consent sheet offers (lab r4 `a-read`). Limited binds one of the person's saved profiles. */
export type McpOAuthConsentAccess = 'read_only' | 'full' | 'limited';

/**
 * The grant the sheet submits for an answer. Read only binds the built-in profile, Full is the full grant (Account
 * settings still apply at Home), and Limited attaches the chosen profile at the exact revision the person saw.
 * Returns null while Limited has no profile, so Connect can't submit an empty choice.
 */
export function buildMcpOAuthConsentGrant(input: Readonly<{
    access: McpOAuthConsentAccess;
    profile: ReadableApprovalProfileV1 | null;
    approve: boolean;
}>): ApiTokenGrantV1 | null {
    const base = input.access === 'full'
        ? API_TOKEN_FULL_GRANT_V1
        : input.access === 'read_only'
            ? { ...API_TOKEN_FULL_GRANT_V1, approvalProfile: { profileId: READ_ONLY_APPROVAL_PROFILE_ID } }
            : input.profile ? materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, input.profile) : null;
    return base ? { ...base, approve: input.approve } : null;
}

/**
 * Whether the answer lets the assistant run commands or read files on the person's computer, where their Happier
 * sign-in and transcripts are stored (owner decision 14 December). Full does and Read only doesn't. A profile does
 * unless everything else is off and each Action it lists is one the Read only rule admits (the Read only owner's
 * predicate). An Action the catalog doesn't know, such as a plugin's, counts as reaching: the line errs towards saying it.
 */
export function mcpOAuthConsentReachesComputer(access: McpOAuthConsentAccess, profile: ReadableApprovalProfileV1 | null): boolean {
    if (access === 'full') return true;
    if (access === 'read_only' || !profile) return false;
    if (profile.profile.unlistedDefault !== 'off') return true;
    return Object.entries(profile.profile.actions ?? {}).some(([id, row]) => {
        if (row.enabled === false) return false;
        const spec = findActionSpec(id);
        return !spec || !isReadOnlyProfileActionDefinitionV1(spec, true);
    });
}
