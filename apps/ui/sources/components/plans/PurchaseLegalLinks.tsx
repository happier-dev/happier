import * as React from 'react';
import { Platform } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { openExternalUrl } from '@/utils/url/openExternalUrl';

const PRIVACY_URL = 'https://docs.happier.dev/legal/privacy';
const TERMS_OF_SALE_URL = 'https://docs.happier.dev/legal/terms-of-sale';
/** Apple's standard licence agreement, which governs App Store purchases (Guideline 3.1.2). */
const APPLE_EULA_URL = 'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/';

/**
 * "Privacy Policy · Terms of Use" beside a purchase. On iOS the terms are Apple's standard EULA;
 * elsewhere our Terms of Sale. Inline text runs, so they take the muted fine print they sit in.
 */
export function PurchaseLegalLinks(): React.ReactElement {
    const ios = Platform.OS === 'ios';
    return (
        <>
            <Text style={styles.link} accessibilityRole="link" testID="purchase-legal-privacy" onPress={() => void openExternalUrl(PRIVACY_URL)}>
                {t('settings.privacyPolicy')}
            </Text>
            {' · '}
            <Text
                style={styles.link}
                accessibilityRole="link"
                testID="purchase-legal-terms"
                onPress={() => void openExternalUrl(ios ? APPLE_EULA_URL : TERMS_OF_SALE_URL)}
            >
                {ios ? t('planSurface.termsOfUseEula') : t('planSurface.termsOfUse')}
            </Text>
        </>
    );
}

const styles = StyleSheet.create((theme) => ({
    link: {
        color: theme.colors.text.secondary,
        textDecorationLine: 'underline',
    },
}));
