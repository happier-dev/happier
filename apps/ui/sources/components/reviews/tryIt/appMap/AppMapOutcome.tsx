import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { RouteBarTitle } from '@/components/ui/layout/RouteBarTitle';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PageContentColumn } from '@/components/ui/lists/PageContentColumn';
import type { FilePreviewSource } from '@/components/ui/media/useFilePreviewSource';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { AppMapPicture } from './AppMapPicture';

const FAN = { phone: { count: 3, width: 150 }, wide: { count: 5, width: 210 } } as const;
const FAN_DEGREES = 4;

/** How it ended: written, waiting in a pull request, or nothing found. */
export function AppMapOutcome(props: Readonly<{
    title: string;
    headline: string;
    line: string;
    pictures: readonly FilePreviewSource[];
    action?: Readonly<{ title: string; onPress: () => void }>;
    testID: string;
}>) {
    const { action, headline, line, pictures, testID, title } = props;
    const phone = useDeviceType() === 'phone';
    const { count, width } = FAN[phone ? 'phone' : 'wide'];
    const fan = pictures.slice(0, count);
    return <>
        <RouteBarTitle title={title} />
        <ItemList pageColumn="wide" testID={testID}>
            <PageHeader title={title} testID="app-map:header" />
            <PageContentColumn style={styles.column}>
                {fan.length > 0 ? <View style={styles.fan} aria-hidden>{fan.map((source, index) => {
                    const off = index - (fan.length - 1) / 2;
                    return <View key={source.kind === 'resource' ? source.id : index} style={[styles.picture, { width, marginHorizontal: -width * 0.16, transform: [{ rotate: `${off * FAN_DEGREES}deg` }, { translateY: off * off * 5 }] }]}>
                        <AppMapPicture source={source} size="tile" /></View>;
                })}</View> : null}
                <Text variant="title" accessibilityRole="header" aria-level={2} style={styles.headline} testID={`${testID}:headline`}>{headline}</Text>
                <Text variant="lead" style={styles.line}>{line}</Text>
                {action ? <View style={styles.action}><RoundButton testID={`${testID}:open`} title={action.title} onPress={action.onPress} /></View> : null}
            </PageContentColumn>
        </ItemList>
    </>;
}

const styles = StyleSheet.create(theme => ({
    column: { alignItems: 'center', gap: theme.space.s8, paddingTop: theme.space.s48, paddingHorizontal: HAPPIER_PAGE_METRICS.pageTextInsetPx },
    fan: { flexDirection: 'row', justifyContent: 'center', marginBottom: theme.space.s32 },
    picture: { borderRadius: 12, boxShadow: theme.colors.shadowLevels[5].boxShadow },
    headline: { textAlign: 'center', color: theme.colors.text.primary },
    line: { textAlign: 'center', maxWidth: 460, color: theme.colors.text.secondary },
    action: { marginTop: theme.space.s12 },
}));
