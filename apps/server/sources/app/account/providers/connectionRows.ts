import {
  PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1, ProviderConnectionsContentV1Schema, StoredProviderConnectionsContentV1Schema,
  PROVIDER_CONNECTIONS_ACCOUNT_CIPHER_KIND_V1,
  assertProviderConnectionsContentForModeV1, listProviderConnectionsCatalogSavedSecretRefsV1, parseProviderConnectionsMigrationContentV1,
  type ProviderConnectionsRowMutationV1, type StoredProviderConnectionsContentV1,
} from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { markAccountChanged } from '@/app/changes/markAccountChanged';
import type { Tx } from '@/storage/inTx';
import { acquireAccountEncryptionTransitionFenceInTx } from '@/app/encryption/accountEncryptionTransition';
import { validateAccountSettingsVersionAtPublicationInTx } from '@/app/accountSettings/writeAccountSettingsInTx';
import {
  mutateReservedAccountScopedKvRowInTx,
  projectEncryptedReservedAccountScopedKvWrite,
  readReservedAccountScopedKvRowInSnapshot,
  type ReservedAccountScopedKvRowDomain,
} from '@/app/kv/reservedAccountScopedKvRow';
import { validateSavedSecretResourceReferencesInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import type { TeamOperationAuthenticationContext } from '@/app/teams/actorContext';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { db } from '@/storage/db';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

/** Isolation preflight only: authorization/revision/ownership are rechecked behind the Account fence. */
export async function providerConnectionsHaveCrossAccountSecretReferences(accountId: string, references: readonly string[]): Promise<boolean> {
  const resourceIds = references.flatMap(reference => {
    try {
      const parsed = parseSavedSecretRefV1(reference);
      return parsed.kind === 'shared_resource' ? [parsed.resourceId] : [];
    } catch { return []; } // The transactional validator refuses malformed references.
  });
  if (resourceIds.length === 0) return false;
  const uniqueResourceIds = [...new Set(resourceIds)];
  for (const chunk of portableQueryChunks({ values: uniqueResourceIds, bindingsPerValue: 1, fixedBindings: 2 })) {
    const match = await db.savedSecretResource.findFirst({
      where: { id: { in: [...chunk] }, ownerAccountId: { not: accountId } }, select: { id: true },
    });
    if (match !== null) return true;
  }
  return false;
}

export const providerConnectionsRowDomain: ReservedAccountScopedKvRowDomain<StoredProviderConnectionsContentV1> = {
  label: 'Provider connections catalog',
  parseStoredEnvelope(value) { const parsed = StoredProviderConnectionsContentV1Schema.safeParse(value); return parsed.success ? parsed.data : null; },
  parseCandidateEnvelope(value) { const parsed = ProviderConnectionsContentV1Schema.safeParse(value); return parsed.success ? parsed.data : null; },
  assertEnvelopeForMode: assertProviderConnectionsContentForModeV1,
  readAccountScopedCiphertext: projectEncryptedReservedAccountScopedKvWrite(PROVIDER_CONNECTIONS_ACCOUNT_CIPHER_KIND_V1),
};

export function markProviderConnectionsRowChangedInTx(tx: Tx, input: Readonly<{ accountId: string; revision: number }>): ReturnType<typeof markAccountChanged> {
  return markAccountChanged(tx, { accountId: input.accountId, kind: 'account', entityId: PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1,
    hint: { providerConnections: true, revision: input.revision } });
}

export async function readProviderConnectionsRowInTx(tx: Tx, input: Readonly<{ accountId: string }>) {
  const row = await readReservedAccountScopedKvRowInSnapshot(tx, { ...input,
    physicalKey: PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1, domain: providerConnectionsRowDomain });
  return row.status === 'present' ? { status: 'present' as const, revision: row.revision, content: row.envelope } : row;
}

/** Mode, source CAS, references and catalog CAS remain inside the same existing transaction. */
export async function mutateProviderConnectionsRowInTx(tx: Tx, input: ProviderConnectionsRowMutationV1 & Readonly<{
  accountId: string; authentication?: TeamOperationAuthenticationContext;
}>, options?: Readonly<{ ownSecretReferencesOnly?: boolean }>) {
  // Own-only RC capture must exclude deletion's negative reference census until
  // this catalog publishes. Shared arms retain their caller's SSI transaction.
  const intent = options?.ownSecretReferencesOnly && input.referencedSavedSecretIds.length > 0 ? 'exclusive' : 'content';
  const fence = input.expectedRevision === 'absent'
    ? await acquireAccountEncryptionTransitionFenceInTx(tx, input.accountId, intent, { includeSettingsVersion: true })
    : await acquireAccountEncryptionTransitionFenceInTx(tx, input.accountId, intent);
  if (fence.status === 'account_not_found') return { status: 'account-not-found' as const };
  if (fence.status === 'account_inconsistent') return { status: 'account-inconsistent' as const, reason: fence.reason };
  if (input.content !== null) {
    try { assertProviderConnectionsContentForModeV1(input.content, fence.account.currentness.encryptionMode); }
    catch { return { status: 'account-mode-mismatch' as const }; }
  }
  if (input.expectedRevision === 'absent') {
    if (input.sourceSettingsVersion === undefined || input.content === null) throw new Error('Provider catalog initialization requires captured source currentness');
    const settingsVersion = 'settingsVersion' in fence.account && typeof fence.account.settingsVersion === 'number'
      ? fence.account.settingsVersion : undefined;
    if (settingsVersion !== input.sourceSettingsVersion) return { status: 'settings-conflict' as const, revision: settingsVersion ?? 0 };
    validateAccountSettingsVersionAtPublicationInTx(tx, { accountId: input.accountId, expectedVersion: input.sourceSettingsVersion });
  } else if (input.sourceSettingsVersion !== undefined) throw new Error('Only catalog initialization admits a source Settings version');

  const declared = [...new Set(input.referencedSavedSecretIds)].sort();
  if (input.content?.t === 'plain') {
    const actual = [...new Set(listProviderConnectionsCatalogSavedSecretRefsV1(input.content.v).map(ref => ref.secretId))].sort();
    if (actual.length !== declared.length || actual.some((ref, index) => ref !== declared[index])) return { status: 'invalid-reference' as const };
  } else if (input.content === null && declared.length > 0) return { status: 'invalid-reference' as const };
  if (!await validateSavedSecretResourceReferencesInTx(tx, { accountId: input.accountId, authentication: input.authentication,
    references: declared, savedSecretRevisions: input.savedSecretRevisions,
    ownResourcesOnly: options?.ownSecretReferencesOnly })) return { status: 'invalid-reference' as const };

  return mutateReservedAccountScopedKvRowInTx(tx, { accountId: input.accountId, physicalKey: PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1,
    expectedRevision: input.expectedRevision, envelope: input.content, domain: providerConnectionsRowDomain,
    admission: {
      fence,
      validateStoredEnvelope: (envelope) => envelope === null || parseProviderConnectionsMigrationContentV1(envelope) !== null,
    },
    markChanged: ({ tx: changeTx, revision }) => markProviderConnectionsRowChangedInTx(changeTx, { accountId: input.accountId, revision }) });
}
