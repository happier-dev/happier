import * as React from 'react';
import type { ScrollView } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { ApprovalInvolvementV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import type { LeveledSettingChoicesV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { isMobileLayoutWidth } from '@/components/sessions/layout/isMobileLayoutWidth';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemAddRow } from '@/components/ui/lists/ItemAddRow';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { authoredLeveledSettingState, type AuthoredLeveledSettingWrite } from '@/hooks/settings/authoredLeveledSettingState';
import { useLeveledSettingGroupNames } from '@/hooks/settings/useLeveledSettingGroupNames';
import type { LeveledSettingLeftover } from '@/hooks/settings/useLeveledSettingsPicker';
import { t } from '@/text';
import { useWindowWidth } from '@/utils/platform/useWindowWidth';

import { AuthoredLeveledSettingLeftovers } from './LeveledSettingLeftovers';
import { LeveledSettingRow } from './LeveledSettingRow';
import { leveledSettingMark, offeredLeveledSetting, PRESET_LEVELED_SETTING_IDS, SETTINGS_NOT_ADDED_ON_BOT, type AuthoredLeveledSetting, type DeclaredSettingsOfOwner, type PresetLeveledSettingId } from './offeredLeveledSettings';

/** A Bot's settings count at once, wherever it works, so each row says whose value counts and stores its own change. */
export type LeveledSettingsOfBot = Readonly<
    Pick<Parameters<typeof authoredLeveledSettingState>[0], 'context' | 'names' | 'scope'> & {
        /** The last change, and the setting it was for. */
        write: AuthoredLeveledSettingWrite & Readonly<{ id: string | null }>; mark?: React.ReactNode;
        /** How much the Bot asks. Its Session's record says it and its composer shows the same, so it isn't among the stored settings. */
        involvement?: Readonly<{ value: ApprovalInvolvementV1; write: AuthoredLeveledSettingWrite; onChange: (level: ApprovalInvolvementV1) => void }>;
        /** A row was opened to choose in: what counts without a choice is needed from now on. */
        onAdd: () => void }>;

type Change = (settings: LeveledSettingChoicesV1, id: string) => void;

function AuthoredRow<Value extends LeveledSettingChoicesV1[string] | undefined>(props: Readonly<{
    setting: AuthoredLeveledSetting<Value>; testID: string; settings: LeveledSettingChoicesV1; bot?: LeveledSettingsOfBot;
    groupNames: ReturnType<typeof useLeveledSettingGroupNames>;
    onChange: Change; onTakeOut: (id: string) => void; popoverBoundaryRef?: React.RefObject<ScrollView | null>;
}>) {
    const { bot, onChange, onTakeOut, setting } = props;
    const { id } = setting;
    const phone = isMobileLayoutWidth(useWindowWidth());
    const state = authoredLeveledSettingState({
        setting, source: bot ? 'bot' : 'preset', settings: props.settings, onChange: next => onChange(next, id),
        // A running Session keeps its level whatever the settings pages say, so nothing else stands beside it.
        ...(bot?.involvement && id === 'approvalInvolvement' ? { names: bot.names, write: bot.involvement.write } : bot ? { context: bot.context, names: bot.names, scope: bot.scope, groupNames: props.groupNames,
            write: bot.write.id === id ? bot.write : { ...bot.write, failure: null } } : {}),
    });
    // A Bot's rows stand in the narrow Info part: the title is enough there, and the cross ends its line.
    return <LeveledSettingRow testID={props.testID} shared={!bot} takeOut={{ at: bot || phone ? 'title' : 'field' }}
        title={setting.title} subtitle={bot ? undefined : setting.description} options={setting.options} words={setting.words}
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
    /** What the Agent it is for declares itself, and the choices stored here for something else. */
    declared?: Readonly<{ owners: readonly DeclaredSettingsOfOwner[]; leftovers: readonly LeveledSettingLeftover[] }>;
}>) {
    const { bot, declared, testID } = props;
    const { theme } = useUnistyles();
    const level = bot?.involvement;
    const offers = props.others?.offers ?? NO_OFFERS;
    const [adding, setAdding] = React.useState(false);
    const ids: readonly PresetLeveledSettingId[] = bot && !level ? PRESET_LEVELED_SETTING_IDS.filter(id => id !== 'approvalInvolvement') : PRESET_LEVELED_SETTING_IDS;
    // Rows somebody added here. Until an answer is chosen nothing is stored, so they are gone when the page opens again.
    const [added, setAdded] = React.useState<readonly string[]>([]);
    const takeOut = React.useCallback((id: string) => setAdded(current => current.filter(other => other !== id)), []);
    // "Ask me for important things" is what Happier ships, so like every other setting it only stands here once added.
    const settings = level && level.value !== 'imp' ? { ...props.settings, approvalInvolvement: level.value } : props.settings ?? {};
    const change: Change = (next, id) => {
        if (!level || id !== 'approvalInvolvement') {
            const { approvalInvolvement: _level, ...stored } = next;
            return props.onChange(level ? stored : next, id);
        }
        const chosen = next.approvalInvolvement as ApprovalInvolvementV1 | undefined ?? 'imp';
        if (chosen !== level.value) level.onChange(chosen);
    };
    const isSet = (id: string) => Object.hasOwn(settings, id);
    const stands = (id: string) => isSet(id) || added.includes(id);
    const owners = declared?.owners ?? [];
    const rows = ids.filter(stands);
    const agentRows = owners.flatMap(owner => owner.settings.filter(({ id }) => stands(id)));
    const open = [
        ...ids.filter(id => !stands(id) && !(bot && SETTINGS_NOT_ADDED_ON_BOT.includes(id))).map(id => {
            const setting = offeredLeveledSetting(id);
            return { ...setting, mark: leveledSettingMark(id), category: setting.descriptor.scope };
        }),
        ...owners.flatMap(({ owner, settings: own }) => own.filter(({ id }) => !stands(id)).map(setting => ({ ...setting, mark: undefined, category: owner.key }))),
    ];
    const groupNames = useLeveledSettingGroupNames(bot?.scope ?? null, bot?.context, [
        ...rows.filter(id => id !== 'approvalInvolvement' || !level),
        ...agentRows.map(({ id }) => id),
        ...(adding ? open.map(({ id }) => id) : []),
    ]);
    const categoryTitles = {
        agent: t('leveledSettings.bot.forAgent'), job: t(bot ? 'leveledSettings.bot.forJob' : 'leveledSettings.bot.forJobItLeads'),
        ...Object.fromEntries(owners.map(({ owner }) => [owner.key, t(`leveledSettings.owner.${owner.kind}`, { name: owner.name })])),
    };
    const others = declared ? 0 : Object.keys(settings).length - rows.filter(isSet).length;
    const filled = rows.length + agentRows.length + others > 0;
    const row = { settings, bot, groupNames, onChange: change, onTakeOut: takeOut, popoverBoundaryRef: props.popoverBoundaryRef };
    const group = <ItemGroup {...(props.others && !filled ? {} : { title: props.title, description: t(bot ? filled ? 'leveledSettings.bot.counts' : 'leveledSettings.bot.empty'
        : filled ? 'leveledSettings.authored.counts' : 'leveledSettings.authored.empty') })}>
        {rows.map(id => <AuthoredRow key={id} setting={offeredLeveledSetting(id)} testID={`${testID}-${id}`} {...row} />)}
        {agentRows.map(setting => <AuthoredRow key={setting.id} setting={setting} testID={`${testID}-${setting.id}`} {...row} />)}
        {others > 0 ? <Item testID={`${testID}-others`} title={t('leveledSettings.authored.others', { count: others })}
            mode="info" showChevron={false} /> : null}
        {open.length + offers.length > 0 ? <DropdownMenu
            open={adding} onOpenChange={setAdding} variant="selectable" matchTriggerWidth connectToTrigger rowKind="item"
            popoverBoundaryRef={props.popoverBoundaryRef}
            search={open.length > 6} searchPlaceholder={t('settingsSearch.placeholder')} categoryTitles={categoryTitles}
            items={[
                ...offers.map(offer => ({ ...offer, testID: `${testID}-add:${offer.id}` })),
                ...open.map(({ id, title, description, mark, category }) => ({ id, testID: `${testID}-add:${id}`, title, subtitle: description, category,
                    ...(mark ? { icon: <Icon name={mark} size={16} color={theme.colors.text.secondary} /> } : {}) })),
            ]}
            trigger={({ open: expanded, toggle }) => <ItemAddRow testID={`${testID}-add`} expanded={expanded}
                title={t('leveledSettings.authored.add')} onPress={toggle} />}
            onSelect={selected => {
                setAdding(false);
                if (offers.some(offer => offer.id === selected)) return props.others?.onAdd(selected);
                if (!open.some(({ id }) => id === selected)) return;
                setAdded(current => [...current, selected]);
                bot?.onAdd();
            }} /> : null}
    </ItemGroup>;
    if (!declared?.leftovers.length) return group;
    return <>
        {group}
        <ItemGroup testID={`${testID}-leftovers`} surface="none">
            <AuthoredLeveledSettingLeftovers testID={`${testID}-leftover`} leftovers={declared.leftovers} onTakeOut={id => {
                const { [id]: _taken, ...rest } = settings;
                props.onChange(rest, id);
            }} />
        </ItemGroup>
    </>;
});
