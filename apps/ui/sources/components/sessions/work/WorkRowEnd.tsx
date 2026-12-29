import * as React from 'react';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { t } from '@/text';

import type { WorkItem } from './workProjection';

export type WorkRowAction = DropdownMenuItem & Readonly<{ onSelect: () => void }>;

/** The end of a Work row: "…" with what can be done to this one. What an entry holds and what goes on stands under it. */
export function WorkRowEnd(props: Readonly<{ item: WorkItem; actions: readonly WorkRowAction[]; onOpen: () => void }>) {
    const { item } = props;
    const [open, setOpen] = React.useState(false);
    const actions: readonly WorkRowAction[] = [
        { id: 'open', testID: `session-work-open:${item.key}`, title: t('common.open'), onSelect: props.onOpen }, ...props.actions,
    ];
    return (
        <DropdownMenu
            open={open}
            onOpenChange={setOpen}
            matchTriggerWidth={false}
            selectedId={null}
            items={actions}
            onSelect={id => { setOpen(false); actions.find(action => action.id === id)?.onSelect(); }}
            trigger={({ toggle }) => <IconButton testID={`session-work-more:${item.key}`} iconName="dots-three" variant="plain"
                accessibilityLabel={t('common.moreActions')} onPress={toggle} />}
        />
    );
}
