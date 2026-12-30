import * as React from 'react';
import type { ScrollView } from 'react-native';
import {
    readLeveledSettingChoiceV1, type LeveledSettingChoicesV1, type LeveledSettingIdV1, type LeveledSettingValueV1,
} from '@happier-dev/protocol/teams/leveledSettingsV1';
import { resolveLeveledSettingV1 } from '@happier-dev/protocol/teams/managedDefaults';

import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Item } from '@/components/ui/lists/Item';
import { ItemAddRow } from '@/components/ui/lists/ItemAddRow';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import type { LeveledSettingState } from '@/hooks/settings/useLeveledSetting';
import { t } from '@/text';

import { HELPER_QUIET_REPORT_OPTIONS, helperQuietReportWords } from './helperQuietReportWords';
import { LeveledSettingRow } from './LeveledSettingRow';

/** The settings somebody can add to something authored; each has the same words here as on the settings pages. */
const OFFERED = [{
    id: 'coordinationHelperQuietReport', title: 'leveledSettings.quiet.title', description: 'leveledSettings.quiet.description',
    options: HELPER_QUIET_REPORT_OPTIONS, words: helperQuietReportWords,
}] as const;

/** A choice that belongs to an unsaved document: the document's own Save stores it, and whose value counts shows at the start. */
function authoredState<Id extends LeveledSettingIdV1>(id: Id, settings: LeveledSettingChoicesV1,
    onChange: (settings: LeveledSettingChoicesV1) => void): LeveledSettingState<Id> {
    const choice = readLeveledSettingChoiceV1(settings, id);
    const shipped = resolveLeveledSettingV1({ id });
    const { [id]: _previous, ...others } = settings;
    return {
        status: 'ready', own: choice?.ok ? { state: 'chosen', value: choice.value } : { state: choice ? 'unreadable' : 'unset' },
        counts: shipped, next: shipped, candidates: [], names: {}, canEdit: true, lock: null, saving: false, failure: null,
        choose: async (value: LeveledSettingValueV1<Id>) => onChange({ ...settings, [id]: value }),
        // An empty map says the last choice is gone; a missing one leaves what was saved.
        reset: async () => onChange(others),
        retry: async () => {},
    };
}

/** What somebody set on a Preset, and only that, with one way to add more. */
export const AuthoredLeveledSettings = React.memo(function AuthoredLeveledSettings(props: Readonly<{
    testID: string; title: string; settings: LeveledSettingChoicesV1 | undefined;
    onChange: (settings: LeveledSettingChoicesV1) => void; popoverBoundaryRef?: React.RefObject<ScrollView | null>;
}>) {
    const { settings = {}, testID } = props;
    const [adding, setAdding] = React.useState(false);
    const set = OFFERED.filter(setting => Object.hasOwn(settings, setting.id));
    const open = OFFERED.filter(setting => !Object.hasOwn(settings, setting.id));
    const others = Object.keys(settings).length - set.length;
    return <ItemGroup title={props.title} description={t(set.length + others > 0 ? 'leveledSettings.authored.counts' : 'leveledSettings.authored.empty')}>
        {set.map(setting => <LeveledSettingRow<typeof setting.id> key={setting.id} testID={`${testID}-${setting.id}`} shared
            title={t(setting.title)} subtitle={t(setting.description)} options={setting.options} words={setting.words}
            state={authoredState(setting.id, settings, props.onChange)} takeOutTitle={t('leveledSettings.authored.takeOut')}
            popoverBoundaryRef={props.popoverBoundaryRef} />)}
        {others > 0 ? <Item testID={`${testID}-others`} title={t('leveledSettings.authored.others', { count: others })}
            mode="info" showChevron={false} /> : null}
        {open.length > 0 ? <DropdownMenu
            open={adding} onOpenChange={setAdding} variant="selectable" matchTriggerWidth connectToTrigger rowKind="item"
            popoverBoundaryRef={props.popoverBoundaryRef}
            search={open.length > 6}
            items={open.map(setting => ({ id: setting.id, testID: `${testID}-add:${setting.id}`, title: t(setting.title), subtitle: t(setting.description) }))}
            trigger={({ open: expanded, toggle }) => <ItemAddRow testID={`${testID}-add`} expanded={expanded}
                title={t('leveledSettings.authored.add')} onPress={toggle} />}
            onSelect={id => {
                setAdding(false);
                const setting = open.find(candidate => candidate.id === id);
                const shipped = setting ? resolveLeveledSettingV1({ id: setting.id }) : null;
                if (setting && shipped?.status === 'available') props.onChange({ ...settings, [setting.id]: shipped.value });
            }} /> : null}
    </ItemGroup>;
});
