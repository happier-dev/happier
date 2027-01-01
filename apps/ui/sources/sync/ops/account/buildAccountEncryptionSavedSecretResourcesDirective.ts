import { AccountEncryptionMigrationItemReadError } from './accountEncryptionMigrationItemReadError';
import type { SavedSecretResourceEnvelopeCensusRecipientV1, SavedSecretResourceMaterialV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import {
  openSavedSecretResourceStoredContentV1,
  sealSavedSecretResourceRecipientEnvelopesV1,
  sealSavedSecretResourceStoredContentV1,
} from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import type { AccountEncryptionMigrateSavedSecretResourcesDirectiveV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { createResourceRecipientVerificationPassV1, sealAccountRecipientDataKey, type VerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

import { HOME_READABLE_ITEM_RECIPIENTS_V1 } from '@happier-dev/protocol/teams/itemShareRecordV1';

import { getRandomBytes } from '@/platform/cryptoRandom';

type HealthyMaterial = Extract<
  SavedSecretResourceMaterialV1,
  { resourceId: string }
>;

export function isOwnedSavedSecretInSourceMode(
  row: SavedSecretResourceMaterialV1,
  fromMode: 'plain' | 'e2ee',
): row is HealthyMaterial {
  return 'resourceId' in row && row.entry.relationship === 'owner' && row.encryptionMode === fromMode;
}

export type SavedSecretMigrationRecipients = ReadonlyMap<string, readonly SavedSecretResourceEnvelopeCensusRecipientV1[]>;

/** Reseal every owned Saved Secret in the source mode using the captured audience. */
export async function buildAccountEncryptionSavedSecretResourcesDirective(
  params: Readonly<{
    accountId: string;
    fromMode: 'plain' | 'e2ee';
    toMode: 'plain' | 'e2ee';
    resources: readonly SavedSecretResourceMaterialV1[];
    /** Opens the owner's source envelope; only consulted for E2EE resources. */
    openSourceDataKey: (encryptedDataKey: string) => Promise<Uint8Array | null>;
    targetAccountRecipient?: VerifiedOtherResourceRecipientV1;
    targetRecipientHomeId?: string;
    recipientCensuses?: SavedSecretMigrationRecipients;
    readSourceOwnerKeys?: () => Promise<readonly Uint8Array[] | undefined>;
    readTargetOwnerKeys?: () => Promise<readonly Uint8Array[] | undefined>;
  }>,
): Promise<
  AccountEncryptionMigrateSavedSecretResourcesDirectiveV1 | undefined
> {
  const owned = params.resources.filter(row => isOwnedSavedSecretInSourceMode(row, params.fromMode));
  if (owned.length === 0) return undefined;
  const items: AccountEncryptionMigrateSavedSecretResourcesDirectiveV1['items'][number][] =
    [];
  const verifyRecipient = createResourceRecipientVerificationPassV1();
  const sourceOwnerKeys = await params.readSourceOwnerKeys?.() ?? [];
  let targetOwnerKeys: readonly Uint8Array[] = [];
  try {
    targetOwnerKeys = await params.readTargetOwnerKeys?.() ?? [];
    for (const row of owned) {
      const item = { kind: 'savedSecret' as const, title: row.entry.name ?? undefined };
      if (row.entry.revision === null)
        throw new Error('saved_secret_migration_unavailable');
      if (!row.storedContent)
        throw new AccountEncryptionMigrationItemReadError(item);
      let sourceDataKey: Uint8Array | null = null;
      let targetDataKey: Uint8Array | null = null;
      try {
        if (row.encryptionMode === 'e2ee') {
          sourceDataKey = row.recipientEnvelope
            ? await params.openSourceDataKey(row.recipientEnvelope.encryptedDataKey)
            : null;
          if (!sourceDataKey)
            throw new AccountEncryptionMigrationItemReadError(item);
        }
        const content =
          row.encryptionMode === 'plain'
            ? openSavedSecretResourceStoredContentV1({
                resourceId: row.resourceId,
                mode: 'plain',
                storedContent: row.storedContent,
              })
            : openSavedSecretResourceStoredContentV1({
                resourceId: row.resourceId,
                mode: 'e2ee',
                storedContent: row.storedContent,
                resourceDataKey: sourceDataKey!,
                ownerKeys: sourceOwnerKeys,
              });
        if (!content) throw new AccountEncryptionMigrationItemReadError(item);
        if (params.toMode === 'plain') {
          items.push({
            resourceId: row.resourceId,
            expectedRevision: row.entry.revision,
            storedContent: sealSavedSecretResourceStoredContentV1({
              resourceId: row.resourceId,
              mode: 'plain',
              content,
              ownerKeys: sourceOwnerKeys,
            }),
          });
          continue;
        }
        targetDataKey = getRandomBytes(32);
        const storedContent = sealSavedSecretResourceStoredContentV1({
          resourceId: row.resourceId, mode: 'e2ee', resourceDataKey: targetDataKey, content, randomBytes: getRandomBytes,
          ownerKeys: [...targetOwnerKeys, ...sourceOwnerKeys],
        });
        const target = params.targetAccountRecipient;
        const ownerKeyEnvelope = await sealAccountRecipientDataKey({
          recipient: target?.recipientAccountId === params.accountId ? { kind: 'other', recipient: target }
            : { kind: 'unavailable', reason: 'encryption_setup_required' },
          purpose: 'saved-secret', dataKey: targetDataKey, randomBytes: getRandomBytes,
        });
        const recipients = params.recipientCensuses?.get(row.resourceId);
        const recipientKeyEnvelopes = recipients && await sealSavedSecretResourceRecipientEnvelopesV1({
          recipients: recipients.filter(recipient => recipient.signedXWingRecipient),
          resourceDataKey: targetDataKey,
          randomBytes: getRandomBytes,
          purpose: 'saved-secret',
          homeId: params.targetRecipientHomeId,
          verifyRecipient,
          freshKey: true,
          actor: null,
          admits: HOME_READABLE_ITEM_RECIPIENTS_V1,
        });
        items.push({
          resourceId: row.resourceId,
          expectedRevision: row.entry.revision,
          storedContent, ownerKeyEnvelope,
          ...(recipients?.length ? { recipientAccountIds: recipients.map(recipient => recipient.account.accountId) } : {}),
          ...(recipientKeyEnvelopes?.length ? { recipientKeyEnvelopes: [...recipientKeyEnvelopes] } : {}),
        });
      } finally {
        sourceDataKey?.fill(0);
        targetDataKey?.fill(0);
      }
    }
    return { items };
  } finally {
    for (const key of sourceOwnerKeys) key.fill(0);
    for (const key of targetOwnerKeys) key.fill(0);
  }
}
