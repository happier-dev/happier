import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SelectionCheckGlyph } from '@/components/ui/selection/SelectionCheckGlyph';
import { Text } from '@/components/ui/text/Text';

/** Something that counts or doesn't, with its own words at the end. */
export const CheckRow = React.memo(function CheckRow({ testID, title, detail, checked, disabled, onChange, children }: Readonly<{
    testID: string;
    title: string;
    detail?: string | null;
    checked: boolean;
    disabled?: boolean;
    onChange: (checked: boolean) => void;
    children?: React.ReactNode;
}>) {
    return (
        <View style={styles.row}>
            <Pressable testID={testID} accessibilityRole="checkbox" accessibilityState={{ checked, disabled }} accessibilityLabel={title} disabled={disabled} onPress={() => onChange(!checked)} style={styles.main}>
                <SelectionCheckGlyph state={checked ? 'checked' : 'unchecked'} />
                <View style={styles.words}>
                    <Text variant="body" emphasis="medium" style={styles.title}>{title}</Text>
                    {detail ? <Text variant="meta" style={styles.detail}>{detail}</Text> : null}
                </View>
            </Pressable>
            {checked ? children : null}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s12, minHeight: 44, paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s4, borderRadius: theme.borderRadius.md, backgroundColor: theme.colors.surface.inset },
    main: { flexGrow: 1, flexShrink: 1, flexBasis: 160, flexDirection: 'row', alignItems: 'center', gap: theme.space.s10, minHeight: 36 },
    words: { flex: 1, minWidth: 0 },
    title: { color: theme.colors.text.primary },
    detail: { color: theme.colors.text.secondary },
}));
