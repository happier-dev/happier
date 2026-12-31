import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { shadowLevelStyle } from '@/shadowElevation';
import { t } from '@/text';

/** Long enough to read one sentence twice; what it says also stands where it counts. */
const SHOWN_MS = 4500;

/** Over the field for a moment: what was just said or changed, and from when it counts. */
export function ExperimentTold(props: Readonly<{ text: string; onClose: () => void }>) {
    const { text, onClose } = props;
    const { theme } = useUnistyles();
    const close = React.useRef(onClose);
    close.current = onClose;
    React.useEffect(() => {
        const timer = setTimeout(() => close.current(), SHOWN_MS);
        return () => clearTimeout(timer);
    }, [text]);
    return (
        <View testID="experiment-told" accessibilityLiveRegion="polite" style={styles.root}>
            <Icon name="check-circle" size={ICON_SIZE.sm} color={theme.colors.state.success.foreground} />
            <Text variant="body" style={styles.words}>{text}</Text>
            <IconButton testID="experiment-told-close" iconName="x" variant="plain" accessibilityLabel={t('common.close')} onPress={onClose} />
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: {
        flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, maxWidth: '100%', paddingVertical: theme.space.s4, paddingLeft: theme.space.s12, paddingRight: theme.space.s4,
        borderRadius: theme.borderRadius.lg, borderWidth: 1, borderColor: theme.colors.border.modal, backgroundColor: theme.colors.edge.floatingFill, ...shadowLevelStyle(theme.colors.shadowLevels[6]),
    },
    words: { flexShrink: 1 },
}));
