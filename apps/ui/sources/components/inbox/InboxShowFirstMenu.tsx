import * as React from 'react';
import { Platform } from 'react-native';

import { ActionListMenu, ActionListSection } from '@/components/ui/lists/ActionListSection';
import { CollectionColumnsMenuTrigger } from '@/components/ui/lists/collection/CollectionColumnsMenu';
import { useSettingMutable } from '@/sync/domains/state/storage';
import { t } from '@/text';

/** What Needs you reads first, saved for the person: everything that shows the same questions follows it. */
export function InboxShowFirstMenu(props: Readonly<{ phone: boolean }>): React.ReactElement {
    const [order, setOrder] = useSettingMutable('inboxShowFirst');
    const label = t('sessionsList.viewOptions');
    return (
        <CollectionColumnsMenuTrigger testID="inbox.view-menu" iconName="sliders-horizontal"
            label={label} phoneSheet={props.phone} autoFocusOnOpen={Platform.OS === 'web'}>
            <ActionListMenu label={label}>
                <ActionListSection title={t('inbox.work.showFirst.title')} actions={([
                    ['holding_up_work', t('inbox.work.showFirst.holdingUpWork')],
                    ['oldest', t('inbox.work.showFirst.oldest')],
                ] as const).map(([id, label]) => ({
                    id, testID: `inbox.view-menu:${id}`, label, selected: order === id, singleChoice: true,
                    onPress: () => setOrder(id),
                }))} />
            </ActionListMenu>
        </CollectionColumnsMenuTrigger>
    );
}
