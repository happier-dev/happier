import * as React from 'react';
import { StyleSheet as RNStyleSheet, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HappierChoiceField,
  HappierField,
  HappierForm,
} from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { MENU_ROW_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import { Text } from '@/components/ui/text/Text';
import { ModalBackButton } from '@/modal/components/card/ModalBackButton';
import { t } from '@/text';

import type { CloudWhereChoice } from './remoteWorkspacePlacementPresentation';

/** A pushed step's head inside the Where picker: Back, the cloud's mark and the step's title. */
export function CloudWhereStepHeader(
  props: Readonly<{ cloud: CloudWhereChoice; title: string; onBack: () => void }>,
): React.ReactElement {
  return (
    <View style={styles.header}>
      <ModalBackButton
        testID="new-session-where-cloud-back"
        size={ICON_SIZE.sm}
        accessibilityLabel={t('common.back')}
        onPress={props.onBack}
      />
      {props.cloud.mark ?? null}
      <Text variant="label" emphasis="semiBold" accessibilityRole="header" numberOfLines={1} style={styles.title}>
        {props.title}
      </Text>
    </View>
  );
}

/**
 * Step 2 of the Where picker for an Agent's cloud (providers-gaps r4 cl-step): Back and the cloud's name on top, the
 * Machine that starts it and that Machine's readiness, the environment, then who pays. The Machine field opens the
 * ordinary Machine list as its own step; choosing there keeps the cloud selected.
 */
export function CloudWhereStep(
  props: Readonly<{
    cloud: CloudWhereChoice;
    onBack: () => void;
    onChooseController: () => void;
  }>,
): React.ReactElement {
  const { theme } = useUnistyles();
  const fieldTheme = usePluginUiTheme(theme);
  const { cloud } = props;
  return (
    <View testID="new-session-where-cloud-step">
      <CloudWhereStepHeader cloud={cloud} title={cloud.title} onBack={props.onBack} />
      {/* A sheet-like step: every field stands under its label across the popover. */}
      <HappierForm stacked style={styles.body}>
        <View style={styles.group}>
          <HappierField
            label={t('newSession.cloudWhere.startedFrom')}
            theme={fieldTheme}
            required
          >
            <HappierChoiceField
              label={t('newSession.cloudWhere.startedFrom')}
              theme={fieldTheme}
              triggerTestID="new-session-where-cloud-controller"
              options={[]}
              value={undefined}
              onChange={() => {}}
              reading={cloud.controllerName ?? undefined}
              placeholder={t('newSession.cloudWhere.controllerRequired')}
              leading={
                <Icon
                  name={cloud.homeController?.selected ? 'cloud' : 'desktop'}
                  size={ICON_SIZE.sm}
                  color={theme.colors.text.secondary}
                />
              }
              onOpen={props.onChooseController}
            />
          </HappierField>
          {cloud.readiness}
        </View>
        {cloud.environment}
      </HappierForm>
      {cloud.payerLabel ? (
        <View style={styles.footer} testID="new-session-where-cloud-payer">
          <View style={styles.footerIcon}>
            <Icon
              name="cloud"
              size={ICON_SIZE.xs}
              color={theme.colors.text.secondary}
            />
          </View>
          <Text variant="meta" style={styles.footerText}>
            {cloud.payerLabel}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    columnGap: theme.space.s8,
    paddingLeft: theme.space.s6,
    paddingRight: MENU_ROW_METRICS.paddingHorizontalPx,
    paddingVertical: theme.space.s10,
    borderBottomWidth: RNStyleSheet.hairlineWidth || 1,
    borderBottomColor: theme.colors.border.subtle,
  },
  title: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.text.primary,
  },
  body: {
    paddingHorizontal: MENU_ROW_METRICS.paddingHorizontalPx,
    paddingTop: theme.space.s14,
    paddingBottom: theme.space.s16,
    rowGap: theme.space.s16,
  },
  group: {
    rowGap: theme.space.s8,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    columnGap: theme.space.s8,
    paddingHorizontal: MENU_ROW_METRICS.paddingHorizontalPx,
    paddingTop: theme.space.s12,
    paddingBottom: theme.space.s14,
    borderTopWidth: RNStyleSheet.hairlineWidth || 1,
    borderTopColor: theme.colors.border.subtle,
  },
  footerIcon: {
    height: 18,
    justifyContent: 'center',
  },
  footerText: {
    flex: 1,
    color: theme.colors.text.secondary,
  },
}));
