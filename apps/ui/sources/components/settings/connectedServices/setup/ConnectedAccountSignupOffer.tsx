import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { PluginConnectedAccountAuthenticationV2 } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { usePlanSurfaceVisibility } from '@/components/settings/plans/usePlanSurfaceVisibility';
import {
  readProviderOfferPlatformMode,
  useProviderOffers,
} from '@/hooks/server/useProviderOffers';
import { openExternalUrlWithFeedback } from '@/hooks/ui/useOpenExternalUrl';
import { useSetting } from '@/sync/store/settingsReadHooks';
import {
  findServiceOffer,
  readServiceSignupUrl,
  resolveSignupLink,
} from '@/sync/domains/providerOffers/signupLink';
import { t } from '@/text';

/**
 * The Connect sheet's last body block (lab arConnect, C3): "No account yet?" and the service's sign-up
 * link. A referral link says so and offers the plain page; a promo shows its benefit; with referral
 * links off it is the plugin's own sign-up page. Cloud only: a self-hosted server shows nothing here.
 */
export const ConnectedAccountSignupOffer = React.memo(
  function ConnectedAccountSignupOffer(
    props: Readonly<{
      service: Readonly<{ pluginId: string; localId: string }>;
      authentication: Pick<
        PluginConnectedAccountAuthenticationV2,
        'modes'
      > | null;
      /** The brand ("Railway"), as the sheet's title names it. */
      serviceName: string;
    }>,
  ) {
    const { theme } = useUnistyles();
    const { cloudPlans } = usePlanSurfaceVisibility();
    const signupUrl = readServiceSignupUrl(props.authentication);
    const offers = useProviderOffers(cloudPlans && signupUrl !== null);
    const showReferralLinks = useSetting('showReferralLinks');
    if (!cloudPlans || signupUrl === null) return null;
    // The block waits for the first answer instead of switching from the plain link to a referral one.
    if (offers.status === 'loading') return null;
    const link = resolveSignupLink({
      offer: findServiceOffer(offers.offers, props.service),
      signupUrl,
      showReferralLinks,
      platformMode: readProviderOfferPlatformMode(),
    });
    if (!link) return null;
    const plainUrl = link.kind === 'referral' ? link.plainUrl : null;
    const testID = 'connect-sheet:signup';
    return (
      <View style={styles.block} testID={testID}>
        <Text variant="label" emphasis="medium" style={styles.title} accessibilityRole="header">
          {t('connectedServicesSetup.signupQuestion')}
        </Text>
        <View style={styles.createRow}>
          <RoundButton
            size="small"
            display="secondary"
            title={t('connectedServicesSetup.signupCreate', {
              service: props.serviceName,
            })}
            trailing={
              <Icon
                name="arrow-up-right"
                size={14}
                color={theme.colors.text.secondary}
              />
            }
            onPress={() => openExternalUrlWithFeedback(link.url)}
            testID={`${testID}:create`}
          />
          {link.kind !== 'plain' && link.benefit ? (
            <Text
              variant="body"
              style={styles.benefit}
              testID={`${testID}:benefit`}
            >
              {link.benefit}
            </Text>
          ) : null}
        </View>
        {link.kind === 'referral' ? (
          // One sentence: the plain-page link runs on after the disclosure and wraps with it.
          <Text variant="meta" style={styles.disclosure} testID={`${testID}:disclosure`}>
            {t('connectedServicesSetup.signupDisclosure')}
            {plainUrl ? (
              <>
                {' '}
                <Text
                  variant="meta"
                  emphasis="medium"
                  style={styles.plainLink}
                  accessibilityRole="link"
                  onPress={() => openExternalUrlWithFeedback(plainUrl)}
                  testID={`${testID}:plain`}
                >
                  {t('connectedServicesSetup.signupWithoutReferral')}
                </Text>
              </>
            ) : null}
          </Text>
        ) : null}
      </View>
    );
  },
);

const styles = StyleSheet.create((theme) => ({
  // One full-bleed hairline (the sheet's own separator) with the footer's 24 on both sides of it.
  block: {
    marginTop: theme.space.s24 - theme.space.s16,
    marginHorizontal: -theme.space.s24,
    paddingHorizontal: theme.space.s24,
    paddingTop: theme.space.s24,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.default,
    gap: theme.space.s8,
  },
  createRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: theme.space.s12,
    rowGap: theme.space.s8,
  },
  title: {
    color: theme.colors.text.primary,
  },
  benefit: {
    color: theme.colors.text.primary,
    flexShrink: 1,
  },
  disclosure: {
    color: theme.colors.text.secondary,
  },
  plainLink: {
    color: theme.colors.text.primary,
    textDecorationLine: 'underline',
  },
}));
