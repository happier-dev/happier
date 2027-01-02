import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

const TILE_PX = 34;
/** The height of a one-line row without a picture, for the rows that stand there while the answers load. */
export const CHOICE_ROW_PX = 44;

/** One kind of thing a check can look at. Its title and its rows' pictures stand on the edge of the search field above. */
export function CheckSourceGroup({ title, testID, children }: Readonly<{ title?: string; testID?: string; children: React.ReactNode }>) {
    return <ListPresentationProvider value="grouped" pageInsets="contained">
        <ItemGroup title={title} header={title ? 'section' : 'none'} surface="none" headerStyle={styles.header} constrainToContentWidth={false} testID={testID}>{children}</ItemGroup>
    </ListPresentationProvider>;
}

/** What connected services tell about and what plugins can read, as one group. It stays mounted while nothing is `shown`, so its rows keep what they read. */
export function CheckServiceGroup({ shown, children }: Readonly<{ shown: boolean; children: React.ReactNode }>) {
    return <View style={shown ? undefined : styles.nothingShown}>
        <CheckSourceGroup title={shown ? t('projects.deployments.monitoring.metric.pickServices') : undefined} testID={shown ? 'check-number.services' : undefined}>{children}</CheckSourceGroup>
    </View>;
}

/** One thing to look at: what it is, where it comes from and what it says now. `below` tells how reading it goes. */
export function CheckSourceRow({ testID, icon, title, titleLines, subtitle, value, below, onPress }: Readonly<{
    testID: string;
    /** What kind of thing it is; left out where the rows are the answers to one question. */
    icon?: React.ComponentProps<typeof Icon>['name'];
    title: string;
    /** `1` for what can be very long, a statement: it ends in an ellipsis. */
    titleLines?: 1;
    subtitle?: string;
    value?: string;
    below?: React.ReactNode;
    onPress: () => void;
}>) {
    const { theme } = useUnistyles();
    return <Item testID={testID} title={title} titleStyle={styles.title} titleLines={titleLines} subtitle={subtitle} subtitleLines={0} showChevron={false} showDivider={false}
        iconBoxSize={TILE_PX} icon={icon && <View style={styles.tile}><Icon name={icon} size={ICON_SIZE.sm} color={theme.colors.text.secondary} /></View>}
        detail={value} detailStyle={styles.value}
        bottomElement={below} bottomElementInset="text" bottomElementOutsidePressable onPress={onPress} />;
}

const styles = StyleSheet.create(theme => ({
    nothingShown: { display: 'none' },
    header: { paddingTop: theme.space.s8, paddingHorizontal: 0 },
    title: { ...Typography.default('semiBold') },
    value: { ...Typography.default('semiBold'), color: theme.colors.text.primary },
    tile: { width: TILE_PX, height: TILE_PX, borderRadius: theme.borderRadius.md, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.surface.inset },
}));
