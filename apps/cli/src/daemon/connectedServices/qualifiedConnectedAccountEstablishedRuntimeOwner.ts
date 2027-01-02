import { randomBytes as nodeRandomBytes } from 'node:crypto';
import { readHttpStatus } from '@/api/client/httpStatusError';
import { readAxiosResponseErrorCode } from '@/api/client/readAxiosResponseErrorCode';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { logger } from '@/utils/logger';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { createConnectedAccountEstablishedRuntimeOwner, type BrokerConnectedAccountCredentialOpener, readQualifiedConnectedAccountConfigurationMaterial as readConfigurationMaterial, readQualifiedConnectedAccountCredentialMaterial as readCredentialMaterial, type QualifiedConnectedAccountCredentialSelection, type ConnectedAccountEstablishedRuntimeRegistry, type QualifiedConnectedAccountEstablishedRuntimeOwner as PortableEstablishedRuntimeOwner, type QualifiedConnectedAccountScheduledReceipt as PortableScheduledReceipt, type QualifiedConnectedAccountCredentialSeal, type QualifiedConnectedAccountMaterialSnapshot, type QualifiedConnectedAccountScheduledOperationOptions, type QualifiedConnectedAccountEstablishedInvocationBasis, type QualifiedConnectedAccountCredentialMutationPreparationInput, type QualifiedConnectedAccountCredentialReplacementPreparation } from '@happier-dev/cli-common/connectedAccounts';
import { QualifiedConnectedAccountCredentialConflictError, mutateQualifiedConnectedAccountCredentialHealthV4, readQualifiedConnectedAccountConfigurationV4, readQualifiedConnectedAccountCredentialV4 } from '@/api/client/qualifiedConnectedAccountApi';
import { admitConnectedAccountContentSeal, openConnectedAccountContent } from './accountScopedCryptoMaterial';
import type { AccountEncryptionModeReadOptions, ConnectedServiceAccountEncryptionMode } from '@/api/client/connectedServiceCredentialApi';
import type { StoredCredentials } from '@/persistence';
import type { ConnectedAccountDaemonPersistence } from './ConnectedAccountDaemonRuntime';
import type { ConnectedAccountConfigurationOwner } from '@happier-dev/cli-common/connectedAccounts';
import type { ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import type { QualifiedConnectedAccountRef, QualifiedConnectedAccountCredentialPayloadV1 } from '@happier-dev/protocol';
import type { QualifiedConnectedAccountCredentialSnapshotV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { QualifiedConnectedAccountMaterialError } from './qualifiedConnectedAccountMaterialError';
import { createAccountSettingsConnectedAccountSecrets } from './qualifiedConnectedAccountDaemonPersistence';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createEstablishedAccountReadScope } from './establishedAccountRead';
import { observeCurrentConnectedServiceMaterializationPhase as observeMaterializationPhase } from './materialize/materializationPhase';
type CredentialSnapshotReader = typeof readQualifiedConnectedAccountCredentialV4;
type ConfigurationSnapshotReader = typeof readQualifiedConnectedAccountConfigurationV4;
type CredentialMaterialSnapshotV4 = Extract<QualifiedConnectedAccountCredentialSnapshotV4, { revisionSemantics: 'revisioned' }> & Readonly<{ authenticationModeId: string }>;
type CredentialSecretReader = Pick<ConnectedAccountDaemonPersistence['configuration']['secrets'], 'admit' | 'read' | 'readMaterial'>;
export type QualifiedConnectedAccountRuntimeQuota = Awaited<ReturnType<NonNullable<ConnectedAccountRuntime['quota']>>>;
export type QualifiedConnectedAccountEstablishedRuntimeOwner = PortableEstablishedRuntimeOwner<QualifiedConnectedAccountRuntimeQuota> & Readonly<{
  /** Admits this computer's credential storage. A refresh asks before its lock: the exchange consumes a single-use token. */
  admitCredentialSeal(accountMode: 'plain' | 'e2ee', signal?: AbortSignal): Promise<QualifiedConnectedAccountCredentialSeal>;
}>;
export type QualifiedConnectedAccountScheduledReceipt<K extends 'status' | 'quota'> = PortableScheduledReceipt<K, QualifiedConnectedAccountRuntimeQuota>;
export type { QualifiedConnectedAccountMaterialSnapshot, QualifiedConnectedAccountScheduledOperationOptions, QualifiedConnectedAccountEstablishedInvocationBasis, QualifiedConnectedAccountCredentialMutationPreparationInput, QualifiedConnectedAccountCredentialReplacementPreparation };
async function openEnvelope(input: Parameters<typeof openConnectedAccountContent>[0]): Promise<unknown> {
  const opened = await openConnectedAccountContent(input);
  if (opened.status !== 'opened' || opened.value == null) {
    throw new QualifiedConnectedAccountMaterialError(input.kind === 'credential' ? 'credential_content_unavailable' : 'configuration_content_unavailable',
      `Connected-account ${input.kind} content is unavailable for the current account mode`);
  }
  return opened.value;
}

/** Credential-only read for host consumers that do not need runtime configuration.
 * The qualified row, not a retained plaintext assertion, owns identity and mode. */
type CredentialReadInput = Readonly<{
  credentials: StoredCredentials;
  account: QualifiedConnectedAccountRef;
  getAccountEncryptionMode(signal?: AbortSignal): Promise<ConnectedServiceAccountEncryptionMode>;
  readCredential?: CredentialSnapshotReader;
  requestPurpose?: Parameters<CredentialSnapshotReader>[0]['requestPurpose'];
  /** The daemon's Saved Secret catalog for keys held by reference; defaults to the active Account's. */
  secrets?: CredentialSecretReader;
  savedSecretOperationContext?: SavedSecretOperationContextV1;
  signal?: AbortSignal;
}>;
export function readQualifiedConnectedAccountCredentialMaterial(input: CredentialReadInput & Readonly<{
  includeBrokerReference: true;
}>): Promise<QualifiedConnectedAccountCredentialSelection | null>;
export function readQualifiedConnectedAccountCredentialMaterial(input: CredentialReadInput): Promise<Readonly<{
  snapshot: CredentialMaterialSnapshotV4;
  credential: QualifiedConnectedAccountCredentialPayloadV1;
  storageMode: 'plain' | 'e2ee';
}> | null>;
export async function readQualifiedConnectedAccountCredentialMaterial(input: CredentialReadInput & Readonly<{
  includeBrokerReference?: true;
}>): Promise<QualifiedConnectedAccountCredentialSelection | null> {
  const serverBaseUrl = resolveServerHttpBaseUrl();
  const readInput: Parameters<typeof readCredentialMaterial>[0] = {
    account: input.account,
    getAccountEncryptionMode: input.getAccountEncryptionMode,
    readCredential: ({ ref, signal }) => (input.readCredential ?? readQualifiedConnectedAccountCredentialV4)({
      token: input.credentials.token,
      ref,
      requestPurpose: input.requestPurpose ?? 'connected-accounts:purpose-binding',
      signal,
    }),
    openCredentialContent: (accountMode, envelope) => openEnvelope({
      kind: 'credential', accountMode, credentials: input.credentials,
      envelope, signal: input.signal, serverBaseUrl,
    }),
    secrets: input.secrets ?? createAccountSettingsConnectedAccountSecrets({
      expectedScopeKey: resolveAccountSettingsScopeKey(input.credentials),
      operationContext: input.savedSecretOperationContext,
    }),
    signal: input.signal,
  };
  return input.includeBrokerReference
    ? await readCredentialMaterial({ ...readInput, includeBrokerReference: true })
    : await readCredentialMaterial(readInput);
}

/** The own settings of the account whose credential was just read with these credentials. */
export async function readQualifiedConnectedAccountConfigurationMaterial({ credentials, material, signal }: Readonly<{
  credentials: StoredCredentials;
  material: NonNullable<Awaited<ReturnType<typeof readQualifiedConnectedAccountCredentialMaterial>>>;
  signal?: AbortSignal;
}>) {
  const serverBaseUrl = resolveServerHttpBaseUrl();
  return await readConfigurationMaterial({ material,
    readConfiguration: ref => readQualifiedConnectedAccountConfigurationV4({ token: credentials.token, target: { kind: 'account', ref },
      requestPurpose: 'connected-accounts:purpose-binding', signal }),
    openConfigurationContent: (accountMode, envelope) => openEnvelope({ kind: 'configuration', accountMode, credentials, envelope, signal, serverBaseUrl }),
  });
}

/** Reads identity from the same admitted credential snapshot; renewable tokens are not identity. */
export function readQualifiedConnectedAccountCredentialIdentity(
  material: Pick<QualifiedConnectedAccountCredentialSelection, 'snapshot'>,
): Readonly<{ providerAccountId: string | null; providerOrganizationId: string | null; credentialRevision: string }> {
  return {
    providerAccountId: material.snapshot.metadata.providerIdentity?.accountId?.trim() || null,
    providerOrganizationId: material.snapshot.metadata.providerIdentity?.organizationId?.trim() || null,
    credentialRevision: material.snapshot.credentialRevision,
  };
}

export function createQualifiedConnectedAccountEstablishedRuntimeOwner<TRegistry extends ConnectedAccountEstablishedRuntimeRegistry<QualifiedConnectedAccountRuntimeQuota>>(
  params: Readonly<{
    reloadController: Readonly<{
      acquireRuntimeRegistry(): Promise<Readonly<{ registry: TRegistry; release(): Promise<void> }>>;
      isRuntimeRegistryCurrent(registry: TRegistry): boolean;
    }>;
    credentials: StoredCredentials;
    isAccountRuntimeCurrent?: (signal?: AbortSignal) => Promise<boolean>;
    runAccountOperation?: <T>(operation: () => Promise<T>, signal?: AbortSignal) => Promise<T>;
    getAccountEncryptionMode(signal?: AbortSignal, options?: AccountEncryptionModeReadOptions): Promise<ConnectedServiceAccountEncryptionMode>;
    readCredential?: CredentialSnapshotReader;
    readConfiguration?: ConfigurationSnapshotReader;
    mutateCredentialHealth?: typeof mutateQualifiedConnectedAccountCredentialHealthV4;
    configuration: Pick<
      ConnectedAccountDaemonPersistence['configuration'],
      'read' | 'secrets'
    >;
    configurationOwner?: ConnectedAccountConfigurationOwner;
    enrichCredentialContext?: Parameters<typeof createConnectedAccountEstablishedRuntimeOwner>[0]['enrichCredentialContext'];
    openBrokerCredential?: BrokerConnectedAccountCredentialOpener;
    randomBytes?: (length: number) => Uint8Array;
  }>,
): QualifiedConnectedAccountEstablishedRuntimeOwner & Pick<ReturnType<typeof createConnectedAccountEstablishedRuntimeOwner>, 'refreshExportProjection'> {

  const serverBaseUrl = resolveServerHttpBaseUrl();
  const randomBytes = params.randomBytes ?? ((length: number) => new Uint8Array(nodeRandomBytes(length)));
  const admitCredentialSeal = (accountMode: 'plain' | 'e2ee', signal?: AbortSignal) => admitConnectedAccountContentSeal({
    kind: 'credential', accountMode, credentials: params.credentials, serverBaseUrl, randomBytes, signal });
  const owner = createConnectedAccountEstablishedRuntimeOwner<QualifiedConnectedAccountRuntimeQuota, TRegistry>({
    ...params,
    requesterAccountId: readAccountIdFromToken(params.credentials.token) ?? undefined,
    readScope: createEstablishedAccountReadScope(params),
    onExportProjectionPublicationFailure: error => {
      const directExportFailure = error instanceof QualifiedConnectedAccountCredentialConflictError
        ? { status: readHttpStatus(error), code: error.code, ...(error.reason ? { reason: error.reason } : {}) }
        : { status: readHttpStatus(error), code: readAxiosResponseErrorCode(error) ?? 'connected_account_export_projection_publication_failed' };
      logger.warnLocalFile('[CONNECTED ACCOUNT] Export projection publication failed', { directExportFailure });
    },
    publishCredentialHealth: input => (params.mutateCredentialHealth ?? mutateQualifiedConnectedAccountCredentialHealthV4)({ ...input, token: params.credentials.token }),
    readCredential: input => (params.readCredential ?? readQualifiedConnectedAccountCredentialV4)({ ...input, token: params.credentials.token }),
    readConfiguration: input => (params.readConfiguration ?? readQualifiedConnectedAccountConfigurationV4)({ ...input, token: params.credentials.token }),
    openBrokerCredential: params.openBrokerCredential,
    openContent: input => openEnvelope({ ...input, credentials: params.credentials, serverBaseUrl }),
    sealCredentialContent: async (accountMode, payload, signal) => (await admitCredentialSeal(accountMode, signal))(payload),
    observePhase: observeMaterializationPhase,
  });
  return Object.freeze({ ...owner, admitCredentialSeal });
}
