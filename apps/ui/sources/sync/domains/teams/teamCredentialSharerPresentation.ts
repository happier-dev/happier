import type { TeamCredentialApprovalSource } from '@happier-dev/protocol/actions/specs/teamCredentialApproval';
import { t } from '@/text';

/** Who shared a credential, where the Home disclosed it. */
export function resourceSharerLabel(resource: Readonly<{ sourceOwnerDisplayName: string | null }>): string | null {
    const name = resource.sourceOwnerDisplayName?.trim();
    return name ? t('session.sharing.sharedBy', { name }) : null;
}

export function connectedAccountActionOptionLabel(option: Readonly<{
    label: string;
    sourceOwnerDisplayName?: string | null;
}>): string {
    const sharer = resourceSharerLabel({ sourceOwnerDisplayName: option.sourceOwnerDisplayName ?? null });
    return sharer ? `${option.label} · ${sharer}` : option.label;
}

export function credentialShareApprovalLabel(source: TeamCredentialApprovalSource): string {
    return source.teamId === null
        ? t('session.sharing.sharedBy', { name: source.teamName })
        : t('actionConfirmations.spawnTeamCredentialSource', { team: source.teamName, account: source.accountName });
}
