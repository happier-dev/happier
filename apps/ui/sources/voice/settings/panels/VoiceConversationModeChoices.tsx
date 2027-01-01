import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { HAPPIER_FIELD_BOX_METRICS, HappierRadioChoiceList } from '@happier-dev/plugin-ui/presentation';
import {
  happierVoicePersonas,
  type HappierVoicePersonaId,
} from '@happier-dev/protocol/voice/hostedVoice';
import { HAPPIER_HOSTED_VOICE_PROVIDER_ID } from '@happier-dev/protocol/voice/settings/hostedConversation';
import {
  applyVoiceConversationsMode,
  resolveVoiceConversationsMode,
  type VoiceConversationsMode,
} from '@happier-dev/protocol/voice/settings/providerSelection';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { SettingAnchor } from '@/components/settings/shell/SettingRow';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { Icon } from '@/components/ui/icons/Icon';
import { FieldCardRowsContext } from '@/components/ui/lists/listPresentation';
import { VoiceMarkArt } from '@/components/voice/presence/VoiceMark';
import type { VoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import {
  selectVoiceProviderOption,
  type VoiceProviderSelectionRow,
} from '@/voice/registry/providerSelection';
import type { VoiceProviderRegistry } from '@/voice/registry/providerRegistry';
import { HostedVoiceProcessingLine } from '@/voice/settings/panels/VoiceProcessingLine';
import { useRealtimeCatalogPreview } from './realtime/realtimeVoiceCatalogMenu';
import { VOICE_CONVERSATIONS_SETTINGS } from '@/voice/settings/voiceSettingsDeclarations';
import { voiceConversationModeLabel } from '@/voice/settings/voiceConversationModeLabel';

const OFF_ID = 'off' as const;
type ModeChoiceId = VoiceConversationsMode | typeof OFF_ID;

/**
 * The mode a selection row belongs to, decided by the protocol mode owner on the settings that choosing the row
 * would produce — never a second classification here.
 */
export function resolveVoiceSelectionRowMode(
  voice: VoiceSettings,
  registry: VoiceProviderRegistry,
  row: Pick<VoiceProviderSelectionRow, 'providerId' | 'optionId'>,
): VoiceConversationsMode | null {
  const chosen = selectVoiceProviderOption(
    voice,
    registry,
    row.providerId,
    row.optionId,
  );
  return chosen ? resolveVoiceConversationsMode(chosen, registry) : null;
}

/**
 * Voice conversations' three ways to talk (lab v12 "Conversations"): Happier Voice, Your own stack and External
 * Realtime as choice rows, the chosen one tinted edge to edge and opening its own settings in place, then Off.
 * Choosing a mode goes through the protocol mode owner, so each mode keeps its own setup.
 */
export function VoiceConversationModeChoices(
  props: Readonly<{
    voice: VoiceSettings;
    registry: VoiceProviderRegistry;
    onSelectVoice: (next: VoiceSettings) => void;
    hostedDetail: React.ReactNode;
    localDetail: React.ReactNode;
    externalDetail: React.ReactNode;
    /**
     * What the chosen mode still needs and the action that fixes each fact (the pipeline's readiness), first in that
     * mode's row: the row already names what hears, thinks and speaks, so no card above repeats it.
     */
    readiness?: React.ReactNode;
    /** The External Realtime services this account can choose, by name, for the row's one-line description. */
    externalServiceTitles: readonly string[];
    externalUnavailableReason?: string;
    externalMachineCatalogHint?: string;
    /**
     * Whether a mode can be chosen now, from the readiness model's own row selectability (never re-decided here),
     * and why not: an unavailable mode stays visible, refuses the press and says the reason in its description,
     * beside the button that leads to the remedy when there is one.
     */
    availability?: Partial<Record<VoiceConversationsMode, Readonly<{ selectable: boolean; reason?: string; action?: React.ReactNode }>>>;
  }>,
) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const current: ModeChoiceId =
    props.voice.providerId === null
      ? OFF_ID
      : (resolveVoiceConversationsMode(props.voice, props.registry) ?? OFF_ID);
  const glyph = (name: 'stack' | 'waveform' | 'x') => (
    <Icon name={name} size={16} color={theme.colors.text.secondary} />
  );
  const choosable = (mode: VoiceConversationsMode) =>
    current === mode ||
    (props.availability?.[mode]?.selectable !== false &&
      applyVoiceConversationsMode(props.voice, props.registry, mode) !== null);
  const unavailableReason = (mode: VoiceConversationsMode) =>
    current !== mode && props.availability?.[mode]?.selectable === false
      ? props.availability[mode]?.reason
      : undefined;
  const remedy = (mode: VoiceConversationsMode) =>
    current !== mode && props.availability?.[mode]?.selectable === false
      ? props.availability[mode]?.action
      : undefined;
  // The chosen mode's row opens its readiness first, then its own settings.
  const withReadiness = (mode: VoiceConversationsMode, detail: React.ReactNode) =>
    current === mode && props.readiness ? <>{props.readiness}{detail}</> : detail;
  // Both run on a speech service: the line stays in view while one is chosen, not only at the first choice.
  const processing = <HostedVoiceProcessingLine testID="settings.voice.mode.processing" />;
  const externalSubtitle = t(
    'settingsVoice.pages.conversations.externalModeSubtitle',
  );
  const externalChoosable = choosable('external');
  const options = [
    {
      id: 'hosted' as const,
      title: voiceConversationModeLabel('hosted'),
      description:
        unavailableReason('hosted') ??
        t('settingsVoice.pages.conversations.hostedModeSubtitle'),
      leading: <VoiceMarkArt pose="ready" size={16} still />,
      disabled: !choosable('hosted'),
      action: remedy('hosted'),
      detail: withReadiness('hosted', <>{props.hostedDetail}{processing}</>),
      testID: 'settings.voice.mode.hosted',
    },
    {
      id: 'local' as const,
      title: voiceConversationModeLabel('local'),
      description:
        unavailableReason('local') ??
        t('settingsVoice.pages.conversations.localModeSubtitle'),
      leading: glyph('stack'),
      disabled: !choosable('local'),
      action: remedy('local'),
      detail: withReadiness('local', props.localDetail),
      testID: 'settings.voice.mode.local',
    },
    {
      id: 'external' as const,
      title: voiceConversationModeLabel('external'),
      description:
        (!externalChoosable ? props.externalUnavailableReason : undefined) ??
        [
          externalSubtitle,
          props.externalServiceTitles.length > 0 ? props.externalServiceTitles.join(', ') : undefined,
          externalChoosable ? props.externalMachineCatalogHint : undefined,
        ].filter(Boolean).join(' · '),
      leading: glyph('waveform'),
      disabled: !externalChoosable,
      detail: withReadiness('external', <>{props.externalDetail}{processing}</>),
      testID: 'settings.voice.mode.external',
    },
    {
      id: OFF_ID,
      title: voiceConversationModeLabel(OFF_ID),
      description: t('settingsVoice.pages.conversations.offDescription'),
      leading: glyph('x'),
      testID: 'settings.voice.mode.off',
    },
  ];
  const choose = (id: ModeChoiceId) => {
    if (id === current) return;
    if (id === OFF_ID) {
      props.onSelectVoice({ ...props.voice, providerId: null });
      return;
    }
    const next = applyVoiceConversationsMode(props.voice, props.registry, id);
    if (next) props.onSelectVoice(next);
  };
  return (
    <CorePluginUiPresentationScope>
      <HappierRadioChoiceList<ModeChoiceId>
        presentation="rows"
        accessibilityLabel={t('settingsVoice.pages.conversations.serviceTitle')}
        value={current}
        onChange={choose}
        theme={pluginTheme}
        options={options}
      />
    </CorePluginUiPresentationScope>
  );
}

const PERSONA_IDS = Object.keys(
  happierVoicePersonas,
) as HappierVoicePersonaId[];

/** The play button inside the Voice field (lab v12): its size, and its place just before the field's own 16 px caret. */
const PREVIEW_SIZE_PX = 24;
const PREVIEW_IN_FIELD_STYLE = {
  position: 'absolute',
  bottom: 0,
  right: HAPPIER_FIELD_BOX_METRICS.borderWidthPx + HAPPIER_FIELD_BOX_METRICS.paddingRightPx + 16 + HAPPIER_FIELD_BOX_METRICS.triggerGapPx,
  height: HAPPIER_FIELD_BOX_METRICS.minHeightPx,
  justifyContent: 'center',
} as const;

/** Happier Voice's voice: a persona by name and character, never a vendor voice. */
export function HappierVoicePersonaField(
  props: Readonly<{
    voice: VoiceSettings;
    setVoice: (next: VoiceSettings) => void;
    popoverBoundaryRef?: React.RefObject<any> | null;
  }>,
) {
  const [open, setOpen] = React.useState(false);
  const selected = props.voice.personaId;
  const label = t('settingsVoice.pages.conversations.voiceTitle');
  const { previewingId, playPreview } = useRealtimeCatalogPreview(HAPPIER_HOSTED_VOICE_PROVIDER_ID);
  const previewButton = (id: HappierVoicePersonaId, controlId: string) => {
    const name = happierVoicePersonas[id].displayName;
    const playing = previewingId === id;
    return (
      <IconButton
        testID={`settings.voice.hosted.persona.preview.${controlId}`}
        variant="plain"
        size={controlId === 'selected' ? PREVIEW_SIZE_PX : undefined}
        iconName={playing ? 'stop-circle' : 'play-circle'}
        accessibilityLabel={playing ? t('common.stop') : t('settingsVoice.realtimeProviders.catalog.preview', { voice: name })}
        onPress={(event) => {
          event?.stopPropagation?.();
          fireAndForget(playPreview({ id, name, previewAvailable: true }), { tag: 'HappierVoicePersonaField.preview' });
        }}
      />
    );
  };
  const field = (
    <View>
      <FieldCardRowsContext.Provider value>
        <DropdownMenu
          testID="settings.voice.hosted.persona"
          open={open}
          onOpenChange={setOpen}
          variant="selectable"
          search={false}
          selectedId={selected}
          showCategoryTitles={false}
          matchTriggerWidth={true}
          connectToTrigger={true}
          rowKind="item"
          itemRowProps={{ rightElementOutsidePressable: true }}
          popoverBoundaryRef={props.popoverBoundaryRef}
          itemTrigger={{
            title: label,
            detailFormatter: () => happierVoicePersonas[selected].displayName,
            showSelectedSubtitle: false,
            field: {
              secondary: t(`settingsVoice.pages.conversations.personaDescriptions.${selected}`),
              trailingRoomPx: PREVIEW_SIZE_PX,
            },
            itemProps: { accessoryLayout: 'stacked' },
          }}
          items={PERSONA_IDS.map((id) => ({
            id,
            title: happierVoicePersonas[id].displayName,
            subtitle: t(`settingsVoice.pages.conversations.personaDescriptions.${id}`),
            rightElement: previewButton(id, id),
          }))}
          onSelect={(id) => {
            setOpen(false);
            const personaId = PERSONA_IDS.find((candidate) => candidate === id);
            if (personaId && personaId !== selected)
              props.setVoice({ ...props.voice, personaId });
          }}
        />
      </FieldCardRowsContext.Provider>
      <View style={PREVIEW_IN_FIELD_STYLE}>{previewButton(selected, 'selected')}</View>
    </View>
  );
  return (
    <SettingAnchor setting={VOICE_CONVERSATIONS_SETTINGS.settings.personaId}>
      <SettingAnchor settings={[
        VOICE_CONVERSATIONS_SETTINGS.settings.ttsPreview,
        VOICE_CONVERSATIONS_SETTINGS.settings.ttsPreviewStop,
      ]}>{field}</SettingAnchor>
    </SettingAnchor>
  );
}

export type ExternalVoiceServiceChoice = Readonly<{
  /** The service's selection row identity; its tile test id stays the service's identity on the page. */
  providerId: string;
  title: string;
  /** The service's own mark, as its tile draws it. */
  mark?: React.ReactNode;
  /** What it needs before it can run, or what it is, in one line. */
  description?: string;
  disabled: boolean;
  testID: string;
}>;

/**
 * External Realtime's Provider field (lab v12): the chosen service by name, its menu saying what each one needs in
 * one line. A service that cannot be chosen yet stays in the menu and says why. What the chosen one still needs is
 * the mode row's readiness, above; only a choice whose service is gone says its reason here.
 */
export function ExternalVoiceServiceField(props: Readonly<{
  services: readonly ExternalVoiceServiceChoice[];
  selectedProviderId: string | null;
  onChoose: (providerId: string) => void;
  popoverBoundaryRef?: React.RefObject<any> | null;
}>) {
  const [open, setOpen] = React.useState(false);
  const selected = props.services.find((service) => service.providerId === props.selectedProviderId) ?? null;
  return (
    <DropdownMenu
      testID="settings.voice.external.provider"
      open={open}
      onOpenChange={setOpen}
      variant="selectable"
      search={false}
      selectedId={props.selectedProviderId ?? ''}
      showCategoryTitles={false}
      matchTriggerWidth={true}
      connectToTrigger={true}
      rowKind="item"
      popoverBoundaryRef={props.popoverBoundaryRef}
      itemTrigger={{
        title: t('settingsVoice.pages.conversations.providerTitle'),
        showSelectedSubtitle: false,
        ...(selected?.disabled ? { subtitle: selected.description } : {}),
        field: { leading: selected?.mark, invalid: selected?.disabled === true },
        itemProps: { accessoryLayout: 'stacked' },
      }}
      items={props.services.map((service) => ({
        id: service.providerId,
        title: service.title,
        ...(service.description ? { subtitle: service.description } : {}),
        ...(service.mark ? { icon: service.mark } : {}),
        disabled: service.disabled,
        testID: service.testID,
      }))}
      onSelect={(providerId) => {
        setOpen(false);
        props.onChoose(providerId);
      }}
    />
  );
}
