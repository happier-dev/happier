import * as React from 'react';
import { useRouter } from 'expo-router';
import { useUnistyles } from 'react-native-unistyles';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { ActionListSection } from '@/components/ui/lists/ActionListSection';
import { t } from '@/text';
import { useUpdatesContentModel } from '@/updates/useUpdatesContentModel';

import { UpdatesContent } from './UpdatesContent';
import { UPDATES_ROUTE } from './updatesRoute';

/** Mounted only while the popover is open: the detail model never runs behind a closed pill. */
export const UpdatesPopoverContent = React.memo(function UpdatesPopoverContent(props: Readonly<{ close: () => void }>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const model = useUpdatesContentModel();
    const openScreen = React.useCallback(() => {
        props.close();
        router.push(UPDATES_ROUTE);
    }, [props, router]);
    return (
        <>
            <UpdatesContent model={model} presentation="popover" />
            {/* The footer link to the full list, a menu row like the rest of the popover. */}
            <ActionListSection
                separatorAbove
                actions={[{
                    id: 'open-updates',
                    testID: 'updates.open_full',
                    label: t('updates.action.openUpdates'),
                    icon: <Icon name="arrow-square-out" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />,
                    onPress: openScreen,
                }]}
            />
        </>
    );
});
