import type { AgentPluginAccountSettingsSource } from '@/plugins/runtime/agentPluginSettings';
import { randomUUID } from 'node:crypto';
import type { SessionConnectedServiceAuthApplyGenerationResponseV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import { resolveConfiguredNativeHomePath } from '@happier-dev/plugin-sdk/fs';

import type { ApiClient } from '@/api/api';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { SavedSecretOperationAdmissionError } from '@/settings/secrets/savedSecretCatalogRead';
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import { QualifiedConnectedAccountCredentialSecretUnavailableError } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { QualifiedConnectedAccountCredentialReadError } from '@/api/client/qualifiedConnectedAccountApi';
import { ConnectedServiceCredentialResolutionError } from '@/cloud/connectedServices/connectedServiceCredentialResolutionErrors';
import { resolveConnectedServiceAccountMode } from '@/cloud/connectedServices/resolveConnectedServiceAccountMode';
import { projectQualifiedConnectedServiceCredentialRecord } from '@/cloud/connectedServices/resolveQualifiedConnectedServiceCredentials';
import type { StoredCredentials } from '@/persistence';
import {
  readConnectedServiceChildSelectionsFromEnv,
} from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { createConnectedServiceRuntimeAuthNativeHome } from '@/daemon/connectedServices/runtimeAuth/createRuntimeAuthNativeHome';
import { createSessionConnectedServiceAuthTransport } from '@/session/runtime/control/transport';
import {
  type AccountSettings,
  type QualifiedConnectedAccountRef,
} from '@happier-dev/protocol';
import { qualifiedPurposeKey } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import type { StablePluginConnectedAccountsOwner } from '@/plugins/runtime/invocation/services/connectedAccounts';
import type { ConnectedAccountPurposeBindingOwner } from '../purposeBindings/ConnectedAccountPurposeBindingOwner';
import { resolveQualifiedPurposeBindingSnapshotForAgentSpawn } from '../requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { materializeConnectedServicesForSpawn } from '../materialize/materializeConnectedServicesForSpawn';
import { supportsConnectedServiceNativeHome } from '../materialize/requesterNativeHome';
import { resolveConnectedServiceNativeHomeTarget } from '../materialize/resolveConnectedServiceNativeHomeTarget';
import type { validateConnectedServiceGroupMutationCurrentness } from '../accountGroups/generation/validateGroupMutationCurrentness';
import { ConnectedServiceGroupMutationCurrentnessError } from '../accountGroups/generation/groupMutationCurrentnessFailure';
import type { ConnectedServicesMaterializationDiagnostic } from '../materialization/materializer';
import { readQualifiedConnectedAccountCredentialMaterial, readQualifiedConnectedAccountCredentialIdentity } from '@/daemon/connectedServices/qualifiedConnectedAccountEstablishedRuntimeOwner';
import { resolveFirstPartyLegacyConnectedServiceIdForQualifiedServiceKey, resolveQualifiedConnectedAccountServiceForIngressServiceId } from '@/plugins/projection/registry/connectedAccountPurposeCompatibility';

import { waitForChangeOrDeadline } from '@/daemon/lifecycle/waitForChangeOrDeadline';
import { readSessionBrokerCredentialDelivery } from '../readSessionBrokerCredentialDelivery';
import type { SessionConnectedServiceRuntimeAuthSelectionMaterializerInput } from './switchSessionConnectedServiceAuth';
import { resolveTrackedConnectedServiceSwitchContinuityContext } from './resolveTrackedConnectedServiceSwitchContinuityContext';
import { readConnectedServiceCredentialProviderAccountId } from '../shared/connectedServiceCredentialRecord';

type NativeHelperDeferralNotice = Readonly<{
  occurrenceId: string;
  policy: 'defer_until_idle';
}> & (Readonly<{ type: 'connected_service_account_switch_deferred'; awaitingBoundary: false }>
  | Readonly<{ type: 'connected_service_account_switch_deferral_completed'; reason: 'completed_at_boundary' | 'switch_cancelled' }>);

type NativeHelperActivityObserver = Readonly<{
  signal: AbortSignal;
  read: (signal: AbortSignal) => Promise<'active' | 'settled' | 'unknown' | undefined>;
  isCurrent: () => boolean;
  subscribeForegroundStop: (listener: () => void) => () => void;
  subscribe: (listener: () => void) => () => void;
  announce: (event: NativeHelperDeferralNotice) => Promise<void>;
}>;

async function applyAuthAfterNativeHelpers(input: Readonly<{
  observe: NativeHelperActivityObserver;
  apply: (signal: AbortSignal, stoppedWhileWaiting: boolean) => Promise<SessionConnectedServiceAuthApplyGenerationResponseV1>;
  assertSelectionCurrent: () => Promise<unknown>;
}>): Promise<SessionConnectedServiceAuthApplyGenerationResponseV1> {
  const { observe, apply, assertSelectionCurrent } = input;
  const { signal } = observe;
  let change = Promise.withResolvers<void>();
  const foregroundStop = new AbortController();
  const runnerEnded = new AbortController();
  const activitySignal = AbortSignal.any([signal, foregroundStop.signal, runnerEnded.signal]);
  const unsubscribe = observe.subscribe(() => {
    if (!observe.isCurrent()) runnerEnded.abort();
    change.resolve();
  });
  let unsubscribeForegroundStop: (() => void) | undefined;
  let notice: Readonly<{ occurrenceId: string; published: Promise<void> }> | undefined;
  let completed = false;
  const mayApply = () => !signal.aborted && observe.isCurrent();
  try {
    while (mayApply()) {
      change = Promise.withResolvers<void>();
      const activity = notice && !foregroundStop.signal.aborted
        ? await observe.read(activitySignal).catch(error => {
          if (!activitySignal.aborted) throw error;
          return undefined;
        })
        : undefined;
      if (!mayApply()) break;
      if (!notice || foregroundStop.signal.aborted || activity === 'settled') {
        if (notice) await assertSelectionCurrent();
        if (!mayApply()) break;
        const stoppedWhileWaiting = foregroundStop.signal.aborted;
        const result = await apply(signal, stoppedWhileWaiting);
        if (result.ok || result.errorCode !== 'codex_native_helpers_working' || stoppedWhileWaiting) {
          completed = result.ok;
          return result;
        }
        if (!notice) {
          unsubscribeForegroundStop = observe.subscribeForegroundStop(() => {
            foregroundStop.abort();
            change.resolve();
          });
          const occurrenceId = randomUUID();
          notice = { occurrenceId, published: observe.announce({
            type: 'connected_service_account_switch_deferred', policy: 'defer_until_idle',
            occurrenceId, awaitingBoundary: false,
          }) };
          // Read once after the refusal as the terminal report can cross its reply.
          continue;
        }
      }
      if (!mayApply()) break;
      const changed = change.promise;
      if (await waitForChangeOrDeadline({ signal, waitForChange: () => changed }) === 'aborted') break;
    }
    completed = !signal.aborted && notice !== undefined;
    const errorCode = completed ? 'runtime_ended_while_waiting_for_helpers'
      : signal.aborted ? 'switch_cancelled' : 'runtime_replaced_during_auth_apply';
    return { ok: false, errorCode, error: errorCode };
  } finally {
    unsubscribeForegroundStop?.();
    unsubscribe();
    if (notice) {
      const { occurrenceId, published } = notice;
      void published.then(() => observe.announce({
        type: 'connected_service_account_switch_deferral_completed', policy: 'defer_until_idle', occurrenceId,
        reason: completed ? 'completed_at_boundary' : 'switch_cancelled',
      }));
    }
  }
}

function readNonEmptyString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export async function materializeSessionConnectedServiceRuntimeAuthSelection(params: Readonly<{
  credentials: StoredCredentials;
  api: ApiClient;
  activeServerDir?: string;
  baseDir?: string;
  connectedAccountsOwner?: StablePluginConnectedAccountsOwner;
  activatePurposeBindings?: ConnectedAccountPurposeBindingOwner['activatePurposeBindings'];
  validateGroupMutationCurrentness?: (input: Parameters<typeof validateConnectedServiceGroupMutationCurrentness>[0]['input'])
    => ReturnType<typeof validateConnectedServiceGroupMutationCurrentness>;
  input: SessionConnectedServiceRuntimeAuthSelectionMaterializerInput;
  accountSettings?: AccountSettings | null;
  savedSecretOperationContext?: SavedSecretOperationContextV1;
  processEnv?: NodeJS.ProcessEnv;
  allowNativeAccountState?: boolean;
  observeNativeHelpers?: NativeHelperActivityObserver;
  accountPluginSettingsSource?: AgentPluginAccountSettingsSource;
  /** The running Session's runner (local Session channel); defaults to the real channel. */
  registerSessionTranscriptSecrets?: (input: Readonly<{ sessionId: string; values: readonly string[] }>) => Promise<void>;
}>): Promise<unknown | null> {
  if (params.input.next.source !== 'connected') return null;
  const legacyServiceId =
    resolveFirstPartyLegacyConnectedServiceIdForQualifiedServiceKey(
      params.input.serviceId,
    );
  const binding = params.input.normalizedBindings.bindingsByServiceId[params.input.serviceId];
  if (!binding || binding.source !== 'connected') return null;

  if (typeof params.api.getAccountEncryptionMode !== 'function') return null;
  const previousSelections = readConnectedServiceChildSelectionsFromEnv(
    params.input.tracked?.spawnOptions?.environmentVariables ?? {},
  );
  const previousSelection = previousSelections?.get(params.input.serviceId) ?? null;
  const previousGroupSelection =
    binding.selection === 'group'
    && previousSelection?.kind === 'group'
    && previousSelection.groupId === binding.groupId
      ? previousSelection
      : null;
  const groupMetadata =
    binding.selection === 'group'
    && params.input.groupMetadata?.groupId === binding.groupId
      ? params.input.groupMetadata
      : null;
  const profileId = binding.selection === 'group'
    ? readNonEmptyString(params.input.next.profileId)
      || readNonEmptyString(groupMetadata?.activeProfileId)
      || readNonEmptyString(previousGroupSelection?.activeProfileId)
      || readNonEmptyString(binding.profileId)
    : readNonEmptyString(binding.profileId);
  if (!profileId) return null;

  const service = resolveQualifiedConnectedAccountServiceForIngressServiceId(params.input.serviceId);
  if (!service) return null;
  const legacyBinding = legacyServiceId ? { serviceId: legacyServiceId, profileId } : null;
  const material = await readQualifiedConnectedAccountCredentialMaterial({
    credentials: params.credentials,
    account: { service, accountId: profileId },
    requestPurpose: legacyBinding ? 'connected-accounts:purpose-binding' : 'connected-accounts:request-auth-replacement',
    getAccountEncryptionMode: (signal) => resolveConnectedServiceAccountMode(params.api, { signal }),
    includeBrokerReference: true,
    savedSecretOperationContext: params.savedSecretOperationContext,
  }).catch((error: unknown) => {
    if (error instanceof SavedSecretOperationAdmissionError) {
      throw new RpcError(error.reason, error.reason, error.failureCause);
    }
    if (error instanceof QualifiedConnectedAccountCredentialSecretUnavailableError) {
      throw new RpcError(error.code, error.code);
    }
    if (legacyBinding && error instanceof QualifiedConnectedAccountCredentialReadError) {
      throw new ConnectedServiceCredentialResolutionError(legacyBinding, error.kind);
    }
    throw error;
  });
  if (!material) {
    if (legacyBinding) throw new ConnectedServiceCredentialResolutionError(legacyBinding, 'confirmed_missing');
    return null;
  }
  const record = legacyServiceId && material.credential
    ? projectQualifiedConnectedServiceCredentialRecord(legacyServiceId, material.snapshot, material.credential)
    : undefined;
  const { credentialRevision, ...providerAccountIdentity } = readQualifiedConnectedAccountCredentialIdentity(material);
  if (record) providerAccountIdentity.providerAccountId = readConnectedServiceCredentialProviderAccountId(record);
  const fallbackProfileId = binding.selection === 'group'
    ? readNonEmptyString(groupMetadata?.fallbackProfileId)
      || readNonEmptyString(previousGroupSelection?.fallbackProfileId)
      || profileId
    : null;
  const generation = binding.selection === 'group'
    ? typeof groupMetadata?.generation === 'number'
      ? groupMetadata.generation
      : typeof previousGroupSelection?.generation === 'number'
        ? previousGroupSelection.generation
        : 0
    : null;

  const baseSelection = {
    kind: binding.selection,
    serviceId: params.input.serviceId,
    binding,
    profileId,
    ...(params.input.runtimeAuthApplyReason
      ? { applyReason: params.input.runtimeAuthApplyReason }
      : {}),
    ...(binding.selection === 'group'
      ? {
          groupId: binding.groupId,
          activeProfileId: profileId,
          fallbackProfileId: fallbackProfileId!,
          generation: generation!,
        }
      : {}),
    credentialRevision,
    ...(providerAccountIdentity.providerAccountId ? {
      sourceProviderAccountId: providerAccountIdentity.providerAccountId,
      ...(providerAccountIdentity.providerOrganizationId
        ? { sourceProviderOrganizationId: providerAccountIdentity.providerOrganizationId } : {}),
    } : {}),
  };

  const isMaterializationCurrent = async () => {
    if (binding.selection !== 'group') return true;
    if (!params.validateGroupMutationCurrentness) throw new Error('connected_account_group_currentness_unavailable');
    const currentness = await params.validateGroupMutationCurrentness({ serviceId: params.input.serviceId,
      groupId: binding.groupId, profileId, generation: generation!, credentialRevision });
    if (!currentness.current) throw new ConnectedServiceGroupMutationCurrentnessError(currentness.reason);
    return true;
  };
  let targetMaterializedRoot: string | null = null;
  let unchangedNativeHome: string | null = null;
  let targetMaterializedEnv: Readonly<Record<string, string>> | null = null;
  let diagnostics: readonly ConnectedServicesMaterializationDiagnostic[] = [];
  if (params.activeServerDir) {
    const registryLease = await acquireAuthoritativePluginRuntimeRegistryLease();
    try {
      const registry = registryLease.registry;
      const contribution = registry.contributes.agentDefinitionsById.get(params.input.agentId);
      const catalogEntry = await registry.acquireAgentCatalogEntry?.(params.input.agentId) ?? contribution?.catalogEntry;
      const snapshot = resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
        agentId: params.input.agentId, bindings: params.input.normalizedBindings,
        contributions: registry.contributes, catalogEntry,
      });
      const descriptor = await catalogEntry?.getConnectedServiceStateSharingDescriptor?.();
      const nativeHomeDeclaration = supportsConnectedServiceNativeHome(descriptor, params.allowNativeAccountState === false)
        ? descriptor?.nativeHome : undefined;
      const owner = params.connectedAccountsOwner ?? registry.resolveConnectedAccountPurposeBindingOwner?.();
      if (nativeHomeDeclaration) {
        if (!snapshot || !contribution?.identity || !owner || !params.activatePurposeBindings) {
          throw new Error('connected_account_runtime_selection_authority_unavailable');
        }
        const operationId = randomUUID();
        const purposeLease = params.activatePurposeBindings({
          subject: { kind: 'operation', operationId, consumer: contribution.identity,
            sessionId: params.input.sessionId, isCurrent: () => true },
          purposes: snapshot.purposes, bindings: snapshot.bindings,
          directMaterialOrigins: snapshot.directMaterialOrigins,
        });
        try {
          const expectedAccountsByPurposeKey = new Map<string, QualifiedConnectedAccountRef>();
          for (const scope of snapshot.fileMaterializationPurposes ?? []) {
            const resolved = await owner.getBinding({ ...scope,
              exactPurposeBindingSubjectId: purposeLease.subjectId, signal: new AbortController().signal });
            if (resolved) {
              const selectedService = resolveQualifiedConnectedAccountServiceForIngressServiceId(params.input.serviceId);
              if (selectedService && resolved.account.service.pluginId === selectedService.pluginId
                && resolved.account.service.localId === selectedService.localId && resolved.account.accountId !== profileId) {
                throw new Error('shared_generation_application_superseded');
              }
              expectedAccountsByPurposeKey.set(qualifiedPurposeKey(scope.purpose), resolved.account);
            }
          }
          if (nativeHomeDeclaration) {
            targetMaterializedRoot = resolveConnectedServiceNativeHomeTarget({
              agentId: params.input.agentId, activeServerDir: params.activeServerDir,
              nativeHome: nativeHomeDeclaration, snapshot, expectedAccountsByPurposeKey,
            });
            targetMaterializedEnv = targetMaterializedRoot
              ? { [nativeHomeDeclaration.environmentKey]: targetMaterializedRoot } : null;
          }
          // An environment-only requester keeps the Session's private home.
          // Its next launch applies the new credential there.
          if (params.input.mode === 'apply' && (params.allowNativeAccountState !== false || targetMaterializedRoot)) {
            if (!params.baseDir) throw new Error('connected_account_runtime_selection_base_dir_unavailable');
            const continuity = resolveTrackedConnectedServiceSwitchContinuityContext({
              agentId: params.input.agentId, baseDir: params.baseDir, tracked: params.input.tracked,
              persistedSessionMetadata: params.input.persistedSessionMetadata,
            });
            const requesterWorkAttributionV1 = params.input.tracked?.requesterWorkAttributionV1
              ?? params.input.tracked?.spawnOptions?.requesterWorkAttributionV1;
            const materialized = await materializeConnectedServicesForSpawn({
              agentId: params.input.agentId, materializationKey: operationId,
              requesterWorkAttributionV1,
              delivery: readSessionBrokerCredentialDelivery(params.input.sessionId, {
                delivery: params.input.tracked?.connectedAccountDelivery,
                requesterWorkAttributionV1,
              }),
              purposeBindingSessionId: params.input.sessionId,
              activeServerDir: params.activeServerDir, baseDir: params.baseDir,
              sessionDirectory: params.input.cwd ?? params.input.tracked?.spawnOptions?.directory,
              recordsByServiceId: new Map(), connectedAccountsOwner: params.connectedAccountsOwner,
              connectedAccountMaterializationAuthority: { kind: 'qualified',
                purposeBindings: snapshot.bindings, requestAuthPurposeBindings: [] },
              qualifiedPurposeBindingSnapshot: snapshot, exactPurposeBindingSubjectId: purposeLease.subjectId,
              runtimeDescriptorV1: continuity.runtimeDescriptorV1,
              vendorResumeId: continuity.vendorResumeId,
              candidatePersistedSessionFile: continuity.candidatePersistedSessionFile,
              accountSettings: params.accountSettings, processEnv: params.processEnv,
              allowNativeAccountState: params.allowNativeAccountState === true,
              accountPluginSettingsSource: params.accountPluginSettingsSource,
              isAccountRuntimeCurrent: async () => purposeLease.isCurrent() && await isMaterializationCurrent(),
              // A running (tracked) Session's runner writes its transcript: it holds the switched
              // credential before the home carries it (register-then-write). An unreachable runner
              // refuses the switch with its typed cause and the home keeps the previous credential.
              ...(params.input.tracked ? { registerSecretValues: async (values: readonly string[]) => {
                const input = { sessionId: params.input.sessionId, values };
                if (params.registerSessionTranscriptSecrets) {
                  await params.registerSessionTranscriptSecrets(input);
                  return;
                }
                const { registerLocalSessionTranscriptSecrets } = await import('@/session/transport/rpc/localSessionRpcChannel');
                await registerLocalSessionTranscriptSecrets(input);
              } } : {}),
            });
            try {
              if (!materialized) throw new Error('connected_account_runtime_selection_materialization_unavailable');
              diagnostics = materialized.diagnostics ?? [];
              targetMaterializedRoot = materialized?.targetMaterializedRoot ?? targetMaterializedRoot;
              if (nativeHomeDeclaration && targetMaterializedRoot) {
                targetMaterializedEnv = { ...materialized.env, [nativeHomeDeclaration.environmentKey]: targetMaterializedRoot };
              }
            } finally {
              await materialized?.cleanupOnExit?.();
            }
          }
          if (nativeHomeDeclaration.materializedDirectoryName && !targetMaterializedRoot && params.allowNativeAccountState === true
            && params.input.previous?.source === 'connected'
            && params.input.previous.serviceId === params.input.next.serviceId) {
            // An environment-only account change keeps the owner's launch home.
            const { environmentKey, fallbackEnvironmentKeys, defaultRelativePath } = nativeHomeDeclaration;
            unchangedNativeHome = resolveConfiguredNativeHomePath({
              environmentKey, fallbackEnvironmentKeys, defaultRelativePath,
            }, {
              ...(params.processEnv ?? process.env),
              ...params.input.tracked?.spawnOptions?.environmentVariables,
            });
          }
        } finally {
          purposeLease.dispose();
        }
      }
    } finally {
      await registryLease.release();
    }
  }
  const runtimeAuthTransport = createSessionConnectedServiceAuthTransport({
    credentials: params.credentials,
    sessionId: params.input.sessionId,
  });
  const nativeHome = targetMaterializedRoot
    ? await createConnectedServiceRuntimeAuthNativeHome({
        agentId: params.input.agentId,
        root: targetMaterializedRoot,
      })
    : null;

  return {
    ...baseSelection,
    ...(record ? { credential: record } : {}),
    applyConnectedServiceAuthGeneration: async (
      request: Parameters<typeof runtimeAuthTransport.applyConnectedServiceAuthGeneration>[0],
    ) => {
      const apply = async (signal?: AbortSignal, stoppedWhileWaiting = false): Promise<SessionConnectedServiceAuthApplyGenerationResponseV1> => {
        const result = await runtimeAuthTransport.applyConnectedServiceAuthGeneration(stoppedWhileWaiting ? {
          ...request,
          authGeneration: { ...request.authGeneration, nativeHelperBoundary: 'foreground_stop_requested' },
        } : request, { signal });
        return result.ok
          ? result.value
          : { ok: false, error: result.error, errorCode: result.code };
      };
      return params.observeNativeHelpers
        ? await applyAuthAfterNativeHelpers({ observe: params.observeNativeHelpers, apply, assertSelectionCurrent: isMaterializationCurrent })
        : await apply();
    },
    ...(targetMaterializedRoot ? { targetMaterializedRoot } : {}),
    ...(targetMaterializedEnv ? { targetMaterializedEnv } : {}),
    ...(unchangedNativeHome ? { unchangedNativeHome } : {}),
    ...(diagnostics.length ? { diagnostics } : {}),
    ...(nativeHome ? { nativeHome } : {}),
  };
}
