import * as React from 'react';

import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { Item } from '@/components/ui/lists/Item';
import { t } from '@/text';

import { useArtifactOwnerChoices, type ArtifactTeamOwner } from './useArtifactOwnerChoices';

export function ArtifactCreateOwnerField(props: Readonly<{
    serverId: string | null;
    owner: ArtifactTeamOwner | undefined;
    onChange: (owner: ArtifactTeamOwner | undefined) => void;
    testID: string;
    disabled?: boolean;
}>) {
    const [opened, setOpened] = React.useState(false);
    const { choices, notice, more, retry } = useArtifactOwnerChoices(props.serverId, opened || props.owner !== undefined);
    return <ValueFieldSelect
        testID={props.testID}
        label={t('teams.role.owner')}
        disabled={props.disabled}
        items={choices}
        selectedId={props.owner?.teamId ?? 'yours'}
        onOpenChange={open => { if (open) setOpened(true); }}
        onSelect={id => props.onChange(id === 'yours' ? undefined : { kind: 'team', teamId: id })}
        fill
        footer={notice || more ? <>
            {notice ? <Item title={notice} detail={retry ? t('common.retry') : undefined} onPress={retry} showChevron={false} /> : null}
            {more ? <Item title={t('common.loadMore')} onPress={more} showChevron={false} /> : null}
        </> : undefined}
    />;
}
