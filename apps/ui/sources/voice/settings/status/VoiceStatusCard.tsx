import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import {
  resolveVoiceConversationsMode,
  type VoiceConversationsMode,
} from '@happier-dev/protocol/voice/settings/providerSelection';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { MeterBar } from '@/components/ui/lists/MeterBar';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { Text } from '@/components/ui/text/Text';
import { VoiceMarkArt } from '@/components/voice/presence/VoiceMark';
import { Typography } from '@/constants/Typography';
import { useDeviceType } from '@/utils/platform/responsive';
import type { VoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { t } from '@/text';
import {
  formatHappierVoiceDuration,
  formatHappierVoiceLastCall,
  formatHappierVoiceMonthPair,
  formatHappierVoicePackExpiry,
  formatHappierVoiceResetDate,
  happierVoiceAddMinutesLabel,
  happierVoiceMinutesLight,
  useHappierVoiceMinutes,
  useHappierVoicePlanName,
  type HappierVoiceMinutes,
} from '@/voice/minutes/happierVoiceMinutes';
import { showHappierVoiceMinutesSheet } from '@/voice/minutes/showHappierVoiceMinutesSheet';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import { voiceConversationModeLabel } from '@/voice/settings/voiceConversationModeLabel';

const voiceProviderRegistry = createDefaultVoiceProviderRegistry();

/** The non-hosted modes' facts line, per mode; the card shows the one for the current mode. */
export type VoiceStatusCardFacts = Readonly<{ local?: readonly string[]; external?: readonly string[] }>;

export type VoiceStatusCardProps = Readonly<{
  voice: VoiceSettings;
  /**
   * What Your own stack or External Realtime runs on, as the host already knows it (the stack's machine, the
   * provider and its account). Happier Voice states its own facts from the balance.
   */
  facts?: VoiceStatusCardFacts;
  testID?: string;
}>;

/**
 * The Voice status card (lab v12 `statusCard`): the planet whose light is the Happier Voice minutes left, the mode,
 * one facts line, the minute meter in Happier Voice mode, and at most one action. Zero upsell: another mode mentions
 * minutes only in one quiet line, and only while some remain.
 *
 * While presented, the card reads the balance and requests the plan name when its copy uses it.
 */
export function VoiceStatusCard(props: VoiceStatusCardProps) {
  const mode = resolveVoiceConversationsMode(
    props.voice,
    voiceProviderRegistry,
  );
  if (!mode) return null;
  return (
    <VoiceStatusCardBody
      mode={mode}
      facts={props.facts}
      testID={props.testID ?? 'voice-status-card'}
    />
  );
}

function hasNoVoiceMinutesOnPlan(minutes: HappierVoiceMinutes | null): boolean {
  return minutes?.status === 'no_minutes_on_plan';
}

function VoiceStatusCardBody(
  props: Readonly<{
    mode: VoiceConversationsMode;
    facts?: VoiceStatusCardFacts;
    testID: string;
  }>,
) {
  const presented = useLayoutPresentationActive();
  const minutes = useHappierVoiceMinutes(presented);
  const usesPlanName = props.mode === 'hosted'
    ? hasNoVoiceMinutesOnPlan(minutes)
    : (minutes?.remainingSeconds ?? 0) > 0;
  const planName = useHappierVoicePlanName(presented && usesPlanName);
  return (
    <VoiceStatusCardView
      mode={props.mode}
      facts={props.facts}
      minutes={minutes}
      planName={planName}
      onAddMinutes={() => showHappierVoiceMinutesSheet()}
      testID={props.testID}
    />
  );
}

/** The card's drawing at given facts; the card above reads them. A design specimen mounts this with fixtures. */
export function VoiceStatusCardView(
  props: Readonly<{
    mode: VoiceConversationsMode;
    facts?: VoiceStatusCardFacts;
    minutes: HappierVoiceMinutes | null;
    planName: string | null;
    onAddMinutes: () => void;
    testID: string;
  }>,
) {
  const { minutes, planName } = props;
  const concurrent = minutes?.maxConcurrentSessions ?? 0;
  const phone = useDeviceType() === 'phone';
  const hosted = props.mode === 'hosted';
  const leftSeconds = minutes?.remainingSeconds ?? 0;
  const sessionLimitSeconds = minutes?.sessionLimitSeconds;
  const noMinutesOnPlan = hasNoVoiceMinutesOnPlan(minutes);
  const urgent =
    minutes !== null &&
    (minutes.status === 'low' || minutes.status === 'depleted');

  const facts: readonly string[] = hosted
    ? minutes === null
      ? []
      : noMinutesOnPlan
        ? [
            planName
              ? t('settingsVoice.pages.minutes.noMinutesOnPlan', {
                  plan: planName,
                })
              : t('settingsVoice.pages.minutes.noMinutesYourPlan'),
          ]
        : [
            sessionLimitSeconds === undefined
              ? t('settingsVoice.pages.minutes.minLeft', { duration: formatHappierVoiceDuration(leftSeconds) })
              : t('settingsVoice.pages.minutes.perConversation', { duration: formatHappierVoiceDuration(sessionLimitSeconds) }),
            ...(concurrent > 0
              ? [
                  t('settingsVoice.pages.minutes.atATime', {
                    count: concurrent,
                  }),
                ]
              : []),
          ]
    : props.mode === 'local' ? (props.facts?.local ?? []) : (props.facts?.external ?? []);
  const quiet = hosted
    ? minutes?.depletionCause === 'monthly_session_limit'
      ? t('settingsVoice.pages.minutes.monthlySessionLimitReached', { date: formatHappierVoiceResetDate(minutes.resetsAtMs) })
      : null
    : leftSeconds > 0
      ? planName
        ? t('settingsVoice.pages.minutes.remainingOnPlan', {
            duration: formatHappierVoiceDuration(leftSeconds),
            plan: planName,
          })
        : t('settingsVoice.pages.minutes.remaining', { duration: formatHappierVoiceDuration(leftSeconds) })
      : null;
  const lastCall = hosted ? formatHappierVoiceLastCall(minutes) : null;
  // One action, Happier Voice only, and only when the server says a top-up can be bought: the primary at 0, a
  // quiet secondary while minutes remain.
  const action =
    hosted && minutes?.canPurchaseTopUp ? (
      <RoundButton
        testID={`${props.testID}.add-minutes`}
        size="small"
        display={leftSeconds === 0 ? 'default' : 'secondary'}
        title={happierVoiceAddMinutesLabel(minutes)}
        onPress={props.onAddMinutes}
      />
    ) : null;

  return (
    <ItemGroup testID={props.testID}>
      <View style={styles.card}>
        <View style={[styles.orb, phone ? styles.orbPhone : null]}>
          <VoiceMarkArt
            pose="ready"
            size={64}
            light={happierVoiceMinutesLight(hosted ? minutes : null)}
            still
          />
        </View>
        <View style={styles.text}>
          <View style={styles.head}>
            <View style={styles.titles}>
              <Text style={styles.title}>{voiceConversationModeLabel(props.mode)}</Text>
              {facts.length > 0 ? (
                <Text style={styles.facts} testID={`${props.testID}.facts`}>
                  {facts.map((fact, index) => (
                    <Text
                      key={index}
                      style={
                        index === 0 && hosted && urgent
                          ? styles.attention
                          : null
                      }
                    >
                      {index > 0 ? `  ·  ${fact}` : fact}
                    </Text>
                  ))}
                </Text>
              ) : null}
            </View>
            {phone ? null : action}
          </View>
          {hosted && minutes !== null && sessionLimitSeconds === undefined && !noMinutesOnPlan ? (
            <MinutesMeter minutes={minutes} testID={`${props.testID}.meter`} />
          ) : null}
          {quiet ? (
            <Text style={styles.quiet} testID={`${props.testID}.quiet`}>
              {quiet}
            </Text>
          ) : null}
          {lastCall ? (
            <Text style={styles.quiet} testID={`${props.testID}.last-call`}>
              {lastCall}
            </Text>
          ) : null}
          {/* A phone keeps only a short value beside the title; the action moves beneath (lab v12 390). */}
          {phone && action ? <View style={styles.actionBeneath}>{action}</View> : null}
        </View>
      </View>
    </ItemGroup>
  );
}

/** The month's segment and, when a pack holds minutes, the pack's segment after it; each sized by its capacity. */
function MinutesMeter(
  props: Readonly<{ minutes: HappierVoiceMinutes; testID: string }>,
) {
  const { theme } = useUnistyles();
  const { minutes } = props;
  const packExpiry = formatHappierVoicePackExpiry(minutes.packNextExpiry);
  const low = minutes.status === 'low' || minutes.status === 'depleted';
  const tone = low ? ('warning' as const) : ('neutral' as const);
  const fill = low
    ? theme.colors.state.attention.foreground
    : theme.colors.text.primary;
  const { month, packRemainingSeconds, packMeterWeight } = minutes;
  const legend = [
    ...(month
      ? [
          {
            key: 'month',
            swatch: fill,
            text: t('settingsVoice.pages.minutes.monthLegend', formatHappierVoiceMonthPair(month)),
          },
        ]
      : []),
    ...(packRemainingSeconds > 0
      ? [
          {
            key: 'pack',
            swatch: theme.colors.text.secondary,
            text: t('settingsVoice.pages.minutes.packLegend', {
              duration: formatHappierVoiceDuration(packRemainingSeconds),
            }),
          },
        ]
      : []),
  ];
  return (
    <View testID={props.testID} style={styles.meter}>
      <View style={styles.bars}>
        {month ? (
          <MeterBar
            testID={`${props.testID}.month`}
            tone={tone}
            fillColor={fill}
            height={4}
            fillFraction={month.fillFraction}
            style={{ flex: month.meterWeight }}
          />
        ) : null}
        {packRemainingSeconds > 0 ? (
          <MeterBar
            testID={`${props.testID}.pack`}
            tone="neutral"
            fillColor={theme.colors.text.secondary}
            height={4}
            fillFraction={1}
            style={{ flex: packMeterWeight }}
          />
        ) : null}
      </View>
      <View style={styles.legend}>
        {legend.map((item) => (
          <View key={item.key} style={styles.legendItem}>
            <View style={[styles.swatch, { backgroundColor: item.swatch }]} />
            <Text style={styles.legendText}>{item.text}</Text>
          </View>
        ))}
        {Number.isFinite(minutes.resetsAtMs) ? (
          <Text style={styles.legendText}>
            {t('settingsVoice.pages.minutes.resets', {
              date: formatHappierVoiceResetDate(minutes.resetsAtMs),
            })}
          </Text>
        ) : null}
        {packExpiry ? <Text style={styles.legendText}>{packExpiry}</Text> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s20,
    paddingHorizontal: theme.space.s16,
    paddingVertical: theme.space.s20,
  },
  orbPhone: {
    width: 64,
  },
  actionBeneath: {
    alignItems: 'flex-start',
  },
  orb: {
    width: 80,
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: {
    flex: 1,
    minWidth: 0,
    gap: theme.space.s10,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.space.s12,
  },
  titles: {
    flex: 1,
    minWidth: 0,
    gap: theme.space.s2,
  },
  title: {
    ...Typography.variant('heading'),
    color: theme.colors.text.primary,
  },
  facts: {
    ...Typography.variant('body'),
    color: theme.colors.text.secondary,
    fontVariant: ['tabular-nums'],
  },
  attention: {
    color: theme.colors.state.attention.foreground,
  },
  quiet: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
    fontVariant: ['tabular-nums'],
  },
  meter: {
    gap: theme.space.s8,
  },
  bars: {
    flexDirection: 'row',
    gap: theme.space.s6,
  },
  legend: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: theme.space.s16,
    rowGap: theme.space.s4,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
  },
  swatch: {
    width: 8,
    height: 2,
    borderRadius: 1,
  },
  legendText: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
    fontVariant: ['tabular-nums'],
  },
}));
