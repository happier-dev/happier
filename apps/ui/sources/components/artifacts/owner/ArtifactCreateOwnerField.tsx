import * as React from 'react';

import { HappierField } from '@happier-dev/plugin-ui/presentation';
import { useUnistyles } from 'react-native-unistyles';

import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { t } from '@/text';

import { useArtifactOwnerChoices, type ArtifactTeamOwner } from './useArtifactOwnerChoices';

/** Who a new item belongs to: its own section on a page, a labelled field in a flow sheet. */
export function ArtifactCreateOwnerField(props: Readonly<{
    serverId: string | null;
    owner: ArtifactTeamOwner | undefined;
    onChange: (owner: ArtifactTeamOwner | undefined) => void;
    testID: string;
    disabled?: boolean;
    presentation?: 'section' | 'flow';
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
