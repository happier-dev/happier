import * as React from 'react';
import type { ScrollView } from 'react-native';
import type { LeveledSettingChoicesV1, LeveledSettingValueV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { isMobileLayoutWidth } from '@/components/sessions/layout/isMobileLayoutWidth';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Item } from '@/components/ui/lists/Item';
import { ItemAddRow } from '@/components/ui/lists/ItemAddRow';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { authoredLeveledSettingState, type AuthoredLeveledSettingWrite } from '@/hooks/settings/authoredLeveledSettingState';
import { t } from '@/text';
import { useWindowWidth } from '@/utils/platform/useWindowWidth';

import { LeveledSettingRow } from './LeveledSettingRow';
import { OFFERED_LEVELED_SETTING_IDS, OFFERED_LEVELED_SETTINGS, SETTINGS_NOT_ADDED_ON_BOT, type OfferedLeveledSettingId } from './offeredLeveledSettings';

/** A Bot's settings count at once, wherever it works, so each row says whose value counts and stores its own change. */
export type LeveledSettingsOfBot = Readonly<
    Pick<Parameters<typeof authoredLeveledSettingState>[0], 'context' | 'names' | 'scope' | 'groupNames'> & {
        /** The last change, and the setting it was for. */
        write: AuthoredLeveledSettingWrite & Readonly<{ id: OfferedLeveledSettingId | null }>; mark?: React.ReactNode;
        /** A row was opened to choose in: what counts without a choice is needed from now on. */
        onAdd: () => void }>;

type Change = (settings: LeveledSettingChoicesV1, id: OfferedLeveledSettingId) => void;

function AuthoredRow<Id extends OfferedLeveledSettingId>(props: Readonly<{
    id: Id; testID: string; settings: LeveledSettingChoicesV1; bot?: LeveledSettingsOfBot;
    onChange: Change; onTakeOut: (id: Id) => void; popoverBoundaryRef?: React.RefObject<ScrollView | null>;
}>) {
    const { bot, id, onChange, onTakeOut } = props;
    const setting = OFFERED_LEVELED_SETTINGS[id];
    const phone = isMobileLayoutWidth(useWindowWidth());
    const state = authoredLeveledSettingState({
        id, source: bot ? 'bot' : 'preset', settings: props.settings, onChange: next => onChange(next, id),
        ...(bot ? { context: bot.context, names: bot.names, scope: bot.scope, groupNames: bot.groupNames,
            write: bot.write.id === id ? bot.write : { ...bot.write, failure: null } } : {}),
    });
    // A Bot's rows stand in the narrow Info part: the title is enough there, and the cross ends its line.
    return <LeveledSettingRow<LeveledSettingValueV1<Id>> testID={props.testID} shared={!bot} takeOut={{ at: bot || phone ? 'title' : 'field' }}
        title={t(setting.title)} subtitle={bot ? undefined : t(setting.description)} options={setting.options} words={setting.words}
        // A row nobody chose anything in goes without a change.
        state={{ ...state, reset: async () => { onTakeOut(id); if (state.own.state !== 'unset') await state.reset(); } }}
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
    // Rows somebody added here. Until an answer is chosen nothing is stored, so they are gone when the page opens again.
    const [added, setAdded] = React.useState<readonly OfferedLeveledSettingId[]>([]);
    const takeOut = React.useCallback((id: OfferedLeveledSettingId) => setAdded(current => current.filter(other => other !== id)), []);
    const isSet = (id: OfferedLeveledSettingId) => Object.hasOwn(settings, id);
    const rows = OFFERED_LEVELED_SETTING_IDS.filter(id => isSet(id) || added.includes(id));
    const open = OFFERED_LEVELED_SETTING_IDS.filter(id => !rows.includes(id) && !(bot && SETTINGS_NOT_ADDED_ON_BOT.includes(id)));
    const others = Object.keys(settings).length - rows.filter(isSet).length;
    const filled = rows.length + others > 0;
    return <ItemGroup {...(props.others && !filled ? {} : { title: props.title, description: t(bot ? filled ? 'leveledSettings.bot.counts' : 'leveledSettings.bot.empty'
        : filled ? 'leveledSettings.authored.counts' : 'leveledSettings.authored.empty') })}>
        {rows.map(id => <AuthoredRow key={id} id={id} testID={`${testID}-${id}`} settings={settings} bot={bot} onChange={props.onChange} onTakeOut={takeOut}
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
                if (!id) return;
                setAdded(current => [...current, id]);
                bot?.onAdd();
            }} /> : null}
    </ItemGroup>;
});
