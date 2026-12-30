import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';
import { HappierPressable, type HappierStyleProp } from '@happier-dev/plugin-ui/presentation';

import { Icon } from '@/components/ui/icons/Icon';
import { useWorkTheme } from '@/components/work/workTheme';
import { t } from '@/text';

/** The check of one card or row of work: filled in ink while it is chosen. */
export function WorkCheck(props: Readonly<{
    checked: boolean; name: string; onPress: () => void; testID: string; size?: 18 | 20; onFocusChange?: (focused: boolean) => void;
}>) {
    const theme = useWorkTheme();
    const size = props.size ?? 20;
    return (
        <HappierPressable accessibilityRole="checkbox" accessibilityState={{ checked: props.checked }} accessibilityLabel={t('stepIn.selectNamed', { name: props.name })}
            onPress={props.onPress} onFocusChange={props.onFocusChange} testID={props.testID} hitSlop={9} style={[styles.check, { width: size, height: size }, props.checked ? styles.checked : null] as HappierStyleProp}>
            {props.checked ? <Icon name="check" size={12} color={theme.colors.surface} /> : null}
        </HappierPressable>
    );
}

const styles = StyleSheet.create((theme) => ({
    check: {
        borderRadius: 6, borderCurve: 'continuous', alignItems: 'center', justifyContent: 'center',
        borderWidth: 1.5, borderColor: theme.colors.text.tertiary, backgroundColor: theme.colors.surface.base,
    },
    checked: { borderColor: theme.colors.text.primary, backgroundColor: theme.colors.text.primary },
}));
