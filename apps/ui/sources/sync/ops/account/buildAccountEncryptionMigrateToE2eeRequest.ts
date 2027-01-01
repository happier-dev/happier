import { AccountEncryptionMigrationItemReadError } from './accountEncryptionMigrationItemReadError';
import type { AccountPqCurrentBindingProof } from '@happier-dev/protocol/crypto/accountPqCurrentBinding';
import { stripLocalOnlyAccountSettings } from '@/sync/domains/settings/localOnlyAccountSettings';
import type { Settings } from '@/sync/domains/settings/settings';
import { normalizeVoiceSettingsServerDelta } from '@/sync/domains/settings/voiceSettingsPersistence';
import { ConnectedServiceCredentialRecordV1Schema, type ConnectedServiceCredentialRevisionBoundaryV1 } from '@happier-dev/protocol/connect/connected-service-schemas';
import {
  AccountEncryptionMigrateRequestSchema,
  AccountEncryptionMigrateUnsignedRequestSchema,
  type AccountEncryptionMigrateUnsignedRequest,
  attachAccountEncryptionMigrateProofSignatureV1,
  createAccountEncryptionMigrateProofSigningInputV1,
  createAccountEncryptionMigrateRequestBindingDigestV1,
  createAccountEncryptionMigrationContinuationV1,
  type AccountEncryptionMigrateKeyProof,
  type AccountEncryptionMigrateTransitionPasswordCredential,
} from '@happier-dev/protocol/account/encryptionMigrate';
import type { KeyChallengeContinuationV1 } from '@happier-dev/protocol/auth/keyChallenge';
import { assertConnectedServiceCredentialRecordBinding } from '@happier-dev/protocol/connect/connectedServiceCredentialBinding';
import type { AccountScopedCryptoMaterial, AdmittedAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealConnectedServiceCredentialCiphertext } from '@happier-dev/protocol/connect/connectedServiceCipher';
import type { ConnectedServiceId } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { QualifiedConnectedAccountConfigurationSnapshotV4, QualifiedConnectedAccountCredentialSnapshotV4, QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';

import { getRandomBytes } from '@/platform/cryptoRandom';
import { convertAccountEncryptionMigrationTemplate } from './buildAccountEncryptionMigrationAutomations';
import { buildAccountEncryptionSettingsHistoryDirective, sealSettingsForConversion, type AccountEncryptionSettingsHistoryMigrationCandidate } from './buildAccountEncryptionSettingsHistoryDirective';

import {
  type AccountEncryptionMigrateRequest,
} from '@/sync/api/account/apiAccountEncryptionMigrate';
import {
  qualifiedConnectedAccountLegacyProjectionKeys,
  resealQualifiedConnectedAccountMigrationCredentials,
} from './resealQualifiedConnectedAccountMigrationCredentials';
import type {
  AccountEncryptionMigrationStorageDirectives,
} from './buildAccountEncryptionMigrationStorageDirectives';
import {
  buildAccountEncryptionSessionDraftsDirective,
  type AccountEncryptionSessionDraftMigrationCandidate,
} from './buildAccountEncryptionSessionDraftsDirective';
import { buildAccountEncryptionAuthoringMemoryDirective, type AccountEncryptionAuthoringMemoryMigrationCandidate } from './buildAccountEncryptionAuthoringMemoryDirective';
import { buildAccountEncryptionSessionFollowRulesDirective } from './buildAccountEncryptionSessionFollowRulesDirective';
import type { OpenedSessionFollowRule } from '@/sync/api/session/sessionFollowRulesApi';
import { buildAccountEncryptionProjectRowsDirective, type AccountEncryptionProjectRowMigrationCandidate } from './buildAccountEncryptionProjectRowsDirective';
import { buildAccountEncryptionWorkspaceExecutionConfigDirective, type AccountEncryptionWorkspaceExecutionConfigMigrationCandidate } from './buildAccountEncryptionWorkspaceExecutionConfigDirective';
import { buildAccountEncryptionProjectTrustDirective, type AccountEncryptionProjectTrustMigrationCandidate } from './buildAccountEncryptionProjectTrustDirective';
import type { ProfileCatalogSnapshotV1 } from '@happier-dev/protocol/profiles/profileCatalogV1';
import { buildAccountEncryptionProfileRowsDirective } from './buildAccountEncryptionProfileRowsDirective';
import { buildAccountEncryptionPromptLibraryDirective, restoreAccountEncryptionPromptLibrarySettingsSources, type AccountEncryptionPromptLibraryMigrationCandidate } from './buildAccountEncryptionPromptLibraryDirective';
import { buildAccountEncryptionAcpCatalogDirective, restoreAccountEncryptionAcpCatalogSettingsSource, type AccountEncryptionAcpCatalogMigrationCandidate } from './buildAccountEncryptionAcpCatalogDirective';
import { buildAccountEncryptionProviderConnectionsDirective, type AccountEncryptionProviderConnectionsMigrationCandidate } from './buildAccountEncryptionProviderConnectionsDirective';
import { buildAccountEncryptionMcpServerCatalogDirective, restoreAccountEncryptionMcpServerCatalogSettingsSource,
  type AccountEncryptionMcpServerCatalogMigrationCandidate } from './buildAccountEncryptionMcpServerCatalogDirective';
import { buildAccountEncryptionEntityCatalogDirectives, type AccountEncryptionEntityCatalogMigrationCandidates } from './buildAccountEncryptionEntityCatalogDirectives';
import { buildAccountEncryptionConnectedAccountCatalogDirectives,
  type AccountEncryptionConnectedAccountCatalogMigrationCandidates } from './buildAccountEncryptionConnectedAccountCatalogDirectives';

type MigrationRecipientProof = Readonly<{
  targetAccountRecipient: AccountPqCurrentBindingProof;
  signContinuation?: (operation: KeyChallengeContinuationV1) => Promise<
    Pick<Extract<AccountEncryptionMigrateKeyProof, { proofSuite: 'ml-dsa-65' }>, 'proofSuite' | 'challengeId' | 'signature'>
  >;
}>;

type ConnectedServiceCredentialMetadataInput = Readonly<{
  kind: 'oauth' | 'token';
  providerEmail?: string | null;
  providerAccountId?: string | null;
  expiresAt?: number | null;
}>;

export async function buildAccountEncryptionMigrateToE2eeRequest(params: Readonly<{
  targetMaterial: AccountScopedCryptoMaterial;
  accountId: string;
  expectedAccountVersion: number;
  expectedSigningKeyFingerprint: string | null;
  expectedContentKeyFingerprint: string | null;
  keyProof: Readonly<{
    v: 1;
    publicKey: string;
    contentPublicKey: string;
    contentPublicKeySig: string;
    sign: (input: Uint8Array) => string;
  }>;
  expectedSettingsVersion: number;
  settings: Settings;
  rawSettings: Readonly<Record<string, unknown>> | null;
  settingsHistory?: readonly AccountEncryptionSettingsHistoryMigrationCandidate[];
  connectedServiceProfiles: ReadonlyArray<Readonly<{ serviceId: ConnectedServiceId; profileId: string; displayName?: string }>>;
  qualifiedConnectedAccounts?: readonly QualifiedConnectedAccountProfileV4[];
  automations: ReadonlyArray<Readonly<{ id: string; templateVersion: number; templateCiphertext: string }>>;
  sessionDrafts?: readonly AccountEncryptionSessionDraftMigrationCandidate[];
  authoringMemory?: readonly AccountEncryptionAuthoringMemoryMigrationCandidate[];
  sessionFollowRules?: readonly OpenedSessionFollowRule[];
  projectRows?: readonly AccountEncryptionProjectRowMigrationCandidate[];
  workspaceExecutionConfig?: readonly AccountEncryptionWorkspaceExecutionConfigMigrationCandidate[];
  projectTrust?: readonly AccountEncryptionProjectTrustMigrationCandidate[];
  profileRows?: ProfileCatalogSnapshotV1;
  promptLibrary?: readonly AccountEncryptionPromptLibraryMigrationCandidate[];
  acpCatalog?: AccountEncryptionAcpCatalogMigrationCandidate;
  providerConnections?: AccountEncryptionProviderConnectionsMigrationCandidate;
  mcpServerCatalog?: AccountEncryptionMcpServerCatalogMigrationCandidate;
  storageDirectives: AccountEncryptionMigrationStorageDirectives;
  recipientProof?: MigrationRecipientProof;
  targetWritePolicy: AdmittedAccountWritePolicy;
  passwordCredential?: AccountEncryptionMigrateTransitionPasswordCredential;
  fetchConnectedServiceCredentialPlain: (args: Readonly<{ serviceId: ConnectedServiceId; profileId: string }>) => Promise<Readonly<{
    content: Readonly<{ t: 'plain'; v: unknown }>;
    metadata?: ConnectedServiceCredentialMetadataInput;
  }> & ConnectedServiceCredentialRevisionBoundaryV1>;
  fetchQualifiedConnectedAccountCredential?: (
    ref: QualifiedConnectedAccountRef,
  ) => Promise<QualifiedConnectedAccountCredentialSnapshotV4>;
  fetchQualifiedConnectedAccountConfiguration?: (
    ref: QualifiedConnectedAccountRef,
  ) => Promise<QualifiedConnectedAccountConfigurationSnapshotV4>;
}> & AccountEncryptionEntityCatalogMigrationCandidates & AccountEncryptionConnectedAccountCatalogMigrationCandidates): Promise<AccountEncryptionMigrateRequest> {
  const material = params.targetMaterial;

  const target = { mode: 'e2ee' as const, material, writePolicy: params.targetWritePolicy, randomBytes: getRandomBytes };
  const rawSettings = params.rawSettings ?? {};
  const settingsForServer = restoreAccountEncryptionAcpCatalogSettingsSource({ settings: restoreAccountEncryptionMcpServerCatalogSettingsSource({ settings: restoreAccountEncryptionPromptLibrarySettingsSources({
    settings: normalizeVoiceSettingsServerDelta(stripLocalOnlyAccountSettings(params.settings), rawSettings),
    rawSettings,
  }), rawSettings }), rawSettings });
  const settingsCiphertext = params.rawSettings === null ? null : sealSettingsForConversion(settingsForServer, target);
  const settingsHistory = await buildAccountEncryptionSettingsHistoryDirective({ candidates: params.settingsHistory ?? [], target });

  const connectedServices = await (async () => {
    const qualifiedAccounts = params.qualifiedConnectedAccounts ?? [];
    const qualifiedLegacyKeys =
      qualifiedConnectedAccountLegacyProjectionKeys(qualifiedAccounts);
    if (
      params.connectedServiceProfiles.length === 0
      && qualifiedAccounts.length === 0
    ) {
      return { action: 'assert_empty' as const };
    }

    const credentials: any[] = [];
    for (const profile of params.connectedServiceProfiles) {
      if (
        qualifiedLegacyKeys.has(
          JSON.stringify([profile.serviceId, profile.profileId]),
        )
      ) {
        continue;
      }
      const fetched = await params.fetchConnectedServiceCredentialPlain({
        serviceId: profile.serviceId,
        profileId: profile.profileId,
      });
      if (
        fetched.revisionSemantics !== 'revisioned'
        || !fetched.credentialRevision
      ) {
        throw new Error(
          `Connected service credential revision is unavailable (${profile.serviceId}/${profile.profileId})`,
        );
      }
      if (!fetched?.content || fetched.content.t !== 'plain') {
        throw new AccountEncryptionMigrationItemReadError({ kind: 'connectedAccount', title: profile.displayName });
      }
      const recordParsed = ConnectedServiceCredentialRecordV1Schema.safeParse(fetched.content.v);
      if (!recordParsed.success) {
        throw new AccountEncryptionMigrationItemReadError({ kind: 'connectedAccount', title: profile.displayName });
      }
      const record = assertConnectedServiceCredentialRecordBinding({
        binding: profile,
        record: recordParsed.data,
      });
      const sealedCiphertext = sealConnectedServiceCredentialCiphertext({
        ...target,
        payload: record,
      });
      const providerEmail =
        record.kind === 'oauth' ? record.oauth?.providerEmail ?? null : record.token?.providerEmail ?? null;
      const providerAccountId =
        record.kind === 'oauth' ? record.oauth?.providerAccountId ?? null : record.token?.providerAccountId ?? null;
      credentials.push({
        serviceId: profile.serviceId,
        profileId: profile.profileId,
        kind: 'sealed',
        sealed: { format: target.writePolicy.writeRule === 'current' ? 'account_scoped_v2' : 'account_scoped_v1', ciphertext: sealedCiphertext },
        expectedCredentialRevision: fetched.credentialRevision,
        metadata: {
          kind: record.kind,
          providerEmail,
          providerAccountId,
          expiresAt: record.expiresAt ?? null,
        },
      });
    }
    let qualifiedCredentials: Awaited<
      ReturnType<
        typeof resealQualifiedConnectedAccountMigrationCredentials
      >
    > = [];
    if (qualifiedAccounts.length > 0) {
      if (
        !params.fetchQualifiedConnectedAccountCredential
        || !params.fetchQualifiedConnectedAccountConfiguration
      ) {
        throw new Error(
          'Qualified connected-account migration readers are unavailable',
        );
      }
      qualifiedCredentials =
        await resealQualifiedConnectedAccountMigrationCredentials({
          toMode: 'e2ee',
          writePolicy: params.targetWritePolicy,
          material,
          accounts: qualifiedAccounts,
          fetchCredential:
            params.fetchQualifiedConnectedAccountCredential,
          fetchConfiguration:
            params.fetchQualifiedConnectedAccountConfiguration,
          randomBytes: getRandomBytes,
        });
    }
    return {
      action: 'migrate' as const,
      credentials,
      qualifiedCredentials,
    };
  })();

  const automations = params.storageDirectives.automations ?? await (async () => {
    if (params.automations.length === 0) {
      return { action: 'assert_empty' as const };
    }

    const templates = [];
    for (const automation of params.automations) {
      templates.push({
        automationId: automation.id,
        expectedTemplateVersion: automation.templateVersion,
        triggerDefinitionEnvelopes: [],
        templateCiphertext: await convertAccountEncryptionMigrationTemplate({
          id: automation.id, templateCiphertext: automation.templateCiphertext, toMode: 'e2ee', target,
        }),
      });
    }
    return { action: 'migrate' as const, templates, runs: [] };
  })();
  const sessionDrafts = buildAccountEncryptionSessionDraftsDirective({
    candidates: params.sessionDrafts ?? [], target,
  });
  const authoringMemory = buildAccountEncryptionAuthoringMemoryDirective({
    candidates: params.authoringMemory ?? [], target,
  });
  const sessionFollowRules = buildAccountEncryptionSessionFollowRulesDirective({ candidates: params.sessionFollowRules ?? [], target });
  const projectRows = buildAccountEncryptionProjectRowsDirective({
    candidates: params.projectRows ?? [], target,
  });
  const workspaceExecutionConfig = buildAccountEncryptionWorkspaceExecutionConfigDirective({
    candidates: params.workspaceExecutionConfig ?? [], target,
  });
  const projectTrust = buildAccountEncryptionProjectTrustDirective({ candidates: params.projectTrust ?? [], target });
  const profileRows = buildAccountEncryptionProfileRowsDirective({
    snapshot: params.profileRows, target,
  });
  const promptLibrary = buildAccountEncryptionPromptLibraryDirective({ candidates: params.promptLibrary ?? [], target });
  const acpCatalog = buildAccountEncryptionAcpCatalogDirective({ candidate: params.acpCatalog, target });
  const providerConnections = buildAccountEncryptionProviderConnectionsDirective({ candidate: params.providerConnections, target });
  const mcpServerCatalog = buildAccountEncryptionMcpServerCatalogDirective({ candidate: params.mcpServerCatalog, target });
  const entityCatalogs = buildAccountEncryptionEntityCatalogDirectives(params, target);
  const connectedCatalogs = buildAccountEncryptionConnectedAccountCatalogDirectives(params, target);
  const unsignedRequest =
    AccountEncryptionMigrateUnsignedRequestSchema.parse({
      toMode: 'e2ee',
      expectedAccountVersion: params.expectedAccountVersion,
      expectedSigningKeyFingerprint:
        params.expectedSigningKeyFingerprint,
      expectedContentKeyFingerprint:
        params.expectedContentKeyFingerprint,
      expectedSettingsVersion: params.expectedSettingsVersion,
      settingsContent: settingsCiphertext === null ? null : { t: 'encrypted', c: settingsCiphertext },
      ...(settingsHistory ? { settingsHistory } : {}),
      connectedServices,
      automations,
      keyProof: {
        v: 1,
        publicKey: params.keyProof.publicKey,
        contentPublicKey: params.keyProof.contentPublicKey,
        contentPublicKeySig: params.keyProof.contentPublicKeySig,
      },
      ...params.storageDirectives,
      ...(params.recipientProof ? { targetAccountRecipient: params.recipientProof.targetAccountRecipient } : {}),
    ...entityCatalogs,
    ...connectedCatalogs,
      ...(params.passwordCredential ? { passwordCredential: params.passwordCredential } : {}),
      ...(sessionDrafts ? { sessionDrafts } : {}),
      ...(authoringMemory ? { authoringMemory } : {}),
      ...(sessionFollowRules ? { sessionFollowRules } : {}),
      ...(projectRows ? { projectRows } : {}),
      ...(workspaceExecutionConfig ? { workspaceExecutionConfig } : {}),
      ...(projectTrust ? { projectTrust } : {}),
      ...(profileRows ? { profileRows } : {}),
    ...(promptLibrary ? { promptLibrary } : {}),
    ...(acpCatalog ? { acpCatalog } : {}),
      ...(providerConnections ? { providerConnections } : {}),
      ...(mcpServerCatalog ? { mcpServerCatalog } : {}),
    });
  return await signAccountEncryptionMigrateToE2eeRequest({
    unsignedRequest, accountId: params.accountId, keyProof: params.keyProof, recipientProof: params.recipientProof,
  });
}

export async function signAccountEncryptionMigrateToE2eeRequest(params: Readonly<{
  unsignedRequest: AccountEncryptionMigrateUnsignedRequest;
  accountId: string;
  keyProof: Pick<Parameters<typeof buildAccountEncryptionMigrateToE2eeRequest>[0]['keyProof'], 'sign'>;
  recipientProof?: MigrationRecipientProof;
}>): Promise<AccountEncryptionMigrateRequest> {
  const { unsignedRequest } = params;
  if (params.recipientProof?.signContinuation) {
    const continuation = createAccountEncryptionMigrationContinuationV1(createAccountEncryptionMigrateRequestBindingDigestV1({
      request: unsignedRequest, accountId: params.accountId, sourceMode: 'plain',
    }));
    const proof = await params.recipientProof.signContinuation(continuation);
    return AccountEncryptionMigrateRequestSchema.parse({
      ...unsignedRequest, keyProof: { ...unsignedRequest.keyProof, ...proof },
    });
  }
  const signature = params.keyProof.sign(
    createAccountEncryptionMigrateProofSigningInputV1({
      request: unsignedRequest,
      accountId: params.accountId,
      sourceMode: 'plain',
    }),
  );
  return attachAccountEncryptionMigrateProofSignatureV1({
    request: unsignedRequest,
    signature,
  });
}
