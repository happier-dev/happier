import type { CapturedAccountSettingsRequest } from '@/sync/api/account/accountSettingsRequest';
import { rethrowHomeDomainReadRefusal } from '@/sync/api/home/homeDomainHttpFailure';
import type { AccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { readRemoteHostCatalogRow } from '@/sync/api/account/apiRemoteHostCatalog';
import { readNotificationChannelCatalogRowInContext } from '@/sync/api/account/apiNotificationChannelCatalog';
import { apiReadConnectedPresentationRow, apiReadConnectedAcknowledgementsRow } from '@/sync/api/account/apiConnectedMetadataCatalog';
import { createAccountScopedStoredContentHistoryReader } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { REMOTE_HOST_ACCOUNT_CIPHER_KIND_V1, openRemoteHostCatalogContentV1 } from '@happier-dev/protocol/remoteHosts/remoteHostRecordV1';
import { NOTIFICATION_CHANNELS_CIPHER_KIND_V1, openNotificationChannelCatalogContentV1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { CONNECTED_PRESENTATION_ACCOUNT_CIPHER_KIND_V1, CONNECTED_ACKNOWLEDGEMENTS_ACCOUNT_CIPHER_KIND_V1, openConnectedPresentationContentV1, openConnectedAcknowledgementsContentV1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import type { AccountEncryptionEntityCatalogMigrationCandidates } from './buildAccountEncryptionEntityCatalogDirectives';

/** Raw conversion reads borrow the initiating Home lifetime and never admit a source transfer. */
export async function fetchAccountEncryptionEntityCatalogMigrationCandidates(input: Readonly<{
  storage: AccountScopedStorageContext;
  capturedRequest: Pick<CapturedAccountSettingsRequest, 'request' | 'isCurrent'>;
}>): Promise<AccountEncryptionEntityCatalogMigrationCandidates> {
  if (!input.capturedRequest.isCurrent()) throw new Error('Account catalog migration scope is retired');
  const [remoteHosts, notificationChannels, connectedPresentation, connectedAcknowledgements] = await Promise.all([
    readRemoteHostCatalogRow(input.capturedRequest),
    readNotificationChannelCatalogRowInContext(input.capturedRequest),
    apiReadConnectedPresentationRow(input.capturedRequest),
    apiReadConnectedAcknowledgementsRow(input.capturedRequest),
  ]).catch(rethrowHomeDomainReadRefusal);
  if (!input.capturedRequest.isCurrent()) throw new Error('Account catalog migration scope is retired');
  if (remoteHosts.status !== 'present' && remoteHosts.status !== 'deleted' && remoteHosts.status !== 'absent') {
    throw new Error('Remote host migration census is unavailable');
  }
  if (notificationChannels.status !== 'present' && notificationChannels.status !== 'deleted' && notificationChannels.status !== 'absent') {
    throw new Error('Notification channel migration census is unavailable');
  }
  if (connectedPresentation.status !== 'present' && connectedPresentation.status !== 'deleted' && connectedPresentation.status !== 'absent') {
    throw new Error('Connected presentation migration census is unavailable');
  }
  if (connectedAcknowledgements.status !== 'present' && connectedAcknowledgements.status !== 'deleted' && connectedAcknowledgements.status !== 'absent') {
    throw new Error('Connected acknowledgement migration census is unavailable');
  }
  const { mode, material, readPredecessorHistory } = input.storage;
  const history = createAccountScopedStoredContentHistoryReader(readPredecessorHistory);
  try {
    return {
      ...(remoteHosts.status === 'absent' ? {} : { remoteHosts: { revision: remoteHosts.revision,
        opened: remoteHosts.status === 'deleted' ? null : await history.open({ kind: REMOTE_HOST_ACCOUNT_CIPHER_KIND_V1, mode, content: remoteHosts.content },
          predecessorHistory => openRemoteHostCatalogContentV1({ mode, material, content: remoteHosts.content, predecessorHistory })) } }),
      ...(notificationChannels.status === 'absent' ? {} : { notificationChannels: { revision: notificationChannels.revision,
        opened: notificationChannels.status === 'deleted' ? null : await history.open({ kind: NOTIFICATION_CHANNELS_CIPHER_KIND_V1, mode, content: notificationChannels.content },
          predecessorHistory => openNotificationChannelCatalogContentV1({ mode, material, content: notificationChannels.content, predecessorHistory })) } }),
      ...(connectedPresentation.status === 'absent' ? {} : { connectedPresentation: { revision: connectedPresentation.revision,
        opened: connectedPresentation.status === 'deleted' ? null : await history.open({ kind: CONNECTED_PRESENTATION_ACCOUNT_CIPHER_KIND_V1, mode, content: connectedPresentation.content },
          predecessorHistory => openConnectedPresentationContentV1({ mode, material, content: connectedPresentation.content, predecessorHistory })) } }),
      ...(connectedAcknowledgements.status === 'absent' ? {} : { connectedAcknowledgements: { revision: connectedAcknowledgements.revision,
        opened: connectedAcknowledgements.status === 'deleted' ? null : await history.open({ kind: CONNECTED_ACKNOWLEDGEMENTS_ACCOUNT_CIPHER_KIND_V1, mode, content: connectedAcknowledgements.content },
          predecessorHistory => openConnectedAcknowledgementsContentV1({ mode, material, content: connectedAcknowledgements.content, predecessorHistory })) } }),
    };
  } finally { history.dispose(); }
}
