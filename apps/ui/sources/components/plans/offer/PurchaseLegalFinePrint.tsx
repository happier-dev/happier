import * as React from 'react';
import { Platform } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import {
  APPLE_STANDARD_EULA_URL,
  HAPPIER_PRIVACY_POLICY_URL,
  HAPPIER_TERMS_OF_SALE_URL,
} from '@/constants/legalUrls';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';

/**
 * The quiet fine print under a purchase: what the billing does (`lead`), then the Privacy Policy and
 * Happier's terms of sale. A purchase in the iOS app is an App Store purchase, so there Apple's
 * standard EULA follows as well.
 */
export function PurchaseLegalFinePrint(
  props: Readonly<{ lead?: string | null; align?: 'start' | 'center' }>,
) {
  return (
    <Text
      style={[styles.text, props.align === 'center' ? styles.center : null]}
      testID="purchase-legal-fine-print"
    >
      {props.lead ? `${props.lead} ` : null}
      <Text
        style={styles.link}
        accessibilityRole="link"
        onPress={() => void requestOpenExternalUrl(HAPPIER_PRIVACY_POLICY_URL)}
        testID="purchase-legal-privacy"
      >
        {t('planSurface.legalPrivacy')}
      </Text>
      {' · '}
      <Text
        style={styles.link}
        accessibilityRole="link"
        onPress={() => void requestOpenExternalUrl(HAPPIER_TERMS_OF_SALE_URL)}
        testID="purchase-legal-terms"
      >
        {t('planSurface.legalTerms')}
      </Text>
      {Platform.OS === 'ios' ? (
        <>
          {' · '}
          <Text
            style={styles.link}
            accessibilityRole="link"
            onPress={() => void requestOpenExternalUrl(APPLE_STANDARD_EULA_URL)}
            testID="purchase-legal-apple-eula"
          >
            {t('planSurface.legalTermsEula')}
          </Text>
        </>
      ) : null}
    </Text>
  );
}

const styles = StyleSheet.create((theme) => ({
  text: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
  },
  center: {
    textAlign: 'center',
  },
  link: {
    textDecorationLine: 'underline',
  },
}));
