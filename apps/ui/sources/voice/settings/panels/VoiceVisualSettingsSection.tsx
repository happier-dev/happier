import * as React from 'react';
import { VOICE_DEFAULT_ACCESS_CHOICES, VOICE_OBSERVATION_MODE_CHOICES, VOICE_SUMMON_SHARE_CHOICES } from '@happier-dev/protocol/voice/settings/voiceSettings';

import { SettingAnchor } from '@/components/settings/shell/SettingRow';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import type { VoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { t } from '@/text';
import { isVoiceVisualFeatureAvailable, readSettledVoiceVisualFeatureAvailability } from '@/voice/visual/registerVoiceVisualFeature';

import { VOICE_CONVERSATIONS_SETTINGS } from '../voiceSettingsDeclarations';

const { summonShare, defaultAccess, observationMode } = VOICE_CONVERSATIONS_SETTINGS.settings;
type Visual = VoiceSettings['visual'];

// Every choice says what it means, so the trigger keeps one subtitle line whichever is chosen.
const SUMMON_SHARE_NOTE_KEYS = {
    none: 'settingsVoice.visual.noneNote',
    active_browser_tab: 'settingsVoice.visual.activeBrowserTabNote',
    front_window: 'settingsVoice.visual.frontWindowNote',
    whole_display: 'settingsVoice.visual.wholeDisplayNote',
} as const satisfies Record<(typeof VOICE_SUMMON_SHARE_CHOICES)[number], string>;

const OBSERVATION_MODE_NOTE_KEYS = {
    auto: 'settingsVoice.visual.autoNote',
    turn_snapshot: 'settingsVoice.visual.turnSnapshotNote',
    live_watch: 'settingsVoice.visual.liveWatchNote',
} as const satisfies Record<(typeof VOICE_OBSERVATION_MODE_CHOICES)[number], string>;

export function VoiceVisualSettingsSection({ voice, setVoice, popoverBoundaryRef }: Readonly<{
    voice: VoiceSettings;
    setVoice: (next: VoiceSettings) => void;
    popoverBoundaryRef: React.RefObject<unknown>;
}>) {
    const [available, setAvailable] = React.useState(() => readSettledVoiceVisualFeatureAvailability() === true);
    const [open, setOpen] = React.useState<'summonShare' | 'observationMode' | null>(null);
    React.useEffect(() => {
        if (readSettledVoiceVisualFeatureAvailability() !== undefined) return;
        let mounted = true;
        void isVoiceVisualFeatureAvailable().then(present => {
            if (mounted) setAvailable(present);
        });
        return () => { mounted = false; };
    }, []);
    if (!available) return null;

    function update<K extends keyof Visual>(key: K, value: Visual[K]) {
        setVoice({ ...voice, visual: { ...voice.visual, [key]: value } });
    }

    return <>
        <ItemGroup title={t('settingsVoice.visual.sharingTitle')} description={t('settingsVoice.visual.sharingDescription')}>
            <SettingAnchor setting={summonShare}>
                <DropdownMenu
                    testID="settings.voice.visual.summonShare"
                    open={open === 'summonShare'}
                    onOpenChange={next => setOpen(next ? 'summonShare' : null)}
                    variant="selectable"
                    search={false}
                    selectedId={voice.visual.summonShare}
                    matchTriggerWidth
                    connectToTrigger
                    rowKind="item"
                    popoverBoundaryRef={popoverBoundaryRef}
                    itemTrigger={{ title: t(summonShare.titleKey) }}
                    items={VOICE_SUMMON_SHARE_CHOICES.map(id => ({
                        id,
                        testID: `settings.voice.visual.summonShare:${id}`,
                        title: t(`settingsVoice.visual.${id}`),
                        subtitle: t(SUMMON_SHARE_NOTE_KEYS[id]),
                    }))}
                    onSelect={id => {
                        setOpen(null);
                        const next = VOICE_SUMMON_SHARE_CHOICES.find(option => option === id);
                        if (next) update('summonShare', next);
                    }}
                />
            </SettingAnchor>
            <SettingAnchor setting={defaultAccess}>
                <SegmentedChoiceItem
                    title={t(defaultAccess.titleKey)}
                    testIDPrefix="settings.voice.visual.defaultAccess"
                    value={voice.visual.defaultAccess}
                    options={VOICE_DEFAULT_ACCESS_CHOICES.map(id => ({
                        id,
                        label: t(`settingsVoice.visual.${id}`),
                        description: t(id === 'see' ? 'settingsVoice.visual.seeNote' : 'settingsVoice.visual.useNote'),
                    }))}
                    onChange={next => update('defaultAccess', next)}
                />
            </SettingAnchor>
        </ItemGroup>
        <ItemGroup title={t('settingsVoice.visual.observationTitle')} description={t('settingsVoice.visual.observationDescription')}>
            <SettingAnchor setting={observationMode}>
                <DropdownMenu
                    testID="settings.voice.visual.observationMode"
                    open={open === 'observationMode'}
                    onOpenChange={next => setOpen(next ? 'observationMode' : null)}
                    variant="selectable"
                    search={false}
                    selectedId={voice.visual.observationMode}
                    matchTriggerWidth
                    connectToTrigger
                    rowKind="item"
                    popoverBoundaryRef={popoverBoundaryRef}
                    itemTrigger={{ title: t(observationMode.titleKey) }}
                    items={VOICE_OBSERVATION_MODE_CHOICES.map(id => ({
                        id,
                        testID: `settings.voice.visual.observationMode:${id}`,
                        title: t(`settingsVoice.visual.${id}`),
                        subtitle: t(OBSERVATION_MODE_NOTE_KEYS[id]),
                    }))}
                    onSelect={id => {
                        setOpen(null);
                        const next = VOICE_OBSERVATION_MODE_CHOICES.find(option => option === id);
                        if (next) update('observationMode', next);
                    }}
                />
            </SettingAnchor>
        </ItemGroup>
    </>;
}
