import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

/** In somebody else's Session, instead of a message field that can't send: reading is fine, words go to the person. */
export function SessionReadAlongFooter(props: Readonly<{ name: string; onWrite: () => void }>) {
    const { theme } = useUnistyles();
    return <View testID="session:read-along" style={styles.readAlong}>
        <View style={styles.readAlongLine}>
            <Icon name="eye" size={18} color={theme.colors.text.secondary} />
            <Text variant="body" style={styles.readAlongWords}>
                <Text variant="body" emphasis="semiBold">{t('sessionWork.cameBack.person.readAlong')}</Text>{' '}
                <Text variant="body" style={styles.quiet}>{t('sessionWork.cameBack.person.goesTo', { name: props.name })}</Text>
            </Text>
        </View>
        <RoundButton testID="session:read-along-write" size="small" display="secondary" title={t('sessionWork.cameBack.person.writeTo', { name: props.name })} onPress={props.onWrite} />
    </View>;
}

const styles = StyleSheet.create(theme => ({
    readAlong: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, paddingVertical: 14, paddingHorizontal: 18, borderRadius: 16, backgroundColor: theme.colors.surface.inset },
    readAlongLine: { flexGrow: 1, flexShrink: 1, flexBasis: 220, flexDirection: 'row', alignItems: 'center', gap: 12 },
    readAlongWords: { flex: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.secondary },
}));
