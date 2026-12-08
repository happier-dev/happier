import * as React from 'react';
import { useWindowDimensions, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { HappierMetadata } from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { VoiceMarkArt } from '@/components/voice/presence/VoiceMark';
import { Typography } from '@/constants/Typography';
import type { CustomModalInjectedProps } from '@/modal';
import { ModalCloseButton } from '@/modal/components/card/ModalCloseButton';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { t } from '@/text';

import {
  formatHappierVoiceResetDate,
  happierVoiceMinutesLight,
  useHappierVoiceMinutes,
  type HappierVoiceMinutes,
} from './happierVoiceMinutes';

/** The planet and balance use the lab's split layout, stacking on narrower windows. */
const SPLIT_MIN_WINDOW_PX = 760;
const SHEET_WIDTH_PX = 780;

/** Read-only minutes from the active Account's hosted balance. Packs are unavailable in this client. */
export function HappierVoiceMinutesSheet(props: CustomModalInjectedProps) {
  const split = useWindowDimensions().width >= SPLIT_MIN_WINDOW_PX;
  const minutes = useHappierVoiceMinutes(true);
  const chrome = React.useMemo(() => ({
    kind: 'card' as const,
    header: 'none' as const,
    title: t('settingsVoice.pages.dictation.hostedTitle'),
    testID: 'voice-minutes-sheet',
    phonePresentation: 'sheet' as const,
    scrollHost: 'bounded' as const,
    bodyScroll: 'auto' as const,
    dimensions: { width: SHEET_WIDTH_PX, maxHeightRatio: 0.9, size: 'lg' as const },
  }), []);
  useModalCardChrome(props.setChrome, chrome);
  return <HappierVoiceMinutesSheetBody minutes={minutes} split={split} onClose={props.onClose} />;
}

/** The same drawing mounts in the development specimen with authoritative-shaped balance fixtures. */
export function HappierVoiceMinutesSheetBody(props: Readonly<{
  minutes: HappierVoiceMinutes | null;
  split: boolean;
  onClose: () => void;
}>) {
  return (
    <View style={[styles.root, props.split ? styles.rootSplit : null]} testID="voice-minutes-balance">
      <MinutesStage minutes={props.minutes} split={props.split} />
      <View style={[styles.pane, props.split ? styles.paneSplit : null]}>
        <View style={styles.paneHead}>
          <Text style={styles.title} accessibilityRole="header">{t('settingsVoice.pages.dictation.hostedTitle')}</Text>
          <ModalCloseButton onPress={props.onClose} testID="voice-minutes-close" />
        </View>
        <BalancePane minutes={props.minutes} split={props.split} onClose={props.onClose} />
      </View>
    </View>
  );
}

function MinutesStage(
  props: Readonly<{
    minutes: HappierVoiceMinutes | null;
    split: boolean;
  }>,
) {
  const { minutes } = props;
  const identity = [
    minutes
      ? t('settingsVoice.pages.minutes.minLeft', {
          minutes: minutes.leftMinutes,
        })
      : null,
  ]
    .filter((part): part is string => part !== null)
    .join(' · ');
  const tele = minutes
    ? [
        t('settingsVoice.pages.minutes.minutesValue', {
          minutes: minutes.leftMinutes,
        }),
        minutes.monthlyIncludedMinutes > 0
          ? `${minutes.monthlyLeftMinutes} / ${minutes.monthlyIncludedMinutes}`
          : null,
        Number.isFinite(minutes.resetsAtMs)
          ? t('settingsVoice.pages.minutes.resets', {
              date: formatHappierVoiceResetDate(minutes.resetsAtMs),
            })
          : null,
      ]
        .filter((part): part is string => part !== null)
        .join(' · ')
    : null;
  const out = minutes !== null && minutes.leftMinutes === 0;
  return (
    <View
      style={[
        styles.stage,
        props.split ? styles.stageSplit : styles.stageStacked,
      ]}
      testID="voice-minutes-stage"
    >
      <View style={[styles.stageCaption, props.split ? null : styles.stageCaptionStacked]}>
        <Text style={styles.caption}>
          {t('settingsVoice.pages.dictation.hostedTitle')}
        </Text>
      </View>
      <View style={props.split ? styles.planetSplit : styles.planetStacked}>
        <VoiceMarkArt
          pose="ready"
          size={props.split ? 208 : 88}
          light={happierVoiceMinutesLight(minutes)}
          still
        />
      </View>
      <View style={props.split ? styles.identitySplit : styles.identityStacked}>
        <Text style={styles.stageName}>
          {t('settingsVoice.pages.dictation.hostedTitle')}
        </Text>
        {identity ? <Text style={styles.stageFacts}>{identity}</Text> : null}
        {tele ? (
          <Text
            style={[
              styles.stageTele,
              props.split ? styles.stageTeleRule : null,
              out ? styles.attention : null,
            ]}
          >
            {tele}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function BalancePane(
  props: Readonly<{
    minutes: HappierVoiceMinutes | null;
    onClose: () => void;
    split: boolean;
  }>,
) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const minutes = props.minutes;
  const entries = minutes
    ? [
        {
          label: t('settingsVoice.pages.minutes.leftNow'),
          value: t('settingsVoice.pages.minutes.minutesValue', {
            minutes: minutes.leftMinutes,
          }),
          glyph: (
            <Icon
              name="waveform"
              size={14}
              color={theme.colors.text.secondary}
            />
          ),
        },
        ...(minutes.monthlyIncludedMinutes > 0
          ? [
              {
                label: t('settingsVoice.pages.minutes.thisMonth'),
                value: `${minutes.monthlyLeftMinutes} / ${minutes.monthlyIncludedMinutes}`,
                glyph: (
                  <Icon
                    name="calendar"
                    size={14}
                    color={theme.colors.text.secondary}
                  />
                ),
              },
            ]
          : []),
        ...(minutes.packMinutes > 0
          ? [
              {
                label: t('settingsVoice.pages.minutes.thisPack'),
                value: t('settingsVoice.pages.minutes.minutesValue', {
                  minutes: minutes.packMinutes,
                }),
                glyph: (
                  <Icon
                    name="stack"
                    size={14}
                    color={theme.colors.text.secondary}
                  />
                ),
              },
            ]
          : []),
      ]
    : [];
  return (
    <View style={styles.paneBody}>
      <Text style={styles.lede}>
        {t('settingsVoice.pages.minutes.managed')}
      </Text>
      {entries.length > 0 ? (
        <View
          style={[styles.recap, { borderColor: theme.colors.border.default }]}
        >
          <HappierMetadata
            presentation="leaders"
            entries={entries}
            theme={pluginTheme}
            testID="voice-minutes-balance-recap"
          />
        </View>
      ) : null}
      <View style={props.split ? styles.footer : styles.footerStacked}>
        <RoundButton
          testID="voice-minutes-done"
          size="normal"
          title={t('common.close')}
          onPress={props.onClose}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: {
    flexDirection: 'column',
  },
  rootSplit: {
    flexDirection: 'row',
    minHeight: 500,
  },
  stage: {
    backgroundColor: theme.colors.surface.inset,
    paddingHorizontal: theme.space.s20,
    paddingVertical: theme.space.s20,
  },
  stageSplit: {
    width: 320,
    justifyContent: 'space-between',
  },
  stageStacked: {
    minHeight: 132,
  },
  stageCaptionStacked: {
    justifyContent: 'flex-start',
    gap: theme.space.s12,
  },
  stageCaption: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  caption: {
    ...Typography.variant('micro'),
    ...Typography.mono(),
    color: theme.colors.text.secondary,
  },
  planetSplit: {
    alignItems: 'center',
    justifyContent: 'center',
    flex: 1,
    paddingVertical: theme.space.s24,
  },
  planetStacked: {
    position: 'absolute',
    right: theme.space.s24,
    top: theme.space.s20,
  },
  identitySplit: {
    gap: theme.space.s4,
  },
  identityStacked: {
    gap: theme.space.s2,
    marginTop: theme.space.s16,
    paddingRight: 120,
  },
  stageName: {
    ...Typography.variant('heading'),
    color: theme.colors.text.primary,
  },
  stageFacts: {
    ...Typography.variant('meta'),
    ...Typography.mono(),
    color: theme.colors.text.secondary,
  },
  stageTele: {
    ...Typography.variant('meta'),
    ...Typography.mono(),
    color: theme.colors.text.secondary,
  },
  stageTeleRule: {
    marginTop: theme.space.s12,
    paddingTop: theme.space.s12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.default,
  },
  attention: {
    color: theme.colors.state.attention.foreground,
  },
  pane: {
    paddingHorizontal: theme.space.s20,
    paddingTop: theme.space.s20,
    paddingBottom: theme.space.s20,
    gap: theme.space.s12,
  },
  paneSplit: {
    flex: 1,
    paddingHorizontal: theme.space.s24,
  },
  paneHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s12,
  },
  title: {
    ...Typography.variant('heading', 'semiBold'),
    color: theme.colors.text.primary,
    flexShrink: 1,
  },
  paneBody: {
    flex: 1,
    gap: theme.space.s16,
  },
  lede: {
    ...Typography.variant('body'),
    color: theme.colors.text.secondary,
  },
  recap: {
    paddingVertical: theme.space.s12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  footer: {
    marginTop: 'auto',
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s12,
    paddingTop: theme.space.s8,
  },
  footerStacked: {
    marginTop: 'auto',
    gap: theme.space.s10,
    paddingTop: theme.space.s8,
  },
}));
