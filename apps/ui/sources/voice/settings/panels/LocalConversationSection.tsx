import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierFieldRow } from '@happier-dev/plugin-ui/presentation';
import { resolveVoiceAgentCatalogSelectionV1, voiceAgentCatalogSelectionValueV1 } from '@happier-dev/protocol/voice/settings/voiceAgentSelection';
import { SettingsDeclarationActionOutputSchemasV1 } from '@happier-dev/protocol/actions/settingsDeclarationActionFamily';
import type { WorkflowStepExecutionSelection } from '@happier-dev/protocol/workflows/workflowV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';

import { updateVoiceRoleModelChoice } from '@/voice/settings/roleModelChoice';
import { updateVoiceLocalConversationSetting } from '@/voice/settings/voiceSettingBinding';
import { voiceConversationModeLabel } from '@/voice/settings/voiceConversationModeLabel';
import { presentSettingWriteFailure } from '@/components/settings/shell/writeFailure';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useEnabledAgentIds } from '@/agents/hooks/useEnabledAgentIds';
import { getResolvedBackendCatalogEntries } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { DAEMON_AGENT_CATALOG_SECTIONS } from '@/agents/backendCatalog/agentCatalogSections';
import { backendTargetKeysMatch } from '@/agents/backendCatalog/backendTargetKeyV2';
import { getModelDropdownMenuItems, REFRESH_MODELS_DROPDOWN_ITEM_ID } from '@/components/settings/pickers/modelDropdownItems';
import { renderDropdownItemIcon } from '@/components/settings/pickers/renderDropdownItemIcon';
import { ExplicitLlmTaskRunnerPicker } from '@/components/settings/llmTasks/LlmTaskRunnerPicker';
import { Item } from '@/components/ui/lists/Item';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { FieldCardRowsContext } from '@/components/ui/lists/listPresentation';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { SettingAnchor, SettingRow, useSettingRevealRequested } from '@/components/settings/shell/SettingRow';
import { VOICE_CONVERSATIONS_SETTINGS } from '@/voice/settings/voiceSettingsDeclarations';
import { useVoiceSettingsSearchPrerequisite } from '@/voice/settings/VoiceSettingsSearchPrerequisite';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { SegmentedTabBar, type SegmentedTab } from '@/components/ui/navigation/SegmentedTabBar';
import { FieldValueItem } from '@/components/ui/forms/FieldValueItem';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import {
  readLocalConversationVoiceSettings,
  voiceSettingsParse,
  writeLocalConversationVoiceSettings,
  type VoiceSettings,
} from '@/sync/domains/settings/voiceSettings';
import { t } from '@/text';
import { resolveSessionModelLabel } from '@/sync/domains/models/modelOptions';
import { parseLocalVoiceTtsSettings } from '@/voice/local/localVoiceSettings';
import { LocalVoiceSttGroup, VOICE_LOCAL_STT_SETTINGS } from '@/voice/settings/panels/localStt/LocalVoiceSttGroup';
import { VoiceHearControls, VOICE_HEAR_SETTINGS } from '@/voice/settings/panels/VoiceHearControls';
import { resolveVoiceSttCapturePlan } from '@/voice/runtime/input/resolveVoiceSttCapturePlan';
import { LocalVoiceTtsGroup, VOICE_LOCAL_TTS_SETTINGS } from '@/voice/settings/panels/localTts/LocalVoiceTtsGroup';
import type { VoiceDaemonRouteDiagnosticReason } from '@/voice/settings/voiceProviderLocalAvailability';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { resolveFeatureAvailabilityArm } from '@/hooks/server/resolveFeatureAvailabilityArm';
import { useNewSessionPreflightModelsState } from '@/components/sessions/new/hooks/screenModel/useNewSessionPreflightModelsState';
import { resolveNewSessionModelCapabilityProbeContext } from '@/components/sessions/new/modules/newSessionCapabilityProbeContext';
import { useAgentUiSettings } from '@/agents/catalog/useAgentUiSettings';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { useSetting } from '@/sync/domains/state/storage';
import { useAcpCatalog } from '@/sync/store/useAcpCatalog';
import { useVoiceExecutionMachineId } from '@/voice/credentials/useExecutionMachinePresentation';
import { VoiceExecutionMachineInlineField } from '@/voice/settings/panels/VoiceExecutionMachineSection';
import { resolveVoiceProviderIdFromSettings } from '@/voice/settings/resolveVoiceProviderId';
import { resolveVoiceWelcomeSelection } from '@/voice/settings/welcome';
import { VoiceGreetingItem } from '@/voice/settings/panels/VoiceGreetingItem';
import { applyVoiceAgentSelection } from '@/voice/settings/voiceAgentSelection';
import { applyVoiceAgentRunnerChange, projectVoiceAgentRunnerSelection } from '@/voice/settings/voiceAgentRunnerSelection';
import { projectVoiceStackPrivacy } from '@/voice/settings/projectVoicePrivacyPath';
import { buildLocalVoiceConversationSteps } from '@/voice/settings/pipeline/voicePipelineSteps';
import type { VoiceSettingsPipelineStep } from '@/voice/settings/projectVoiceSettingsPipeline';
import { projectVoiceConfiguredAgentTarget } from '@/voice/agent/projectVoiceConfiguredAgentTarget';
import { getVoiceContributedSettingRefs, useVoiceContributedSettingsDeclarations } from '@/voice/settings/useVoiceContributedSettingRefs';
import { voiceSettingsDeclarationRegistry } from '@/voice/settings/voiceContributedSettingsDeclarations';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { VoiceAgentModelPicker } from '@/voice/settings/panels/VoiceAgentModelPicker';
import { isTeamCredentialProviderModelPickerValue } from '@/components/sessions/modelPicker/sessionModelSelectionKey';
import { projectVoiceAgentConnectedServices } from '@happier-dev/protocol/voice/settings/localConversation';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { presentActionApproval } from '@/components/approvals/actionApprovalPresentation';
import { requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

const SETTINGS = VOICE_CONVERSATIONS_SETTINGS.settings;

/** The Voice agent's engine: one picker answers which Agent, model, effort and sign-in. */
const ENGINE_SETTINGS = [SETTINGS.agentSource, SETTINGS.agent, SETTINGS.connectedServices,
  SETTINGS.chatModelSource, SETTINGS.chatModelId] as const;
const COMMIT_MODEL_SETTINGS = [SETTINGS.commitModelSource, SETTINGS.commitModelId] as const;

/** The rows inside "Advanced agent behavior": search opening one of them opens the disclosure. */
const ADVANCED_AGENT_SETTINGS = [
  SETTINGS.idleTtlSeconds, SETTINGS.prewarmOnConnect, SETTINGS.teleportEnabled, SETTINGS.stayInVoiceHome,
  ...COMMIT_MODEL_SETTINGS, SETTINGS.commitIsolation, SETTINGS.streamingEnabled, SETTINGS.streamingTtsEnabled,
  SETTINGS.ttsChunkChars,
] as const;

const AGENT_SETTINGS = [...ENGINE_SETTINGS, SETTINGS.customAgent, SETTINGS.permissionIntent, SETTINGS.verbosity,
  SETTINGS.rootSessionPolicy, ...ADVANCED_AGENT_SETTINGS] as const;
const THINK_SETTINGS = [SETTINGS.conversationMode, ...AGENT_SETTINGS, SETTINGS.greeting] as const;

type Stage = 'hear' | 'think' | 'speak';

type LocalConversationSectionProps = Readonly<{
  voice: VoiceSettings;
  setVoice: (next: VoiceSettings) => void;
  popoverBoundaryRef?: React.RefObject<any> | null;
  daemonRouteDiagnosticReason?: VoiceDaemonRouteDiagnosticReason | null;
}>;

/**
 * Your own stack (lab v12): Hear · Think · Speak as one stage bar, the chosen stage's form below it, then the one
 * line that says where your words go. Flush content: the selected "Your own stack" choice row hosts it.
 */
export function LocalConversationSection(props: LocalConversationSectionProps) {
  const searchPrerequisite = useVoiceSettingsSearchPrerequisite();
  const declarations = useVoiceContributedSettingsDeclarations('voiceConversations');
  const voice = voiceSettingsParse(props.voice);
  if (resolveVoiceProviderIdFromSettings(voice) === 'local_conversation') return <LocalStackPanel {...props} voice={voice} />;
  const speechProviders = voiceSettingsDeclarationRegistry.list().filter((entry) => entry.kind === 'voice.speech-engine.v1');
  const speechSettings = declarations.filter((page) => speechProviders.some((entry) => page.sections[`provider.${entry.providerId}`]))
    .flatMap((page) => Object.values(page.settings));
  return searchPrerequisite({ settings: [...THINK_SETTINGS.filter((setting) => setting !== SETTINGS.greeting),
    ...VOICE_LOCAL_STT_SETTINGS, ...VOICE_LOCAL_TTS_SETTINGS, ...VOICE_HEAR_SETTINGS, ...speechSettings],
  reason: t('settingsVoice.pages.search.select', { choice: t('settingsVoice.mode.local'), control: t('settingsVoice.providerSectionTitle') }), group: true });
}

function placementQualifier(step: VoiceSettingsPipelineStep | undefined): string | undefined {
  if (!step) return undefined;
  if (step.processing === 'device_speech') return t('settingsVoice.pages.privacy.deviceAudio');
  if (step.processing === 'cloud') return t('settingsVoice.pages.conversations.stageCloud');
  if (step.placement.kind === 'machine') return step.placement.machineName ?? t('settingsVoice.pages.pipeline.onVoiceComputer');
  if (step.placement.kind === 'cloud') return t('settingsVoice.pages.conversations.stageCloud');
  return step.placement.kind === 'this_device' ? t('settingsVoice.pages.conversations.stageOnDevice') : undefined;
}

const STAGE_GLYPHS: Readonly<Record<Stage, IconName>> = { hear: 'microphone', think: 'brain', speak: 'speaker-high' };

function LocalStackPanel(props: LocalConversationSectionProps) {
  const { theme } = useUnistyles();
  const voice = props.voice;
  const cfg = readLocalConversationVoiceSettings(voice);
  const serverId = String(getActiveServerSnapshot().serverId ?? '').trim();
  const executionMachineId = useVoiceExecutionMachineId();
  const machineLabel = useServerScopedMachineLabel(serverId || null, executionMachineId);
  const declarations = useVoiceContributedSettingsDeclarations('voiceConversations');

  // Search opens the stage that holds the requested setting; otherwise the stage is this view's own choice.
  const speakSettings = React.useMemo(() => [...VOICE_LOCAL_TTS_SETTINGS, ...getVoiceContributedSettingRefs(declarations, cfg.tts.provider)],
    [declarations, cfg.tts.provider]);
  const thinkRequested = useSettingRevealRequested(THINK_SETTINGS);
  const speakRequested = useSettingRevealRequested(speakSettings);
  const hearRequested = useSettingRevealRequested([...VOICE_LOCAL_STT_SETTINGS, ...VOICE_HEAR_SETTINGS]);
  const requestedStage: Stage | null = thinkRequested ? 'think' : speakRequested ? 'speak' : hearRequested ? 'hear' : null;
  const [stage, setStage] = React.useState<Stage>(requestedStage ?? 'hear');
  React.useEffect(() => { if (requestedStage) setStage(requestedStage); }, [requestedStage]);

  const machine = React.useMemo(() => ({ machineId: executionMachineId, machineLabel }), [executionMachineId, machineLabel]);
  const steps = React.useMemo(() => buildLocalVoiceConversationSteps(voice, machine), [voice, machine]);
  const privacy = React.useMemo(() => projectVoiceStackPrivacy(steps), [steps]);
  const hearStep = steps.find((step) => step.roles.includes('hear'));
  const speakStep = steps.find((step) => step.roles.includes('speak'));
  const thinkSummary = cfg.conversationMode !== 'agent'
    ? { value: t('settingsVoice.pages.conversations.talkToSession'), qualifier: t('settingsVoice.pages.conversations.stageItsOwnAgent') }
    : (() => {
      const agentTitle = steps.find((step) => step.roles.includes('think'))?.engine.title ?? t('settingsVoice.pages.conversations.talkToAgent');
      const modelId = cfg.agent.chatModelSource === 'session' ? '' : cfg.agent.chatModelSelection?.modelId ?? cfg.agent.chatModelId;
      const model = modelId && modelId !== 'default' ? resolveSessionModelLabel(cfg.agent.agentId, null, modelId) ?? modelId : null;
      return model ? { value: model, qualifier: agentTitle } : { value: agentTitle };
    })();
  const tabs: readonly SegmentedTab<Stage>[] = [
    { id: 'hear', label: t('settingsVoice.pages.conversations.hearTitle'),
      summary: { value: hearStep?.engine.title ?? '', qualifier: placementQualifier(hearStep) } },
    { id: 'think', label: t('settingsVoice.pages.conversations.thinkTitle'), summary: thinkSummary },
    { id: 'speak', label: t('settingsVoice.pages.conversations.speakTitle'),
      summary: { value: speakStep?.engine.title ?? '', qualifier: placementQualifier(speakStep) } },
  ].map((tab) => ({ ...tab, id: tab.id as Stage, icon: <Icon name={STAGE_GLYPHS[tab.id as Stage]} size={ICON_SIZE.xs} color={theme.colors.text.secondary} /> }));

  const setCfg = (patch: Partial<typeof cfg>) => props.setVoice(writeLocalConversationVoiceSettings(voice, { ...cfg, ...patch }));

  return (
    <View style={styles.panel} testID="settings.voice.local.stack">
      <SegmentedTabBar<Stage>
        tabs={tabs}
        activeTabId={stage}
        onSelectTab={setStage}
        accessibilityLabel={voiceConversationModeLabel('local')}
        testIDPrefix="settings.voice.local.stage"
      />
      <FieldCardRowsContext.Provider value>
        <View style={styles.form}>
          {stage === 'hear' ? (
            <LocalVoiceSttGroup
              cfgStt={cfg.stt}
              otherSpeechProviderId={cfg.tts.provider}
              setStt={(next) => setCfg({ stt: next })}
              voice={voice}
              setVoice={props.setVoice}
              popoverBoundaryRef={props.popoverBoundaryRef}
              daemonRouteDiagnosticReason={props.daemonRouteDiagnosticReason}
            >
              <VoiceHearControls
                handsFree={cfg.handsFree}
                handsFreeSupported={resolveVoiceSttCapturePlan({ voice }).provider !== 'recorded_audio'}
                setHandsFree={(handsFree) => setCfg({ handsFree })}
                bargeInEnabled={parseLocalVoiceTtsSettings(cfg.tts).bargeInEnabled}
                setBargeInEnabled={(bargeInEnabled) => setCfg({ tts: { ...parseLocalVoiceTtsSettings(cfg.tts), bargeInEnabled } })}
                testIDPrefix="settings.voice.local"
              />
            </LocalVoiceSttGroup>
          ) : stage === 'think' ? (
            <VoiceThinkForm voice={voice} setVoice={props.setVoice} popoverBoundaryRef={props.popoverBoundaryRef}
              executionMachineId={executionMachineId} serverId={serverId} />
          ) : (
            <LocalVoiceTtsGroup
              cfgTts={cfg.tts}
              otherSpeechProviderId={cfg.stt.provider}
              setTts={(next) => setCfg({ tts: next })}
              voice={voice}
              setVoice={props.setVoice}
              networkTimeoutMs={cfg.networkTimeoutMs}
              popoverBoundaryRef={props.popoverBoundaryRef}
              daemonRouteDiagnosticReason={props.daemonRouteDiagnosticReason}
            />
          )}
        </View>
      </FieldCardRowsContext.Provider>
      {privacy ? (
        <View style={styles.privacy} testID="settings.voice.local.privacy">
          <Icon name="lock-open" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
          <Text variant="meta" style={styles.privacyText}>
            <Text variant="meta" emphasis="medium" style={styles.privacyLead}>
              {privacy.kind === 'hybrid' ? t('settingsVoice.pages.conversations.privacyHybrid')
                : privacy.kind === 'device_speech' ? t('settingsVoice.pages.privacy.deviceAudio')
                : t('settingsVoice.pages.conversations.privacyCloudStages', { count: privacy.cloudStages })}
            </Text>
            {' '}
            {privacy.kind === 'hybrid' ? t('settingsVoice.pages.conversations.privacyHybridDetail', { place: privacy.audioPlace })
              : privacy.kind === 'device_speech' ? t('settingsVoice.pages.privacy.devicePolicy')
              : t('settingsVoice.pages.privacy.servicePolicy')}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/** The catalog the Voice agent's Agents come from, on the Machine that runs it (New Session's catalog). */
function useVoiceAgentCatalog(machineId: string | null, serverId: string) {
  const enabledAgentIds = useEnabledAgentIds();
  const { snapshot: acpCatalog } = useAcpCatalog();
  const backendEnabledByTargetKey = useSetting('backendEnabledByTargetKey');
  const projection = useDaemonMergedProjectionInputs({ machineId, serverId, enabled: Boolean(machineId), sections: DAEMON_AGENT_CATALOG_SECTIONS });
  const inputs = projection.phase === 'ready' ? projection.inputs : null;
  const entries = React.useMemo(() => getResolvedBackendCatalogEntries({
    enabledAgentIds,
    acpCatalogSnapshot: acpCatalog?.catalog,
    backendEnabledByTargetKey,
    mergedProviderProjectionById: inputs?.mergedProviderProjectionById ?? null,
    mergedBackendProjectionById: inputs?.mergedBackendProjectionById ?? null,
    discoveredBackendIds: inputs?.discoveredBackendIds,
  }), [enabledAgentIds, acpCatalog?.catalog, backendEnabledByTargetKey, inputs?.mergedProviderProjectionById,
    inputs?.mergedBackendProjectionById, inputs?.discoveredBackendIds]);
  const agentEntries = React.useMemo(() => entries.map((entry) => entry.agentCatalogEntry), [entries]);
  return { entries, agentEntries, backendEnabledByTargetKey, mergedProviderProjectionById: inputs?.mergedProviderProjectionById };
}

function VoiceThinkForm(props: Readonly<{
  voice: VoiceSettings;
  setVoice: (next: VoiceSettings) => void;
  popoverBoundaryRef?: React.RefObject<any> | null;
  executionMachineId: string | null;
  serverId: string;
}>) {
  const searchPrerequisite = useVoiceSettingsSearchPrerequisite();
  const router = useRouter();
  const voice = props.voice;
  const cfg = readLocalConversationVoiceSettings(voice);
  const voiceAgentDecision = useFeatureDecision('voice.agent');
  const voiceAgentEnabled = voiceAgentDecision?.state === 'enabled';
  const voiceAgentAvailability = resolveFeatureAvailabilityArm(voiceAgentDecision);
  const missingFeature = voiceAgentDecision?.diagnostics.includes('dependency:execution.runs:disabled')
    ? t('settingsFeatures.expExecutionRuns')
    : voiceAgentDecision?.diagnostics.includes('dependency:voice:disabled')
      ? t('settingsFeatures.voice') : t('settingsFeatures.expVoiceAgent');
  const voiceAgentUnavailableReason = voiceAgentEnabled ? undefined
    : voiceAgentAvailability === 'policy_disabled'
      ? t('settingsVoice.pages.conversations.agentFeatureRequired', { feature: missingFeature })
      : voiceAgentAvailability === 'server_disabled'
        ? t('voice.readiness.server_feature_disabled')
        : t('voice.readiness.runtime_unknown');
  // A capability the server or policy has turned off leaves nothing to set up below it.
  const voiceAgentBlocked = !voiceAgentEnabled && voiceAgentAvailability !== 'checking';
  const agentMode = cfg.conversationMode === 'agent' && !voiceAgentBlocked;

  return (
    <>
      <HappierFieldRow stack="narrow">
        <SettingAnchor setting={SETTINGS.conversationMode}>
          <SegmentedChoiceItem
            title={t(SETTINGS.conversationMode.titleKey)}
            subtitleLines={0}
            testIDPrefix="settings.voice.local.conversationMode"
            value={cfg.conversationMode}
            onChange={(next) => {
              if (next === 'agent' && !voiceAgentEnabled) return;
              const nextVoice = updateVoiceLocalConversationSetting(voice, 'conversationMode', next);
              if (nextVoice) props.setVoice(nextVoice);
            }}
            options={[
              { id: 'direct_session', label: t('settingsVoice.pages.conversations.talkToSession') },
              // When the row below says why and offers the fix, the choice is simply unavailable here: the reason is
              // said once, beside its action.
              { id: 'agent', label: t('settingsVoice.pages.conversations.talkToAgent'),
                ...(voiceAgentAvailability === 'policy_disabled' ? { disabled: !voiceAgentEnabled } : { unavailableReason: voiceAgentUnavailableReason }) },
            ]}
          />
        </SettingAnchor>
        {/* A Voice agent runs on the one Voice machine: Runs on shares Talk to's row (lab v12); The session hides it. */}
        {agentMode ? <VoiceExecutionMachineInlineField setting={SETTINGS.executionMachine} /> : null}
      </HappierFieldRow>
      {/* The fix lives in Features, so the prerequisite is a destination row: its value, then the way there. */}
      {voiceAgentAvailability === 'policy_disabled' ? <Item
        testID="settings.voice.local.turnOnVoiceAgent"
        title={t('settingsFeatures.expVoiceAgent')}
        subtitle={voiceAgentUnavailableReason}
        subtitleLines={0}
        detail={t('settingsVoice.pages.conversations.voiceAgentOff')}
        accessibilityRole="button"
        onPress={() => router.push(SETTINGS_ROUTES.features)}
      /> : null}
      {agentMode ? (
        <VoiceAgentRows voice={voice} setVoice={props.setVoice} popoverBoundaryRef={props.popoverBoundaryRef}
          executionMachineId={props.executionMachineId} serverId={props.serverId} voiceAgentEnabled={voiceAgentEnabled}
          voiceAgentUnavailableReason={voiceAgentUnavailableReason} />
      ) : searchPrerequisite({ settings: [...AGENT_SETTINGS, SETTINGS.greeting],
        reason: voiceAgentUnavailableReason ?? t('settingsVoice.pages.search.select', { choice: t('settingsVoice.pages.conversations.talkToAgent'), control: t('settingsVoice.pages.conversations.talkToTitle') }) })}
    </>
  );
}

function VoiceAgentRows(props: Readonly<{
  voice: VoiceSettings;
  setVoice: (next: VoiceSettings) => void;
  popoverBoundaryRef?: React.RefObject<any> | null;
  executionMachineId: string | null;
  serverId: string;
  voiceAgentEnabled: boolean;
  voiceAgentUnavailableReason: string | undefined;
}>) {
  const router = useRouter();
  const searchPrerequisite = useVoiceSettingsSearchPrerequisite();
  const voice = props.voice;
  const cfg = readLocalConversationVoiceSettings(voice);
  const catalog = useVoiceAgentCatalog(props.executionMachineId, props.serverId);
  const settingsScope = useAccountSettingsScope();
  const legacyChatActions = useMountedActionExecution(settingsScope);
  const [openMenu, setOpenMenu] = React.useState<null | 'rootSessionPolicy'>(null);
  const [advancedExpanded, setAdvancedExpanded] = React.useState(false);
  const needsProviderChatSelection = cfg.agent.providerChat?.status === 'needs_selection'
    || cfg.agent.providerChat?.status === 'migration_required' && cfg.agent.providerChat.reason === 'provider_catalog_import_required';
  // "Custom…" agents (an id the catalog does not list) are entered in place when search asks for them.
  const customAgentRequested = useSettingRevealRequested([SETTINGS.customAgent]);

  const legacyTargetKey = cfg.agent.agentTargetKey ? null
    : resolveVoiceAgentCatalogSelectionV1(catalog.agentEntries, cfg.agent.agentId)?.backendTargetKey ?? null;
  const engine = React.useMemo(() => projectVoiceAgentRunnerSelection(cfg.agent, legacyTargetKey),
    // The engine is a projection of the stored Voice profile alone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [props.voice, legacyTargetKey]);
  const resolveCatalogEntry = (agentTargetKey: string) => catalog.agentEntries.find((entry) => entry.backendTargetKey !== null
    && backendTargetKeysMatch(entry.backendTargetKey, agentTargetKey)) ?? null;

  /** An imported Chat Agent selection is acknowledged through its declared Action, with its approval. */
  const chooseImportedChatAgent = (agentTargetKey: string) => {
    const entry = resolveCatalogEntry(agentTargetKey);
    if (!entry || legacyChatActions.approval.approvalPending) return;
    fireAndForget((async () => {
      if (cfg.agent.providerChat?.status === 'migration_required') {
        const outcome = await legacyChatActions.execute('settings.invoke', { anchor: SETTINGS.agent.anchor });
        requireActionSuccess(outcome);
        const result = SettingsDeclarationActionOutputSchemasV1['settings.invoke'].parse(outcome.result);
        if (result.status === 'cancelled') return;
        if (result.status !== 'completed') throw new Error('voice_chat_import_failed');
        return;
      }
      const input = { anchor: SETTINGS.agent.anchor, value: voiceAgentCatalogSelectionValueV1(entry) };
      const presentation = presentActionApproval({ actionId: 'settings.set', actionArgs: input, kind: 'confirmation' });
      if (!await Modal.confirm(presentation.title ?? t('approvals.untitled'), presentation.summary ?? undefined,
        { confirmText: presentation.confirmLabel ?? t('approvals.approve') })) return;
      requireActionSuccess(await legacyChatActions.execute('settings.set', input, { confirmed: true }));
    })(), { tag: 'Voice imported Chat Agent selection', logError: false,
      onError: error => { if (legacyChatActions.isCurrent()) presentSettingWriteFailure(error); } });
  };

  const onEngineChange = useEventCallback((patch: Partial<WorkflowStepExecutionSelection>) => {
    if (needsProviderChatSelection) {
      if (patch.agentTarget) chooseImportedChatAgent(buildBackendTargetKeyV2(patch.agentTarget));
      return;
    }
    const next = applyVoiceAgentRunnerChange(voice, patch, { resolveCatalogEntry, legacyTargetKey });
    if (next) props.setVoice(next);
  });
  const setAgent = (patch: Partial<typeof cfg.agent>) => props.setVoice(writeLocalConversationVoiceSettings(voice, { ...cfg, agent: { ...cfg.agent, ...patch } }));
  const setStreaming = (patch: Partial<typeof cfg.streaming>) => props.setVoice(writeLocalConversationVoiceSettings(voice, { ...cfg, streaming: { ...cfg.streaming, ...patch } }));
  const permissionOptions = [
    { id: 'read-only' as const, label: t('settingsVoice.pages.conversations.itMayReadOnly'), description: t('settingsVoice.pages.conversations.itMayReadOnlyDescription') },
    { id: 'safe-yolo' as const, label: t('settingsVoice.pages.conversations.itMaySafe'), description: t('settingsVoice.pages.conversations.itMaySafeDescription') },
    { id: 'yolo' as const, label: t('settingsVoice.pages.conversations.itMayAnything'), description: t('settingsVoice.pages.conversations.itMayAnythingDescription') },
  ];

  return (
    <>
      {/* One runner picker answers which Agent, model and effort, and which sign-in it runs through. */}
      <SettingAnchor setting={SETTINGS.agent}>
        <SettingAnchor setting={SETTINGS.agentSource}>
          <SettingAnchor setting={SETTINGS.chatModelSource}>
            <SettingAnchor setting={SETTINGS.chatModelId}>
              <SettingAnchor setting={SETTINGS.connectedServices}>
                <View testID="settings.voice.local.engine">
                  <ExplicitLlmTaskRunnerPicker
                    machineId={props.executionMachineId}
                    serverId={props.serverId || null}
                    value={engine}
                    onChange={onEngineChange}
                    testIDPrefix="settings.voice.local.engine"
                  />
                </View>
              </SettingAnchor>
            </SettingAnchor>
          </SettingAnchor>
        </SettingAnchor>
      </SettingAnchor>
      {customAgentRequested ? (
        <SettingAnchor setting={SETTINGS.customAgent}>
          <FieldValueItem
            title={t('settingsVoice.local.mediatorAgentId')}
            subtitle={t('settingsVoice.local.mediatorAgentIdSubtitle')}
            fieldTestID="settings.voice.local.agentId.custom.field"
            monospace
            value={String(cfg.agent.agentId ?? '')}
            onCommit={(draft) => {
              const fixed = cfg.agent.agentSource === 'agent' ? voice
                : writeLocalConversationVoiceSettings(voice, { ...cfg, agent: { ...cfg.agent, agentSource: 'agent' } });
              const nextVoice = applyVoiceAgentSelection(fixed, { kind: 'custom', agentId: draft });
              if (nextVoice === voice) return String(cfg.agent.agentId ?? '');
              props.setVoice(nextVoice);
            }}
          />
        </SettingAnchor>
      ) : null}
      <SettingAnchor setting={SETTINGS.permissionIntent}>
        <SegmentedChoiceItem
          title={t(SETTINGS.permissionIntent.titleKey)}
          subtitleLines={0}
          testIDPrefix="settings.voice.local.mediatorPermissionPolicy"
          value={cfg.agent.permissionIntent}
          onChange={(next) => setAgent({ permissionIntent: next })}
          options={permissionOptions}
        />
      </SettingAnchor>
      <HappierFieldRow>
        <SettingAnchor setting={SETTINGS.verbosity}>
          <SegmentedChoiceItem
            title={t(SETTINGS.verbosity.titleKey)}
            subtitleLines={0}
            testIDPrefix="settings.voice.local.mediatorVerbosity"
            value={cfg.agent.verbosity}
            onChange={(next) => setAgent({ verbosity: next })}
            options={[
              { id: 'short', label: t('settingsVoice.pages.conversations.repliesShort') },
              { id: 'balanced', label: t('settingsVoice.pages.conversations.repliesBalanced') },
            ]}
          />
        </SettingAnchor>
        <SettingAnchor setting={SETTINGS.rootSessionPolicy}>
          <DropdownMenu
            testID="settings.voice.local.rootSessionPolicy"
            open={openMenu === 'rootSessionPolicy'}
            onOpenChange={(next) => setOpenMenu(next ? 'rootSessionPolicy' : null)}
            variant="selectable"
            search={false}
            selectedId={cfg.agent.rootSessionPolicy}
            showCategoryTitles={false}
            matchTriggerWidth={true}
            connectToTrigger={true}
            rowKind="item"
            popoverBoundaryRef={props.popoverBoundaryRef}
            itemTrigger={{ title: t(SETTINGS.rootSessionPolicy.titleKey), showSelectedSubtitle: false }}
            items={[
              { id: 'continue', title: t('settingsVoice.local.conversation.rootSessionPolicy.continueTitle'),
                subtitle: t('settingsVoice.local.conversation.rootSessionPolicy.continueSubtitle') },
              { id: 'new', title: t('settingsVoice.local.conversation.rootSessionPolicy.newTitle'),
                subtitle: t('settingsVoice.local.conversation.rootSessionPolicy.newSubtitle') },
            ]}
            onSelect={(id) => {
              setOpenMenu(null);
              // Changing what the next Start does never touches the conversation that is running now.
              if (id === 'continue' || id === 'new') setAgent({ rootSessionPolicy: id });
            }}
          />
        </SettingAnchor>
      </HappierFieldRow>
      <SettingAnchor setting={SETTINGS.greeting}>
        <VoiceGreetingItem value={resolveVoiceWelcomeSelection(voice.welcome)} />
      </SettingAnchor>
      <SettingAnchor settings={ADVANCED_AGENT_SETTINGS}>
        <ExpandableItem
          testID="settings.voice.local.advancedAgent"
          expanded={advancedExpanded}
          onExpandedChange={setAdvancedExpanded}
          header={(state) => (
            <Item
              testID="settings.voice.local.advancedAgent.header"
              {...state.headerProps}
              title={t('settingsVoice.pages.conversations.advancedAgentTitle')}
            />
          )}
        >
          <SettingAnchor setting={SETTINGS.idleTtlSeconds}>
            <FieldValueItem
              title={t(SETTINGS.idleTtlSeconds.titleKey)}
              fieldTestID="settings.voice.local.idleTtlSeconds.field"
              kind="integer"
              value={String(cfg.agent.idleTtlSeconds)}
              onCommit={(draft) => {
                const next = Math.max(1, Math.floor(Number(draft)));
                setAgent({ idleTtlSeconds: next });
                return String(next);
              }}
            />
          </SettingAnchor>
          <SettingRow
            setting={SETTINGS.prewarmOnConnect}
            subtitle={t('settingsVoice.local.conversation.prewarm.subtitle')}
            rightElement={<Switch accessibilityLabel={t('settingsVoice.local.conversation.prewarm.title')}
              value={cfg.agent.prewarmOnConnect === true} onValueChange={(v) => setAgent({ prewarmOnConnect: v })} />}
          />
          <SettingRow
            setting={SETTINGS.teleportEnabled}
            subtitle={cfg.agent.teleportEnabled === false
              ? t('settingsVoice.local.conversation.agentMachine.teleportDisabledSubtitle')
              : t('settingsVoice.local.conversation.agentMachine.teleportEnabledSubtitle')}
            rightElement={<Switch accessibilityLabel={t('settingsVoice.local.conversation.agentMachine.allowTeleportTitle')}
              value={cfg.agent.teleportEnabled !== false} onValueChange={(v) => setAgent({ teleportEnabled: v })} />}
            rightElementOutsidePressable
            onPress={() => setAgent({ teleportEnabled: cfg.agent.teleportEnabled === false })}
            showChevron={false}
            selected={false}
          />
          <SettingRow
            setting={SETTINGS.stayInVoiceHome}
            rightElement={<Switch accessibilityLabel={t('settingsVoice.local.conversation.agentMachine.stayInVoiceHomeTitle')}
              value={cfg.agent.stayInVoiceHome === true} onValueChange={(v) => setAgent({ stayInVoiceHome: v })} />}
            rightElementOutsidePressable
            onPress={() => setAgent({ stayInVoiceHome: cfg.agent.stayInVoiceHome !== true })}
            showChevron={false}
            selected={false}
          />
          <SettingAnchor setting={SETTINGS.commitModelSource}>
            <SegmentedChoiceItem
              title={t(SETTINGS.commitModelSource.titleKey)}
              subtitleLines={0}
              testIDPrefix="settings.voice.local.mediatorCommitModelSource"
              value={cfg.agent.commitModelSource}
              onChange={(next) => {
                const updated = updateVoiceRoleModelChoice(voice, 'commit', { source: next, model: cfg.agent.commitModelSelection ?? cfg.agent.commitModelId });
                if (updated) props.setVoice(updated);
              }}
              options={[
                { id: 'chat', label: t('settingsVoice.local.mediatorCommitModelSourceChat'), description: t('settingsVoice.local.conversation.commitModelSource.chatSubtitle') },
                { id: 'session', label: t('settingsVoice.local.mediatorCommitModelSourceSession'), description: t('settingsVoice.local.conversation.commitModelSource.sessionSubtitle') },
                { id: 'custom', label: t('settingsVoice.local.mediatorCommitModelSourceCustom'), description: t('settingsVoice.local.conversation.commitModelSource.customSubtitle') },
              ]}
            />
          </SettingAnchor>
          {cfg.agent.commitModelSource === 'custom' ? (
            <VoiceCommitModelField voice={voice} setVoice={props.setVoice} popoverBoundaryRef={props.popoverBoundaryRef}
              executionMachineId={props.executionMachineId} serverId={props.serverId} catalog={catalog} />
          ) : searchPrerequisite({ settings: [SETTINGS.commitModelId], reason: t('settingsVoice.pages.search.select', {
            choice: t('settingsVoice.local.mediatorCommitModelSourceCustom'), control: t(SETTINGS.commitModelSource.titleKey) }) })}
          {props.voiceAgentEnabled ? (
            <SettingRow
              setting={SETTINGS.commitIsolation}
              subtitle={t('settingsVoice.local.conversation.commitIsolation.subtitle')}
              rightElement={<Switch accessibilityLabel={t('settingsVoice.local.conversation.commitIsolation.title')}
                value={cfg.agent.commitIsolation === true} onValueChange={(v) => setAgent({ commitIsolation: v })} />}
              rightElementOutsidePressable
              onPress={() => setAgent({ commitIsolation: cfg.agent.commitIsolation !== true })}
              showChevron={false}
              selected={false}
            />
          ) : searchPrerequisite({ settings: [SETTINGS.commitIsolation], reason: props.voiceAgentUnavailableReason ?? t('settingsVoice.pages.search.chooseService') })}
          <SettingRow
            setting={SETTINGS.streamingEnabled}
            rightElement={<Switch accessibilityLabel={t('settingsVoice.local.conversation.streaming.enableTitle')}
              value={cfg.streaming.enabled} onValueChange={(v) => setStreaming({ enabled: v })} />}
          />
          <SettingRow
            setting={SETTINGS.streamingTtsEnabled}
            subtitle={t('settingsVoice.local.conversation.streaming.enableTtsSubtitle')}
            rightElement={<Switch accessibilityLabel={t('settingsVoice.local.conversation.streaming.enableTtsTitle')}
              value={cfg.streaming.ttsEnabled} onValueChange={(v) => setStreaming({ ttsEnabled: v })} />}
          />
          <SettingAnchor setting={SETTINGS.ttsChunkChars}>
            <FieldValueItem
              title={t(SETTINGS.ttsChunkChars.titleKey)}
              fieldTestID="settings.voice.local.streaming.ttsChunkChars.field"
              kind="integer"
              value={String(cfg.streaming.ttsChunkChars)}
              onCommit={(draft) => {
                const next = Math.max(1, Math.floor(Number(draft)));
                setStreaming({ ttsChunkChars: next });
                return String(next);
              }}
            />
          </SettingAnchor>
          <Item
            testID="settings.voice.local.memoryLink"
            title={t('settingsVoice.pages.conversations.memoryLinkTitle')}
            subtitle={t('settingsVoice.pages.conversations.memoryLinkDescription')}
            onPress={() => router.push(SETTINGS_ROUTES.voicePrivacy as never)}
          />
        </ExpandableItem>
      </SettingAnchor>
    </>
  );
}

/**
 * Advanced → Custom commit model: the Voice agent's own model list on its Machine. Mounted only while Custom is
 * chosen, so the rest of the page probes nothing.
 */
function VoiceCommitModelField(props: Readonly<{
  voice: VoiceSettings;
  setVoice: (next: VoiceSettings) => void;
  popoverBoundaryRef?: React.RefObject<any> | null;
  executionMachineId: string | null;
  serverId: string;
  catalog: ReturnType<typeof useVoiceAgentCatalog>;
}>) {
  const { theme } = useUnistyles();
  const voice = props.voice;
  const cfg = readLocalConversationVoiceSettings(voice);
  const settingsScope = useAccountSettingsScope();
  const [open, setOpen] = React.useState(false);
  const [customEntry, setCustomEntry] = React.useState(false);
  const customRequested = useSettingRevealRequested([SETTINGS.commitModelId]);
  React.useEffect(() => { if (customRequested) setCustomEntry(true); }, [customRequested]);
  const { catalog } = props;
  const target = React.useMemo(() => cfg.agent.agentSource === 'agent'
    ? projectVoiceConfiguredAgentTarget({ selection: cfg.agent, entries: catalog.entries,
      backendEnabledByTargetKey: catalog.backendEnabledByTargetKey, mergedProviderProjectionById: catalog.mergedProviderProjectionById })
    : null,
  // The target follows the stored Agent selection and the catalog it resolves against.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [cfg.agent.agentId, cfg.agent.agentTargetKey, cfg.agent.agentIdentity, cfg.agent.agentSource, catalog.entries,
    catalog.backendEnabledByTargetKey, catalog.mergedProviderProjectionById]);
  const agentId = target?.ok ? target.agentId : null;
  const agentTargetKey = target?.ok ? target.targetKey ?? null : null;
  const runtimeSettings = useAgentUiSettings({ agentIds: agentId ? [agentId] : [], machineId: props.executionMachineId,
    accountScope: settingsScope, domain: 'runtime' });
  const connectedServices = projectVoiceAgentConnectedServices({ connectedServices: cfg.agent.connectedServices });
  const probeContext = target?.ok ? resolveNewSessionModelCapabilityProbeContext({
    backendTarget: target.backendTarget, runtimeCarrierAgentId: agentId, machineId: props.executionMachineId,
    accountScope: settingsScope, settings: runtimeSettings, connectedServices: connectedServices ?? null,
  }) : null;
  const commitSelection = cfg.agent.commitModelSelection;
  const preflight = useNewSessionPreflightModelsState({
    backendTarget: target?.ok ? target.backendTarget : null,
    runtimeCarrierAgentId: agentId,
    selectedMachineId: props.executionMachineId,
    capabilityServerId: props.serverId,
    backendTargetKey: agentTargetKey ?? undefined,
    probeContext,
    selectedTeamCredentialModel: isTeamCredentialProviderModelPickerValue(commitSelection) ? commitSelection : null,
    providerConnectionId: commitSelection && !isTeamCredentialProviderModelPickerValue(commitSelection) ? commitSelection.providerConnectionId : null,
    enabled: Boolean(props.executionMachineId && agentId),
  });
  const items = React.useMemo(() => [
    ...getModelDropdownMenuItems({ modelOptions: preflight.modelOptions, iconColor: theme.colors.text.secondary,
      probe: { phase: preflight.probe.phase, onRefresh: preflight.probe.onRefresh } }),
    { id: '__custom__', title: t('settingsVoice.local.modelCustomTitle'), subtitle: t('settingsVoice.local.modelCustomSubtitle'),
      icon: renderDropdownItemIcon({ name: 'pencil-simple', color: theme.colors.text.secondary }) },
  ], [preflight.modelOptions, preflight.probe.onRefresh, preflight.probe.phase, theme.colors.text.secondary]);
  const setCommitModel = (model: NonNullable<typeof cfg.agent.commitModelSelection> | string | null) => {
    const updated = updateVoiceRoleModelChoice(voice, 'commit', { source: 'custom', model });
    if (updated) props.setVoice(updated);
  };
  const commitModelId = String(cfg.agent.commitModelId ?? '').trim();
  return (
    <SettingAnchor setting={SETTINGS.commitModelId}>
      <>
        <DropdownMenu
          open={open}
          renderContent={agentTargetKey ? () => <VoiceAgentModelPicker
            machineId={props.executionMachineId} serverId={props.serverId || null}
            picker={{ agentTargetKey, nativeModels: preflight.modelOptions,
              connectedServices: probeContext?.capabilityParams?.connectedServices,
              selected: isTeamCredentialProviderModelPickerValue(commitSelection) ? null
                : commitSelection ?? (commitModelId && commitModelId !== 'default' ? { agentTargetKey, providerConnectionId: null, modelId: commitModelId } : null),
              selectedTeamCredentialModel: isTeamCredentialProviderModelPickerValue(commitSelection) ? commitSelection : null,
              allowAutomatic: true, canEnterCustomNativeValue: true, probe: preflight.probe,
              onRequestClose: () => setOpen(false),
              onSelect: (selection) => { setCommitModel(selection); setOpen(false); },
            }}
            onSelectTeamCredentialModel={(selection) => { setCommitModel(selection); setOpen(false); }}
          /> : undefined}
          onOpenChange={setOpen}
          variant="selectable"
          search={true}
          searchPlaceholder={t('settingsVoice.local.conversation.searchModelsPlaceholder')}
          selectedId={commitModelId}
          showCategoryTitles={false}
          matchTriggerWidth={true}
          connectToTrigger={true}
          rowKind="item"
          popoverBoundaryRef={props.popoverBoundaryRef}
          itemTrigger={{
            title: t('settingsVoice.local.conversation.commitModelId.title'),
            detailFormatter: () => commitSelection?.modelId ?? items.find((item) => item.id === commitModelId)?.title ?? commitModelId,
          }}
          items={items}
          onSelect={(id) => {
            setOpen(false);
            if (id === REFRESH_MODELS_DROPDOWN_ITEM_ID) { preflight.probe.onRefresh?.(); return; }
            if (id === '__custom__') { setCustomEntry(true); return; }
            const next = String(id ?? '').trim();
            if (next) setCommitModel(next);
          }}
        />
        {customEntry ? (
          <FieldValueItem
            title={t('settingsVoice.local.conversation.commitModelId.title')}
            subtitle={t('settingsVoice.local.conversation.commitModelId.subtitle')}
            fieldTestID="settings.voice.local.commitModelId.custom.field"
            monospace
            autoFocus
            value={commitModelId}
            onCommit={(draft) => {
              setCustomEntry(false);
              if (!draft) return commitModelId;
              setCommitModel(draft);
            }}
          />
        ) : null}
      </>
    </SettingAnchor>
  );
}

const styles = StyleSheet.create((theme) => ({
  panel: { gap: theme.space.s16, minWidth: 0 },
  form: { gap: theme.space.s16, minWidth: 0 },
  privacy: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s6 },
  privacyText: { flexShrink: 1, color: theme.colors.text.secondary },
  privacyLead: { color: theme.colors.text.primary },
}));
