import { readSavedSecretTransferSourceV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';

/**
 * Whether an Account Settings document still carries a secret that only its import turns into a Saved Secret (0.2 kept
 * them in the document). Answered from the document alone, so a reader that shows no values can ask it for free.
 */
export function hasLegacySavedSecretSource(settings: Readonly<Record<string, unknown>>): boolean {
    const source = readSavedSecretTransferSourceV1(settings);
    return source.secrets.length > 0 || source.inferenceCredential !== undefined
        || source.legacyChatCredential !== undefined || Boolean(source.legacyVoiceCredentials?.length);
}
