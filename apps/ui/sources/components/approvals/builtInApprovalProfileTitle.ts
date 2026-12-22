import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, getBuiltInApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { t } from '@/text';

/**
 * The one name a person reads for a built-in approval profile, in their language, on every screen.
 * Agents, the CLI and MCP keep the id and the Protocol's English name. Null for any id that is not built in.
 */
export function builtInApprovalProfileTitle(id: string | null | undefined): string | null {
    const profile = getBuiltInApprovalProfileV1(id);
    if (!profile) return null;
    if (profile.id === READ_ONLY_APPROVAL_PROFILE_ID) return t('settingsApiTokens.detail.readOnlyActions');
    if (profile.id === EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID) return t('approvalProfilePage.externalRestrictedTitle');
    return profile.name;
}
