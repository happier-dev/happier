import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, getBuiltInApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { ASK_ME_APPROVAL_PROFILE_ID, parseApprovalProfileIdV1, READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { t } from '@/text';

/**
 * The one name a person reads for a built-in approval profile, in their language, on every screen.
 * Agents, the CLI and MCP keep the id and the Protocol's English name. Null for any id that is not built in.
 */
export function builtInApprovalProfileTitle(id: string | null | undefined): string | null {
    const profile = getBuiltInApprovalProfileV1(id);
    if (!profile) return null;
    if (profile.id === ASK_ME_APPROVAL_PROFILE_ID) return t('leveledSettings.involvement.ask');
    if (profile.id === READ_ONLY_APPROVAL_PROFILE_ID) return withAskMeTitle(id, t('settingsApiTokens.detail.readOnlyActions'));
    if (profile.id === EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID) return withAskMeTitle(id, t('approvalProfilePage.externalRestrictedTitle'));
    return withAskMeTitle(id, profile.name);
}

/** What a reference is called: a built-in name, or its saved profile's among the readable ones. */
export function approvalProfileTitle(id: string | null | undefined, profiles: readonly Readonly<{ id: string; name: string }>[]): string | undefined {
    const savedId = parseApprovalProfileIdV1(id).profileId;
    return builtInApprovalProfileTitle(id) ?? withAskMeTitle(id, profiles.find(profile => profile.id === savedId)?.name);
}

/** The name of the profile a reference holds, led by Ask me where that is on top of it. */
export function withAskMeTitle<T extends string | null | undefined>(id: string | null | undefined, name: T): T | string {
    const { profileId, askMe } = parseApprovalProfileIdV1(id);
    return name && askMe && profileId !== null ? `${builtInApprovalProfileTitle(ASK_ME_APPROVAL_PROFILE_ID)} · ${name}` : name;
}
