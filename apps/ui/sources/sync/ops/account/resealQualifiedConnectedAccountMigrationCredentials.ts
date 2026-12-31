import { BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID } from '@happier-dev/protocol/connect/generatedBuiltInLegacyConnectedAccountCompatibility';
import { ConnectedServiceCredentialRecordV1Schema } from '@happier-dev/protocol/connect/connected-service-schemas';
import { QualifiedConnectedAccountConfigurationSnapshotV4Schema, QualifiedConnectedAccountCredentialSnapshotV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { openQualifiedConnectedAccountContentEnvelopeResultWithHistory, sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { parseQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import { AccountEncryptionMigrationItemReadError } from './accountEncryptionMigrationItemReadError';
import type { AccountScopedContentCryptoMaterial, AdmittedAccountWritePolicy, ReadAccountScopedPredecessorHistory } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { AccountEncryptionMigrateConnectedServicesDirective } from '@happier-dev/protocol/account/encryptionMigrate';
import type { QualifiedConnectedAccountConfigurationSnapshotV4, QualifiedConnectedAccountCredentialSnapshotV4, QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { isConnectedAccountSignInRetired } from '@/sync/domains/connectedServices/parseDisplayableCredentialHealthStatus';

type MigrationItem = Extract<
  AccountEncryptionMigrateConnectedServicesDirective,
  { action: 'migrate' }
>['qualifiedCredentials'][number];

export function qualifiedConnectedAccountLegacyProjectionKeys(
  accounts: readonly QualifiedConnectedAccountProfileV4[],
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const account of accounts) {
    if (isConnectedAccountSignInRetired(account)) continue;
    for (const [serviceId, compatibility] of Object.entries(
      BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID,
    )) {
      if (
        compatibility.service.pluginId
          === account.ref.service.pluginId
        && compatibility.service.localId
          === account.ref.service.localId
      ) {
        keys.add(JSON.stringify([serviceId, account.ref.accountId]));
      }
    }
  }
  return keys;
}

function sameRef(
  left: QualifiedConnectedAccountRef,
  right: QualifiedConnectedAccountRef,
): boolean {
  return left.service.pluginId === right.service.pluginId
    && left.service.localId === right.service.localId
    && left.accountId === right.accountId;
}

async function openSourceEnvelope(params: Readonly<{
  kind: 'credential' | 'configuration';
  title?: string;
  sourceMode: 'plain' | 'e2ee';
  material: AccountScopedContentCryptoMaterial;
  readPredecessorHistory?: ReadAccountScopedPredecessorHistory;
  envelope:
    | QualifiedConnectedAccountCredentialSnapshotV4['content']
    | QualifiedConnectedAccountConfigurationSnapshotV4[
        'configurationContent'
      ];
}>): Promise<unknown> {
  const opened = await (params.sourceMode === 'plain'
    ? openQualifiedConnectedAccountContentEnvelopeResultWithHistory({
        kind: params.kind,
        accountMode: 'plain',
        envelope: params.envelope,
      })
    : openQualifiedConnectedAccountContentEnvelopeResultWithHistory({
        kind: params.kind,
        accountMode: 'e2ee',
        material: params.material,
        envelope: params.envelope,
        readPredecessorHistory: params.readPredecessorHistory,
      }));
  if (opened.status !== 'opened' || opened.value == null) {
    throw new AccountEncryptionMigrationItemReadError({ kind: 'connectedAccount', title: params.title });
  }
  return opened.value;
}

function sealTargetEnvelope(params: Readonly<{
  kind: 'credential' | 'configuration';
  toMode: 'plain' | 'e2ee';
  material: AccountScopedContentCryptoMaterial;
  writePolicy: AdmittedAccountWritePolicy;
  payload: unknown;
  randomBytes(length: number): Uint8Array;
}>) {
  return params.toMode === 'plain'
    ? sealQualifiedConnectedAccountContentEnvelope({
        kind: params.kind,
        accountMode: 'plain',
        payload: params.payload,
        randomBytes: params.randomBytes,
      })
    : sealQualifiedConnectedAccountContentEnvelope({
        kind: params.kind,
        accountMode: 'e2ee',
        material: params.material,
        writePolicy: params.writePolicy,
        payload: params.payload,
        randomBytes: params.randomBytes,
      });
}

/**
 * The single UI owner for account-encryption reseals of qualified credentials.
 * It opens and normalizes through the Protocol credential codec, then replaces
 * the content envelope on the same qualified row under its exact revisions.
 */
export async function resealQualifiedConnectedAccountMigrationCredentials(
  params: Readonly<{
    toMode: 'plain' | 'e2ee';
    material: AccountScopedContentCryptoMaterial;
    readPredecessorHistory?: ReadAccountScopedPredecessorHistory;
    writePolicy: AdmittedAccountWritePolicy;
    accounts: readonly QualifiedConnectedAccountProfileV4[];
    fetchCredential(
      ref: QualifiedConnectedAccountRef,
    ): Promise<QualifiedConnectedAccountCredentialSnapshotV4>;
    fetchConfiguration(
      ref: QualifiedConnectedAccountRef,
    ): Promise<QualifiedConnectedAccountConfigurationSnapshotV4>;
    randomBytes(length: number): Uint8Array;
  }>,
): Promise<readonly MigrationItem[]> {
  const sourceMode = params.toMode === 'plain' ? 'e2ee' : 'plain';
  const items: MigrationItem[] = [];

  for (const account of params.accounts) {
    if (isConnectedAccountSignInRetired(account)) continue;
    if (account.revisionSemantics !== 'revisioned') {
      throw new Error(
        'Qualified connected-account credential revision is unavailable for migration',
      );
    }
    if (!account.authenticationModeId) {
      throw new Error(
        'Qualified connected-account authentication mode is unavailable for migration',
      );
    }
    const credential =
      QualifiedConnectedAccountCredentialSnapshotV4Schema.parse(
        await params.fetchCredential(account.ref),
      );
    if (credential.revisionSemantics !== 'revisioned') {
      throw new Error(
        'Qualified connected-account credential revision is unavailable for migration',
      );
    }
    if (
      !sameRef(credential.ref, account.ref)
      || credential.authenticationModeId !== account.authenticationModeId
      || credential.credentialRevision !== account.credentialRevision
      || credential.configurationRevision !== account.configurationRevision
    ) {
      throw new Error(
        'Qualified connected-account credential changed during migration preparation',
      );
    }
    const sourcePlaintext = await openSourceEnvelope({
      kind: 'credential',
      title: account.displayName ?? undefined,
      sourceMode,
      material: params.material,
      readPredecessorHistory: params.readPredecessorHistory,
      envelope: credential.content,
    });
    const payload = parseQualifiedConnectedAccountCredentialPlaintextV1({
      ref: account.ref,
      authenticationModeId: account.authenticationModeId,
      plaintext: sourcePlaintext,
      metadata: credential.metadata,
    });
    const legacyPlaintext =
      ConnectedServiceCredentialRecordV1Schema.safeParse(sourcePlaintext);
    // An encryption-mode migration is a reseal under the same logical
    // revision. Preserve the normalized historical root (including its
    // timestamps) when present; novel qualified roots preserve their parsed
    // payload exactly.
    const replacementPlaintext =
      legacyPlaintext.success ? legacyPlaintext.data : payload;

    let replacementConfigurationContentEnvelope:
      QualifiedConnectedAccountConfigurationSnapshotV4[
        'configurationContent'
      ]
      | undefined;
    if (credential.configurationRevision !== null) {
      const configuration =
        QualifiedConnectedAccountConfigurationSnapshotV4Schema.parse(
          await params.fetchConfiguration(account.ref),
        );
      if (configuration.revisionSemantics !== 'revisioned') {
        throw new Error(
          'Qualified connected-account credential revision is unavailable for migration',
        );
      }
      if (
        configuration.target.kind !== 'account'
        || !sameRef(configuration.target.ref, account.ref)
        || configuration.authenticationModeId
          !== account.authenticationModeId
        || configuration.credentialRevision
          !== credential.credentialRevision
        || configuration.configurationRevision
          !== credential.configurationRevision
      ) {
        throw new Error(
          'Qualified connected-account configuration changed during migration preparation',
        );
      }
      replacementConfigurationContentEnvelope = sealTargetEnvelope({
        kind: 'configuration',
        toMode: params.toMode,
        material: params.material,
        writePolicy: params.writePolicy,
        payload: await openSourceEnvelope({
          kind: 'configuration',
          title: account.displayName ?? undefined,
          sourceMode,
          material: params.material,
          readPredecessorHistory: params.readPredecessorHistory,
          envelope: configuration.configurationContent,
        }),
        randomBytes: params.randomBytes,
      });
    }

    items.push({
      ref: account.ref,
      expectedCredentialRevision: credential.credentialRevision,
      expectedConfigurationRevision:
        credential.configurationRevision,
      authenticationModeId: account.authenticationModeId,
      replacementCredentialContentEnvelope: sealTargetEnvelope({
        kind: 'credential',
        toMode: params.toMode,
        material: params.material,
        writePolicy: params.writePolicy,
        payload: replacementPlaintext,
        randomBytes: params.randomBytes,
      }),
      ...(replacementConfigurationContentEnvelope
        ? { replacementConfigurationContentEnvelope }
        : {}),
      metadata: credential.metadata,
    });
  }
  return Object.freeze(items);
}
