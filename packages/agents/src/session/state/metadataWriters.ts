import { type RoleWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import type { SessionDirectoryIntentV1 } from '@happier-dev/protocol/sessions/creation/sessionDirectoryIntentV1';
import { z } from 'zod/mini';
import type { AcpCatalogDefinitionV1 } from '@happier-dev/protocol/acp/catalog/catalogSchemasV1';
import { buildAcpConfiguredBackendV1 } from '@happier-dev/protocol/sessions/metadata/acpConfiguredBackendV1';
import { buildVoiceConversationBirthMetadataV1 } from '@happier-dev/protocol/voice/voiceConversationBirthV1';
import { ApprovalProfileIdV1Schema } from '@happier-dev/protocol/actions/approvalProfiles';
import { AgentNativeResumeIdentityV1Schema } from '@happier-dev/protocol/agents/nativeResumeIdentityV1';
import { SessionIdentityAdditionsV1Schema, type SessionIdentityAdditions } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import { SessionAttestedContextV1Schema, type SessionAttestedContextV1 } from '@happier-dev/protocol/sessions/creation/sessionAttestedContextV1';
import type { ProjectSessionDefaultsContextSelectionV1 } from '@happier-dev/protocol/projects/projectSessionDefaultsSelectionV1';
import { retainAgentAccountStartSettingsV1, type AdmittedAgentAccountSettingsV1, type SessionStartSettingsV1 } from '@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1';
import { ACCOUNT_SETTING_DEFINITIONS } from '@happier-dev/protocol/account/settings/accountSettings';
import { ConnectedServiceBindingsV2IngressSchema, ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { QualifiedConnectedAccountPurposeBindingV1 } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { SessionPromptStackV1Schema, type SessionPromptStackV1 } from '@happier-dev/protocol/sessions/context/sessionContextV1';
import type { SessionManagerV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import { PluginUiNewSessionSeedOriginV1Schema, type PluginUiNewSessionSeedOriginV1 } from '@happier-dev/protocol/plugins/ui/newSessionSeedOrigin';
import { SessionRolesV1Schema, snapshotSessionRolesAtSpawnV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { writeSessionCapabilitySelectionToMetadataV1 } from '@happier-dev/protocol/reach/sessionCapabilityMetadataV1';
import { AcpConfigOptionOverridesV1Schema, AcpSessionModeOverrideV1Schema, buildSessionConfigOptionOverridesFromServerStart } from '@happier-dev/protocol/sessions/metadata/overrides';
import type { TranscriptToolCalls } from '@happier-dev/protocol/sessions/metadata/transcriptToolCalls';
import { isCloudRuntimeDescriptor } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';
import type { AgentSessionConfigurationSnapshotV1 } from '@happier-dev/protocol/runtime/agentSessionConfigurationV1';
import type { ConnectedServiceBindingsV2, SessionOwnerMetadataV1, SessionCreationCorrespondenceV1, MachinePoolSelectionOriginV1, ConnectedServiceMaterializationIdentityV1, SessionRolesV1, SessionCapabilitySelectionV1, AcpConfigOptionOverridesV1 } from '@happier-dev/protocol';
import type { SessionTeamCredentialBindingIntentListV1 } from '@happier-dev/protocol/teams';
import type {
  RuntimeDescriptorV1,
  ProviderBoundModelRef,
  SessionModelSelectionV2,
  SessionMetadata,
  SessionStateFieldId,
  SessionStateFieldValue,
} from '@happier-dev/protocol';
import { isCarriedReasoningEffortUnavailable, PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import type { ProviderModelDescriptorV1 } from '@happier-dev/protocol/models/descriptor';
import { ProviderBoundModelRefSchema, SessionModelSelectionIntentV1Schema } from '@happier-dev/protocol/providers/model-selection';
import { SessionModelSelectionV2Schema, type SessionModelSelection } from '@happier-dev/protocol/providers/selection/schemas';
import type { SessionModelMutationExpectedV1, SessionModelMutationReversalV1, SessionModelMutationScopeV1 } from '@happier-dev/protocol/sessions/control/modelTransitionV1';

import { readLeveledSettingChoiceV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { writeSessionWorkCapacityLimitV1ToMetadata } from '@happier-dev/protocol/sessions/work/workCapacityV1';
import type { SessionStateFieldWriteValue } from './_types.js';
import {
  clearMatchingAcpConfigOptionIntentFromMetadata,
  readAcpConfigOptionIntentFromMetadata,
  writeAcpConfigOptionIntentToMetadata,
  writeAcpSessionModeIntentToMetadata,
  writeModelIntentToMetadata,
  readModelIntentFromMetadata,
  readModelIntentUpdatedAtFromMetadata,
  resetModelBoundConfigOptionIntents,
  writePermissionModeIntentToMetadata,
} from './bindings/intent.js';
import { MODEL_OVERRIDE_KEY, MODEL_SELECTION_INTENT_KEY } from './bindings/metadataKeys.js';
import { readAcpSessionModeIntentFromMetadata } from './bindings/sessionModeIntent.js';
import { writeRuntimeDescriptorSessionState } from './bindings/runtimeDescriptor.js';
import { summaryTextBinding } from './bindings/summaryText.js';
import { writeTranscriptToolCallsViewPreferences } from './bindings/transcriptToolCalls.js';
import { writeProviderSessionIdSessionState, type ProviderSessionIdMetadataKey } from './bindings/providerSessionId.js';
import {
  clearSessionStateFieldFromMetadata,
  createSessionStateFieldMetadataUpdater,
  hasSessionStateFieldMetadataBinding,
  publishSessionStateFieldMutationToMetadata,
  publishSessionStateFieldToMetadata,
  writeSessionStateFieldToMetadata,
} from './bindings/publishField.js';
export { readSessionStateFieldApprovalBasis, SessionStateFieldApprovalConflict } from './bindings/publishField.js';

export {
  clearSessionStateFieldFromMetadata,
  createSessionStateFieldMetadataUpdater,
  hasSessionStateFieldMetadataBinding,
  publishSessionStateFieldMutationToMetadata,
  publishSessionStateFieldToMetadata,
  writeSessionStateFieldToMetadata,
};

export { normalizeLegacyAgentVocabularySessionMetadata } from './legacyAgentVocabularyMetadata.js';

export {
  projectCurrentAgentSessionView,
  type CurrentAgentSessionViewStatePolicyV1,
  type ProjectCurrentAgentSessionViewParamsV1,
} from './projectCurrentAgentSessionView.js';

export type SessionStateMetadataUpdateV1<F extends SessionStateFieldId = SessionStateFieldId> = Readonly<{
  fieldId: F;
  value: SessionStateFieldValue<F>;
}>;

export function applySessionStateUpdatesToMetadata<TMetadata extends SessionMetadata>(
  metadata: TMetadata,
  updates: readonly SessionStateMetadataUpdateV1[],
): TMetadata {
  let next: SessionMetadata = metadata;
  for (const update of updates) {
    next = writeSessionStateFieldToMetadata(
      next,
      update.fieldId,
      update.value as never,
    );
  }
  return next as TMetadata;
}

export function applyRuntimeDescriptorSessionMetadata<TMetadata extends SessionMetadata>(
  metadata: TMetadata,
  descriptor: RuntimeDescriptorV1 | null,
): TMetadata {
  return writeRuntimeDescriptorSessionState(metadata, descriptor);
}

export function buildRuntimeDescriptorSessionMetadata(
  descriptor: RuntimeDescriptorV1 | null,
): SessionMetadata {
  return applyRuntimeDescriptorSessionMetadata({}, descriptor);
}

export function applyProviderSessionIdSessionMetadata<TMetadata extends Record<string, unknown>>(
  metadata: TMetadata,
  update: Readonly<{
    metadataKey: ProviderSessionIdMetadataKey | null;
    value: string | null | undefined;
  }>,
): TMetadata {
  return writeProviderSessionIdSessionState(metadata, update);
}

export function buildProviderSessionIdSessionMetadata(
  update: Readonly<{
    metadataKey: ProviderSessionIdMetadataKey;
    value: string | null | undefined;
  }>,
): SessionMetadata {
  return applyProviderSessionIdSessionMetadata({}, update);
}

export function applyDisplayTitleSessionMetadata<TMetadata extends SessionMetadata>(
  metadata: TMetadata,
  value: SessionStateFieldWriteValue<'display.title'>,
): TMetadata {
  return summaryTextBinding.write(metadata, { value }) as TMetadata;
}

export function applyPermissionModeIntentSessionMetadata<TMetadata extends SessionMetadata>(
  metadata: TMetadata,
  value: SessionStateFieldWriteValue<'intent.permissionMode'>,
): TMetadata {
  return writePermissionModeIntentToMetadata(metadata, {
    permissionMode: value.permissionMode,
    updatedAt: value.updatedAt,
  }) as TMetadata;
}

export function clearPermissionModeIntentSessionMetadata<TMetadata extends SessionMetadata>(
  metadata: TMetadata,
): TMetadata {
  return clearSessionStateFieldFromMetadata(metadata, 'intent.permissionMode') as TMetadata;
}

export function applyModelIntentSessionMetadata<TMetadata extends SessionMetadata>(
  metadata: TMetadata,
  value: SessionStateFieldWriteValue<'intent.model'>,
): TMetadata {
  return writeModelIntentToMetadata(metadata, {
    v: 1,
    selection: value.selection,
    updatedAt: value.updatedAt,
  }) as TMetadata;
}

/** The stored V1 intent (and its legacy projection) is exactly what writing `selection` would store. */
function holdsExactModelIntent(metadata: SessionMetadata, selection: ProviderBoundModelRef, updatedAt: number): boolean {
  const record = metadata as Readonly<Record<string, unknown>>;
  if (updatedAt <= 0 || record.modelSelectionIntentV2 !== undefined) return false;
  const { [MODEL_SELECTION_INTENT_KEY]: _intent, [MODEL_OVERRIDE_KEY]: _legacy, ...rest } = record;
  const rewritten = writeModelIntentToMetadata(rest as SessionMetadata, { v: 1, selection, updatedAt }) as Readonly<Record<string, unknown>>;
  return JSON.stringify(rewritten[MODEL_SELECTION_INTENT_KEY]) === JSON.stringify(record[MODEL_SELECTION_INTENT_KEY])
    && JSON.stringify(rewritten[MODEL_OVERRIDE_KEY] ?? null) === JSON.stringify(record[MODEL_OVERRIDE_KEY] ?? null);
}

export function createModelIntentMetadataCasCandidate(input: Readonly<{
  selection: ProviderBoundModelRef;
  nowMs?: () => number;
  captureBefore?: boolean;
  /** Live owner capture requires durable intent to match its proven active tuple. */
  requiredBefore?: ProviderBoundModelRef;
  ownerScope?: SessionModelMutationScopeV1;
  expected?: Extract<SessionModelMutationExpectedV1, { owner: 'inactive' }>;
}>): Readonly<{
  update<TMetadata extends SessionMetadata>(metadata: TMetadata): TMetadata;
  readState(): Readonly<{ accepted: boolean; updatedAt: number | null; refusal?: 'conflict' | 'unsupported';
    reversal?: Extract<SessionModelMutationReversalV1, { owner: 'inactive' }> }>;
}> {
  const selection = ProviderBoundModelRefSchema.parse(input.selection);
  const nowMs = input.nowMs ?? Date.now;
  let updatedAt: number | null = null;
  /** Set when the stored intent already held this selection: nothing was written. */
  let heldUpdatedAt: number | null = null;
  let accepted = false;
  let refusal: 'conflict' | 'unsupported' | undefined;
  let reversal: Extract<SessionModelMutationReversalV1, { owner: 'inactive' }> | undefined;

  return Object.freeze({
    update<TMetadata extends SessionMetadata>(metadata: TMetadata): TMetadata {
      accepted = false;
      heldUpdatedAt = null;
      refusal = undefined;
      reversal = undefined;
      const canonicalBefore = SessionModelSelectionIntentV1Schema.safeParse(metadata.modelSelectionIntentV1);
      if (input.captureBefore || input.expected) {
        const ownerScope = input.ownerScope;
        if (!ownerScope) {
          refusal = input.expected ? 'conflict' : 'unsupported';
          return metadata;
        }
        if (input.expected && (input.expected.scope.serverId !== ownerScope.serverId
          || input.expected.scope.accountId !== ownerScope.accountId
          || input.expected.scope.sessionId !== ownerScope.sessionId)) {
          refusal = 'conflict';
          return metadata;
        }
        // V2/legacy/absent intent needs its own exact restoration contract.
        // Ordinary writes retain their established compatibility behavior.
        if (!canonicalBefore.success || canonicalBefore.data.selection === null || metadata.modelSelectionIntentV2 !== undefined) {
          refusal = input.expected ? 'conflict' : 'unsupported';
          return metadata;
        }
        // The Session setter re-derives the Agent target rather than accepting
        // it from the caller. Do not promise an inverse it cannot express.
        if (canonicalBefore.data.selection.agentTargetKey !== selection.agentTargetKey) {
          refusal = input.expected ? 'conflict' : 'unsupported';
          return metadata;
        }
        if (input.requiredBefore && (canonicalBefore.data.selection.agentTargetKey !== input.requiredBefore.agentTargetKey
          || canonicalBefore.data.selection.providerConnectionId !== input.requiredBefore.providerConnectionId
          || canonicalBefore.data.selection.modelId !== input.requiredBefore.modelId)) {
          refusal = 'conflict';
          return metadata;
        }
        if (input.expected && (canonicalBefore.data.updatedAt !== input.expected.updatedAt
          || canonicalBefore.data.selection.agentTargetKey !== input.expected.selection.agentTargetKey
          || canonicalBefore.data.selection.providerConnectionId !== input.expected.selection.providerConnectionId
          || canonicalBefore.data.selection.modelId !== input.expected.selection.modelId)) {
          refusal = 'conflict';
          return metadata;
        }
      }
      const currentUpdatedAt = readModelIntentUpdatedAtFromMetadata(metadata);
      // An ordinary write of the intent this Session already holds is no change: a prompt
      // re-submits the Session's model every turn and must not mint a newer timestamp.
      // Conditional/capture writes keep their explicit receipts.
      if (!input.captureBefore && !input.expected && holdsExactModelIntent(metadata, selection, currentUpdatedAt)) {
        accepted = true;
        heldUpdatedAt = currentUpdatedAt;
        return metadata;
      }
      updatedAt ??= Math.max(
        nowMs(),
        currentUpdatedAt + 1,
      );
      if (currentUpdatedAt >= updatedAt) {
        return metadata;
      }
      const next = writeModelIntentToMetadata(metadata, {
        v: 1,
        selection,
        updatedAt,
      }) as TMetadata;
      const persisted = readModelIntentFromMetadata(next);
      const canonical = SessionModelSelectionIntentV1Schema.safeParse(persisted);
      const persistedSelection = canonical.success ? canonical.data.selection : null;
      accepted = canonical.success
        && canonical.data.updatedAt === updatedAt
        && persistedSelection !== null
        && persistedSelection.agentTargetKey === selection.agentTargetKey
        && persistedSelection.providerConnectionId === selection.providerConnectionId
        && persistedSelection.modelId === selection.modelId;
      if (accepted && input.captureBefore && canonicalBefore.success && canonicalBefore.data.selection !== null && input.ownerScope) {
        reversal = { owner: 'inactive', scope: input.ownerScope, before: canonicalBefore.data.selection, applied: selection, updatedAt };
      }
      return next;
    },
    readState: () => ({ accepted, updatedAt: heldUpdatedAt ?? updatedAt, ...(refusal ? { refusal } : {}), ...(reversal ? { reversal } : {}) }),
  });
}

/** The account picked with a model joins the Session's saved accounts, where every later start finds it. */
export function withPickedModelAccount(saved: ConnectedServiceBindingsV2 | null, { target }: QualifiedConnectedAccountPurposeBindingV1): ConnectedServiceBindingsV2 {
  const service = buildQualifiedPluginContributionKey(target.kind === 'group' ? target.service : target.account.service);
  return ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId: { ...saved?.bindingsByServiceId,
    [service]: target.kind === 'group'
      ? { source: 'connected', selection: 'group', groupId: target.groupId }
      : { source: 'connected', selection: 'profile', profileId: target.account.accountId } } });
}

/**
 * V2 companion of the existing model-intent CAS owner. Team selections cannot
 * be projected onto the V1 Provider-connection tuple without changing their
 * meaning, so they remain exact under the V2 metadata key while sharing the
 * same owner ordering and retry semantics.
 */
export function createModelIntentV2MetadataCasCandidate(input: Readonly<{
  selection: SessionModelSelectionV2;
  /** Exact projected model options, or null when the selected model declares none. */
  selectedModelOptions?: NonNullable<ProviderModelDescriptorV1['modelOptions']> | null;
  /** The exact account picked with the model. The model choice itself names no account. */
  connectedAccountBinding?: QualifiedConnectedAccountPurposeBindingV1;
  nowMs?: () => number;
}>): Readonly<{
  update<TMetadata extends SessionMetadata>(metadata: TMetadata): TMetadata;
  readState(): Readonly<{ accepted: boolean; updatedAt: number | null }>;
}> {
  const requested = SessionModelSelectionV2Schema.parse(input.selection);
  const nowMs = input.nowMs ?? Date.now;
  let updatedAt: number | null = null;
  let accepted = false;

  return Object.freeze({
    update<TMetadata extends SessionMetadata>(metadata: TMetadata): TMetadata {
      accepted = false;
      const record = metadata as Record<string, unknown>;
      const currentUpdatedAt = readModelIntentUpdatedAtFromMetadata(metadata);
      const effort = input.selectedModelOptions === undefined
        ? null : readAcpConfigOptionIntentFromMetadata(metadata, PROVIDER_REASONING_EFFORT_OPTION_ID);
      updatedAt ??= Math.max(nowMs(), currentUpdatedAt + 1, (effort?.updatedAt ?? 0) + 1);
      if (currentUpdatedAt >= updatedAt) return metadata;

      const persisted = SessionModelSelectionV2Schema.parse({ ...requested, updatedAt });
      const next: Record<string, unknown> = {
        ...record,
        modelSelectionIntentV2: persisted,
      };
      if (input.connectedAccountBinding) {
        const saved = createStoredReadSchema(ConnectedServiceBindingsV2IngressSchema).safeParse(record.connectedServices);
        next.connectedServices = withPickedModelAccount(saved.success ? saved.data : null, input.connectedAccountBinding);
        next.connectedServicesUpdatedAt = Math.max(updatedAt,
          typeof record.connectedServicesUpdatedAt === 'number' ? record.connectedServicesUpdatedAt + 1 : 0);
      }
      delete next.modelSelectionIntentV1;
      delete next.modelOverrideV1;
      accepted = true;
      const previous = SessionModelSelectionV2Schema.safeParse(record.modelSelectionIntentV2);
      const selectionChanged = !previous.success || JSON.stringify(previous.data.ref) !== JSON.stringify(requested.ref);
      const withModelBoundChoicesReset = selectionChanged ? resetModelBoundConfigOptionIntents(next, updatedAt) : next;
      return (effort && isCarriedReasoningEffortUnavailable(effort, updatedAt, input.selectedModelOptions)
        ? writeAcpConfigOptionIntentToMetadata(withModelBoundChoicesReset, { configId: effort.configId, value: null, updatedAt })
        : withModelBoundChoicesReset) as TMetadata;
    },
    readState: () => ({ accepted, updatedAt }),
  });
}

export function isInactiveModelIntentSessionActiveError(
  error: unknown,
): error is Error & {
  code: 'session_active';
  retryable: false;
} {
  return error instanceof Error
    && (error as { code?: unknown }).code === 'session_active'
    && (error as { retryable?: unknown }).retryable === false;
}

/**
 * Canonical active/inactive disposition for a model-intent mutation.
 *
 * The initial activity projection is only a routing hint. An inactive write
 * becomes authoritative only when its conditioned metadata CAS commits. If
 * the Session row instead proves an active publisher, callers re-resolve that
 * publisher once and must not fall back to metadata again.
 */
export async function runModelIntentAtAuthoritativeDisposition<
  TInactive,
  TActive,
>(params: Readonly<{
  observedActive: boolean;
  updateInactiveIntent: () => Promise<TInactive>;
  invokeObservedActiveOwner: () => Promise<TActive>;
  resolveAndInvokeActiveOwnerAfterConflict: () => Promise<TActive>;
}>): Promise<TInactive | TActive> {
  if (params.observedActive) {
    return await params.invokeObservedActiveOwner();
  }
  try {
    return await params.updateInactiveIntent();
  } catch (error) {
    if (!isInactiveModelIntentSessionActiveError(error)) {
      throw error;
    }
    return await params.resolveAndInvokeActiveOwnerAfterConflict();
  }
}

export function clearModelIntentSessionMetadata<TMetadata extends SessionMetadata>(
  metadata: TMetadata,
): TMetadata {
  return clearSessionStateFieldFromMetadata(metadata, 'intent.model') as TMetadata;
}

export function applyAcpSessionModeIntentSessionMetadata<TMetadata extends SessionMetadata>(
  metadata: TMetadata,
  value: SessionStateFieldWriteValue<'intent.acpSessionMode'>,
): TMetadata {
  return writeAcpSessionModeIntentToMetadata(metadata, value);
}

/** Leaves the current Mode for the one it replaced. A person who chose something else instead ends it without going back. */
export function leaveAcpSessionModeIntentSessionMetadata<TMetadata extends SessionMetadata>(
  metadata: TMetadata,
  input: Readonly<{ updatedAt: number; goesBack: boolean }>,
): TMetadata {
  return writeAcpSessionModeIntentToMetadata(metadata, {
    modeId: input.goesBack ? readAcpSessionModeIntentFromMetadata(metadata)?.resumeModeId ?? null : null,
    updatedAt: input.updatedAt,
  });
}

export function clearAcpSessionModeIntentSessionMetadata<TMetadata extends SessionMetadata>(
  metadata: TMetadata,
): TMetadata {
  return clearSessionStateFieldFromMetadata(metadata, 'intent.acpSessionMode') as TMetadata;
}

export function applyAcpConfigOptionIntentSessionMetadata<TMetadata extends SessionMetadata>(
  metadata: TMetadata,
  value: SessionStateFieldWriteValue<'intent.acpConfigOption'>,
): TMetadata {
  return writeAcpConfigOptionIntentToMetadata(metadata, {
    configId: value.configId,
    value: value.value,
    updatedAt: value.updatedAt,
  }) as TMetadata;
}

export function clearAcpConfigOptionIntentSessionMetadata<TMetadata extends SessionMetadata>(
  metadata: TMetadata,
  expected?: Readonly<{ configId: string; value: string | number | boolean | null; updatedAt: number }>,
): TMetadata {
  if (expected) return clearMatchingAcpConfigOptionIntentFromMetadata(metadata, expected) as TMetadata;
  return clearSessionStateFieldFromMetadata(metadata, 'intent.acpConfigOption') as TMetadata;
}


type SessionBirthMetadataFieldsV1 = Pick<SessionOwnerMetadataV1, 'work'>
  & Pick<NonNullable<SessionOwnerMetadataV1['runtime']>, 'allowedTools' | 'unlistedTools' | 'workspaceWrites' | 'nativeSandbox' | 'approvalProfileId' | 'approvalProfileTeamOrGroupDerived' | 'tellLeadWhenQuietAfterMs' | 'sessionMessageCollect'>
  & Pick<NonNullable<SessionOwnerMetadataV1['system']>, 'attestedContext'>;

export type CommittedLaunchMetadataOptionsV1 = Readonly<{
  machineId?: string;
  manager?: SessionManagerV1;
  tellLeadWhenQuietAfterMs?: SessionBirthMetadataFieldsV1['tellLeadWhenQuietAfterMs'];
  initialWorkCapacityLimit?: number | null;
  directoryKind?: 'path' | 'managed';
  sessionMessageCollect?: SessionBirthMetadataFieldsV1['sessionMessageCollect'];
  profileId?: string | null;
  sessionCreationCorrespondence?: SessionCreationCorrespondenceV1;
  placementOrigin?: MachinePoolSelectionOriginV1;
  runtimeDescriptorV1?: RuntimeDescriptorV1;
  resume?: string;
  connectedServices?: unknown;
  connectedServicesUpdatedAt?: number;
  agentAccountSettings?: AdmittedAgentAccountSettingsV1;
  startProvenance?: NonNullable<SessionBirthMetadataFieldsV1['work']>['sessionStartProvenanceV1'];
  startSettingsApplied?: SessionStartSettingsV1;
  initialSessionRolesV1?: SessionRolesV1;
  capabilitySelection?: SessionCapabilitySelectionV1;
  initialTitle?: string;
  initialToolCalls?: TranscriptToolCalls;
  permissionMode?: SessionStateFieldWriteValue<'intent.permissionMode'>['permissionMode'];
  permissionModeUpdatedAt?: number;
  modelSelection?: SessionModelSelection;
  teamCredentialBindings?: SessionTeamCredentialBindingIntentListV1;
  sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1;
  allowedTools?: readonly string[];
  unlistedTools?: 'ask' | 'deny';
  workspaceWrites?: RoleWorkspaceWritesV1;
  nativeSandbox?: 'on' | 'off';
  identity?: SessionIdentityAdditions;
  attestedContext?: SessionAttestedContextV1;
  memoryEnabled?: boolean;
  promptStack?: SessionPromptStackV1;
  approvalProfileId?: string | null;
  approvalProfileTeamOrGroupDerived?: boolean;
  authoringOrigin?: PluginUiNewSessionSeedOriginV1;
}>;

/** All fresh row creators use the same birth facts; source metadata cannot choose a child's kind. */
export function applyInitialSessionCreationFactsToMetadata<TMetadata extends SessionMetadata & Pick<SessionBirthMetadataFieldsV1, 'work' | 'approvalProfileId' | 'approvalProfileTeamOrGroupDerived'>>(
    metadata: TMetadata,
    facts: Readonly<{ allowedTools?: readonly string[]; unlistedTools?: 'ask' | 'deny'; workspaceWrites?: RoleWorkspaceWritesV1; nativeSandbox?: 'on' | 'off'; identity?: SessionIdentityAdditions;
        /** The manager this Session starts under. Its start instructions name it, so no later message repeats it. */
        manager?: SessionManagerV1; tellLeadWhenQuietAfterMs?: SessionBirthMetadataFieldsV1['tellLeadWhenQuietAfterMs']; attestedContext?: SessionAttestedContextV1; memoryEnabled?: boolean; promptStack?: SessionPromptStackV1; approvalProfileId?: string | null; approvalProfileTeamOrGroupDerived?: boolean;
        authoringOrigin?: PluginUiNewSessionSeedOriginV1; initialToolCalls?: TranscriptToolCalls; initialTitle?: string;
        sessionMessageCollect?: SessionBirthMetadataFieldsV1['sessionMessageCollect'];
        initialWorkCapacityLimit?: number | null;
        accountSettings?: Readonly<Record<string, unknown>>; startSettingsApplied?: SessionStartSettingsV1; agentAccountSettings?: AdmittedAgentAccountSettingsV1 }>,
): Omit<TMetadata, keyof SessionIdentityAdditions | 'work' | 'allowedTools' | 'unlistedTools' | 'workspaceWrites' | 'nativeSandbox' | 'attestedContext' | 'approvalProfileId' | 'approvalProfileTeamOrGroupDerived' | 'lastNotifiedManagerSessionId' | 'tellLeadWhenQuietAfterMs' | 'sessionMessageCollect'> & SessionIdentityAdditions & { lastNotifiedManagerSessionId?: string }
    & Pick<SessionBirthMetadataFieldsV1, 'allowedTools' | 'unlistedTools' | 'workspaceWrites' | 'nativeSandbox' | 'attestedContext' | 'approvalProfileId' | 'approvalProfileTeamOrGroupDerived' | 'tellLeadWhenQuietAfterMs' | 'sessionMessageCollect'> & { work: NonNullable<SessionBirthMetadataFieldsV1['work']> } {
    const { bot: _inheritedBot, botFace: _inheritedBotFace, createdAsBot: _inheritedCreatedAsBot, skipMemoryUpkeep: _inheritedUpkeepChoice,
        approvalProfileId: inheritedApprovalProfileId, approvalProfileTeamOrGroupDerived: inheritedApprovalProfileTeamOrGroupDerived, allowedTools: _inheritedAllowedTools,
        unlistedTools: _inheritedUnlistedTools, workspaceWrites: _inheritedWorkspaceWrites,
        nativeSandbox: _inheritedNativeSandbox, lastNotifiedManagerSessionId: _inheritedManager,
        tellLeadWhenQuietAfterMs: _inheritedQuietInterval, sessionMessageCollect: _inheritedCollectionInterval,
        attestedContext: _inheritedAttestation, work, ...base } = facts.initialTitle
        ? applyDisplayTitleSessionMetadata(metadata, { title: facts.initialTitle, staleBehavior: 'bump-if-value-changed' }) : metadata;
    const { sessionStartSettingsV1: _inheritedStartSettings, sessionStartProjectContextV1: _inheritedProjectContext,
        ...otherWork } = work ?? {};
    const startSettings = retainAgentAccountStartSettingsV1(facts.startSettingsApplied, facts.agentAccountSettings);
    // Leaving out the upkeep is a choice for the start alone; the Session doesn't keep it.
    const { skipMemoryUpkeep: _upkeepChoice, ...identity } = facts.identity === undefined ? {} : SessionIdentityAdditionsV1Schema.parse(facts.identity);
    const approvalProfileId = facts.approvalProfileId === undefined ? inheritedApprovalProfileId
        : z.nullable(ApprovalProfileIdV1Schema).parse(facts.approvalProfileId);
    const approvalProfileTeamOrGroupDerived = facts.approvalProfileTeamOrGroupDerived
        ?? (facts.approvalProfileId === undefined ? inheritedApprovalProfileTeamOrGroupDerived : false);
    const memorySetting = identity.bot?.kind === 'bot' ? 'memoryUseInNewBots' : 'memoryUseInNewSessions';
    const memoryEnabled = facts.memoryEnabled ?? ACCOUNT_SETTING_DEFINITIONS[memorySetting].schema.parse(
        facts.accountSettings && Object.prototype.propertyIsEnumerable.call(facts.accountSettings, memorySetting)
            ? facts.accountSettings[memorySetting] : undefined,
    );
    const birth = {
        ...base,
        ...identity,
        ...(facts.manager === undefined ? {} : { lastNotifiedManagerSessionId: facts.manager.sessionId }),
        ...(facts.tellLeadWhenQuietAfterMs === undefined ? {} : { tellLeadWhenQuietAfterMs: facts.tellLeadWhenQuietAfterMs }),
        ...(facts.sessionMessageCollect === undefined ? {} : { sessionMessageCollect: facts.sessionMessageCollect }),
        ...(approvalProfileId === undefined ? {} : { approvalProfileId,
            approvalProfileTeamOrGroupDerived: approvalProfileTeamOrGroupDerived ?? false }),
        ...(facts.attestedContext === undefined ? {} : { attestedContext: SessionAttestedContextV1Schema.parse(facts.attestedContext) }),
        ...(facts.allowedTools === undefined ? {} : { allowedTools: [...facts.allowedTools] }),
        ...(facts.unlistedTools === undefined ? {} : { unlistedTools: facts.unlistedTools }),
        ...(facts.workspaceWrites === undefined ? {} : { workspaceWrites: facts.workspaceWrites }),
        ...(facts.nativeSandbox === undefined ? {} : { nativeSandbox: facts.nativeSandbox }),
        work: { ...otherWork,
            ...(startSettings === undefined ? {} : { sessionStartSettingsV1: startSettings }),
            ...(facts.initialToolCalls === undefined ? {} : {
                viewPreferences: writeTranscriptToolCallsViewPreferences(work?.viewPreferences, facts.initialToolCalls),
            }),
            ...(facts.authoringOrigin === undefined ? {} : { authoringOriginV1: PluginUiNewSessionSeedOriginV1Schema.parse(facts.authoringOrigin) }),
            ...(facts.promptStack === undefined ? {} : { promptStack: SessionPromptStackV1Schema.parse(facts.promptStack) }),
            memoryEnabled },
    };
    const limit = facts.initialWorkCapacityLimit === undefined
        ? readLeveledSettingChoiceV1(facts.startSettingsApplied?.coordinationWorkAtOnce && {
            coordinationWorkAtOnce: facts.startSettingsApplied.coordinationWorkAtOnce.value,
        }, 'coordinationWorkAtOnce')
        : { ok: true as const, value: { limit: facts.initialWorkCapacityLimit } };
    return facts.manager || !limit?.ok || limit.value.limit === null ? birth
        : writeSessionWorkCapacityLimitV1ToMetadata(birth, limit.value.limit);
}

/**
 * The private facts of a Session its person starts on another person's Machine. That Machine can't open or extend
 * them, so they must already name where the Session runs, or the person's own devices can't reach it, the permission
 * mode, or those devices send 'default' with every message, the model with its source, or they take it for one of the
 * Agent's own. They also carry the configured Agent's identity and name, its mode and options, and the Role and
 * Crew it started with.
 */
export function buildScopedSessionBirthMetadata(
    machineId: string,
    start: Parameters<typeof applyInitialSessionCreationFactsToMetadata>[1]
        & BirthChoices
        & Readonly<{
            roleId?: string;
            initialSessionRolesV1?: SessionRolesV1;
            agentModeId?: string;
            configuration?: AgentSessionConfigurationSnapshotV1;
            profileId?: string | null;
            directory: SessionDirectoryIntentV1;
            configuredAgent?: Pick<AcpCatalogDefinitionV1, 'id' | 'title' | 'updatedAt'>;
            sessionStartProjectContext?: ProjectSessionDefaultsContextSelectionV1;
        }>,
) {
    const { directory, roleId, configuration, configuredAgent, sessionStartProjectContext } = start;
    const sessionRolesV1 = start.initialSessionRolesV1 ?? (roleId ? snapshotSessionRolesAtSpawnV1({ roleId, roles: {} }) : undefined);
    const modeId = start.agentModeId ?? configuration?.mode.value;
    // The other Machine keeps this person's work in their own private folder, also inside a Dev Container.
    const chosen = applySessionConfigOptionOverridesToMetadata(applyBirthChoices({ machineId,
        ...(start.profileId ? { profileId: start.profileId } : {}),
        ...(directory.kind === 'path' ? { path: directory.path } : { sessionDirectoryV1: { v: 1 as const, kind: 'managed' as const } }),
    }, start), configuration ? buildSessionConfigOptionOverridesFromServerStart(configuration) : null);
    const birth = applyInitialSessionCreationFactsToMetadata(modeId ? applyAcpSessionModeIntentSessionMetadata(chosen, {
        v: 1, modeId, updatedAt: configuration?.mode.updatedAtMs || Date.now(),
    }) : chosen, start);
    return {
        ...birth,
        ...(configuredAgent ? { acpConfiguredBackendV1: buildAcpConfiguredBackendV1({
            backendId: configuredAgent.id,
            title: configuredAgent.title,
            updatedAt: configuredAgent.updatedAt,
        }) } : {}),
        work: {
            ...birth.work,
            ...(sessionRolesV1 ? { sessionRolesV1 } : {}),
            ...(sessionStartProjectContext?.projectRef || sessionStartProjectContext?.sourceRef
                ? { sessionStartProjectContextV1: sessionStartProjectContext } : {}),
        },
    };
}

export function applySessionConfigOptionOverridesToMetadata<TMetadata extends SessionMetadata>(
    metadata: TMetadata,
    overrides: AcpConfigOptionOverridesV1 | null,
): TMetadata {
    if (!overrides) return metadata;

    let nextMetadata = metadata;
    for (const [configId, entry] of Object.entries(overrides.overrides)) {
        nextMetadata = applyAcpConfigOptionIntentSessionMetadata(nextMetadata, {
            v: 1,
            configId,
            value: entry.value,
            updatedAt: entry.updatedAt,
        });
    }

    return nextMetadata;
}

/**
 * The Mode and options a person chose, under the names they have in the owner facts. Every message of that person
 * carries them, for a runner on somebody else's computer that can't read those facts.
 */
export function readSessionMessageChoices(source: unknown) {
    const record = source && typeof source === 'object' ? source as Readonly<Record<string, unknown>> : {};
    const mode = AcpSessionModeOverrideV1Schema.safeParse(record.sessionModeOverrideV1);
    const options = AcpConfigOptionOverridesV1Schema.safeParse(record.sessionConfigOptionOverridesV1);
    return {
        ...(mode.success ? { sessionModeOverrideV1: mode.data } : {}),
        ...(options.success && Object.keys(options.data.overrides).length > 0 ? { sessionConfigOptionOverridesV1: options.data } : {}),
    };
}
export type SessionMessageChoices = ReturnType<typeof readSessionMessageChoices>;

/** The newest choice wins, so a message delivered late never turns a newer one back. */
export function applySessionMessageChoicesToMetadata<TMetadata extends SessionMetadata>(
    metadata: TMetadata, choices: SessionMessageChoices,
): TMetadata {
    const { sessionModeOverrideV1: mode, sessionConfigOptionOverridesV1: options } = choices;
    return applySessionConfigOptionOverridesToMetadata(
        mode ? writeAcpSessionModeIntentToMetadata(metadata, mode, 'drop') : metadata,
        options ?? null,
    );
}

export function generateConnectedServiceMaterializationIdentityV1(params: Readonly<{
    now?: () => number;
    randomBytes: (length: number) => Uint8Array;
}>): ConnectedServiceMaterializationIdentityV1 {
    const now = Math.max(0, Math.trunc(params.now?.() ?? Date.now()));
    const hex = Array.from(params.randomBytes(8), byte => byte.toString(16).padStart(2, '0')).join('');
    return { v: 1, id: `csm_${now}_${hex}`, createdAt: now, source: 'first_spawn' };
}

type BirthChoices = Pick<CommittedLaunchMetadataOptionsV1, 'permissionMode' | 'permissionModeUpdatedAt' | 'modelSelection' | 'teamCredentialBindings'>;

/** The mode, and the selected source with its binding, so no later reader has to guess a native one. */
function applyBirthChoices(
    started: SessionMetadata,
    { permissionMode, permissionModeUpdatedAt, modelSelection: model, teamCredentialBindings }: BirthChoices,
): SessionMetadata {
    const metadata = permissionMode ? applyPermissionModeIntentSessionMetadata(started, {
        v: 1, permissionMode, updatedAt: permissionModeUpdatedAt ?? Date.now(),
    }) : started;
    if (!model) return metadata;
    const teamBinding = teamCredentialBindings?.find(binding => binding.slot.kind === 'provider_model');
    return model.v === 2 ? { ...metadata, modelSelectionIntentV2: model }
        : teamBinding?.resourceId && teamBinding.teamId && model.ref.providerConnectionId === null
        ? { ...metadata, modelSelectionIntentV2: SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: model.updatedAt, ref: {
                source: 'team_resource', resourceId: teamBinding.resourceId, teamId: teamBinding.teamId,
                expectedResourceRevision: teamBinding.expectedResourceRevision, deliveryMode: teamBinding.deliveryMode,
                agentTargetKey: model.ref.agentTargetKey, modelId: model.ref.modelId,
                ...(teamBinding.nativeDelivery ? { nativeDelivery: teamBinding.nativeDelivery } : {}),
            } }) }
        : applyModelIntentSessionMetadata(metadata, { v: 1, updatedAt: model.updatedAt, selection: model.ref });
}

/** Birth intents an attaching runner preserves instead of taking from its process. */
export function buildCommittedLaunchMetadata(input: Readonly<{
    options: CommittedLaunchMetadataOptionsV1;
    directory?: string;
    host?: string;
    agentModeId?: string;
    agentModeUpdatedAt?: number;
    materializationIdentity?: ConnectedServiceMaterializationIdentityV1;
    accountSettings?: Readonly<Record<string, unknown>>;
}>): SessionMetadata {
    const { options } = input;
    const correspondence = options.sessionCreationCorrespondence;
    const machineId = options.machineId || correspondence?.recipe.execution.machineId;
    const presetId = correspondence ? correspondence.recipe.profileId : options.profileId;
    let metadata: SessionMetadata = {
        ...(input.directory !== undefined ? { path: input.directory, ...(input.host ? { host: input.host } : {}) } : {}),
        // The private allocation is never a folder to show: say so at birth, not only once a runner starts.
        ...(options.directoryKind === 'managed' ? { sessionDirectoryV1: { v: 1 as const, kind: 'managed' as const } } : {}),
        ...(machineId ? { machineId } : {}),
        ...(presetId === undefined ? {} : { profileId: presetId }),
        ...(correspondence ? { sessionCreationCorrespondenceV1: correspondence } : {}),
        ...buildVoiceConversationBirthMetadataV1(options.sessionCreationCorrespondence?.recipe),
        ...(options.sessionCreationCorrespondence?.recipe.sideChatUiRouteV1
            ? { sideChatUiRouteV1: options.sessionCreationCorrespondence.recipe.sideChatUiRouteV1 } : {}),
        ...(options.sessionCreationCorrespondence?.recipe.checkout?.branchName !== undefined
            ? { branch: options.sessionCreationCorrespondence.recipe.checkout.branchName } : {}),
        ...(options.placementOrigin ? { placementOrigin: options.placementOrigin } : {}),
        ...(options.runtimeDescriptorV1 ? { runtimeDescriptorV1: options.runtimeDescriptorV1 } : {}),
        ...(options.connectedServices ? { connectedServices: ConnectedServiceBindingsV2IngressSchema.parse(options.connectedServices) } : {}),
        ...(options.connectedServicesUpdatedAt !== undefined ? { connectedServicesUpdatedAt: options.connectedServicesUpdatedAt } : {}),
        ...(input.materializationIdentity ? { connectedServiceMaterializationIdentityV1: input.materializationIdentity } : {}),
        ...(options.initialSessionRolesV1 || options.startProvenance ? { work: {
        ...(options.initialSessionRolesV1 ? { sessionRolesV1: SessionRolesV1Schema.parse(options.initialSessionRolesV1) } : {}),
        ...(options.startProvenance ? { sessionStartProvenanceV1: options.startProvenance } : {}),
    } } : {}),
    };
    // Only copy identities representable in owner metadata. Cloud admission also accepts longer opaque IDs.
    if (options.resume !== undefined && isCloudRuntimeDescriptor(options.runtimeDescriptorV1)
        && AgentNativeResumeIdentityV1Schema.safeParse({ v: 1, vendorResumeId: options.resume }).success) {
        metadata = applyProviderSessionIdSessionMetadata(metadata, { metadataKey: null, value: options.resume });
    }
    if (options.capabilitySelection !== undefined) metadata = writeSessionCapabilitySelectionToMetadataV1(
        metadata, options.capabilitySelection, { sessionActive: false },
    );
    const agentModeId = input.agentModeId?.trim();
    if (agentModeId) metadata = applyAcpSessionModeIntentSessionMetadata(metadata, {
        v: 1, modeId: agentModeId, updatedAt: input.agentModeUpdatedAt ?? Date.now(),
    });
    metadata = applyBirthChoices(metadata, options);
    const chosenOptions = AcpConfigOptionOverridesV1Schema.safeParse(options.sessionConfigOptionOverrides);
    // Everything in one start is chosen for its model, whatever times the caller gave.
    const modelChosenAt = options.modelSelection?.updatedAt ?? 0;
    return applySessionConfigOptionOverridesToMetadata(
        applyInitialSessionCreationFactsToMetadata(metadata, {
            ...options, accountSettings: input.accountSettings,
            initialToolCalls: options.sessionCreationCorrespondence?.recipe.initialToolCalls ?? options.initialToolCalls,
        }),
        chosenOptions.success ? { ...chosenOptions.data, overrides: Object.fromEntries(Object.entries(chosenOptions.data.overrides)
            .map(([id, option]) => [id, { ...option, updatedAt: Math.max(option.updatedAt, modelChosenAt) }])) } : null,
    );
}

