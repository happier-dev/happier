import { listVoiceCredentialSavedSecretReferences } from '@/voice/credentials/accountVoiceCredential';
import { refreshMachineAgents, useObservedMachineAgents } from '@/agents/machineAgents/useMachineAgents';
import { getVoiceSessionActiveAgentRuntime, subscribeToVoiceSessionSnapshot } from '@/voice/session/voiceSessionStore';
import { useHomeTeamCredentialModelCatalog } from '@/hooks/teams/useHomeTeamCredentialModelCatalog';
import { providerDeclarationContext } from '@/providers/catalog/accountProviderDeclarations';
import { useProviderModelProjection } from '@/providers/hooks/useProviderModelProjection';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { useLastUsedBackendSelectionForScope } from '@/sync/domains/state/newSessionTargetUiState';
import * as React from 'react';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { projectVoiceExecutionMachineReadiness, type VoiceExecutionMachineSelection } from '@/voice/settings/executionMachine';
import { resolveReasonCopy } from '@/sync/domains/surfaces/copy';
import { Platform } from 'react-native';


import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SettingAnchor, SettingRow } from '@/components/settings/shell/SettingRow';
import { Switch } from '@/components/ui/forms/Switch';
import { VOICE_CONVERSATIONS_SETTINGS } from '@/voice/settings/voiceSettingsDeclarations';
import { useVoiceSettingsSearchPrerequisite } from '@/voice/settings/VoiceSettingsSearchPrerequisite';
import { getVoiceContributedSettingRefs, readVoiceContributedSettingRef, useVoiceContributedSettingsDeclarations } from '@/voice/settings/useVoiceContributedSettingRefs';
import {
  PluginSettingSelectField,
  PluginSettingSwitchField,
} from '@/components/settings/plugins/detail/PluginSettingChoiceFields';
import { PluginSettingTextField } from '@/components/settings/plugins/detail/PluginDetailGenericSettingsSection';
import { compilePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { isValidPluginJsonSchemaValue } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import type { VoiceCredentialSourceSelection } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import type { VoiceProviderContribution } from '@happier-dev/protocol/plugins/contributions/voice';
import { SettingsDeclarationActionOutputSchemasV1 } from '@happier-dev/protocol/actions/settingsDeclarationActionFamily';
import { Modal } from '@/modal';
import {
  resolvePluginProjectionEditableSettingsGroup,
  type PluginProjectionEditableSettingField,
  type ResolvedPluginProjectionEditableSettingField,
  type ResolvedPluginProjectionEditableSettingsGroup,
} from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import { useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { useSetting } from '@/sync/domains/state/storage';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { presentActionTurnedOffNoticeIfOff } from '@/sync/ops/actions/actionTurnedOffNotice';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { useConnectedAccountCatalog } from '@/sync/store/settings/useConnectedAccountCatalog';
import { selectConnectedMetadataLabels, useConnectedMetadataCatalog } from '@/hooks/server/connectedServices/useConnectedMetadataCatalog';
import type { Settings } from '@/sync/domains/settings/settings';
import { useMachineCliDetectionTarget, useProfile } from '@/sync/store/hooks';
import {
  captureActiveServerAccountScopeLifetime,
  type ActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';
import { areAccountSettingsScopesEqual } from '@/sync/domains/settings/scope/accountSettingsScope';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { resolveFeatureAvailabilityArm } from '@/hooks/server/resolveFeatureAvailabilityArm';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useDaemonScopedMachineCapabilitiesCache } from '@/hooks/server/useDaemonScopedMachineCapabilitiesCache';
import { inspectVoiceProviderReadiness, projectVoiceRawSpeechReadinessTargets } from '@/voice/settings/voiceProviderReadinessInspection';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';
import {
  readVoiceProviderSettingsConfig,
  voiceSettingsOwner,
  type VoiceSettings,
} from '@/sync/domains/settings/voiceSettings';
import { t, tLoose, usePreferredLanguage } from '@/text';
import { VoiceServiceMark, type VoiceServiceTile } from '@/voice/settings/panels/VoiceServiceGallery';
import { ExternalVoiceServiceField, HappierVoicePersonaField, resolveVoiceSelectionRowMode, VoiceConversationModeChoices } from '@/voice/settings/panels/VoiceConversationModeChoices';
import { createVoiceProviderFieldBinding } from '@happier-dev/protocol/voice/settings/providerFieldBinding';
import { resolveVoiceConversationsMode } from '@happier-dev/protocol/voice/settings/providerSelection';
import { resolveVoiceServiceTitle } from '@/voice/registry/voiceProviderPresentation';
import { useVoiceProviderRegistryRevision } from '@/voice/registry/useVoiceProviderRegistryRevision';
import { readSpokenRepliesSetting } from '@/voice/settings/voiceSettingBinding';
import { useVoiceExecutionMachinePresentation } from '@/voice/credentials/useExecutionMachinePresentation';
import type { VoiceSettingsRetryFact } from '@/voice/settings/voiceSettingsRecovery';
import { VoicePipelineView } from '@/voice/settings/pipeline/VoicePipelineView';
import { voiceConversationModeLabel } from '@/voice/settings/voiceConversationModeLabel';
import { buildVoiceConversationsPipeline } from '@/voice/settings/pipeline/voicePipelineSteps';
import { presentVoicePipeline, resolveVoiceReadinessTone } from '@/voice/settings/pipeline/presentVoicePipeline';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import {
  resolveAccountVoiceCredentialSourceSelection,
  resolveSelectedVoiceCredentialRawGrants,
  shouldUseVoiceCredentialSourceMutationForSavedSecret,
} from '@/voice/credentials/accountVoiceCredential';
import {
  resolveVoiceConnectedAccountTargetEligibility,
  type VoiceConnectedAccountTargetEligibility,
} from '@/voice/credentials/sourceEligibility';
import { getConnectedAccountAuthentication } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { VoiceCredentialItem } from '@/voice/credentials/CredentialItem';
import { useSavedSecretReferenceResolver } from '@/components/secrets/useSavedSecretCatalog';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import { useVoiceProviderDeclarationDemand } from '@/voice/registry/useVoiceProviderDeclarationDemand';
import {
  parseLocalVoiceSttSettings,
  parseLocalVoiceTtsSettings,
  resolveLocalVoiceAdapterSettingsFromVoice,
} from '@/voice/local/localVoiceSettings';
import {
  isVoiceProviderSettingsProjectionCurrent,
  projectVoiceProviderCredentialReadiness,
  projectVoiceProviderSettings,
  type VoiceProviderRegistryEntry,
} from '@/voice/registry/providerRegistry';
import {
  projectSelectedUnavailableVoiceProvider,
  projectVoiceProviderSelectionRows,
  selectVoiceProviderOption,
  type VoiceProviderSelectionRow,
  type SelectedUnavailableVoiceProvider,
} from '@/voice/registry/providerSelection';
import {
  isVoiceRoleSelectableForConfiguration,
  type VoiceProviderCredentialSourceKind,
  type VoiceRoleReadiness,
  type VoiceRoleReadinessFacts,
} from '@/voice/registry/readiness';
export { resolveVoiceProviderCredentialFact } from '@/voice/registry/readiness';
import {
  resolveVoiceProviderAvailability,
  type ResolveVoiceProviderAvailabilityInput,
} from '@/voice/settings/resolveVoiceProviderAvailability';
import { type projectLocalConversationReadinessFacts } from '@/voice/settings/projectLocalConversationReadinessFacts';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { DAEMON_AGENT_CATALOG_SECTIONS } from '@/agents/backendCatalog/agentCatalogSections';
import { getAcpCatalogSnapshot, subscribeAcpCatalogSnapshots } from '@/sync/store/settings/acpCatalogSnapshot';
import {
  projectVoiceConversationAgentSelection, projectVoiceConversationReadiness,
  projectVoiceProviderConnectionSettings, readVoiceProviderConnectionSelection,
} from '@/voice/settings/projectVoiceConversationReadiness';
import { useProviderCatalogSelection } from '@/sync/store/useProviderCatalog';
import type { ProviderCatalogSnapshot } from '@/sync/store/settings/providerCatalogSnapshot';
import {
  projectVoiceProviderAgentRealtimePassiveSetup,
  readVoiceProviderConnectedServicesBinding,
  readVoiceProviderPassiveRealtimeSetupResult,
} from '@/voice/settings/passiveSetup';
import { VoiceGlobalConnectedServicesBindingField } from './realtime/VoiceGlobalConnectedServicesBindingField';
import { VoiceCredentialSourceField } from './realtime/VoiceCredentialSourceField';
import { resolveVoiceProviderReadinessPresentation, translateVoiceReadiness } from './voiceProviderReadinessPresentation';
import { PoliteAccessibilityStatus } from '@/components/ui/accessibility/PoliteAccessibilityStatus';

const registry = createDefaultVoiceProviderRegistry();

const EMPTY_AGENT_SELECTION: ReturnType<typeof projectVoiceConversationAgentSelection> = Object.freeze({
  configuredAgent: null,
  configuredAgentTarget: null,
  selectedAgent: null,
});

/** The registry narrowed to the selected service; lookups still see every entry. */
function selectedVoiceProviderRegistryView(providerId: string | null | undefined): Pick<typeof registry, 'get' | 'list'> {
  const selected = providerId ? registry.get(providerId) : null;
  return { get: (id) => registry.get(id), list: () => (selected ? [selected] : []) };
}

type CheckedVoiceProviderReadinessResult =
  | Readonly<{
      kind: 'checking';
      detail: string;
      recoveryAction: 'none';
    }>
  | Readonly<{
      kind: 'terminal';
      detail: string | undefined;
      recoveryAction: VoiceRoleReadiness['recoveryAction'];
    }>;

type CheckedVoiceProviderReadinessState = Readonly<{
  providerId: string;
  checkKey: string;
  accountScopeLifetime: ActiveServerAccountScopeLifetime | null;
  status: 'checking' | 'terminal';
  passiveRealtimeSetupResult: unknown | null;
  rawCredentialAuthorizationByContribution: Readonly<Record<string, {
    contribution: Readonly<{ pluginId: string; localId: string }>;
    machineId: string | null;
    realm: 'daemon';
    phase: 'speech';
    status: 'ready' | 'approval_required' | 'unknown';
  }>>;
}>;

function serializeDeclarativeSettingDraft(control: string, value: unknown): string {
  if (control === 'json') {
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return '';
    }
  }
  return value === null || value === undefined ? '' : String(value);
}

function VoiceDeclarativeTextSettingField(props: Readonly<{
  pluginId: string;
  group: ResolvedPluginProjectionEditableSettingsGroup;
  field: ResolvedPluginProjectionEditableSettingField;
  value: unknown;
  onChangeValue: (value: unknown) => void;
}>) {
  const serializedValue = serializeDeclarativeSettingDraft(props.field.control, props.value);
  const [draft, setDraft] = React.useState(serializedValue);
  const [invalid, setInvalid] = React.useState(false);
  React.useEffect(() => {
    setDraft(serializedValue);
    setInvalid(false);
  }, [serializedValue]);

  return (
    <PluginSettingTextField
      pluginId={props.pluginId}
      group={props.group}
      field={props.field}
      value={draft}
      dirty={draft !== serializedValue}
      saving={false}
      saveFailed={false}
      persistenceDisabled={false}
      errorMessage={invalid ? t('settingsVoice.realtimeProviders.invalidValue') : null}
      onChangeText={(value) => {
        setDraft(value);
        setInvalid(false);
      }}
      onCommit={() => {
        let nextValue: unknown = draft;
        try {
          if (props.field.control === 'number') nextValue = Number(draft);
          if (props.field.control === 'json') nextValue = JSON.parse(draft);
          const validate = compilePluginJsonSchema(props.field.valueSchema);
          if (!isValidPluginJsonSchemaValue(validate, nextValue)) {
            setInvalid(true);
            return;
          }
        } catch {
          setInvalid(true);
          return;
        }
        props.onChangeValue(nextValue);
      }}
    />
  );
}

function normalizePlatform(platform: string): 'web' | 'ios' | 'android' | 'macos' | 'windows' | 'linux' | 'unknown' {
  return platform === 'web'
    || platform === 'ios'
    || platform === 'android'
    || platform === 'macos'
    || platform === 'windows'
    || platform === 'linux'
    ? platform
    : 'unknown';
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function createVoiceProviderReadinessCheckKey(input: Readonly<{
  providerId: string | null;
  modeId: string | null;
  executionMachineId: string | null;
  executionMachineOnline: boolean;
  daemonStateVersion: number;
  connectedServices: unknown;
  /** Local voice's Hear/Speak engines: a different engine is a different setup to check. */
  speechEngines: readonly string[] | null;
  localAgent: unknown;
  accountScope: unknown;
  credentialAuthority: unknown;
}>): string | null {
  if (!input.providerId) return null;
  return stableJsonStringify({
    providerId: input.providerId,
    modeId: input.modeId,
    executionMachineId: input.executionMachineId,
    executionMachineOnline: input.executionMachineOnline,
    daemonStateVersion: input.daemonStateVersion,
    connectedServices: input.connectedServices,
    speechEngines: input.speechEngines,
    localAgent: input.localAgent,
    accountScope: input.accountScope,
    credentialAuthority: input.credentialAuthority,
  });
}

type VoiceReadinessSelectionRow = {
  -readonly [K in keyof VoiceProviderSelectionRow]: VoiceProviderSelectionRow[K];
} & {
  readiness: VoiceRoleReadiness;
  selectable: boolean;
  detail: string | undefined;
  need: string | undefined;
  short: string | null;
  projectedCredential: ReturnType<typeof projectVoiceProviderCredentialReadiness>;
  projectedCredentialGuidance: string | null;
  readinessFacts: Required<VoiceRoleReadinessFacts>;
  sourceSelection: (VoiceCredentialSourceSelection & Readonly<{
    connectedAccountEligibility: VoiceConnectedAccountTargetEligibility;
  }>) | null;
  credentialSourceKind: VoiceProviderCredentialSourceKind | null;
};

type ConversationDeclaration = Extract<VoiceProviderContribution, { kind: 'conversation' }>;

/** Read-only projection until a returned user operation is invoked; the gallery and hub share it. */
const selectVoiceProviderCatalog = (snapshot: ProviderCatalogSnapshot | null) => snapshot?.data ?? null;

export function useVoiceConversationsReadinessModel(props: {
  voice: VoiceSettings;
  /** `before` is the Voice settings `next` was made from (see useVoiceSettingsMutable). */
  setVoice: (next: VoiceSettings, before?: VoiceSettings) => void;
  happierVoiceSupported: boolean;
  hostedVoiceUnavailableCause?: import('@/hooks/server/useHappierVoiceSupport').HostedVoiceUnavailableCause;
  platformOs?: string;
  localAvailability?: ResolveVoiceProviderAvailabilityInput['local'];
  executionMachineId?: string | null;
  /** Retained selected identity; never used for a daemon request while offline. */
  executionMachineSelectedId?: string | null;
  executionMachineSelectionKind?: VoiceExecutionMachineSelection['kind'];
  popoverBoundaryRef?: React.RefObject<any> | null;
  onRecoveryAction?: (action: VoiceRoleReadiness['recoveryAction'], role?: VoiceRoleReadiness['role']) => void;
  /**
   * `selected` projects only the selected service (Home's closed setup tile shows its readiness and
   * title); the gallery, its panel and Settings → Voice project every service (`all`, default).
   */
  rowScope?: 'all' | 'selected';
  autoCheckReadiness?: 'provider' | 'localAgent';
}): {
  serviceTiles: VoiceServiceTile[];
  isOff: boolean;
  select: (next: VoiceSettings) => void;
  selectService: (providerId: string) => void;
  voice: VoiceSettings;
  visibleRows: VoiceReadinessSelectionRow[];
  selectedServiceBillingRows: VoiceReadinessSelectionRow[];
  selectedProviderReadiness: VoiceRoleReadiness | null;
  selectedProviderCredentialResolving: boolean;
  isCheckingPassiveSetup: boolean;
  checkProviderReadiness: () => void;
  retryReadinessCheck: (fact: VoiceSettingsRetryFact) => boolean;
  showCheckedReadiness: boolean;
  checkedReadinessRecoveryHandler: ((action: VoiceRoleReadiness['recoveryAction']) => void) | null;
  checkedProviderResult: CheckedVoiceProviderReadinessResult | null;
  checkedReadinessRecoveryAction: VoiceRoleReadiness['recoveryAction'];
  checkedReadinessRevision: React.RefObject<number>;
  checkedReadiness: CheckedVoiceProviderReadinessState | null;
  selectedExternalRow: VoiceReadinessSelectionRow | undefined;
  selectedExternalDeclaration: ConversationDeclaration | null;
  selectedExternalCredentials: NonNullable<ConversationDeclaration['credentials']> | null;
  selectedExternalContribution: Readonly<{ pluginId: string; localId: string }> | null;
  selectedExternalHasSavedSecret: boolean;
  selectedExternalHasConnectedAccount: boolean;
  selectedExternalCredentialAccessIsRaw: boolean;
  selectedExternalRawReviewGrants: ReturnType<typeof resolveSelectedVoiceCredentialRawGrants>[number][];
  selectedDeclarativeSettings: VoiceProviderRegistryEntry['providerSettings'];
  selectedDeclarativeSettingsSource: Exclude<VoiceProviderRegistryEntry['source'], { kind: 'built_in' }> | null;
  declarativeSettingsGroup: ResolvedPluginProjectionEditableSettingsGroup | null;
  selectedDeclarativeConfig: Readonly<Record<string, unknown>> | null;
  selectedDeclarativeSettingsRow: VoiceReadinessSelectionRow | undefined;
  localizePluginText: ReturnType<typeof useProjectedPluginLocalizedTextResolver>;
  writeExternalSetting: (fieldId: string, value: unknown, expectedSettingsVersion?: number | null) => void;
  selectedProviderRow: VoiceReadinessSelectionRow | null;
  selectedUnavailableProvider: SelectedUnavailableVoiceProvider | null;
  localAdapterSettings: ReturnType<typeof resolveLocalVoiceAdapterSettingsFromVoice>;
  selectedSpeechProviderIds: string[];
  selectedReadinessCheckKey: string | null;
  selectedLocalThinkReadiness: ReturnType<typeof projectLocalConversationReadinessFacts>['thinkReadiness'];
  selectedLocalSpeechReadiness: ReturnType<typeof projectLocalConversationReadinessFacts>['speechReadiness'] | null;
  selectedReadAloudReadiness: ReturnType<typeof projectLocalConversationReadinessFacts>['readAloudReadiness'];
} {
  const registryRevision = React.useSyncExternalStore(
    registry.subscribe ?? (() => () => {}),
    registry.getRevision ?? (() => 0),
    registry.getRevision ?? (() => 0),
  );
  const language = usePreferredLanguage();
  const localizePluginText = useProjectedPluginLocalizedTextResolver();
  const voiceSettingsV1 = useSetting('voiceSettingsV1');
  const secrets = useSetting('secrets');
  const backendEnabledByTargetKey = useSetting('backendEnabledByTargetKey');
  const accountSettings = React.useMemo(() => ({ voiceSettingsV1, secrets, backendEnabledByTargetKey }),
    [voiceSettingsV1, secrets, backendEnabledByTargetKey]);
  const settingsScope = useAccountSettingsScope();
  const readActiveAgentRuntime = React.useCallback(() => getVoiceSessionActiveAgentRuntime(settingsScope), [settingsScope]);
  const activeAgentRuntime = React.useSyncExternalStore(subscribeToVoiceSessionSnapshot, readActiveAgentRuntime, readActiveAgentRuntime);
  const credentialSelectionAction = useMountedActionExecution(settingsScope);
  const purposes = useConnectedAccountCatalog('purposes', settingsScope);
  const connectedPurposes = purposes.status === 'ready' && !purposes.stale ? purposes.value : null;
  // Home's setup tile mounts this model: it consumes only the references its rows resolve.
  const accountProfile = useProfile((profile) => ({
    connectedAccountsV4: profile.connectedAccountsV4,
    connectedAccountGroupsV4: profile.connectedAccountGroupsV4,
    connectedServicesV2: profile.connectedServicesV2,
  }), ['connectedAccountsV4', 'connectedAccountGroupsV4', 'connectedServicesV2']);
  const hasConnectedEntities = (accountProfile.connectedAccountsV4?.length ?? 0) > 0
    || (accountProfile.connectedAccountGroupsV4?.length ?? 0) > 0
    || (accountProfile.connectedServicesV2?.some((service) => service.profiles.length > 0) ?? false);
  const labelsByKey = useConnectedMetadataCatalog(undefined, selectConnectedMetadataLabels, { enabled: hasConnectedEntities });
  const activeAccountScopeLifetime = captureActiveServerAccountScopeLifetime();
  const accountGroupsEnabled = useFeatureEnabled('connectedServices.accountGroups');
  const voiceAvailability = resolveFeatureAvailabilityArm(useFeatureDecision('voice', { scopeKind: 'runtime' }));
  const voiceAgentAvailability = resolveFeatureAvailabilityArm(useFeatureDecision('voice.agent'));
  const [checkedReadiness, setCheckedReadiness] = React.useState<CheckedVoiceProviderReadinessState | null>(null);
  const checkedReadinessRevision = React.useRef(0);
  const currentReadinessCheckKeyRef = React.useRef<string | null>(null);
  React.useEffect(() => () => {
    checkedReadinessRevision.current += 1;
  }, []);
  const apply = useEventCallback((next: VoiceSettings, before?: VoiceSettings) => {
    checkedReadinessRevision.current += 1;
    setCheckedReadiness(null);
    if (before) props.setVoice(next, before);
    else props.setVoice(next);
  });
  const select = useEventCallback((next: VoiceSettings) => apply(next, props.voice));

  // Account settings already materialize this typed projection. Re-parsing here
  // replaces unchanged provider inputs on every unrelated presentation update.
  const voice = props.voice;
  const availability = resolveVoiceProviderAvailability({
    happierVoiceSupported: props.happierVoiceSupported,
    platformOs: props.platformOs,
    local: props.localAvailability,
  });
  const platform = normalizePlatform(props.platformOs ?? Platform.OS);
  const executionMachineTarget = useMachineCliDetectionTarget(props.executionMachineId ?? null);
  const executionMachineSelectedId = props.executionMachineSelectedId
    ?? props.executionMachineId
    ?? null;
  const localAdapterSettings = React.useMemo(() => resolveLocalVoiceAdapterSettingsFromVoice(voice), [voice]);
  const usesLocalAgent = localAdapterSettings.adapterId === 'local_conversation'
    && localAdapterSettings.config.conversationMode === 'agent';
  const checksLocalAgent = voice.providerId === 'local_conversation' && usesLocalAgent && voiceAgentAvailability === 'available';
  const readAgentCatalog = React.useCallback(() => getAcpCatalogSnapshot(settingsScope), [settingsScope]);
  const agentCatalog = React.useSyncExternalStore(subscribeAcpCatalogSnapshots, readAgentCatalog, readAgentCatalog);
  const agentProjection = useDaemonMergedProjectionInputs({
    machineId: props.executionMachineId,
    serverId: settingsScope?.serverId,
    enabled: usesLocalAgent,
    load: checksLocalAgent && props.autoCheckReadiness !== undefined && executionMachineTarget.isOnline,
    sections: DAEMON_AGENT_CATALOG_SECTIONS,
  });
  const rememberedAgent = useLastUsedBackendSelectionForScope(settingsScope);
  const observedAgents = useObservedMachineAgents({ serverId: settingsScope?.serverId, machineId: props.executionMachineId });
  const selectionRows = React.useMemo(() => projectVoiceProviderSelectionRows(voice,
    props.rowScope === 'selected' ? selectedVoiceProviderRegistryView(voice.providerId) : registry),
  [voice, props.rowScope, registryRevision]);
  const needsAgentSelection = props.rowScope !== 'selected'
    || voice.providerId === 'local_conversation'
    || selectionRows.some((row) => row.providerId === 'local_conversation' || row.entry.requirements.includes('runtime'));
  const readyAcpCatalog = agentCatalog?.catalog.status === 'ready' && !agentCatalog.stale ? agentCatalog.catalog : undefined;
  const agentSelection = React.useMemo(() => {
    if (!needsAgentSelection) return EMPTY_AGENT_SELECTION;
    return projectVoiceConversationAgentSelection({
      voice,
      presentation: 'gallery',
      localAdapter: localAdapterSettings,
      backendEnabledByTargetKey: accountSettings.backendEnabledByTargetKey,
      rememberedAgent,
      acpCatalogSnapshot: readyAcpCatalog,
      daemonMergedProjectionInputs: agentProjection.inputs,
    });
  }, [
    needsAgentSelection,
    voice,
    localAdapterSettings,
    accountSettings.backendEnabledByTargetKey,
    rememberedAgent,
    readyAcpCatalog,
    agentProjection.inputs,
  ]);
  const { selectedAgent } = agentSelection;
  const localAgentReadinessTarget = checksLocalAgent && areAccountSettingsScopesEqual(settingsScope, activeAccountScopeLifetime?.scope)
    ? selectedAgent : null;
  const selectedAgentModel = localAdapterSettings.adapterId === 'local_conversation'
    && localAdapterSettings.config.conversationMode === 'agent' && localAdapterSettings.config.agent.chatModelSource === 'custom'
    ? localAdapterSettings.config.agent.chatModelSelection : null;
  const selectedAgentTeamCatalog = useHomeTeamCredentialModelCatalog({ serverId: settingsScope?.serverId,
    machineId: props.executionMachineId, agentTargetKey: selectedAgent ? buildBackendTargetKeyV2(selectedAgent) : null,
    enabled: selectedAgentModel !== null && 'kind' in selectedAgentModel && selectedAgentModel.kind === 'team_credential_provider_model' });
  const selectedProviderModel = selectedAgentModel && 'providerConnectionId' in selectedAgentModel ? selectedAgentModel : null;
  const personalProvidersEnabled = useFeatureEnabled('providers', { scopeKind: 'spawn', serverId: settingsScope?.serverId });
  const selectedAgentProviderProjection = useProviderModelProjection({ serverId: settingsScope?.serverId ?? null,
    machineId: props.executionMachineId ?? null, agentTargetKey: selectedAgent ? buildBackendTargetKeyV2(selectedAgent) : null,
    enabled: personalProvidersEnabled && Boolean(selectedProviderModel?.providerConnectionId), currentSelection: selectedProviderModel ?? undefined });
  const agentContext = React.useMemo(() => ({
    serverId: settingsScope?.serverId,
    machineId: props.executionMachineId,
    activeRuntime: activeAgentRuntime,
    ...(selectedAgentModel ? {
      modelRoute: {
        selection: selectedAgentModel,
        agentTargetKey: selectedAgent ? buildBackendTargetKeyV2(selectedAgent) : null,
        declarationContext: providerDeclarationContext(props.executionMachineId, agentProjection.inputs?.pluginProjectionV2),
        providerSources: personalProvidersEnabled ? selectedAgentProviderProjection.data?.groups : [],
        teamCredentialResources: selectedAgentTeamCatalog.resources,
        teamCredentialResourceStatusByKey: selectedAgentTeamCatalog.resourceStatusByKey,
      },
    } : {}),
  }), [
    settingsScope?.serverId,
    props.executionMachineId,
    activeAgentRuntime,
    selectedAgentModel,
    selectedAgent,
    agentProjection.inputs?.pluginProjectionV2,
    personalProvidersEnabled,
    selectedAgentProviderProjection.data?.groups,
    selectedAgentTeamCatalog.resources,
    selectedAgentTeamCatalog.resourceStatusByKey,
  ]);
  const selectedSpeechProviderIds = React.useMemo(() => [
    parseLocalVoiceSttSettings(localAdapterSettings.config.stt).provider,
    parseLocalVoiceTtsSettings(localAdapterSettings.config.tts).provider,
  ], [localAdapterSettings.config.stt, localAdapterSettings.config.tts]);
  const selectedRawSpeechTargets = React.useMemo(
    () => projectVoiceRawSpeechReadinessTargets({ ...accountSettings, voice }, registry, props.executionMachineId ?? null, 'conversation', connectedPurposes),
    [accountSettings, voice, props.executionMachineId, connectedPurposes, registryRevision],
  );
  const savedSecretRefInput = React.useMemo(() => listVoiceCredentialSavedSecretReferences({
    entries: selectionRows.map(row => row.entry), settings: accountSettings, connectedPurposes,
    machineId: props.executionMachineId,
  }), [selectionRows, accountSettings, connectedPurposes, props.executionMachineId]);
  const savedSecretReferences = useSavedSecretReferenceResolver({ refs: savedSecretRefInput });
  const selectedProviderDescriptor = selectionRows.find((row) => row.selected) ?? null;
  const unavailableDescriptor = React.useMemo(
    () => projectSelectedUnavailableVoiceProvider(voice, registry),
    [voice, registryRevision],
  );
  const selectedAgentRealtimeExecution = selectedProviderDescriptor?.entry.kind === 'voice.conversation-provider.v1'
    && selectedProviderDescriptor.entry.declaration?.kind === 'conversation'
    ? selectedProviderDescriptor.entry.declaration.execution ?? null
    : null;
  const selectedPassiveSetup = projectVoiceProviderAgentRealtimePassiveSetup(
    selectedAgentRealtimeExecution,
  );
  const selectedProviderConfig = selectedProviderDescriptor
    ? readVoiceProviderSettingsConfig(voice, selectedProviderDescriptor.providerId)
    : null;
  const selectedProviderEntry = selectedProviderDescriptor?.entry ?? null;
  const providerConnection = React.useMemo(
    () => readVoiceProviderConnectionSelection(selectedProviderEntry, selectedProviderConfig),
    [selectedProviderEntry, selectedProviderConfig],
  );
  const providerCatalog = useProviderCatalogSelection(
    selectVoiceProviderCatalog, providerConnection ? settingsScope : null, { enabled: providerConnection !== null },
  );
  const providerConnectionSettings = React.useMemo(
    () => projectVoiceProviderConnectionSettings(providerConnection, providerCatalog),
    [providerConnection, providerCatalog],
  );
  const selectedPassiveConnectedServicesBinding = selectedProviderDescriptor
    ? readVoiceProviderConnectedServicesBinding({
        providerSettings: selectedProviderDescriptor.entry.providerSettings ?? null,
        providerConfig: selectedProviderConfig,
      })
    : null;
  const selectedReadinessCheckKey = createVoiceProviderReadinessCheckKey({
    providerId: selectedProviderDescriptor?.providerId ?? unavailableDescriptor?.providerId ?? null,
    modeId: selectedProviderDescriptor?.modeId ?? unavailableDescriptor?.modeId ?? null,
    executionMachineId: executionMachineSelectedId,
    executionMachineOnline: executionMachineTarget.isOnline,
    daemonStateVersion: executionMachineTarget.daemonStateVersion,
    connectedServices: selectedPassiveConnectedServicesBinding,
    speechEngines: selectedProviderDescriptor?.providerId === 'local_conversation' ? selectedSpeechProviderIds : null,
    localAgent: localAgentReadinessTarget,
    accountScope: activeAccountScopeLifetime?.scope ?? null,
    // A provider-declared passive probe consumes its Connected Service binding
    // above. Saved Secret/purpose catalogs govern Local raw-credential checks,
    // and their own refresh lifecycle must not restart an unrelated probe.
    credentialAuthority: selectedPassiveSetup ? null : {
      voiceCredentialBindings: accountSettings.voiceSettingsV1.credentialBindings,
      purposes,
      // Advances when a Saved Secret these rows resolved changes readiness, revision or material authority.
      savedSecretReferences: savedSecretReferences.revision,
    },
  });
  currentReadinessCheckKeyRef.current = selectedReadinessCheckKey;
  const checkedReadinessIsCurrent = checkedReadiness !== null
    && checkedReadiness.checkKey === selectedReadinessCheckKey
    && checkedReadiness.providerId === voice.providerId
    && checkedReadiness.accountScopeLifetime === activeAccountScopeLifetime
    && (
      checkedReadiness.accountScopeLifetime === null
      || checkedReadiness.accountScopeLifetime.isCurrent()
    );
  const passiveCapabilityRequest = React.useMemo(() => ({
    requests: selectedPassiveSetup
      ? [{
          id: selectedPassiveSetup.capabilityId,
          params: { bypassCache: true },
        }]
      : [],
  }), [selectedPassiveSetup]);
  const passiveCapability = useDaemonScopedMachineCapabilitiesCache({
    machineId: props.executionMachineId ?? null,
    enabled: checkedReadinessIsCurrent
      && selectedPassiveSetup !== null
      && executionMachineTarget.isOnline,
    request: passiveCapabilityRequest,
  });
  const passiveCapabilitySnapshot = passiveCapability.state.status === 'loaded'
    || passiveCapability.state.status === 'loading'
    ? passiveCapability.state.snapshot ?? null
    : null;
  const runtimeCapabilityResult = selectedPassiveSetup && checkedReadinessIsCurrent
    ? passiveCapabilitySnapshot?.response.results[selectedPassiveSetup.capabilityId] ?? null
    : null;
  const passiveRealtimeSetupResult = checkedReadinessIsCurrent
    ? readVoiceProviderPassiveRealtimeSetupResult(checkedReadiness.passiveRealtimeSetupResult)
    : null;
  const resolveConnectedAccountEligibility = React.useCallback<NonNullable<Parameters<typeof projectVoiceConversationReadiness>[0]['resolveConnectedAccountEligibility']>>(
    (selection, declaredServices) => resolveVoiceConnectedAccountTargetEligibility({
      target: selection.target, declaredServices, accounts: accountProfile.connectedAccountsV4 ?? [],
      groups: accountProfile.connectedAccountGroupsV4 ?? [], resolveAuthentication: getConnectedAccountAuthentication,
    }), [accountProfile.connectedAccountsV4, accountProfile.connectedAccountGroupsV4]);
  const nextReadinessInputs = { registry, presentation: 'gallery' as const,
    settings: { ...accountSettings, voice }, connectedPurposes, platform, availability,
    happierVoiceSupported: props.happierVoiceSupported, hostedVoiceUnavailableCause: props.hostedVoiceUnavailableCause,
    localInput: props.localAvailability,
    executionMachineId: props.executionMachineId, executionMachineSelectedId,
    executionMachineSelectionKind: props.executionMachineSelectionKind,
    executionMachineOnline: executionMachineTarget.isOnline, voiceAgentAvailability, voiceAvailability,
    agentSelection, observedAgents, agentContext,
    rawCredentialAuthorizationByContribution: checkedReadiness?.rawCredentialAuthorizationByContribution,
    resolveSavedSecret: savedSecretReferences.resolve,
    resolveConnectedAccountEligibility,
    connectedServices: { accountProfileConnectedServicesV2: accountProfile.connectedServicesV2 ?? [], labelsByKey, accountGroupsEnabled },
    runtimeCapabilityResult, passiveRealtimeSetupResult, providerConnectionSettings, selectionRows };
  // Reconcile the model's structural facts once, before projecting all provider rows.
  // Registry entries and credential resolver functions remain identity-bound inputs.
  const previousReadinessInputs = React.useRef<typeof nextReadinessInputs | undefined>(undefined);
  const readinessInputs = previousReadinessInputs.current = retainDeep(previousReadinessInputs.current, nextReadinessInputs);
  const readinessProjection = React.useMemo(() => projectVoiceConversationReadiness(readinessInputs), [readinessInputs, registryRevision]);
  const { localFacts: localConversationReadinessFacts, selectedUnavailableProvider,
    selectedUnavailableReadiness, checkedProviderReadiness, selectedProviderReadiness } = readinessProjection;
  const rows = React.useMemo(() => readinessProjection.rows.map(({ selection: row, ...projected }) => {
    const { sourceSelection, projectedCredential, accountCredentialReference, credentialResolving, credentialSourceKind, readiness, readinessFacts } = projected;
    const credentialDeclaration = row.entry.kind === 'voice.conversation-provider.v1'
      ? row.entry.declaration?.credentials ?? null : null;
    const declaredExecution = row.entry.kind === 'voice.conversation-provider.v1'
      && row.entry.declaration?.kind === 'conversation' ? row.entry.declaration.execution ?? null : null;
    const declaredPassiveSetup = projectVoiceProviderAgentRealtimePassiveSetup(declaredExecution);
    // Whether a credential *can* be supplied is answered by the contribution's
    // own declaration (a savedSecret/connectedAccount source) or by a bundled
    // settings section — never by where the provider came from. Gating this on
    // bundled provenance left an externally installed provider whose only
    // blocker is `configure_credential` unselectable, so the credential it
    // declares could never be configured.
    const credentialConfigurationAvailable = row.entry.kind === 'voice.conversation-provider.v1'
      && (
        row.entry.providerSettings?.presentation !== null
        || credentialDeclaration?.sources.some((source) => (
          source.kind === 'savedSecret' || source.kind === 'connectedAccount'
        )) === true
      );
    const selectable = isVoiceRoleSelectableForConfiguration({
      readiness,
      credentialConfigurationAvailable,
      passiveRuntimeCheckAvailable: declaredPassiveSetup !== null,
    });
    const readinessPresentation = resolveVoiceProviderReadinessPresentation(readiness, translateVoiceReadiness,
      resolveVoiceServiceTitle(row.entry, tLoose, localizePluginText), { resolving: credentialResolving });
    const projectedCredentialGuidance = row.entry.source.kind === 'bundled'
      && row.entry.requirements.includes('credential')
      && projectedCredential?.status === 'unknown'
      && !credentialResolving
      ? tLoose(projectedCredential.detailKey)
      : null;
    const credentialDetail = row.entry.source.kind === 'external'
      && row.entry.requirements.includes('credential')
      && !credentialResolving
      ? projectedCredential
        ? tLoose(projectedCredential.detailKey)
        : row.entry.accountCredentialSlot
            ? accountCredentialReference
              ? t('settingsVoice.externalCredentials.ready')
              : t('settingsVoice.externalCredentials.missing')
            : t('settingsVoice.externalCredentials.unavailable')
      : undefined;
    const joinParts = (parts: readonly (string | null | undefined)[]) => parts
      .filter((value): value is string => typeof value === 'string' && value.length > 0).join(' · ') || undefined;
    const detail = projectedCredentialGuidance ?? joinParts([credentialDetail, readinessPresentation.reason, readinessPresentation.action]);
    // What choosing this row needs, without its recovery action: the pipeline card owns the one action.
    const need = projectedCredentialGuidance ?? joinParts([credentialDetail, readinessPresentation.reason]);
    return {
      ...row,
      readiness,
      selectable,
      detail,
      need,
      short: readinessPresentation.short,
      projectedCredential,
      projectedCredentialGuidance,
      readinessFacts,
      sourceSelection,
      credentialSourceKind,
      credentialResolving,
    };
  }), [readinessProjection.rows, localizePluginText, language]);
  const selectedUnavailablePresentation = selectedUnavailableReadiness
    ? resolveVoiceProviderReadinessPresentation(selectedUnavailableReadiness, translateVoiceReadiness, selectedUnavailableProvider ? tLoose(selectedUnavailableProvider.titleKey) : undefined)
    : null;
  const selectedUnavailableDetail = selectedUnavailablePresentation
    ? [
        selectedUnavailablePresentation.reason,
        selectedUnavailablePresentation.action,
      ].filter((value): value is string => typeof value === 'string' && value.length > 0).join(' · ') || undefined
    : undefined;
  const selectedProviderRow = rows.find((row) => row.selected) ?? null;
  const checkedProviderReadinessPresentation = checkedProviderReadiness
    ? resolveVoiceProviderReadinessPresentation(checkedProviderReadiness, translateVoiceReadiness,
      selectedProviderRow ? resolveVoiceServiceTitle(selectedProviderRow.entry, tLoose, localizePluginText) : undefined,
      { resolving: selectedProviderRow?.credentialResolving === true })
    : null;
  const checkedProviderReadinessDetail = selectedProviderRow?.projectedCredentialGuidance
    ?? (checkedProviderReadinessPresentation ? [
        checkedProviderReadinessPresentation.summary,
        checkedProviderReadinessPresentation.action,
      ].filter((value): value is string => typeof value === 'string' && value.length > 0).join(' · ') || undefined
      : undefined);
  const isCheckingPassiveSetup = checkedReadinessIsCurrent
    && checkedReadiness?.status === 'checking';
  const checkedProviderResult: CheckedVoiceProviderReadinessResult | null = isCheckingPassiveSetup
    ? {
        kind: 'checking',
        detail: t('profiles.requirements.checking'),
        recoveryAction: 'none',
      }
    : checkedProviderReadiness
      ? {
          kind: 'terminal',
          detail: checkedProviderReadinessDetail,
          recoveryAction: checkedProviderReadiness.recoveryAction,
        }
      : null;
  const checkedReadinessRecoveryAction = checkedProviderResult?.recoveryAction ?? 'none';
  const checkedReadinessRecoveryHandler = checkedReadinessRecoveryAction === 'none'
    ? null
    : props.onRecoveryAction ?? null;
  const showCheckedReadiness = checkedReadinessIsCurrent
    && checkedProviderResult !== null;
  const visibleRows = React.useMemo(() => selectedUnavailableProvider
    ? rows.filter((row) => row.providerId !== selectedUnavailableProvider.providerId)
    : rows, [rows, selectedUnavailableProvider]);
  const isOff = voice.providerId === null;
  const selectedExternalRow = rows.find((row) => (
    row.providerId === voice.providerId
    && row.entry.kind === 'voice.conversation-provider.v1'
    && !row.entry.providerSettings?.presentation
    && projectVoiceProviderSettings(row.entry, voice.providers[row.providerId] ?? null)?.status === 'ready'
  ));
  const selectedExternalDeclaration = selectedExternalRow?.entry.kind === 'voice.conversation-provider.v1'
    && selectedExternalRow.entry.declaration?.kind === 'conversation'
    ? selectedExternalRow.entry.declaration
    : null;
  const selectedExternalCredentials = selectedExternalDeclaration?.credentials ?? null;
  const selectedExternalSourceSelection = selectedExternalRow?.sourceSelection ?? null;
  const selectedExternalContribution = selectedExternalDeclaration && selectedExternalRow
    ? Object.freeze({
        pluginId: selectedExternalRow.entry.pluginId,
        localId: selectedExternalDeclaration.id,
      })
    : null;
  const selectedExternalHasSavedSecret = selectedExternalCredentials?.sources.some(
    (source) => source.kind === 'savedSecret',
  ) === true;
  const selectedExternalHasConnectedAccount = selectedExternalCredentials?.sources.some(
    (source) => source.kind === 'connectedAccount',
  ) === true;
  const selectedExternalRawReviewGrants = (
    (platform === 'web' || platform === 'ios' || platform === 'android')
    && selectedExternalDeclaration
    && selectedExternalContribution
    && selectedExternalSourceSelection
  ) ? (['prepare', 'connection'] as const).flatMap((phase) => (
      resolveSelectedVoiceCredentialRawGrants({
        declaration: selectedExternalDeclaration,
        contribution: selectedExternalContribution,
        selection: selectedExternalSourceSelection,
        access: { realm: platform, phase },
      })
    )).sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))) : [];
  const selectedExternalCredentialAccessIsRaw = selectedExternalRawReviewGrants.length > 0;
  const selectedDeclarativeSettingsRow = rows.find((row) => (
    row.providerId === voice.providerId
    && row.entry.kind === 'voice.conversation-provider.v1'
    && row.entry.providerSettings
    && !row.entry.providerSettings.presentation
    && row.entry.source.kind !== 'built_in'
    && isVoiceProviderSettingsProjectionCurrent(
      projectVoiceProviderSettings(row.entry, voice.providers[row.providerId] ?? null),
    )
  ));
  const selectedDeclarativeSettings = selectedDeclarativeSettingsRow?.entry.providerSettings;
  const selectedDeclarativeSettingsSource = selectedDeclarativeSettingsRow
    && selectedDeclarativeSettingsRow.entry.source.kind !== 'built_in'
    ? selectedDeclarativeSettingsRow.entry.source
    : null;
  const selectedDeclarativeConfig = selectedDeclarativeSettingsRow
    ? readVoiceProviderSettingsConfig(voice, selectedDeclarativeSettingsRow.providerId)
    : null;
  const declarativeSettingsGroup: ResolvedPluginProjectionEditableSettingsGroup | null = selectedDeclarativeSettingsRow
    && selectedDeclarativeSettings
    && selectedDeclarativeSettingsSource
    ? resolvePluginProjectionEditableSettingsGroup({
        id: selectedDeclarativeSettingsRow.providerId,
        pluginId: selectedDeclarativeSettingsSource.pluginId,
        version: 1,
        title: tLoose(selectedDeclarativeSettingsRow.titleKey),
        scope: { kind: 'account' },
        presentation: { sections: [], subagentSections: [] },
        target: { kind: 'plugin' },
        fields: selectedDeclarativeSettings.fields.map((field): PluginProjectionEditableSettingField => {
          const control = field.presentation?.control ?? 'auto';
          const schemaType = field.schema.type;
          const valueType: PluginProjectionEditableSettingField['valueType'] =
            schemaType === 'boolean'
            || schemaType === 'number'
            || schemaType === 'integer'
            || schemaType === 'object'
            || schemaType === 'array'
            || schemaType === 'null'
            || schemaType === 'string'
              ? schemaType
              : control === 'switch'
                ? 'boolean'
                : control === 'number'
                  ? 'number'
                  : 'string';
          return {
            key: field.id,
            control,
            valueType,
            valueSchema: field.schema,
            title: field.title,
            subtitle: field.description ?? null,
            secretCustody: null,
            redaction: 'none',
            clearWhenEmpty: 'persist',
            defaultValue: field.default,
            ...(control === 'switch' && typeof field.default === 'boolean'
              ? { defaultBooleanValue: field.default }
              : {}),
            ...(field.presentation ? { presentation: field.presentation } : {}),
          };
        }),
      }, localizePluginText)
    : null;
  const writeExternalSetting = (fieldId: string, value: unknown, expectedSettingsVersion?: number | null): void => {
    if (!selectedDeclarativeSettingsRow || !isRecord(selectedDeclarativeConfig)) return;
    if (fieldId === selectedDeclarativeSettings?.connectedServicesBinding?.id) {
      if (expectedSettingsVersion == null) {
        Modal.alert(t('common.error'), t('settingsVoice.realtimeProviders.operationFailed'));
        return;
      }
      fireAndForget(credentialSelectionAction.execute('settings.invoke', {
        anchor: `voiceConversations.provider.${selectedDeclarativeSettingsRow.providerId}.${fieldId}`,
        input: { kind: 'voice_connected_services', expectedSettingsVersion, value },
      }, { retainInvocation: true }).then(result => {
        if (!result.ok) {
          if (presentActionTurnedOffNoticeIfOff(result, 'settings.invoke')) return;
          throw new Error('voice_credential_selection_failed');
        }
        const receipt = SettingsDeclarationActionOutputSchemasV1['settings.invoke'].parse(result.result);
        const value = receipt.value;
        const status = value && typeof value === 'object' && !Array.isArray(value) && 'status' in value ? value.status : null;
        if (receipt.status === 'completed' && status === 'outcomeUnknown') {
          Modal.alert(t('common.error'), t('settingsProviders.errors.mutationOutcomeUnknownDescription'));
          return;
        }
        if (receipt.status !== 'completed' || status !== 'applied') throw new Error('voice_credential_selection_unapplied');
      }), { tag: 'VoiceProviderSection.connectedServicesSelection',
        onError: () => Modal.alert(t('common.error'), t('settingsVoice.realtimeProviders.operationFailed')),
      });
      return;
    }
    const binding = createVoiceProviderFieldBinding({
      entry: selectedDeclarativeSettingsRow.entry, path: fieldId, owner: voiceSettingsOwner, registry,
      unavailableValue: undefined,
    });
    const mutation = binding?.mutateConfig({ voice }, value);
    if (mutation) select(mutation.voice);
  };

  const checkProviderReadiness = (mode: 'provider' | 'localAgent' | 'manual'): void => {
    if (isCheckingPassiveSetup || !voice.providerId || !selectedReadinessCheckKey) return;
    const agentOnly = mode === 'localAgent';
    const revision = ++checkedReadinessRevision.current;
    const accountScopeLifetime = activeAccountScopeLifetime;
    const machineId = typeof props.executionMachineId === 'string'
      && props.executionMachineId.trim().length > 0
      ? props.executionMachineId.trim()
      : null;
    const canInspectPassiveSetup = Boolean(
      !agentOnly
      && selectedPassiveSetup
      && selectedPassiveConnectedServicesBinding
      && machineId
      && executionMachineTarget.isOnline,
    );
    const localAgentProbe = localAgentReadinessTarget && machineId && executionMachineTarget.isOnline && accountScopeLifetime
      ? { serverId: accountScopeLifetime.scope.serverId, machineId, accountLifetime: accountScopeLifetime, target: localAgentReadinessTarget, force: mode === 'manual' }
      : null;
    if (agentOnly && !localAgentProbe) return;
    const canInspectRawSpeech = !agentOnly && voice.providerId === 'local_conversation'
      && machineId !== null
      && executionMachineTarget.isOnline
      && selectedRawSpeechTargets !== null
      && selectedRawSpeechTargets.length > 0;
    setCheckedReadiness({
      providerId: voice.providerId,
      checkKey: selectedReadinessCheckKey,
      accountScopeLifetime,
      status: canInspectPassiveSetup || canInspectRawSpeech || localAgentProbe ? 'checking' : 'terminal',
      passiveRealtimeSetupResult: null,
      rawCredentialAuthorizationByContribution: {},
    });

    if (!agentOnly && selectedPassiveSetup && executionMachineTarget.isOnline) {
      passiveCapability.refresh({
        request: passiveCapabilityRequest,
        bypassCache: true,
      });
    }
    if (!canInspectPassiveSetup && !canInspectRawSpeech && !localAgentProbe) return;
    const settle = (result: Readonly<{
      passive: unknown | null;
      raw: readonly Readonly<{ providerId: string; contribution: Readonly<{ pluginId: string; localId: string }>; status: 'ready' | 'approval_required' | 'unknown' }>[] | null;
    }>): void => {
      if (
        checkedReadinessRevision.current !== revision
        || currentReadinessCheckKeyRef.current !== selectedReadinessCheckKey
        || (accountScopeLifetime !== null && !accountScopeLifetime.isCurrent())
      ) return;
      setCheckedReadiness((current) => (
        current
        && current.checkKey === selectedReadinessCheckKey
        && current.providerId === voice.providerId
          ? {
              ...current,
              status: 'terminal',
              passiveRealtimeSetupResult: result.passive,
              rawCredentialAuthorizationByContribution: Object.fromEntries((result.raw ?? []).map((row) => [
                row.providerId,
                {
                  contribution: row.contribution,
                  machineId,
                  realm: 'daemon' as const,
                  phase: 'speech' as const,
                  status: row.status,
                },
              ])),
            }
          : current
      ));
    };

    if (!machineId) return;
    const providerProbe = canInspectPassiveSetup || canInspectRawSpeech ? inspectVoiceProviderReadiness({ machineId,
      passiveSetup: canInspectPassiveSetup ? selectedPassiveSetup : null,
      connectedServices: selectedPassiveConnectedServicesBinding,
      rawTargets: canInspectRawSpeech ? selectedRawSpeechTargets : [],
      isCurrent: () => checkedReadinessRevision.current === revision
        && currentReadinessCheckKeyRef.current === selectedReadinessCheckKey
        && (accountScopeLifetime === null || accountScopeLifetime.isCurrent()),
    }) : Promise.resolve({ passive: null, raw: null });
    void Promise.allSettled([
      providerProbe,
      localAgentProbe ? refreshMachineAgents(localAgentProbe) : null,
    ]).then(([result]) => settle(result.status === 'fulfilled' ? result.value : { passive: null, raw: null }));
  };

  // Settings checks the selected provider. An open Setup panel only demands Local Agent inventory.
  const checkProviderReadinessRef = React.useRef(checkProviderReadiness);
  checkProviderReadinessRef.current = checkProviderReadiness;
  const retryReadinessCheck = React.useCallback((fact: VoiceSettingsRetryFact) => {
    if (!fact.selectedAgent || (fact.code !== 'runtime_unknown' && fact.code !== 'runtime_unavailable')) return false;
    checkProviderReadinessRef.current('manual');
    return true;
  }, []);
  React.useEffect(() => {
    if (selectedReadinessCheckKey && props.autoCheckReadiness) {
      checkProviderReadinessRef.current(props.autoCheckReadiness);
    }
  }, [props.autoCheckReadiness, selectedReadinessCheckKey]);

  // One tile per service: a service whose options only change who pays (hosted or your own account)
  // is one tile, and its billing is chosen in the Account section beneath the gallery.
  const serviceRowsById = React.useMemo(() => {
    const grouped = new Map<string, typeof visibleRows[number][]>();
    for (const row of visibleRows) {
      const group = grouped.get(row.providerId);
      if (group) group.push(row);
      else grouped.set(row.providerId, [row]);
    }
    return grouped;
  }, [visibleRows]);
  const resolveServiceTitle = (serviceRows: readonly typeof visibleRows[number][]): string =>
    resolveVoiceServiceTitle(serviceRows[0]!.entry, tLoose, localizePluginText);
  const effectiveSelectedProviderReadiness = showCheckedReadiness ? checkedProviderReadiness : selectedProviderReadiness;
  const selectedLocalSpeechReadiness = checkedReadiness?.rawCredentialAuthorizationByContribution
    && !checkedReadinessIsCurrent ? null : localConversationReadinessFacts.speechReadiness;
  const selectedServiceTitle = selectedProviderRow
    ? resolveVoiceServiceTitle(selectedProviderRow.entry, tLoose, localizePluginText)
    : selectedUnavailableProvider ? tLoose(selectedUnavailableProvider.titleKey) : null;
  // The selected Service, its card and the passive hub consume the same pipeline facts and
  // presenter. Configuration-only row readiness cannot establish that every role is ready.
  const selectedPipeline = React.useMemo(() => buildVoiceConversationsPipeline({
    credentialResolving: selectedProviderRow?.credentialResolving,
    credentialSourceKind: selectedProviderRow?.credentialSourceKind,
    voice, registry, serviceTitle: selectedServiceTitle, readiness: effectiveSelectedProviderReadiness,
    localSpeechReadiness: selectedLocalSpeechReadiness,
    localThinkReadiness: localConversationReadinessFacts.thinkReadiness,
    machine: { machineId: executionMachineSelectedId, machineLabel: null },
  }), [selectedProviderRow?.credentialResolving, selectedProviderRow?.credentialSourceKind, voice, selectedServiceTitle, effectiveSelectedProviderReadiness,
    selectedLocalSpeechReadiness, localConversationReadinessFacts.thinkReadiness, executionMachineSelectedId, language, registryRevision]);
  const selectedPipelinePresentation = React.useMemo(() => selectedPipeline
    ? presentVoicePipeline(selectedPipeline.pipeline, translateVoiceReadiness, selectedPipeline.cardReadiness,
        selectedServiceTitle ?? undefined)
    : null, [selectedPipeline, selectedServiceTitle, language]);
  const selectedServiceStatus = React.useMemo<VoiceServiceTile['status']>(() => selectedPipelinePresentation ? {
    tone: selectedPipelinePresentation.tone,
    text: selectedPipelinePresentation.statusWord,
    detail: selectedPipelinePresentation.card?.message
      ?? selectedPipelinePresentation.steps.find(step => step.readiness)?.readiness?.message,
  } : null, [selectedPipelinePresentation]);
  const serviceTiles = React.useMemo<VoiceServiceTile[]>(() => [
    ...(selectedUnavailableProvider ? [{
      id: selectedUnavailableProvider.providerId,
      title: tLoose(selectedUnavailableProvider.titleKey),
      subtitle: selectedUnavailableProvider.subtitleKey ? tLoose(selectedUnavailableProvider.subtitleKey) : undefined,
      status: selectedUnavailableDetail ? { tone: 'needs_you' as const, text: selectedUnavailableDetail } : null,
      selected: true,
      disabled: true,
      testID: 'settings.voice.provider.selectedUnavailable',
    }] : []),
    ...[...serviceRowsById.values()].map((serviceRows): VoiceServiceTile => {
      const shown = serviceRows.find((row) => row.selected) ?? serviceRows.find((row) => row.selectable) ?? serviceRows[0]!;
      const ready = shown.readiness.status === 'ready';
      const identity = shown.entry.mark;
      const badgeKey = shown.entry.presentation?.selectionOptions?.find((option) => option.id === shown.optionId)?.badgeKey;
      return {
        id: shown.providerId,
        title: resolveServiceTitle(serviceRows),
        subtitle: shown.entry.kind === 'voice.conversation-provider.v1' && shown.entry.description
          ? localizePluginText(shown.entry.pluginId, shown.entry.description)
          : serviceRows.length > 1 || !shown.subtitleKey ? undefined : tLoose(shown.subtitleKey),
        mark: identity ? <VoiceServiceMark identity={identity} /> : undefined,
        badge: badgeKey ? tLoose(badgeKey) : undefined,
        status: shown.selected ? selectedServiceStatus : ready
          ? { tone: 'ready', text: shown.detail ?? t('settingsVoice.pages.conversations.serviceReady') }
          : {
              tone: resolveVoiceReadinessTone(shown.readiness) ?? 'unknown',
              text: shown.short ?? translateVoiceReadiness(shown.readiness.reasonKey, { service: resolveServiceTitle(serviceRows) }),
              detail: shown.need ?? translateVoiceReadiness(shown.readiness.reasonKey, { service: resolveServiceTitle(serviceRows) }),
            },
        selected: serviceRows.some((row) => row.selected),
        disabled: !serviceRows.some((row) => row.selected || row.selectable),
        testID: `settings.voice.provider.${encodeURIComponent(shown.providerId)}.${encodeURIComponent(shown.optionId)}`,
      };
    }),
  ], [selectedUnavailableProvider, selectedUnavailableDetail, serviceRowsById, selectedServiceStatus, localizePluginText, language]);
  const selectedServiceBillingRows = isOff
    ? []
    : serviceRowsById.get(voice.providerId ?? '') ?? [];

  /** Choose a service from the gallery: its selected (or first selectable) option; never another service's setup. */
  const selectService = useEventCallback((providerId: string) => {
    const providerRows = visibleRows.filter((row) => row.providerId === providerId);
    const target = providerRows.find((row) => row.selected && row.selectable)
      ?? providerRows.find((row) => row.selectable);
    if (!target || target.selected) return;
    const next = selectVoiceProviderOption(voice, registry, target.providerId, target.optionId);
    if (next) select(next);
  });

  return {
    serviceTiles, isOff, select, selectService, voice, visibleRows, selectedServiceBillingRows,
    selectedProviderReadiness: effectiveSelectedProviderReadiness,
    selectedProviderCredentialResolving: selectedProviderRow?.credentialResolving === true,
    isCheckingPassiveSetup, checkProviderReadiness: () => checkProviderReadiness('manual'), retryReadinessCheck, showCheckedReadiness, checkedReadinessRecoveryHandler,
    checkedProviderResult, checkedReadinessRecoveryAction, checkedReadinessRevision, checkedReadiness,
    selectedExternalRow, selectedExternalDeclaration, selectedExternalCredentials, selectedExternalContribution,
    selectedExternalHasSavedSecret, selectedExternalHasConnectedAccount, selectedExternalCredentialAccessIsRaw,
    selectedExternalRawReviewGrants,
    selectedDeclarativeSettings, selectedDeclarativeSettingsSource, declarativeSettingsGroup, selectedDeclarativeConfig,
    selectedDeclarativeSettingsRow, localizePluginText, writeExternalSetting,
    selectedProviderRow, selectedUnavailableProvider, localAdapterSettings, selectedSpeechProviderIds,
    selectedReadinessCheckKey,
    selectedLocalThinkReadiness: localConversationReadinessFacts.thinkReadiness,
    selectedLocalSpeechReadiness,
    selectedReadAloudReadiness: selectedLocalSpeechReadiness ? localConversationReadinessFacts.readAloudReadiness : null,
  };
}

/** When Voice speaks its reply. A service that cannot answer in text says so instead of offering a choice it ignores. */
function SpokenRepliesSetting(props: Readonly<{ voice: VoiceSettings; setVoice: (next: VoiceSettings) => void }>) {
  const { voice } = props;
  useVoiceProviderRegistryRevision(registry);
  const localizePluginText = useProjectedPluginLocalizedTextResolver();
  const { providerId } = voice;
  const service = providerId ? registry.get(providerId) : null;
  const { readOnly: alwaysSpeaks, value, choices } = readSpokenRepliesSetting(voice);
  return (
    <SettingAnchor setting={VOICE_CONVERSATIONS_SETTINGS.settings.spokenReplies}>
      <SegmentedChoiceItem
        title={t('voicePresence.spokenReplies.title')}
        subtitle={alwaysSpeaks && service
          ? t('voicePresence.spokenReplies.alwaysSpeaks', { service: resolveVoiceServiceTitle(service, tLoose, localizePluginText) })
          : t('voicePresence.spokenReplies.description')}
        subtitleLines={0}
        disabled={alwaysSpeaks}
        testIDPrefix="settings.voice.spokenReplies"
        value={value}
        onChange={(spokenReplies) => props.setVoice({ ...voice, spokenReplies })}
        options={choices.map((id) => ({ id, label: t(`voicePresence.spokenReplies.${id}`) }))}
      />
    </SettingAnchor>
  );
}

/**
 * What Voice does while you talk, for every Voice service: the waiting sound
 * and whether the Voice agent may answer a pending request for the person (A-VI04-2). Both follow the
 * conversation rather than one service's pipeline, so they share one titled section at the end of the page.
 */
export function VoiceDuringConversationSection(props: Readonly<{ voice: VoiceSettings; setVoice: (next: VoiceSettings) => void }>) {
  const { voice } = props;
  return (
    <ItemGroup
      title={t('settingsVoice.pages.conversations.duringConversationTitle')}
      description={t('settingsVoice.pages.conversations.duringConversationDescription')}
    >
      <SettingRow
        setting={VOICE_CONVERSATIONS_SETTINGS.settings.waitingSound}
        rightElement={(
          <Switch
            testID="settings.voice.waitingSound"
            accessibilityLabel={t(VOICE_CONVERSATIONS_SETTINGS.settings.waitingSound.titleKey)}
            value={voice.audibleWaitingCue}
            onValueChange={(audibleWaitingCue) => props.setVoice({ ...voice, audibleWaitingCue })}
          />
        )}
      />
      <SpokenRepliesSetting voice={voice} setVoice={props.setVoice} />
      <SettingRow
        setting={VOICE_CONVERSATIONS_SETTINGS.settings.canApproveRequests}
        rightElement={(
          <Switch
            testID="settings.voice.canApproveRequests"
            accessibilityLabel={t(VOICE_CONVERSATIONS_SETTINGS.settings.canApproveRequests.titleKey)}
            value={voice.canApproveRequests}
            onValueChange={(canApproveRequests) => props.setVoice({ ...voice, canApproveRequests })}
          />
        )}
      />
    </ItemGroup>
  );
}

export function VoiceProviderSection(props: Parameters<typeof useVoiceConversationsReadinessModel>[0] & Readonly<{
  /**
   * Renders the selected service's own settings with this section's account rows (Pay with) on top of
   * the service's account group, so the page has one Account section. Without it the rows stand alone.
   */
  renderServiceSettings?: (accountLead: React.ReactNode) => React.ReactNode;
  /**
   * Your own stack's panel (Hear · Think · Speak). One mount: inside the chosen "Your own stack" row, otherwise
   * after the modes, where it renders only its search prerequisite.
   */
  localStack?: React.ReactNode;
}>) {
  const providerCatalog = useVoiceProviderDeclarationDemand();
  const searchPrerequisite = useVoiceSettingsSearchPrerequisite();
  const declarations = useVoiceContributedSettingsDeclarations('voiceConversations');
  const {
    serviceTiles, isOff, select, selectService, voice, visibleRows, selectedServiceBillingRows, selectedProviderReadiness,
    selectedLocalSpeechReadiness, selectedLocalThinkReadiness, selectedReadinessCheckKey, selectedProviderCredentialResolving,
    showCheckedReadiness, retryReadinessCheck,
    checkedProviderResult, checkedReadinessRevision, checkedReadiness,
    selectedExternalRow, selectedExternalDeclaration, selectedExternalCredentials, selectedExternalContribution,
    selectedExternalHasSavedSecret, selectedExternalHasConnectedAccount, selectedExternalCredentialAccessIsRaw,
    selectedExternalRawReviewGrants,
    selectedDeclarativeSettings, selectedDeclarativeSettingsSource, declarativeSettingsGroup, selectedDeclarativeConfig,
    selectedDeclarativeSettingsRow, localizePluginText, writeExternalSetting, selectedUnavailableProvider, selectedProviderRow,
  } = useVoiceConversationsReadinessModel({ ...props, autoCheckReadiness: 'provider' });
  const executionMachine = useVoiceExecutionMachinePresentation();
  const machineReadiness = projectVoiceExecutionMachineReadiness(executionMachine.selectionKind, executionMachine.selectedMachineId);
  let externalUnavailableReason: string;
  if (machineReadiness !== 'ready') {
    externalUnavailableReason = t(`voice.readiness.execution_machine_${machineReadiness}`);
  } else if (providerCatalog.phase === 'establishing') {
    externalUnavailableReason = t('settingsProviders.availabilityChecking');
  } else if (providerCatalog.phase === 'current') {
    externalUnavailableReason = t('settingsVoice.pages.conversations.externalModeNoServices');
  } else {
    externalUnavailableReason = resolveReasonCopy({ kind: 'pluginRuntime', reasonCode: providerCatalog.unavailableReasonCode }).body;
  }
  const selectedServiceTitle = serviceTiles.find((tile) => tile.selected)?.title ?? null;
  const conversationsPipeline = React.useMemo(() => buildVoiceConversationsPipeline({
    credentialResolving: selectedProviderCredentialResolving,
    credentialSourceKind: selectedProviderRow?.credentialSourceKind,
    voice,
    registry,
    serviceTitle: selectedServiceTitle,
    readiness: selectedProviderReadiness ?? null,
    localSpeechReadiness: selectedLocalSpeechReadiness,
    localThinkReadiness: selectedLocalThinkReadiness,
    machine: { machineId: executionMachine.selectedMachineId, machineLabel: executionMachine.machineLabel },
  }), [executionMachine.machineLabel, executionMachine.selectedMachineId, selectedLocalSpeechReadiness, selectedLocalThinkReadiness, selectedProviderCredentialResolving, selectedProviderReadiness, selectedProviderRow?.credentialSourceKind, selectedServiceTitle, voice]);

  // Each selection row's mode, decided by the protocol mode owner. Who pays for a service is part of its mode
  // (Happier Voice vs your own account), so Pay with offers only the current mode's ways to pay.
  const currentMode = voice.providerId ? resolveVoiceConversationsMode(voice, registry) : null;
  const rowModes = React.useMemo(() => new Map(visibleRows.map((row) => [
    `${row.providerId}\u0000${row.optionId}`, resolveVoiceSelectionRowMode(voice, registry, row),
  ])), [visibleRows, voice]);
  const rowMode = (row: Pick<VoiceProviderSelectionRow, 'providerId' | 'optionId'>) => rowModes.get(`${row.providerId}\u0000${row.optionId}`) ?? null;
  const modeBillingRows = selectedServiceBillingRows.filter((row) => rowMode(row) === currentMode);
  // External Realtime's services, one per provider: the chosen option (or the first) of each, chooseable or not,
  // with the readiness its gallery tile used to carry.
  const externalProviders = React.useMemo(() => {
    const byProvider = new Map<string, VoiceReadinessSelectionRow>();
    for (const row of visibleRows) {
      if (rowMode(row) !== 'external') continue;
      const known = byProvider.get(row.providerId);
      if (!known || (row.selected && !known.selected) || (row.selectable && !known.selectable && !known.selected)) byProvider.set(row.providerId, row);
    }
    // A persisted selection whose contribution is gone or unreadable stays visibly chosen, disabled, with its reason.
    const unavailableTile = selectedUnavailableProvider
      ? serviceTiles.find((tile) => tile.testID === 'settings.voice.provider.selectedUnavailable') ?? null
      : null;
    const unavailable = selectedUnavailableProvider && unavailableTile && currentMode === 'external' ? [{
      row: null,
      title: unavailableTile.title,
      choice: {
        providerId: selectedUnavailableProvider.providerId,
        title: unavailableTile.title,
        description: unavailableTile.status?.text ?? unavailableTile.subtitle,
        disabled: true,
        testID: unavailableTile.testID,
      },
    }] : [];
    return [...unavailable, ...[...byProvider.values()].map((row) => {
      const tile = serviceTiles.find((candidate) => candidate.id === row.providerId);
      const title = tile?.title ?? tLoose(row.titleKey);
      // Readiness of this External option itself. A service's tile may show another of its options (Happier Voice
      // billing), so only the chosen service reads the tile's status, which is the selected pipeline's.
      const description = row.selected
        ? (tile?.status?.tone === 'ready' ? tile.subtitle : tile?.status?.detail ?? tile?.status?.text) ?? tile?.subtitle
        : row.readiness.status === 'ready'
          ? tile?.subtitle ?? row.detail
          : row.need ?? translateVoiceReadiness(row.readiness.reasonKey, { service: title });
      return {
        row,
        title,
        choice: {
          providerId: row.providerId,
          title,
          mark: tile?.mark,
          description,
          disabled: !row.selectable && !row.selected,
          testID: `settings.voice.provider.${encodeURIComponent(row.providerId)}.${encodeURIComponent(row.optionId)}`,
        },
      };
    })];
  }, [visibleRows, rowModes, serviceTiles, selectedUnavailableProvider, currentMode]);
  // Happier Voice and Your own stack are choosable when one of their rows is, as the readiness model decides it;
  // otherwise the first row's own reason says why (the server's Happier billing switch reads as such).
  const { onRecoveryAction } = props;
  const modeAvailability = React.useMemo(() => {
    const availability: Partial<Record<'hosted' | 'local', Readonly<{ selectable: boolean; reason?: string; action?: React.ReactNode }>>> = {};
    for (const mode of ['hosted', 'local'] as const) {
      const modeRows = visibleRows.filter((row) => rowMode(row) === mode);
      if (modeRows.length === 0) continue;
      const blocked = modeRows[0]!;
      availability[mode] = modeRows.some((row) => row.selectable || row.selected) ? { selectable: true } : {
        selectable: false,
        reason: blocked.need ?? translateVoiceReadiness(blocked.readiness.reasonKey, { service: tLoose(blocked.titleKey) }),
        // A mode that waits for another computer leads to where that computer is chosen.
        ...(blocked.readiness.recoveryAction === 'select_execution_machine' && onRecoveryAction ? { action: <RoundButton
          testID={`settings.voice.mode.${mode}.machine-recovery`}
          size="small"
          display="secondary"
          title={t('voice.readiness.actions.select_execution_machine')}
          onPress={() => onRecoveryAction(blocked.readiness.recoveryAction, blocked.readiness.role)}
        /> } : {}),
      };
    }
    return availability;
  }, [visibleRows, rowModes, onRecoveryAction]);
  const externalDetail = (
    <ExternalVoiceServiceField
      services={externalProviders.map((provider) => provider.choice)}
      selectedProviderId={currentMode === 'external' ? voice.providerId : null}
      onChoose={(providerId) => {
        const target = externalProviders.find((provider) => provider.row?.providerId === providerId)?.row;
        if (!target || target.providerId === voice.providerId || !target.selectable) return;
        const next = selectVoiceProviderOption(voice, registry, target.providerId, target.optionId);
        if (next) select(next);
      }}
      popoverBoundaryRef={props.popoverBoundaryRef}
    />
  );
  const payWith = modeBillingRows.length > 1 ? (
      <SegmentedChoiceItem<string>
        title={t('settingsVoice.pages.conversations.payWithTitle')}
        subtitleLines={0}
        testIDPrefix="settings.voice.provider.payWith"
        value={modeBillingRows.find((row) => row.selected)?.optionId ?? ''}
        options={modeBillingRows.map((row) => ({
          id: row.optionId,
          label: tLoose(row.titleKey),
          // What this way to pay means, in one sentence; its readiness is on the card above.
          description: row.optionId === 'happier'
            ? t('settingsVoice.pages.conversations.payWithHappierDescription')
            : row.optionId === 'byo'
              ? t('settingsVoice.pages.conversations.payWithOwnDescription')
              : row.subtitleKey ? tLoose(row.subtitleKey) : undefined,
          // Why this way to pay cannot be chosen: the reason alone, never a run-on with its recovery action.
          ...(row.selectable ? {} : { unavailableReason: row.need
            ?? translateVoiceReadiness(row.readiness.reasonKey, { service: tLoose(row.titleKey) }) }),
        }))}
        onChange={(optionId) => {
          const target = modeBillingRows.find((row) => row.optionId === optionId);
          if (!target || !target.selectable || target.selected) return;
          const next = selectVoiceProviderOption(voice, registry, target.providerId, target.optionId);
          if (next) select(next);
        }}
      />
  ) : null;
  // The chosen mode's readiness and its fixes open first in that mode's row (lab v12): the row already names what
  // hears, thinks and speaks, so no card above the choices repeats it.
  const readiness = conversationsPipeline && selectedServiceTitle ? (
    <VoicePipelineView
      presentation="readiness"
      testID="settings.voice.conversations.pipeline"
      title={selectedServiceTitle}
      pipeline={conversationsPipeline.pipeline}
      cardReadiness={conversationsPipeline.cardReadiness}
      retryCheck={retryReadinessCheck}
      onRecoveryAction={props.onRecoveryAction}
    />
  ) : null;
  // Search reveals readiness on the choices it now lives in (the chosen row), the same section as the choice itself.
  const modeChoices = (
    <SettingAnchor setting={VOICE_CONVERSATIONS_SETTINGS.settings.provider}>
      <ItemGroup
        title={t('settingsVoice.pages.conversations.serviceTitle')}
        description={t('settingsVoice.pages.conversations.serviceDescription')}
        surface="none"
      >
        <VoiceConversationModeChoices
          voice={voice}
          registry={registry}
          onSelectVoice={select}
          hostedDetail={<HappierVoicePersonaField voice={voice} setVoice={props.setVoice} popoverBoundaryRef={props.popoverBoundaryRef} />}
          localDetail={currentMode === 'local' ? props.localStack : null}
          externalDetail={externalDetail}
          externalServiceTitles={externalProviders.filter((provider) => provider.row).map((provider) => provider.title)}
          externalUnavailableReason={externalUnavailableReason}
          externalMachineCatalogHint={machineReadiness === 'missing'
            ? t('settingsVoice.pages.conversations.externalModeMachineCatalog')
            : undefined}
          availability={modeAvailability}
          readiness={readiness}
        />
      </ItemGroup>
    </SettingAnchor>
  );
  return (
    <>
      {/* The checked-readiness announcement lives outside the rows, so a ready mode's row opens with no empty gap. */}
      {readiness ? <PoliteAccessibilityStatus
            announcement={showCheckedReadiness
              ? checkedProviderResult?.detail ?? t('settingsVoice.setupCheck.result')
              : ''}
            statusTestID="settings.voice.provider.readiness-status"
            transitionKey={showCheckedReadiness
              ? `${checkedReadinessRevision.current}:${checkedReadiness?.providerId ?? ''}:${checkedProviderResult?.kind ?? ''}:${checkedProviderResult?.detail ?? ''}`
              : `idle:${checkedReadinessRevision.current}`}
          /> : null}
      {/* One stable host: readiness search lands on the choices, where the chosen row says it (or Off says choose). */}
      <SettingAnchor setting={VOICE_CONVERSATIONS_SETTINGS.settings.readiness}>
        <SettingAnchor setting={VOICE_CONVERSATIONS_SETTINGS.settings.mode}>{modeChoices}</SettingAnchor>
      </SettingAnchor>
      {currentMode === 'hosted' ? null : searchPrerequisite({
        settings: [VOICE_CONVERSATIONS_SETTINGS.settings.personaId],
        reason: t('settingsVoice.pages.search.select', { choice: voiceConversationModeLabel('hosted'), control: t('settingsVoice.providerSectionTitle') }),
        group: true,
      })}
      {currentMode === 'local' ? null : props.localStack}
      {serviceTiles.filter((tile) => !tile.selected).map((tile) => (
        searchPrerequisite({ settings: getVoiceContributedSettingRefs(declarations, tile.id), reason: t('settingsVoice.pages.search.select', { choice: tile.title, control: t('settingsVoice.providerSectionTitle') }), group: true })
      ))}
      {props.renderServiceSettings ? props.renderServiceSettings(payWith) : payWith ? (
        <ItemGroup
          title={t('settingsVoice.pages.conversations.accountTitle')}
          description={t('settingsVoice.pages.conversations.accountDescription')}
        >
          {payWith}
        </ItemGroup>
      ) : null}
      {!selectedExternalRow
        || !selectedExternalDeclaration
        || !selectedExternalCredentials
        || !selectedExternalContribution
        || (!selectedExternalHasSavedSecret && !selectedExternalHasConnectedAccount) ? null : (
        <ItemGroup
          title={tLoose(selectedExternalRow.titleKey)}
          description={t(
            selectedExternalCredentialAccessIsRaw
              ? 'settingsVoice.externalCredentials.rawFooter'
              : 'settingsVoice.externalCredentials.footer',
          )}
        >
          {!selectedExternalHasConnectedAccount ? null : <VoiceCredentialSourceField
            contribution={selectedExternalContribution}
            declaration={selectedExternalDeclaration}
            credentials={selectedExternalCredentials}
            popoverBoundaryRef={props.popoverBoundaryRef}
            isCurrent={() => {
              const current = registry.get(selectedExternalRow.providerId);
              return current?.kind === 'voice.conversation-provider.v1'
                && current.pluginId === selectedExternalContribution.pluginId
                && current.declaration?.id === selectedExternalContribution.localId;
            }}
          />}
          {!selectedExternalHasSavedSecret ? null : <VoiceCredentialItem
            testID={`settings.voice.externalCredential.${encodeURIComponent(selectedExternalRow.providerId)}.${encodeURIComponent(selectedExternalCredentials.slot.id)}`}
            title={t('settingsVoice.externalCredentials.apiKeyTitle')}
            promptTitle={t('settingsVoice.externalCredentials.promptTitle')}
            promptDescription={t(
              selectedExternalCredentialAccessIsRaw
                ? 'settingsVoice.externalCredentials.rawPromptDescription'
                : 'settingsVoice.externalCredentials.promptDescription',
            )}
            contribution={selectedExternalContribution}
            credentialSlotId={selectedExternalCredentials.slot.id}
            credentialSourcePurpose={shouldUseVoiceCredentialSourceMutationForSavedSecret(
              selectedExternalRow.sourceSelection,
            )
              ? selectedExternalCredentials.slot.purpose
              : undefined}
            credentialSourceDeclaration={selectedExternalDeclaration}
            rawCredentialReviewGrants={selectedExternalRow.sourceSelection?.kind === 'savedSecret'
              ? selectedExternalRawReviewGrants
              : undefined}
          />}
        </ItemGroup>
      )}
      {!selectedDeclarativeSettings
        || !selectedDeclarativeSettingsRow
        || !selectedDeclarativeSettingsSource
        || !declarativeSettingsGroup
        || !isRecord(selectedDeclarativeConfig)
        || (selectedDeclarativeSettings.fields.length === 0
          && !selectedDeclarativeSettings.connectedServicesBinding)
        ? null
        : (
          <ItemGroup
            title={tLoose(selectedDeclarativeSettingsRow.titleKey)}
          >
            {selectedDeclarativeSettings.connectedServicesBinding
              ? (
                <VoiceGlobalConnectedServicesBindingField
                  agentId={
                    typeof selectedDeclarativeSettings.connectedServicesBinding.agent === 'string'
                      ? {
                        pluginId: selectedDeclarativeSettingsSource.pluginId,
                        localId: selectedDeclarativeSettings.connectedServicesBinding.agent,
                      }
                      : selectedDeclarativeSettings.connectedServicesBinding.agent
                  }
                  serviceIds={selectedDeclarativeSettings.connectedServicesBinding.serviceIds}
                  title={localizePluginText(
                    selectedDeclarativeSettingsSource.pluginId,
                    selectedDeclarativeSettings.connectedServicesBinding.title,
                  )}
                  subtitle={selectedDeclarativeSettings.connectedServicesBinding.description
                    ? localizePluginText(
                        selectedDeclarativeSettingsSource.pluginId,
                        selectedDeclarativeSettings.connectedServicesBinding.description,
                      )
                    : undefined}
                  value={selectedDeclarativeConfig[selectedDeclarativeSettings.connectedServicesBinding.id]}
                  onChange={(value, expectedSettingsVersion) => writeExternalSetting(
                    selectedDeclarativeSettings.connectedServicesBinding!.id,
                    value,
                    expectedSettingsVersion,
                  )}
                />
              )
              : null}
            {declarativeSettingsGroup.fields.map((field) => {
              const control = field.presentation?.control;
              if (!control || field.presentation?.hidden === true) return null;
              const setting = readVoiceContributedSettingRef(declarations, selectedDeclarativeSettingsRow.providerId, field.key);
              const fieldProps = {
                pluginId: selectedDeclarativeSettingsSource.pluginId,
                group: declarativeSettingsGroup,
                field,
              };
              const value = selectedDeclarativeConfig[field.key];
              const writeValue = (nextValue: unknown) => writeExternalSetting(field.key, nextValue);
              let row: React.ReactElement;
              if (control === 'select') {
                row = <PluginSettingSelectField {...fieldProps} value={value} disabled={false}
                  popoverBoundaryRef={props.popoverBoundaryRef} onChangeValue={writeValue} />;
              } else if (control === 'switch') {
                row = <PluginSettingSwitchField {...fieldProps} value={value === true} disabled={false}
                  onChangeValue={(_field, enabled) => writeValue(enabled)} />;
              } else {
                row = <VoiceDeclarativeTextSettingField {...fieldProps} value={value} onChangeValue={writeValue} />;
              }
              return setting ? <SettingAnchor key={field.key} setting={setting}>{row}</SettingAnchor>
                : <React.Fragment key={field.key}>{row}</React.Fragment>;
            })}
          </ItemGroup>
        )}
    </>
  );
}
