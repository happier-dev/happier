import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

/** One plain sentence under a page's head that holds for the whole page, on a quiet band at the page's text edges. */
export function PageNoteBand(props: Readonly<{ children: string; testID?: string }>) {
    return <ItemGroup surface="none">
        <View style={styles.band}>
            <Text testID={props.testID} style={styles.text}>{props.children}</Text>
        </View>
    </ItemGroup>;
}

const styles = StyleSheet.create((theme) => ({
    band: {
        paddingHorizontal: theme.space.s16,
        paddingVertical: theme.space.s10,
        borderRadius: 12,
        backgroundColor: theme.colors.surface.inset,
    },
    text: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
}));
