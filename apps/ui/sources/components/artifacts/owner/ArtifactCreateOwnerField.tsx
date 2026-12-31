import * as React from 'react';

import { HappierField, HappierPressable, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Avatar } from '@/components/ui/avatar/Avatar';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { Text } from '@/components/ui/text/Text';
import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { t } from '@/text';

import { useArtifactOwnerChoices, type ArtifactTeamOwner } from './useArtifactOwnerChoices';

/**
 * Who a new item belongs to: its own section on a page, a labelled field in a flow sheet, or a choice among the facts
 * of a page's head (`fact`, a `PageHeaderMetaFact.control`), where `question` names the phone's sheet.
 */
export function ArtifactCreateOwnerField(props: Readonly<{
    serverId: string | null;
    owner: ArtifactTeamOwner | undefined;
    onChange: (owner: ArtifactTeamOwner | undefined) => void;
    testID: string;
    disabled?: boolean;
    presentation?: 'section' | 'flow' | 'fact';
    question?: string;
}>) {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const [opened, setOpened] = React.useState(false);
    const { choices, notice, more, retry } = useArtifactOwnerChoices(props.serverId, opened || props.owner !== undefined);
    const selectedId = props.owner?.teamId ?? 'yours';
    const label = t('teams.role.owner');
    const onOpenChange = (next: boolean) => {
        setOpen(next);
        if (next) setOpened(true);
    };
    const onSelect = (id: string) => props.onChange(id === 'yours' ? undefined : { kind: 'team', teamId: id });
    const footer = notice || more ? <>
        {notice ? <Item title={notice} detail={retry ? t('common.retry') : undefined} onPress={retry} showChevron={false} /> : null}
        {more ? <Item title={t('common.loadMore')} onPress={more} showChevron={false} /> : null}
    </> : undefined;
    if (props.presentation === 'flow') return <HappierField label={label} theme={projectPluginUiTheme(theme)}>
        <ValueFieldSelect testID={props.testID} label={label} disabled={props.disabled} items={choices}
            selectedId={selectedId} onOpenChange={onOpenChange} onSelect={onSelect} fill footer={footer} />
    </HappierField>;
    if (props.presentation === 'fact') {
        const chosen = choices.find(choice => choice.id === selectedId);
        // A Team this person can't create for, or one still being read, has no name here yet.
        const name = chosen?.title ?? t('crews.fromYourTeam');
        return <DropdownMenu testID={props.testID} open={open && props.disabled !== true} onOpenChange={onOpenChange}
            items={choices.map(choice => choice.id === 'yours'
                ? { id: choice.id, testID: `${props.testID}:${choice.id}`, title: choice.title, subtitle: t('crews.ownerOnlyYou'),
                    icon: <Icon name="user-circle" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />, checked: selectedId === choice.id }
                : { id: choice.id, testID: `${props.testID}:${choice.id}`, title: choice.title, category: t('crews.ownerTeams'),
                    subtitle: t('crews.ownerEveryone', { name: choice.title }), checked: selectedId === choice.id,
                    icon: <Avatar id={choice.id} monogram={choice.title} square size={ICON_SIZE.md}
                        imageUrl={choice.logo?.url ?? null} thumbhash={choice.logo?.thumbhash ?? null} /> })}
            selectedId={selectedId} onSelect={onSelect} search={false} showCategoryTitles matchTriggerWidth={false}
            placement="bottom" popoverAnchorAlign="start" popoverPhonePresentation="sheet" popoverAccessibilityLabel={props.question ?? label}
            footer={footer} footerNote={{ text: t('crews.ownerFixed') }}
            trigger={({ toggle, open: expanded }) => <HappierPressable testID={`${props.testID}.trigger`} accessibilityRole="button"
                expanded={expanded} hasPopup="menu" disabled={props.disabled} accessibilityLabel={joinHappierFacts(label, name)} onPress={toggle} hitSlop={4}
                style={state => [styles.fact, state.pressed ? { opacity: motionTokens.press.opacity } : null,
                    focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}>
                <Icon name={chosen?.id === 'yours' ? 'user-circle' : 'users'} size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
                <Text variant="meta" emphasis="medium" style={styles.factName}>{name}</Text>
                {props.disabled ? null : <Icon name={expanded ? 'caret-up' : 'caret-down'} size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />}
            </HappierPressable>} />;
    }
    return <ItemGroup>
        <DropdownMenu
            testID={props.testID}
            open={open && props.disabled !== true}
            onOpenChange={onOpenChange}
            items={choices.map(choice => ({ ...choice, testID: `${props.testID}:${choice.id}` }))}
            selectedId={selectedId}
            onSelect={onSelect}
            variant="selectable"
            rowKind="item"
            footer={footer}
            itemTrigger={{ title: label, itemProps: { testID: `${props.testID}.trigger`, disabled: props.disabled,
                accessibilityLabel: `${label}: ${choices.find(choice => choice.id === selectedId)?.title ?? ''}` } }}
        />
    </ItemGroup>;
}

const styles = StyleSheet.create(theme => ({
    // A finger's room above and below, taken back from the facts line so the line keeps its height.
    fact: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, paddingVertical: theme.space.s8, marginVertical: -theme.space.s8,
        borderRadius: theme.borderRadius.md },
    factName: { color: theme.colors.text.primary },
}));
