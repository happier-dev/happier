import * as React from 'react';

import { Platform } from 'react-native';

import { VoiceRuntimePlatformSchema } from '@happier-dev/protocol/voice/realtime/capabilities';

import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SessionMachineField } from '@/components/sessions/new/placement/SessionPlacementChips';
import type { VoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { useSetting } from '@/sync/domains/state/storage';
import { useActiveMachineFacts } from '@/sync/store/hooks';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { useConnectedAccountCatalog } from '@/sync/store/settings/useConnectedAccountCatalog';
import { clearVoiceAutoTargetMachineChoice } from '@/voice/persistence/voiceAutoTargetMachineSettings';
import { t } from '@/text';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { resolveAccountVoiceCredentialSourceSelection } from '@/voice/credentials/accountVoiceCredential';
import { resolveVoiceDictationExecutionMachineRequirement } from '@/voice/dictation/voiceDictationReadiness';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import { projectVoiceProviderSettings, type VoiceProviderRegistry } from '@/voice/registry/providerRegistry';
import {
  projectVoiceProviderRequirements,
  type VoiceProviderCredentialSourceKind,
} from '@/voice/registry/readiness';
import { resolveStoredVoiceProviderId } from '@/voice/settings/resolveVoiceProviderId';
import { resolveVoiceConversationsMode } from '@happier-dev/protocol/voice/settings/providerSelection';
import { applyVoiceExecutionMachineChoice } from '@/voice/settings/executionMachineChoice';
import { useVoiceExecutionMachinePresentation } from '@/voice/credentials/useExecutionMachinePresentation';
import { useVoiceSettingsMutable } from '@/voice/settings/useVoiceSettingsMutable';
import { SettingAnchor, useSettingRevealRequested } from '@/components/settings/shell/SettingRow';
import { VOICE_ADVANCED_SETTINGS, VOICE_CONVERSATIONS_SETTINGS, VOICE_DICTATION_SETTINGS } from '@/voice/settings/voiceSettingsDeclarations';

const defaultRegistry = createDefaultVoiceProviderRegistry();

type VoiceExecutionMachineSectionProps = Readonly<{
  voice: VoiceSettings;
  setVoice: (next: VoiceSettings) => void;
  popoverBoundaryRef?: React.RefObject<any> | null;
  registry?: VoiceProviderRegistry;
  intent?: 'conversations' | 'dictation' | 'advanced';
  /**
   * `inline`: the Runs on row alone, in the selected service's place on the page. On Voice conversations it shows
   * only for External Realtime: Your own stack shows Runs on beside "On a machine" and "A Voice agent" (lab v12),
   * and Happier Voice needs no machine.
   */
  presentation?: 'section' | 'inline';
}>;

export function VoiceExecutionMachineSection(props: VoiceExecutionMachineSectionProps) {
  const voiceSettingsV1 = useSetting('voiceSettingsV1');
  const secrets = useSetting('secrets');
  const accountSettings = React.useMemo(() => ({ voiceSettingsV1, secrets }), [voiceSettingsV1, secrets]);
  const settingsScope = useAccountSettingsScope();
  const purposes = useConnectedAccountCatalog('purposes', settingsScope);
  const setting = props.intent === 'advanced'
    ? VOICE_ADVANCED_SETTINGS.settings.executionMachine : props.intent === 'dictation'
      ? VOICE_DICTATION_SETTINGS.settings.executionMachine : VOICE_CONVERSATIONS_SETTINGS.settings.executionMachine;
  const revealRequested = useSettingRevealRequested([setting]);
  const voice = props.voice;
  const registry = props.registry ?? defaultRegistry;
  const providerId = resolveStoredVoiceProviderId(voice.providerId);
  const entry = providerId ? registry.get(providerId) : null;
  const providerEnvelope = providerId
    ? voice.providers[providerId] ?? null
    : null;
  const settingsProjection = providerId && entry
    ? projectVoiceProviderSettings(entry, providerEnvelope)
    : null;
  let credentialSourceKind: VoiceProviderCredentialSourceKind | null = null;
  if (
    entry?.kind === 'voice.conversation-provider.v1'
    && entry.declaration?.kind === 'conversation'
    && entry.declaration.credentials
  ) {
    try {
      credentialSourceKind = resolveAccountVoiceCredentialSourceSelection({
        settings: accountSettings,
        connectedPurposes: purposes.status === 'ready' && !purposes.stale ? purposes.value : null,
        contribution: { pluginId: entry.pluginId, localId: entry.declaration.id },
        credentialSlotId: entry.declaration.credentials.slot.id,
        purpose: {
          consumer: { pluginId: entry.pluginId, localId: entry.declaration.id },
          purpose: entry.declaration.credentials.slot.purpose,
        },
        machineId: null,
      }).selection.kind;
    } catch {
      // An unreadable source cannot establish a machine dependency. The
      // canonical credential resolver retains its own fail-closed readiness.
      credentialSourceKind = null;
    }
  }
  const conversationRequiresExecutionMachine = entry && (
    settingsProjection === null || settingsProjection.status === 'ready'
  )
    ? projectVoiceProviderRequirements(
        entry,
        settingsProjection?.modeId ?? null,
        credentialSourceKind,
        settingsProjection?.status === 'ready' ? settingsProjection.requirements : undefined,
      )
      ?.includes('execution_machine') === true
    : false;
  const parsedPlatform = VoiceRuntimePlatformSchema.safeParse(Platform.OS);
  const dictationRequiresExecutionMachine = resolveVoiceDictationExecutionMachineRequirement({
        registry,
        settings: { voice },
        platform: parsedPlatform.success ? parsedPlatform.data : 'unknown',
      });
  const requiresExecutionMachine = props.intent === 'dictation'
    ? dictationRequiresExecutionMachine
    : props.intent === 'advanced'
      ? true // Advanced also owns speech-model management, independently of the selected service.
      : conversationRequiresExecutionMachine;

  if (!requiresExecutionMachine && !revealRequested) return null;
  if (props.presentation === 'inline' && props.intent === 'conversations'
    && resolveVoiceConversationsMode(voice, registry) !== 'external') return null;
  if (props.presentation === 'inline') {
    // One row on its own sheet, without the Advanced section's title and description.
    return <ItemGroup><VoiceExecutionMachineControl {...props} setting={setting} inline /></ItemGroup>;
  }
  return <VoiceExecutionMachineControl {...props} setting={setting} />;
}

type VoiceExecutionMachineSetting = typeof VOICE_CONVERSATIONS_SETTINGS.settings.executionMachine
  | typeof VOICE_DICTATION_SETTINGS.settings.executionMachine
  | typeof VOICE_ADVANCED_SETTINGS.settings.executionMachine;

/**
 * "Runs on" in place, right below the control that sends work to a machine (lab v12: "On a machine" in Hear
 * and Dictation, "A Voice agent" in Think). It reads and writes the one Voice execution machine.
 */
export function VoiceExecutionMachineInlineField(props: Readonly<{ setting: VoiceExecutionMachineSetting }>) {
  const [voice, setVoice] = useVoiceSettingsMutable();
  return <VoiceExecutionMachineControl voice={voice} setVoice={setVoice} setting={props.setting} inline />;
}

function VoiceExecutionMachineControl(props: VoiceExecutionMachineSectionProps & Readonly<{
  setting: VoiceExecutionMachineSetting;
  inline?: boolean;
}>) {
  const { voice, setting } = props;
  const machines = useActiveMachineFacts();
  const settingsScope = useAccountSettingsScope();
  // Only a presented Machine control subscribes to Machine inventory and naming.
  const executionMachinePresentation = useVoiceExecutionMachinePresentation();

  const fixedMachineId = voice.executionMachine.mode === 'fixed'
    ? String(voice.executionMachine.machineId ?? '').trim()
    : '';
  const stickyAutoMachineId = voice.executionMachine.mode === 'auto'
    ? String(executionMachinePresentation.selectedMachineId ?? '').trim()
    : '';
  const missingMachineLabel = getMachineDisplayName({ id: fixedMachineId, absence: 'unlisted' });
  const stickyAutoMachine = stickyAutoMachineId
    ? machines.find((machine) => machine.id === stickyAutoMachineId) ?? null
    : null;
  const autoTitle = t('settingsVoice.local.executionMachine.autoTitle');
  // Automatic names the Machine it would use now, beside its own name.
  const autoChoice = {
    title: autoTitle,
    subtitle: t('settingsVoice.local.executionMachine.autoSubtitle'),
    value: stickyAutoMachine ? `${autoTitle} · ${getMachineDisplayName(stickyAutoMachine, machines)}` : autoTitle,
    onChoose: () => selectMachine('auto'),
  };

  const selectMachine = (id: string) => {
    const machineId = String(id ?? '').trim();
    if (!machineId) return;
    if (machineId === 'auto') clearVoiceAutoTargetMachineChoice(settingsScope);
    props.setVoice(applyVoiceExecutionMachineChoice(voice, machineId));
  };
  // New Session's Machine picker, with Automatic first; a fixed Machine away right now stays chosen and choosable.
  const field = (
    <SettingAnchor setting={setting}>
      <SessionMachineField
        presentation="field"
        testID="settings.voice.executionMachine.field"
        serverId={settingsScope?.serverId ?? ''}
        machineId={fixedMachineId || null}
        machineName={missingMachineLabel}
        title={t('settingsVoice.pages.conversations.runsOn')}
        // In place the row beneath its control needs no explanation; the Advanced section says what Automatic does.
        {...(!props.inline && !fixedMachineId ? { subtitle: autoChoice.subtitle } : {})}
        defaultChoice={autoChoice}
        awayMachinesChoosable
        presenceMachineId={fixedMachineId || stickyAutoMachineId || null}
        onSelectMachine={(machine) => selectMachine(machine.id)}
      />
    </SettingAnchor>
  );

  if (props.inline) return field;

  return (
    <ItemGroup
      title={t('settingsVoice.pages.advanced.computerTitle')}
      description={t('settingsVoice.pages.advanced.computerDescription')}
    >
      {field}
    </ItemGroup>
  );
}
