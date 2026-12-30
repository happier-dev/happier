import * as React from 'react';

import { ActionListSection } from '@/components/ui/lists/ActionListSection';
import { CollectionColumnsMenuTrigger } from '@/components/ui/lists/collection/CollectionColumnsMenu';
import { useSettingMutable } from '@/sync/domains/state/storage';
import { t } from '@/text';

/** What Needs you reads first, saved for the person: everything that shows the same questions follows it. */
export function InboxShowFirstMenu(props: Readonly<{ phone: boolean }>): React.ReactElement {
    const [order, setOrder] = useSettingMutable('inboxShowFirst');
    return (
        <CollectionColumnsMenuTrigger testID="inbox.view-menu" iconName="sliders-horizontal"
            label={t('sessionsList.viewOptions')} phoneSheet={props.phone}>
            <ActionListSection title={t('inbox.work.showFirst.title')} actions={([
                ['holding_up_work', t('inbox.work.showFirst.holdingUpWork')],
                ['oldest', t('inbox.work.showFirst.oldest')],
            ] as const).map(([id, label]) => ({
                id, testID: `inbox.view-menu:${id}`, label, selected: order === id, singleChoice: true,
                onPress: () => setOrder(id),
            }))} />
        </CollectionColumnsMenuTrigger>
    );
}
