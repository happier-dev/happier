import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { HappierRadioChoiceList } from '@happier-dev/plugin-ui/presentation';
import { VOICE_DEFAULT_ACCESS_CHOICES, VOICE_SUMMON_SHARE_CHOICES } from '@happier-dev/protocol/voice/settings/voiceSettings';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { settingRendersOnHost } from '@/components/settings/catalog/settingDeclarations';
import { useSettingActionWriter } from '@/components/settings/catalog/useSettingActionWriter';
import { SettingAnchor, SettingRow } from '@/components/settings/shell/SettingRow';
import { Switch } from '@/components/ui/forms/Switch';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { useVoiceVisualPreferences, VOICE_EFFECTIVE_OBSERVATION_MODE_CHOICES, type VoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { useAccountSettingsScope } from '@/sync/store/settingsReadHooks';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { isVoiceVisualFeatureAvailable, readSettledVoiceVisualFeatureAvailability } from '@/voice/visual/registerVoiceVisualFeature';

import { VOICE_CONVERSATIONS_SETTINGS } from '../voiceSettingsDeclarations';

const { summonShare, defaultAccess, pointOnScreen, observationMode } = VOICE_CONVERSATIONS_SETTINGS.settings;

// Every choice says what it means, so the closed row keeps one subtitle line whichever is chosen.
const SUMMON_SHARE_NOTE_KEYS = {
    none: 'settingsVoice.visual.noneNote',
    active_browser_tab: 'settingsVoice.visual.activeBrowserTabNote',
    front_window: 'settingsVoice.visual.frontWindowNote',
    whole_display: 'settingsVoice.visual.wholeDisplayNote',
} as const satisfies Record<(typeof VOICE_SUMMON_SHARE_CHOICES)[number], string>;

const OBSERVATION_MODE_NOTE_KEYS = {
    auto: 'settingsVoice.visual.autoNote',
    live_watch: 'settingsVoice.visual.liveWatchNote',
} as const satisfies Record<(typeof VOICE_EFFECTIVE_OBSERVATION_MODE_CHOICES)[number], string>;

/**
 * One choice that rests as its value and opens in place (lab voice-skydive-v2, Voice settings). The row stays open
 * after choosing: the arrow keys choose while they move, and the meaning of the other options stays readable.
 */
function InPlaceChoiceRow<T extends string>(props: Readonly<{
    testID: string;
    title: string;
    options: readonly Readonly<{ id: T; title: string; description: string }>[];
    value: T;
    onChange: (next: T) => void;
    expanded: boolean;
    onExpandedChange: (next: boolean) => void;
    showDivider?: boolean;
}>) {
    const pluginTheme = usePluginUiTheme(useUnistyles().theme);
    const chosen = props.options.find(option => option.id === props.value);
    return (
        <ExpandableItem
            expanded={props.expanded}
            onExpandedChange={props.onExpandedChange}
            showDivider={props.showDivider}
            header={({ headerProps }) => (
                <Item
                    {...headerProps}
                    testID={props.testID}
                    title={props.title}
                    subtitle={props.expanded ? undefined : chosen?.description}
                    subtitleLines={0}
                    detail={chosen?.title}
                />
            )}
        >
            <SectionContentRow continuesRow showDivider={false}>
                <CorePluginUiPresentationScope>
                    <HappierRadioChoiceList<T>
                        presentation="rows"
                        accessibilityLabel={props.title}
                        testIDPrefix={props.testID}
                        theme={pluginTheme}
                        options={props.options}
                        value={props.value}
                        onChange={props.onChange}
                    />
                </CorePluginUiPresentationScope>
            </SectionContentRow>
        </ExpandableItem>
    );
}

export function VoiceVisualSettingsSection({ voice }: Readonly<{ voice: VoiceSettings }>) {
    const [available, setAvailable] = React.useState(() => readSettledVoiceVisualFeatureAvailability() === true);
    const [open, setOpen] = React.useState<'summonShare' | 'observationMode' | null>(null);
    const writeSetting = useSettingActionWriter();
    const scope = useAccountSettingsScope(available);
    const visual = useVoiceVisualPreferences(scope, voice.visual);
    React.useEffect(() => {
        if (readSettledVoiceVisualFeatureAvailability() !== undefined) return;
        let mounted = true;
        void isVoiceVisualFeatureAvailable().then(present => {
            if (mounted) setAvailable(present);
        });
        return () => { mounted = false; };
    }, []);
    if (!available) return null;

    return <>
        <ItemGroup title={t('settingsVoice.visual.observationTitle')} description={t('settingsVoice.visual.observationDescription')}>
            <SettingAnchor setting={observationMode}>
                <InPlaceChoiceRow
                    testID="settings.voice.visual.observationMode"
                    title={t(observationMode.titleKey)}
                    expanded={open === 'observationMode'}
                    onExpandedChange={next => setOpen(next ? 'observationMode' : null)}
                    value={visual.observationMode}
                    options={VOICE_EFFECTIVE_OBSERVATION_MODE_CHOICES.map(id => ({
                        id,
                        title: t(`settingsVoice.visual.${id}`),
                        description: t(OBSERVATION_MODE_NOTE_KEYS[id]),
                    }))}
                    onChange={next => fireAndForget(writeSetting(observationMode, next, { confirmed: true }), { tag: 'settings.voice.visual.observationMode' })}
                />
            </SettingAnchor>
        </ItemGroup>
        <ItemGroup title={t('settingsVoice.visual.sharingTitle')} description={t('settingsVoice.visual.sharingDescription')}>
            <SettingAnchor setting={summonShare}>
                <InPlaceChoiceRow
                    testID="settings.voice.visual.summonShare"
                    title={t(summonShare.titleKey)}
                    expanded={open === 'summonShare'}
                    onExpandedChange={next => setOpen(next ? 'summonShare' : null)}
                    value={visual.summonShare}
                    options={VOICE_SUMMON_SHARE_CHOICES.map(id => ({
                        id,
                        title: t(`settingsVoice.visual.${id}`),
                        description: t(SUMMON_SHARE_NOTE_KEYS[id]),
                    }))}
                    onChange={next => fireAndForget(writeSetting(summonShare, next), { tag: 'settings.voice.visual.summonShare' })}
                />
            </SettingAnchor>
            <SettingAnchor setting={defaultAccess}>
                <SegmentedChoiceItem
                    title={t(defaultAccess.titleKey)}
                    testIDPrefix="settings.voice.visual.defaultAccess"
                    value={visual.defaultAccess}
                    options={VOICE_DEFAULT_ACCESS_CHOICES.map(id => ({
                        id,
                        label: t(`settingsVoice.visual.${id}`),
                        description: t(id === 'see' ? 'settingsVoice.visual.seeNote' : 'settingsVoice.visual.useNote'),
                    }))}
                    onChange={next => fireAndForget(writeSetting(defaultAccess, next), { tag: 'settings.voice.visual.defaultAccess' })}
                />
            </SettingAnchor>
            {settingRendersOnHost(pointOnScreen) ? <SettingRow
                setting={pointOnScreen}
                subtitleLines={0}
                rightElement={<Switch
                    testID="settings.voice.visual.pointOnScreen"
                    accessibilityLabel={t(pointOnScreen.titleKey)}
                    value={visual.pointOnScreenEnabled}
                    onValueChange={next => fireAndForget(writeSetting(pointOnScreen, next), { tag: 'settings.voice.visual.pointOnScreen' })}
                />}
            /> : null}
        </ItemGroup>
    </>;
}
