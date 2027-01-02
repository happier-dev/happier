import { listVoiceCredentialSavedSecretReferences } from '@/voice/credentials/accountVoiceCredential';
import * as React from 'react';
import { getOptionalSharedVoiceAudioSessionCoordinator } from '@/voice/runtime/optionalAudioStreamNative';

import { storage, useActiveServerAccountScope, useProfile, useSetting } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { readVoicePrivacySettings } from '@/sync/domains/settings/readVoicePrivacySettings';
import { createBuiltinVoiceAdapterAssembly } from '@/voice/adapters/registerBuiltinVoiceAdapters';
import { resolveVoiceProviderIdForBindingScope } from '@/voice/settings/resolveVoiceProviderId';
import {
  createConnectedAccountTargetAuthorityFingerprint,
  createConnectedServiceBindingAuthorityFingerprint,
} from '@/sync/domains/connectedServices/connectedServiceBindingAuthority';
import { readVoiceProviderConnectedServicesBinding } from '@/voice/settings/passiveSetup';

import { createVoiceSessionLifecycleController } from './voiceSessionLifecycleController';
import {
  getVoiceSessionLifecycleController,
  getRequestedVoiceSessionProviderId,
  acknowledgeVoiceSessionRuntimeReady,
  setVoiceSessionLifecycleController,
} from './voiceSessionLifecycleControllerStore';
import {
  registerVoiceAdapters,
  resolveVoiceAdapterSurfaceCapabilities,
} from './voiceAdapterRegistry';
import { recordVoiceSessionArrival, setVoiceSessionSnapshot, useVoiceSessionStore } from './voiceSessionStore';
import { selectAgentConnectedAccountPurposesForSessionSource } from '@happier-dev/protocol/connect/connected-account-purposes';
import { resolveAgentConnectedServicesDefaultBindings } from '@/sync/domains/connectedServices/resolveAgentConnectedServicesDefaultBindings';
import { resolveAgentCatalogProjection } from '@/agents/backendCatalog/agentCatalogProjection';
import { resolveBundledAgentIdFromContributionIdentity } from '@/agents/catalog/resolveBundledAgentIdFromContributionIdentity';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { useDaemonMergedProjectionSummary } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';
import { readStoredSessionMessagesForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { createNativeAudioSessionLifecycleBridge } from '@/voice/runtime/nativeAudioSessionLifecycleBridge';
import { useVoiceDiagnosticsRuntimeSync } from '@/voice/diagnostics/useVoiceDiagnosticsRuntimeSync';
import {
  createVoiceCredentialRuntimeAuthoritySnapshot,
  createVoiceSelectedCredentialAuthorityFingerprint,
  hasVoiceCredentialRuntimeAuthorityChanged,
  readVoiceCredentialAuthorityRefs,
  type VoiceCredentialRuntimeAuthoritySnapshot,
} from './voiceCredentialAuthorityRefs';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import { useVoiceProviderRegistryRevision } from '@/voice/registry/useVoiceProviderRegistryRevision';
import type { CurrentUiContextVoiceToolPort } from '@/components/appShell/currentUiContext/currentUiContextVoiceToolPort';
import { useOptionalCurrentUiContextReader } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { useCurrentUiContextCommandBridge } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { createAppShellClientActionAdmissionSource, useAppShellPluginUiProjectionSubscription } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { usePluginSurfaceDestinationNavigationBinding } from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';

type CreateCurrentUiContextVoiceToolPort = typeof import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort')['createCurrentUiContextVoiceToolPort'];
let cachedCreateCurrentUiContextVoiceToolPort: CreateCurrentUiContextVoiceToolPort | null = null;
let createCurrentUiContextVoiceToolPortPromise: Promise<CreateCurrentUiContextVoiceToolPort> | null = null;

export function primeCreateCurrentUiContextVoiceToolPort(factory: CreateCurrentUiContextVoiceToolPort): void {
  cachedCreateCurrentUiContextVoiceToolPort = factory;
}

function loadCreateCurrentUiContextVoiceToolPort(): Promise<CreateCurrentUiContextVoiceToolPort> {
  if (cachedCreateCurrentUiContextVoiceToolPort) {
    return Promise.resolve(cachedCreateCurrentUiContextVoiceToolPort);
  }
  return (createCurrentUiContextVoiceToolPortPromise ??= import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort')
    .then((module) => {
      cachedCreateCurrentUiContextVoiceToolPort = module.createCurrentUiContextVoiceToolPort;
      return module.createCurrentUiContextVoiceToolPort;
    })
    .catch((error) => {
      createCurrentUiContextVoiceToolPortPromise = null;
      throw error;
    }));
}

function useLazyCurrentUiContextVoiceToolPort(): CurrentUiContextVoiceToolPort | null {
  const reader = useOptionalCurrentUiContextReader();
  const commandBridge = useCurrentUiContextCommandBridge();
  const appShellProjection = useAppShellPluginUiProjectionSubscription();
  const navigationBinding = usePluginSurfaceDestinationNavigationBinding();
  const navigationBindingRef = React.useRef(navigationBinding);
  navigationBindingRef.current = navigationBinding;

  React.useEffect(() => {
    if (!reader || cachedCreateCurrentUiContextVoiceToolPort) return;
    void loadCreateCurrentUiContextVoiceToolPort().catch(() => {});
  }, [reader]);

  return React.useMemo<CurrentUiContextVoiceToolPort | null>(() => {
    if (!reader) return null;
    let resolvedPort: CurrentUiContextVoiceToolPort | null = null;
    const buildPort = (factory: CreateCurrentUiContextVoiceToolPort): CurrentUiContextVoiceToolPort => {
      if (!resolvedPort) {
        resolvedPort = factory({
          reader,
          commandBridge,
          invocationSurface: 'voice',
          readProjection: () => appShellProjection.getSnapshot().pluginUiProjection,
          clientExecutableAdmission: createAppShellClientActionAdmissionSource(appShellProjection),
          readNavigationBinding: () => navigationBindingRef.current,
        });
      }
      return resolvedPort;
    };
    const getPortSync = (): CurrentUiContextVoiceToolPort | null =>
      cachedCreateCurrentUiContextVoiceToolPort ? buildPort(cachedCreateCurrentUiContextVoiceToolPort) : null;
    const getPortAsync = async (): Promise<CurrentUiContextVoiceToolPort> =>
      buildPort(await loadCreateCurrentUiContextVoiceToolPort());

    return Object.freeze({
      ...reader,
      commandBridge,
      invokeVoiceDictation: async (request) => {
        const port = await getPortAsync();
        return port.invokeVoiceDictation
          ? port.invokeVoiceDictation(request)
          : { ok: true as const, result: { status: 'unavailable' as const, code: 'dictation_field_unmounted' as const } };
      },
      invokeAccountHomeContinuation: async (request) => {
        const port = await getPortAsync();
        return port.invokeAccountHomeContinuation
          ? port.invokeAccountHomeContinuation(request)
          : { ok: false as const, errorCode: 'action_account_scope_changed', error: 'current_account_continuation_unavailable' };
      },
      listCurrentContributedActionDefinitions: (selection, exact) =>
        getPortSync()?.listCurrentContributedActionDefinitions?.(selection, exact) ?? [],
      readCurrentContributedActionSchemas: async (id, signal) => {
        const port = await getPortAsync();
        return port.readCurrentContributedActionSchemas ? port.readCurrentContributedActionSchemas(id, signal) : null;
      },
      invokeCurrentUiCommand: async (input) => {
        const port = await getPortAsync();
        return port.invokeCurrentUiCommand
          ? port.invokeCurrentUiCommand(input)
          : { ok: false as const, code: 'unavailable' as const };
      },
      invokeAction: async (input) => {
        const port = await getPortAsync();
        return port.invokeAction
          ? port.invokeAction(input)
          : { ok: false as const, code: 'unavailable' as const };
      },
      observeAction: async (input) => {
        const port = await getPortAsync();
        if (!port.observeAction) throw new Error('current_ui_observe_action_unavailable');
        return port.observeAction(input);
      },
    });
  }, [reader, commandBridge, appShellProjection]);
}
import { useForegroundVoiceTextTurnQaBridge } from '@/dev/testkit/harness/useForegroundVoiceTextTurnQaBridge';
import { resolveAccountVoiceCredentialSourceSelection } from '@/voice/credentials/accountVoiceCredential';
import { useVoiceExecutionMachineId } from '@/voice/credentials/useExecutionMachinePresentation';
import { useSavedSecretReferenceResolver } from '@/components/secrets/useSavedSecretCatalog';
import { useConnectedAccountCatalog } from '@/sync/store/settings/useConnectedAccountCatalog';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { areAccountSettingsScopesEqual } from '@/sync/domains/settings/scope/accountSettingsScope';
import { createVoiceContinuationProjection, readVoiceContinuationArrival } from '@/voice/transcript/voiceContinuationProjection';
import { appendVoiceConversationNoteText } from '@/voice/transcript/voiceConversationTranscript';
import { readVoiceRuntimeAttemptBindingAccountLifetime, voiceSessionBindingStore } from '@/voice/binding/voiceConversationBindingStore';
import { voiceConversationBindingResolver } from '@/voice/binding/VoiceConversationBindingResolver';
import { getDeviceAnalyticsId } from '@/track/settingsAnalytics/deviceAnalyticsIdentity';
import { fireAndForget } from '@/utils/system/fireAndForget';
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { resolveLocalDeviceLabel } from '@/utils/platform/resolveLocalDeviceLabel';
import { readVoiceConversationScopeMetadata } from '@/voice/persistence/voiceConversationScopeMetadata';
import { VoiceSetupFirstSuccessRuntime } from '@/voice/settings/setup/VoiceSetupFirstSuccessRuntime';
import { useAppShellPluginUiDeclarationSources } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { useVoiceConfiguredAgentRecovery } from './useVoiceConfiguredAgentRecovery';
import { isSessionRetiredForServer } from '@/sync/store/domains/sessions';
import type { VoiceSessionBinding } from '@/voice/binding/voiceConversationBindingTypes';
import { resolveVoiceExecutionRoot } from '@/voice/agent/voiceAgentRunState';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionExplicitStopV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';

const voiceProviderRegistry = createDefaultVoiceProviderRegistry();

const VOICE_PROFILE_KEYS = ['connectedServicesV2', 'connectedServiceCredentialRevisionsV1', 'connectedAccountsV4', 'connectedAccountGroupsV4'] as const;
const localDeviceLabel = resolveLocalDeviceLabel({ deviceName: Constants.deviceName, platform: Platform.OS });

export const VoiceSessionRuntime = React.memo(function VoiceSessionRuntime(): React.ReactElement | null {
  const currentUiContext = useLazyCurrentUiContextVoiceToolPort();
  useForegroundVoiceTextTurnQaBridge();
  const voice = useSetting('voice') as any;
  const canonicalVoiceSettings = useSetting('voiceSettingsV1');
  const declarationSources = useAppShellPluginUiDeclarationSources();
  // Always mounted: read only the selected credential's reference, never the Saved Secret inventory.
  const profile = useProfile(profile => ({
    connectedServicesV2: profile.connectedServicesV2,
    connectedServiceCredentialRevisionsV1: profile.connectedServiceCredentialRevisionsV1,
    connectedAccountsV4: profile.connectedAccountsV4,
    connectedAccountGroupsV4: profile.connectedAccountGroupsV4,
  }), VOICE_PROFILE_KEYS);
  const executionMachineId = useVoiceExecutionMachineId();
  const accountScope = useActiveServerAccountScope();
  const settingsScope = useAccountSettingsScope();
  const purposes = useConnectedAccountCatalog('purposes', settingsScope);
  const connectedPurposes = areAccountSettingsScopesEqual(settingsScope, accountScope)
    && purposes.status === 'ready' && !purposes.stale ? purposes.value : null;
  const connectedServices = profile?.connectedServicesV2 ?? null;
  const connectedServiceCredentialRevisions = profile?.connectedServiceCredentialRevisionsV1 ?? null;
  const currentUiContextToolSetEnabled = React.useMemo(
    () => readVoicePrivacySettings({ voice }).currentUiContextMode !== 'off',
    [voice],
  );
  useVoiceDiagnosticsRuntimeSync(voice);
  /*
   * Plugin activation registers external providers after this runtime's first render, so a
   * persisted external selection resolves to `null` on a cold boot. Without observing the
   * registry's own revision that first answer would stand forever and the selected provider
   * would never become runnable — Start would stay a no-op with nothing to explain it.
   */
  useVoiceProviderRegistryRevision(voiceProviderRegistry);
  const providerId = resolveVoiceProviderIdForBindingScope(
    canonicalVoiceSettings,
    'session',
  );
  const selectedProviderEntry = providerId ? voiceProviderRegistry.get(providerId) : null;
  const savedSecretRefs = React.useMemo(() => listVoiceCredentialSavedSecretReferences({
    entries: selectedProviderEntry ? [selectedProviderEntry] : [],
    settings: { voiceSettingsV1: canonicalVoiceSettings, secrets: [] }, connectedPurposes, machineId: executionMachineId,
  }), [selectedProviderEntry, canonicalVoiceSettings, connectedPurposes, executionMachineId]);
  const savedSecretReferences = useSavedSecretReferenceResolver({ refs: savedSecretRefs });
  const credentialSlotId = selectedProviderEntry?.kind === 'voice.conversation-provider.v1'
    ? selectedProviderEntry.declaration?.credentials?.slot.id ?? null
    : null;
  const selectedCapabilities = React.useMemo(
    () => (providerId === null ? null : resolveVoiceAdapterSurfaceCapabilities(providerId, voice)),
    [providerId, voice],
  );
  const exactSessionCredentialAuthority = selectedCapabilities?.agentRuntime !== undefined;
  const voiceCredentialAuthority = readVoiceCredentialAuthorityRefs(
    canonicalVoiceSettings,
    providerId,
    credentialSlotId,
  );
  const admittedRecoveryTarget = useVoiceSessionStore(state => state.recoveryTarget);
  // Built-in standalone Agent Voice consumes Account Agent defaults, rather
  // than a provider credential slot. Keep the failed attempt's Agent selected.
  const fixedAgentRuntime = selectedProviderEntry?.source.kind === 'built_in'
    ? admittedRecoveryTarget?.agentRuntime ?? null
    : null;
  const agentDefaultKey = fixedAgentRuntime ? buildQualifiedPluginContributionKey(fixedAgentRuntime) : null;
  const agentProjection = useDaemonMergedProjectionSummary({
    machineId: fixedAgentRuntime ? admittedRecoveryTarget?.machineId : null,
    serverId: admittedRecoveryTarget?.serverId ?? accountScope?.serverId,
  });
  const agentDefaultAuthority = React.useMemo(() => {
    if (!fixedAgentRuntime || !connectedPurposes) return null;
    const agentId = resolveBundledAgentIdFromContributionIdentity(fixedAgentRuntime)
      ?? buildQualifiedPluginContributionKey(fixedAgentRuntime);
    const agent = resolveAgentCatalogProjection(agentId, { enabledAgentIds: [],
      mergedProviderProjectionById: agentProjection.inputs?.mergedProviderProjectionById,
      mergedBackendProjectionById: agentProjection.inputs?.mergedBackendProjectionById });
    if (agent.identity?.pluginId !== fixedAgentRuntime.pluginId || agent.identity.localId !== fixedAgentRuntime.localId) return null;
    return stableJsonStringify({ agent: fixedAgentRuntime,
      bindings: resolveAgentConnectedServicesDefaultBindings({
        purposeBindings: connectedPurposes,
        consumer: agent.identity,
        declarations: selectAgentConnectedAccountPurposesForSessionSource(agent.connectedAccounts, 'local'),
      }),
    });
  }, [fixedAgentRuntime?.pluginId, fixedAgentRuntime?.localId, connectedPurposes, agentProjection.inputs]);
  const selectedCredentialAuthority = React.useMemo(() => {
    if (selectedProviderEntry?.kind !== 'voice.conversation-provider.v1') return 'unbound';
    const declaration = selectedProviderEntry.declaration;
    const credentials = declaration?.credentials;
    if (!selectedProviderEntry || !declaration || !credentials) return 'unbound';
    const contribution = {
      pluginId: selectedProviderEntry.pluginId,
      localId: declaration.id,
    };
    try {
      const sourceResolution = resolveAccountVoiceCredentialSourceSelection({
        // Usable catalog material holds only shared refs, which this owner admits by format; no legacy rows apply.
        settings: {
          voiceSettingsV1: canonicalVoiceSettings,
          secrets: [],
        },
        connectedPurposes,
        contribution,
        credentialSlotId: credentials.slot.id,
        purpose: {
          consumer: contribution,
          purpose: credentials.slot.purpose,
        },
        machineId: executionMachineId,
      });
      const selectedSavedSecret = sourceResolution.savedSecret === null
        ? null
        : savedSecretReferences.resolve(sourceResolution.savedSecret.secretId);
      return createVoiceSelectedCredentialAuthorityFingerprint({
        sourceResolution,
        selectedSavedSecret: selectedSavedSecret === null
          ? null
          : {
              fingerprint: selectedSavedSecret.fingerprint,
              status: selectedSavedSecret.status,
            },
        selectedConnectedAccountAuthority:
          createConnectedAccountTargetAuthorityFingerprint({
            target: sourceResolution.binding?.target ?? null,
            accounts: profile?.connectedAccountsV4 ?? [],
            groups: profile?.connectedAccountGroupsV4 ?? [],
          }),
      });
    } catch {
      return 'indeterminate';
    }
  }, [
    selectedProviderEntry,
    canonicalVoiceSettings,
    connectedPurposes,
    executionMachineId,
    savedSecretReferences,
    profile?.connectedAccountsV4,
    profile?.connectedAccountGroupsV4,
  ]);
  const controllerRef = React.useRef<ReturnType<typeof createVoiceSessionLifecycleController> | null>(null);
  useVoiceConfiguredAgentRecovery(controllerRef);
  const accountLifetimeRetirementRef = React.useRef<Readonly<{ dispose(): void }> | null>(null);
  const accountScopeAtLastLayoutCommitRef = React.useRef<typeof accountScope | undefined>(undefined);
  const credentialAuthorityRef = React.useRef<(VoiceCredentialRuntimeAuthoritySnapshot & Readonly<{ agentDefaultKey: string | null }>) | null>(null);
  const currentUiContextToolSetEnabledRef = React.useRef(currentUiContextToolSetEnabled);
  const currentUiContextToolSetSyncRef = React.useRef<Readonly<{
    controller: ReturnType<typeof createVoiceSessionLifecycleController>;
    enabled: boolean;
  }> | null>(null);
  currentUiContextToolSetEnabledRef.current = currentUiContextToolSetEnabled;

  // Ensure adapters are registered before the user can interact with voice controls.
  React.useLayoutEffect(() => {
    const retiringController = getVoiceSessionLifecycleController();
    const retirement = new AbortController();
    const retiringAttempt = retiringController?.dispose(retirement.signal);
    const assembly = createBuiltinVoiceAdapterAssembly({
      ...(currentUiContext ? { currentUiContext } : {}),
    });
    registerVoiceAdapters(assembly.adapters);
    const continuation = createVoiceContinuationProjection();
    const controller = createVoiceSessionLifecycleController({
      retiringAttempt,
      cancelRetiringAttempt: () => retirement.abort(),
      acquireConnectivityLease: () => sync.acquireUserRequestLease(),
      activateProvider: (id) => assembly.activateProvider(id),
      onSyncedConversationMessages: (address, messages) => {
        const observed = continuation.observe(address, messages);
        if (observed && controller.getSnapshot().sessionId === observed.controlSessionId && controller.getSnapshot().canStop) {
          fireAndForget(controller.stop(observed.controlSessionId, { kind: 'continued_elsewhere', continuation: observed.continuation }), { tag: 'VoiceSessionRuntime.continuedElsewhere' });
        }
      },
    });
    const audioSessionCoordinator = getOptionalSharedVoiceAudioSessionCoordinator();
    const nativeAudioLifecycleBridge = audioSessionCoordinator
      ? createNativeAudioSessionLifecycleBridge({ coordinator: audioSessionCoordinator, controller })
      : null;
    controllerRef.current = controller;
    let boundCarrier: VoiceSessionBinding | null = null;
    let unsubscribeCarrier: (() => void) | undefined;
    const syncPublishedSnapshot = () => {
      const snapshot = controller.getSnapshot();
      // Persisted bindings describe other clients' control slots. Only a binding
      // admitted locally may label this attempt or produce its continuation note.
      const binding = snapshot.sessionId ? voiceConversationBindingResolver.resolveByControlSessionId({
        controlSessionId: snapshot.sessionId, adapterId: snapshot.adapterId,
      }) : null;
      // Losing a hydrated/presentable binding does not retire its adapter.
      // Keep this admitted attempt's deletion demand until its owner changes.
      const nextCarrier = binding ?? (boundCarrier?.controlSessionId === snapshot.sessionId
        && boundCarrier?.adapterId === snapshot.adapterId ? boundCarrier : null);
      if (nextCarrier?.conversationSessionId !== boundCarrier?.conversationSessionId
        || nextCarrier?.conversationSessionAddress.serverId !== boundCarrier?.conversationSessionAddress.serverId) {
        unsubscribeCarrier?.();
        boundCarrier = nextCarrier;
        const carrierLifetime = captureActiveServerAccountScopeLifetime();
        // Binding changes move demand before publishing the new presentation.
        // No bound conversation means no carrier delivery.
        const nextCarrierSessionId = nextCarrier?.conversationSessionId;
        unsubscribeCarrier = nextCarrier && nextCarrierSessionId ? storage.subscribe((state, previous) => {
          const serverId = nextCarrier.conversationSessionAddress.serverId;
          const session = state.sessions[nextCarrierSessionId];
          const previousSession = previous.sessions[nextCarrierSessionId];
          const metadata = session ? readSessionOwnerMetadataView(session) : null;
          const previousMetadata = previousSession ? readSessionOwnerMetadataView(previousSession) : null;
          // Clear History stops a still running Session and retires transcript storage. An active direct call can
          // publish its next final to a fresh carrier without reopening media,
          // also when it continued a conversation that another provider began.
          const transcriptOnlyCarrier = resolveVoiceExecutionRoot(nextCarrier.targetSessionAddress) === null
            && nextCarrier.lifetime === 'runtime_attempt' && nextCarrier.transcriptMode === 'synthetic';
          const retired = isSessionRetiredForServer(state.deletedSessionIds, nextCarrierSessionId, serverId);
          if (retired && !isSessionRetiredForServer(previous.deletedSessionIds, nextCarrierSessionId, serverId)
            && !transcriptOnlyCarrier && carrierLifetime?.isCurrent()) {
            const current = controller.getSnapshot();
            if (current.adapterId === nextCarrier.adapterId && current.sessionId === nextCarrier.controlSessionId) {
              fireAndForget(controller.stop(nextCarrier.controlSessionId), { tag: 'VoiceSessionRuntime.deletedConversation' });
            }
          }
          const stop = readSessionExplicitStopV1FromMetadata(metadata);
          const previousStop = readSessionExplicitStopV1FromMetadata(previousMetadata);
          if (session?.serverId === serverId && !transcriptOnlyCarrier && carrierLifetime?.isCurrent()
            && stop && !('status' in stop)
            && (!previousStop || 'status' in previousStop || stop.requestId !== previousStop.requestId)) {
            const current = controller.getSnapshot();
            if (current.adapterId === nextCarrier.adapterId && current.sessionId === nextCarrier.controlSessionId) {
              fireAndForget(controller.stop(nextCarrier.controlSessionId), { tag: 'VoiceSessionRuntime.stoppedConversation' });
            }
          }
          if (metadata === previousMetadata
            && session?.seq === previousSession?.seq
            && session?.serverId === previousSession?.serverId
            && state.deletedSessionIds[nextCarrierSessionId] === previous.deletedSessionIds[nextCarrierSessionId]) return;
          syncPublishedSnapshot();
        }, { sessions: [nextCarrierSessionId], deletedSessionIds: [nextCarrierSessionId] }) : undefined;
      }
      const session = binding ? storage.getState().sessions[binding.conversationSessionId] : null;
      const lifetime = captureActiveServerAccountScopeLifetime();
      const conversationLifetime = binding ? readVoiceRuntimeAttemptBindingAccountLifetime(binding) ?? lifetime : null;
      const exactHome = binding && session?.serverId === binding.conversationSessionAddress.serverId
        && conversationLifetime?.isCurrent() && conversationLifetime.scope.serverId === binding.conversationSessionAddress.serverId;
      const targetSessionAddress = controller.getAttemptTargetSessionAddress();
      const exactTargetHome = targetSessionAddress && lifetime?.isCurrent()
        && lifetime.scope.serverId === targetSessionAddress.serverId;
      const snapshotLifetime = exactHome ? conversationLifetime : exactTargetHome ? lifetime : null;
      setVoiceSessionSnapshot(snapshot, binding, snapshotLifetime ? {
        accountScope: snapshotLifetime.scope, targetSessionAddress,
        conversationScope: exactHome ? readVoiceConversationScopeMetadata(session ? readSessionOwnerMetadataView(session) : null) : null,
      } : null);
      const note = continuation.update({ snapshot, binding, deviceId: snapshot.canStop && exactHome ? getDeviceAnalyticsId() : null,
        deviceDisplayName: localDeviceLabel,
        sessionSeq: exactHome && typeof session?.seq === 'number' ? session.seq : null });
      if (note) {
        // Read before this device's own note lands: the conversation was last voiced elsewhere.
        if (snapshot.adapterId && snapshot.sessionId && readVoiceContinuationArrival(
          readStoredSessionMessagesForAddress(storage.getState(), note.continuation.conversation), note.continuation.conversation, note.continuation.deviceId,
        )) recordVoiceSessionArrival(snapshot.adapterId, snapshot.sessionId);
        void Promise.resolve(appendVoiceConversationNoteText({ conversationSessionId: note.continuation.conversation.sessionId,
          text: 'Voice continued.', backendTarget: snapshot.agentRuntime?.backendTarget,
          accountLifetime: conversationLifetime ?? undefined, ...note })).then(
          () => continuation.settle(note, true),
          () => continuation.settle(note, false),
        );
      }
    };
    const unsubscribe = controller.subscribe(syncPublishedSnapshot);
    const unsubscribeBinding = voiceSessionBindingStore.subscribe(syncPublishedSnapshot);
    setVoiceSessionLifecycleController(controller);
    controller.setCurrentUiContextToolSetEnabled(currentUiContextToolSetEnabledRef.current);
    currentUiContextToolSetSyncRef.current = {
      controller,
      enabled: currentUiContextToolSetEnabledRef.current,
    };
    controller.setConfiguredProviderId(getRequestedVoiceSessionProviderId() ?? providerId);
    return () => {
      acknowledgeVoiceSessionRuntimeReady(false);
      if (currentUiContextToolSetSyncRef.current?.controller === controller) {
        currentUiContextToolSetSyncRef.current = null;
      }
      unsubscribe();
      unsubscribeBinding();
      unsubscribeCarrier?.();
      nativeAudioLifecycleBridge?.dispose();
      const controllerDisposal = controller.dispose();
      void (async () => {
        await controllerDisposal;
        await assembly.dispose();
        if (getVoiceSessionLifecycleController() !== controller) {
          return;
        }
        if (controllerRef.current === controller) {
          controllerRef.current = null;
        }
        setVoiceSessionLifecycleController(null);
        registerVoiceAdapters([]);
        setVoiceSessionSnapshot({
          adapterId: null,
          sessionId: null,
          status: 'disconnected',
          mode: 'idle',
          canStop: false,
        });
      })();
    };
  }, [currentUiContext]);

  React.useEffect(() => {
    // AppShell owns Account execution. The lifecycle admits the standalone source bridge.
    acknowledgeVoiceSessionRuntimeReady(declarationSources.ready);
  }, [currentUiContext, declarationSources.ready, accountScope]);

  React.useLayoutEffect(() => {
    const previousAccountScope = accountScopeAtLastLayoutCommitRef.current;
    acknowledgeVoiceSessionRuntimeReady(false);
    accountScopeAtLastLayoutCommitRef.current = accountScope;
    // Capture before releasing Account A's listener: a direct Account A → B
    // capture retires A synchronously, and that exact live attempt must stop
    // before B can publish through the shared AppShell port.
    const lifetime = captureActiveServerAccountScopeLifetime();
    const previous = accountLifetimeRetirementRef.current;
    accountLifetimeRetirementRef.current = null;
    previous?.dispose();
    // A no-Account attempt has no lifetime callback to retire. Crossing into
    // an Account is still an exact session-scope boundary, so retire it during
    // this layout commit before the shared AppShell port exposes the new scope.
    if (previousAccountScope === null && accountScope !== null) {
      controllerRef.current?.rearmAfterCredentialAuthorityChange({
        exactSessionAccountScopeChanged: true,
      });
    }
    if (!lifetime) return;

    accountLifetimeRetirementRef.current = lifetime.onRetire(() => {
      acknowledgeVoiceSessionRuntimeReady(false);
      controllerRef.current?.rearmAfterCredentialAuthorityChange({
        exactSessionAccountScopeChanged: true,
      });
    });
  }, [accountScope]);

  React.useLayoutEffect(() => () => {
    const registration = accountLifetimeRetirementRef.current;
    accountLifetimeRetirementRef.current = null;
    registration?.dispose();
  }, []);

  React.useEffect(() => {
    controllerRef.current?.setConfiguredProviderId(getRequestedVoiceSessionProviderId() ?? providerId);
  }, [providerId]);

  React.useEffect(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    const synced = currentUiContextToolSetSyncRef.current;
    if (synced?.controller === controller && synced.enabled === currentUiContextToolSetEnabled) return;
    controller.setCurrentUiContextToolSetEnabled(currentUiContextToolSetEnabled);
    currentUiContextToolSetSyncRef.current = {
      controller,
      enabled: currentUiContextToolSetEnabled,
    };
  }, [currentUiContextToolSetEnabled]);

  React.useEffect(() => {
    const previousAuthority = credentialAuthorityRef.current;
    const providerSettings = selectedProviderEntry?.providerSettings ?? null;
    const providerEnvelope = voiceCredentialAuthority.providerEnvelope;
    const agentConnectedServicesBinding = providerSettings
      && providerEnvelope
      && providerSettings.schemaVersion === providerEnvelope.schemaVersion
      ? readVoiceProviderConnectedServicesBinding({
          providerSettings,
          providerConfig: providerEnvelope.config,
        })
      : null;
    const nextAuthority = { ...createVoiceCredentialRuntimeAuthoritySnapshot({
      accountScope,
      agentConnectedServiceBindingAuthority:
        createConnectedServiceBindingAuthorityFingerprint({
          bindings: agentConnectedServicesBinding,
          connectedServices: connectedServices ?? [],
          credentialRevisions: connectedServiceCredentialRevisions ?? [],
        }),
      credentialBinding: voiceCredentialAuthority.credentialBinding,
      providerEnvelope: voiceCredentialAuthority.providerEnvelope,
      selectedCredentialAuthority,
      agentDefaultAuthority,
    }), agentDefaultKey };
    // A temporarily unavailable catalog is not a changed default. Retain only
    // the last proven authority for this exact Account and Agent.
    if (nextAuthority.agentDefaultAuthority === null && previousAuthority
      && previousAuthority.accountScopeAuthority === nextAuthority.accountScopeAuthority
      && previousAuthority.agentDefaultKey === agentDefaultKey) {
      nextAuthority.agentDefaultAuthority = previousAuthority.agentDefaultAuthority;
    }
    credentialAuthorityRef.current = nextAuthority;
    if (!previousAuthority) {
      return;
    }
    const credentialAuthorityChanged =
      previousAuthority.accountScopeAuthority === nextAuthority.accountScopeAuthority
      && hasVoiceCredentialRuntimeAuthorityChanged(previousAuthority, nextAuthority);
    if (credentialAuthorityChanged) {
      const globalBindingAuthorityChanged = exactSessionCredentialAuthority
        && previousAuthority.agentConnectedServiceBindingAuthority
          !== nextAuthority.agentConnectedServiceBindingAuthority;
      // Account scope transitions retire at the layout/lifetime boundary. This
      // passive credential path only rearms terminal auth for a later Start;
      // global binding changes remain specific to the global Agent attachment.
      controllerRef.current?.rearmAfterCredentialAuthorityChange({
        exactSessionAccountScopeChanged: false,
        globalBindingAuthorityChanged,
        providerCredentialAuthorityChanged: hasVoiceCredentialRuntimeAuthorityChanged(previousAuthority, {
          ...nextAuthority, agentDefaultAuthority: previousAuthority.agentDefaultAuthority,
        }),
        agentDefaultAuthorityChanged: previousAuthority.agentDefaultAuthority !== null
          && nextAuthority.agentDefaultAuthority !== null
          && previousAuthority.agentDefaultAuthority !== nextAuthority.agentDefaultAuthority,
      });
    }
  }, [
    accountScope,
    connectedServiceCredentialRevisions,
    connectedServices,
    exactSessionCredentialAuthority,
    selectedProviderEntry,
    voiceCredentialAuthority.credentialBinding,
    voiceCredentialAuthority.providerEnvelope,
    selectedCredentialAuthority,
    agentDefaultAuthority,
    agentDefaultKey,
  ]);

  return <VoiceSetupFirstSuccessRuntime />;
});
