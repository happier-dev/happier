import { AccountEncryptionMigrationItemReadError } from './accountEncryptionMigrationItemReadError';
import { admitAccountWritePolicy, openAccountScopedBlobCiphertextWithHistory } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { AccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { createRecoverySelectedResealHistoryReader } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { stripLocalOnlyAccountSettings } from '@/sync/domains/settings/localOnlyAccountSettings';
import type { Settings } from '@/sync/domains/settings/settings';
import { normalizeVoiceSettingsServerDelta } from '@/sync/domains/settings/voiceSettingsPersistence';
import { ConnectedServiceCredentialRecordV1Schema, type ConnectedServiceCredentialRecordV1, type ConnectedServiceCredentialRevisionBoundaryV1 } from '@happier-dev/protocol/connect/connected-service-schemas';
import { assertConnectedServiceCredentialRecordBinding } from '@happier-dev/protocol/connect/connectedServiceCredentialBinding';
import type { ConnectedServiceId } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { QualifiedConnectedAccountConfigurationSnapshotV4, QualifiedConnectedAccountCredentialSnapshotV4, QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';

import { getRandomBytes } from '@/platform/cryptoRandom';
import { convertAccountEncryptionMigrationTemplate } from './buildAccountEncryptionMigrationAutomations';
import { buildAccountEncryptionSettingsHistoryDirective, openSettingsSecretsForConversion, type AccountEncryptionSettingsHistoryMigrationCandidate } from './buildAccountEncryptionSettingsHistoryDirective';

import {
  AccountEncryptionMigrateRequestSchema,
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

type ConnectedServiceCredentialMetadataInput = Readonly<{
  kind: 'oauth' | 'token';
  providerEmail?: string | null;
  providerAccountId?: string | null;
  expiresAt?: number | null;
}>;

export async function buildAccountEncryptionMigrateToPlainRequest(params: Readonly<{
  sourceStorage: Extract<AccountScopedStorageContext, { mode: 'e2ee' }>;
  expectedAccountVersion: number;
  expectedSigningKeyFingerprint: string | null;
  expectedContentKeyFingerprint: string | null;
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
  fetchConnectedServiceCredentialSealed: (args: Readonly<{ serviceId: ConnectedServiceId; profileId: string }>) => Promise<Readonly<{
    sealed: Readonly<{ format: string; ciphertext: string }>;
    metadata: ConnectedServiceCredentialMetadataInput;
  }> & ConnectedServiceCredentialRevisionBoundaryV1>;
  fetchQualifiedConnectedAccountCredential?: (
    ref: QualifiedConnectedAccountRef,
  ) => Promise<QualifiedConnectedAccountCredentialSnapshotV4>;
  fetchQualifiedConnectedAccountConfiguration?: (
    ref: QualifiedConnectedAccountRef,
  ) => Promise<QualifiedConnectedAccountConfigurationSnapshotV4>;
  decryptAutomationTemplateRaw: (payloadCiphertext: string) => Promise<unknown | null>;
  resolveSession?: Parameters<typeof convertAccountEncryptionMigrationTemplate>[0]['resolveSession'];
}> & AccountEncryptionEntityCatalogMigrationCandidates & AccountEncryptionConnectedAccountCatalogMigrationCandidates): Promise<AccountEncryptionMigrateRequest> {
  const { material } = params.sourceStorage;

  const rawSettings = params.rawSettings ?? {};
  const settingsForServer = restoreAccountEncryptionAcpCatalogSettingsSource({ settings: restoreAccountEncryptionMcpServerCatalogSettingsSource({ settings: restoreAccountEncryptionPromptLibrarySettingsSources({
    settings: normalizeVoiceSettingsServerDelta(stripLocalOnlyAccountSettings(params.settings), rawSettings),
    rawSettings,
  }), rawSettings }), rawSettings });
  const history = createRecoverySelectedResealHistoryReader(params.sourceStorage.readPredecessorHistory);
  const targetSettings = { mode: 'plain' as const, material, readHistory: history.read };
  const { plainSettings, settingsHistory } = await (async () => {
    try {
      return {
        plainSettings: params.rawSettings === null ? null : await openSettingsSecretsForConversion(settingsForServer, targetSettings),
        settingsHistory: await buildAccountEncryptionSettingsHistoryDirective({ candidates: params.settingsHistory ?? [], target: targetSettings }),
      };
    } finally { history.dispose(); }
  })();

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
      const fetched = await params.fetchConnectedServiceCredentialSealed({ serviceId: profile.serviceId, profileId: profile.profileId });
      if (
        fetched.revisionSemantics !== 'revisioned'
        || !fetched.credentialRevision
      ) {
        throw new Error(
          `Connected service credential revision is unavailable (${profile.serviceId}/${profile.profileId})`,
        );
      }
      const opened = await openAccountScopedBlobCiphertextWithHistory({
        kind: 'connected_service_credential', material, ciphertext: fetched.sealed.ciphertext,
        readPredecessorHistory: params.sourceStorage.readPredecessorHistory,
      });
      if (!opened) {
        throw new AccountEncryptionMigrationItemReadError({ kind: 'connectedAccount', title: profile.displayName });
      }
      const recordParsed = ConnectedServiceCredentialRecordV1Schema.safeParse(opened.value);
      if (!recordParsed.success) {
        throw new AccountEncryptionMigrationItemReadError({ kind: 'connectedAccount', title: profile.displayName });
      }
      const record: ConnectedServiceCredentialRecordV1 = assertConnectedServiceCredentialRecordBinding({
        binding: profile,
        record: recordParsed.data,
      });
      credentials.push({
        serviceId: profile.serviceId,
        profileId: profile.profileId,
        kind: 'plain',
        record,
        metadata: fetched.metadata,
        expectedCredentialRevision: fetched.credentialRevision,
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
          toMode: 'plain',
          writePolicy: admitAccountWritePolicy({ mode: 'plain' }),
          material,
          readPredecessorHistory: params.sourceStorage.readPredecessorHistory,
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
          id: automation.id, templateCiphertext: automation.templateCiphertext, toMode: 'plain',
          decryptRaw: params.decryptAutomationTemplateRaw,
          resolveSession: params.resolveSession,
        }),
      });
    }
    return { action: 'migrate' as const, templates, runs: [] };
  })();
  const sessionDrafts = buildAccountEncryptionSessionDraftsDirective({
    candidates: params.sessionDrafts ?? [],
    target: { mode: 'plain' },
  });
  const authoringMemory = buildAccountEncryptionAuthoringMemoryDirective({
    candidates: params.authoringMemory ?? [], target: { mode: 'plain' },
  });
  const sessionFollowRules = buildAccountEncryptionSessionFollowRulesDirective({ candidates: params.sessionFollowRules ?? [], target: { mode: 'plain' } });
  const projectRows = buildAccountEncryptionProjectRowsDirective({
    candidates: params.projectRows ?? [], target: { mode: 'plain' },
  });
  const workspaceExecutionConfig = buildAccountEncryptionWorkspaceExecutionConfigDirective({
    candidates: params.workspaceExecutionConfig ?? [], target: { mode: 'plain' },
  });
  const projectTrust = buildAccountEncryptionProjectTrustDirective({ candidates: params.projectTrust ?? [], target: { mode: 'plain' } });
  const profileRows = buildAccountEncryptionProfileRowsDirective({
    snapshot: params.profileRows, target: { mode: 'plain' },
  });
  const promptLibrary = buildAccountEncryptionPromptLibraryDirective({ candidates: params.promptLibrary ?? [], target: { mode: 'plain' } });
  const catalogTarget = { mode: 'plain' as const, writePolicy: admitAccountWritePolicy({ mode: 'plain' }) };
  const acpCatalog = buildAccountEncryptionAcpCatalogDirective({ candidate: params.acpCatalog, target: catalogTarget });
  const providerConnections = buildAccountEncryptionProviderConnectionsDirective({ candidate: params.providerConnections, target: catalogTarget });
  const mcpServerCatalog = buildAccountEncryptionMcpServerCatalogDirective({ candidate: params.mcpServerCatalog, target: catalogTarget });
  const entityCatalogs = buildAccountEncryptionEntityCatalogDirectives(params, { mode: 'plain' });
  const connectedCatalogs = buildAccountEncryptionConnectedAccountCatalogDirectives(params, catalogTarget);
  return AccountEncryptionMigrateRequestSchema.parse({
    toMode: 'plain',
    expectedAccountVersion: params.expectedAccountVersion,
    expectedSigningKeyFingerprint:
      params.expectedSigningKeyFingerprint,
    expectedContentKeyFingerprint:
      params.expectedContentKeyFingerprint,
    expectedSettingsVersion: params.expectedSettingsVersion,
    settingsContent: plainSettings === null ? null : { t: 'plain', v: plainSettings },
    connectedServices,
    automations,
    ...params.storageDirectives,
    ...entityCatalogs,
    ...connectedCatalogs,
    ...(settingsHistory ? { settingsHistory } : {}),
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
}
