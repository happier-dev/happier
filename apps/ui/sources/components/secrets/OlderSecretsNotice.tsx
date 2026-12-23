import type { SavedSecretUnreadableImportV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import * as React from 'react';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { SavedSecretLegacyImportState } from '@/sync/domains/settings/savedSecretTypes';
import { t } from '@/text';

export type OlderSecretsState = 'importing' | 'failed';

/**
 * Whether secrets an earlier version kept in Account Settings are still on their way into the list. While they are, a
 * list may not call itself empty.
 */
export function readOlderSecretsState(legacyImport: SavedSecretLegacyImportState | null | undefined): OlderSecretsState | null {
    if (legacyImport?.status === 'running') return 'importing';
    // The secrets themselves arrived; only their old history entries still wait to be cleaned.
    return legacyImport?.status === 'pending' && legacyImport.reason !== 'history-pending' ? 'failed' : null;
}

export const NO_UNREADABLE_OLDER_SECRETS: readonly SavedSecretUnreadableImportV1[] = Object.freeze([]);

export function readUnreadableOlderSecrets(legacyImport: SavedSecretLegacyImportState | null | undefined): readonly SavedSecretUnreadableImportV1[] {
    return legacyImport?.status === 'complete' && legacyImport.unreadable ? legacyImport.unreadable : NO_UNREADABLE_OLDER_SECRETS;
}

export function OlderSecretsNotice(props: Readonly<{ state: OlderSecretsState; onRetry?: () => void }>): React.ReactElement {
    return props.state === 'importing' ? (
        <SurfaceStateCard testID="saved-secret-older-importing" size="line" kind="loading"
            title={t('secretsSettings.olderImporting')} accessibilitySemantics="status" />
    ) : (
        <SurfaceStateCard testID="saved-secret-older-failed" size="line" kind="error"
            title={t('secretsSettings.olderImportFailed')} accessibilitySemantics="alert"
            action={props.onRetry ? { label: t('common.retry'), testID: 'saved-secret-older-retry', onPress: props.onRetry } : undefined} />
    );
}
