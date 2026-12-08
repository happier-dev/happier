import { t } from '@/text';

/**
 * A saved account's line in the Connect sheet's list: a signed-out account asks to be signed in again; a connected one
 * names who it is and how many agents use it (the Connected services index's `usedByByAccountId`), the count left out
 * when nothing uses it.
 */
export function describeConnectSheetSavedAccount(input: Readonly<{
    signedOut: boolean;
    identityLabel?: string | null;
    usedByCount: number;
}>): string | undefined {
    if (input.signedOut) return t('connectedServicesSetup.savedSignInAgain');
    const parts = [
        input.identityLabel || null,
        input.usedByCount > 0 ? t('connectedServicesSetup.savedUsedBy', { count: input.usedByCount }) : null,
    ].filter((part): part is string => part !== null);
    return parts.length > 0 ? parts.join(' · ') : undefined;
}
