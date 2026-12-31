import * as React from 'react';
import type { ScrollView } from 'react-native';
import type { LeveledSettingChoicesV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { resolveLeveledSettingV1 } from '@happier-dev/protocol/teams/managedDefaults';

import { isMobileLayoutWidth } from '@/components/sessions/layout/isMobileLayoutWidth';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Item } from '@/components/ui/lists/Item';
import { ItemAddRow } from '@/components/ui/lists/ItemAddRow';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { authoredLeveledSettingState, type AuthoredLeveledSettingWrite } from '@/hooks/settings/authoredLeveledSettingState';
import { t } from '@/text';
import { useWindowWidth } from '@/utils/platform/useWindowWidth';

import { LeveledSettingFailure, LeveledSettingRow } from './LeveledSettingRow';
import { OFFERED_LEVELED_SETTING_IDS, OFFERED_LEVELED_SETTINGS, type OfferedLeveledSettingId } from './offeredLeveledSettings';

/** A Bot's settings count at once, wherever it works, so each row says whose value counts and stores its own change. */
export type LeveledSettingsOfBot = Readonly<
    Pick<Parameters<typeof authoredLeveledSettingState>[0], 'context' | 'names' | 'scope' | 'groupNames'> & {
        /** The last change, and the setting it was for. */
        write: AuthoredLeveledSettingWrite & Readonly<{ id: OfferedLeveledSettingId | null }>; mark?: React.ReactNode }>;

type Change = (settings: LeveledSettingChoicesV1, id: OfferedLeveledSettingId) => void;

function AuthoredRow<Id extends OfferedLeveledSettingId>(props: Readonly<{
    id: Id; testID: string; settings: LeveledSettingChoicesV1; bot?: LeveledSettingsOfBot;
    onChange: Change; popoverBoundaryRef?: React.RefObject<ScrollView | null>;
}>) {
    const { bot, id, onChange } = props;
    const setting = OFFERED_LEVELED_SETTINGS[id];
    const phone = isMobileLayoutWidth(useWindowWidth());
    // A Bot's rows stand in the narrow Info part: the title is enough there, and the cross ends its line.
    return <LeveledSettingRow<Id> testID={props.testID} shared={!bot} takeOut={{ at: bot || phone ? 'title' : 'field' }}
        title={t(setting.title)} subtitle={bot ? undefined : t(setting.description)} options={setting.options} words={setting.words}
        state={authoredLeveledSettingState({
            id, source: bot ? 'bot' : 'preset', settings: props.settings, onChange: next => onChange(next, id),
            ...(bot ? { context: bot.context, names: bot.names, scope: bot.scope, groupNames: bot.groupNames,
                write: bot.write.id === id ? bot.write : { ...bot.write, failure: null } } : {}),
        })}
        botMark={bot?.mark} popoverBoundaryRef={props.popoverBoundaryRef} />;
}

/** A setting of the document around these, which the same "Add a setting" offers first. */
export type AuthoredSettingOffer = Readonly<{ id: string; title: string; subtitle?: string; disabled?: boolean }>;
const NO_OFFERS: readonly AuthoredSettingOffer[] = [];

/** What somebody set on a Preset or a Bot, and only that, with one way to add more. */
export const AuthoredLeveledSettings = React.memo(function AuthoredLeveledSettings(props: Readonly<{
    testID: string; title: string; settings: LeveledSettingChoicesV1 | undefined; bot?: LeveledSettingsOfBot;
    onChange: Change; popoverBoundaryRef?: React.RefObject<ScrollView | null>;
    /** The rest of a Preset: its page ends with the "Add a setting" line, which names no section until one of these is set. */
    others?: Readonly<{ offers: readonly AuthoredSettingOffer[]; onAdd: (id: string) => void }>;
}>) {
    const { bot, settings = {}, testID } = props;
    const offers = props.others?.offers ?? NO_OFFERS;
    const [adding, setAdding] = React.useState(false);
    const set = OFFERED_LEVELED_SETTING_IDS.filter(id => Object.hasOwn(settings, id));
    const open = OFFERED_LEVELED_SETTING_IDS.filter(id => !Object.hasOwn(settings, id));
    const others = Object.keys(settings).length - set.length;
    const filled = set.length + others > 0;
    return <ItemGroup {...(props.others && !filled ? {} : { title: props.title, description: t(bot ? filled ? 'leveledSettings.bot.counts' : 'leveledSettings.bot.empty'
        : filled ? 'leveledSettings.authored.counts' : 'leveledSettings.authored.empty') })}>
        {set.map(id => <AuthoredRow key={id} id={id} testID={`${testID}-${id}`} settings={settings} bot={bot} onChange={props.onChange}
            popoverBoundaryRef={props.popoverBoundaryRef} />)}
        {others > 0 ? <Item testID={`${testID}-others`} title={t('leveledSettings.authored.others', { count: others })}
            mode="info" showChevron={false} /> : null}
        {open.length + offers.length > 0 ? <DropdownMenu
            open={adding} onOpenChange={setAdding} variant="selectable" matchTriggerWidth connectToTrigger rowKind="item"
            popoverBoundaryRef={props.popoverBoundaryRef}
            search={open.length > 6}
            items={[
                ...offers.map(offer => ({ ...offer, testID: `${testID}-add:${offer.id}` })),
                ...open.map(id => ({ id, testID: `${testID}-add:${id}`, title: t(OFFERED_LEVELED_SETTINGS[id].title), subtitle: t(OFFERED_LEVELED_SETTINGS[id].description) })),
            ]}
            trigger={({ open: expanded, toggle }) => <ItemAddRow testID={`${testID}-add`} expanded={expanded}
                title={t('leveledSettings.authored.add')} onPress={toggle} />}
            onSelect={selected => {
                setAdding(false);
                if (offers.some(offer => offer.id === selected)) return props.others?.onAdd(selected);
                const id = open.find(candidate => candidate === selected);
                const shipped = id ? resolveLeveledSettingV1({ id }) : null;
                if (id && shipped?.status === 'available') props.onChange({ ...settings, [id]: shipped.value }, id);
            }} /> : null}
        {/* An added setting that wasn't stored has no row to say so. */}
        {bot?.write.failure && open.some(id => id === bot.write.id)
            ? <LeveledSettingFailure section testID={`${testID}-add`} failure={bot.write.failure} retry={bot.write.retry} /> : null}
    </ItemGroup>;
});
