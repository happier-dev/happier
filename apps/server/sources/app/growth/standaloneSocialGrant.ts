import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { hostedProviderForSecretPurpose, readHostedSocialGrantAccountId, SOCIAL_PLUGIN_ID } from '@happier-dev/plugins-social/scheduled-posts';

/** Whether a Social sign-in stored on its own belongs to the selected Account. The chooser and delivery both ask this. */
export function standaloneSocialGrantBelongsTo(input: Readonly<{
    purpose: string;
    grant: string;
    ref: QualifiedConnectedAccountRef;
}>): boolean {
    return input.ref.service.pluginId === SOCIAL_PLUGIN_ID
        && hostedProviderForSecretPurpose(input.purpose) === input.ref.service.localId
        && readHostedSocialGrantAccountId(input) === input.ref.accountId;
}
