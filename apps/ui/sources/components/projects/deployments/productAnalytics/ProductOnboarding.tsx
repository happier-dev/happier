import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { TelemetryCard } from '../TelemetryCard';
import {
  ProductEventsSnippet,
  type ProductEventsEndpoint,
} from './ProductEventsSnippet';

/**
 * `waiting_for_first_data` (BRIEF §9): one promise, the snippet itself, a listening line and three short value lines.
 * The first event arrives by the collector's push and the tab becomes the overview; nothing here polls.
 */
export function ProductOnboarding(
  props: Readonly<{
    machine: string;
    endpoint: ProductEventsEndpoint;
    redeployRequired: boolean;
    testID: string;
  }>,
) {
  const { theme } = useUnistyles();
  return (
    <View style={styles.body} testID={props.testID}>
      <Icon
        name="chart-line"
        size={ICON_SIZE.lg}
        color={theme.colors.text.primary}
      />
      <Text variant="title" style={styles.ink}>
        {t('deploymentTelemetry.product.onboarding.title')}
      </Text>
      <Text variant="reading" style={styles.quiet}>
        {t('deploymentTelemetry.product.onboarding.promise', {
          machine: props.machine,
        })}
      </Text>
      {/* The code is the one thing to take away, so it alone stands on a card (lab onboarding). */}
      <TelemetryCard testID={`${props.testID}.code`} title={null} inGrid>
        {/* A card without a title leaves its top inset to its body. */}
        <View style={styles.code}>
          <ProductEventsSnippet
            endpoint={props.endpoint}
            testID={`${props.testID}.snippet`}
          />
        </View>
      </TelemetryCard>
      <View style={styles.listening} testID={`${props.testID}.listening`}>
        <View style={styles.dot} />
        <Text variant="meta" style={styles.quiet}>
          {props.redeployRequired
            ? `${t('deploymentTelemetry.recording.waiting')} ${t('deploymentTelemetry.recording.nextDeploy')}`
            : t('deploymentTelemetry.product.onboarding.listening', {
                machine: props.machine,
              })}
        </Text>
      </View>
      {/* Three short value lines in place of a tutorial, side by side under one hairline (lab onboarding). */}
      <View style={styles.values}>
        {(['deploys', 'private', 'agents'] as const).map((id) => (
          <Text key={id} variant="meta" style={[styles.quiet, styles.value]}>
            {t(`deploymentTelemetry.product.onboarding.values.${id}`)}
          </Text>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: {
    gap: theme.space.s16,
    paddingVertical: theme.space.s16,
    marginHorizontal: PAGE_LIST_METRICS.sheetInsetPx,
    maxWidth: 720,
  },
  ink: { color: theme.colors.text.primary },
  quiet: { color: theme.colors.text.secondary },
  code: { paddingTop: theme.space.s16 },
  listening: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: theme.colors.state.success.foreground,
  },
  values: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.space.s16,
    paddingTop: theme.space.s12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.divider,
  },
  // Three columns on a wide card; each takes the full line once the card is too narrow for three.
  value: { flexGrow: 1, flexBasis: 180, flexShrink: 1, minWidth: 0 },
}));
