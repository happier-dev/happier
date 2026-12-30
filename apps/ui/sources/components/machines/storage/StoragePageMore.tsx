import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { t } from '@/text';

export function StoragePageMore(props: Readonly<{ onPress: () => void }>) {
    return (
        <View style={styles.row}>
            <TextLinkButton testID="machine-storage-page-more" label={t('machineStorage.page.more')} onPress={props.onPress} tone="strong" />
        </View>
    );
}

const styles = StyleSheet.create(() => ({
    row: {
        paddingHorizontal: 16,
        paddingVertical: 12,
    },
}));
