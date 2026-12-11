import * as React from 'react';
import type { GithubStarStatusResultV1 } from '@happier-dev/protocol/plans/githubStarV1';
import { ActivityIndicator, View } from 'react-native';
import { useWindowWidthAtLeast } from '@/utils/platform/useViewportClass';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { Icon } from '@/components/ui/icons/Icon';
// Reanimated timings need its own worklet easing; the plain token holds React Native's.
import { reanimatedMotionTokens as motionTokens } from '@/components/ui/motion/reanimatedMotionTokens';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { shadowLevelStyle } from '@/shadowElevation';
import { t } from '@/text';

/** Where the Machine's GitHub account comes from: the GitHub CLI's login or a connected GitHub account. */
export type StarAskAccountSource = Extract<GithubStarStatusResultV1, { status: 'unstarred' }>['source'];

export type StarAskPresentation =
  | { kind: 'supporter_prompt' }
  | { kind: 'star'; count: number | null; login?: string; source?: StarAskAccountSource };

/** How long the thanks stays on the card before it fades away. */
const THANKS_HOLD_MS = 2_600;
const THANKS_FADE_MS = 240;
/** The star's acknowledgement: a quick lift and settle, with no overshoot. */
const STAR_POP_SCALE = 1.32;
const STAR_POP_UP_MS = 110;
const STAR_POP_DOWN_MS = 220;
/** The count rolls over once the star is confirmed, just after the star lands. */
const COUNT_ROLL_DELAY_MS = 90;
const COUNT_ROLL_PX = 10;
/** Below this window width the actions drop under the text, right-aligned. */
const STACK_BELOW_PX = 480;
/** Every primary on the card shares one height, so the Star and Support buttons read as siblings. */
const ACTION_HEIGHT_PX = 34;

/**
 * The one ask card above the composer (plan 05): the GitHub star ask and the Supporter prompt share
 * it. The words take the row; one slim right column holds the × (level with the title) and the ask
 * below it. On a narrow window the ask drops under the words, right-aligned.
 *
 * The star ask uses GitHub's own button shape (star, word, hairline, count) so it reads as the thing it
 * does. When the star is confirmed the button becomes "★ 2,305 · Thank you" in place, the count
 * rolling over, and the card fades a moment later. Every close is permanent (the controller records
 * it). Under reduced motion the star is simply filled and the count simply one higher.
 */
export function StarAskCard(
  props: Readonly<{
    presentation: StarAskPresentation;
    state: 'ready' | 'pending' | 'web' | 'done';
    primary: () => void;
    dismiss: () => void;
    onThanksFinished: () => void;
  }>,
) {
  const { theme } = useUnistyles();
  const animate = !useReducedMotionPreference();
  const supporter = props.presentation.kind === 'supporter_prompt';
  const who =
    props.presentation.kind === 'star' && props.state !== 'web'
      ? props.presentation.login
      : undefined;
  const count =
    props.presentation.kind === 'star' ? props.presentation.count : null;
  const done = props.state === 'done';
  const stacked = !useWindowWidthAtLeast(STACK_BELOW_PX);

  // The card leaves on its own once the thanks has been read.
  const { onThanksFinished } = props;
  const fade = useSharedValue(1);
  React.useEffect(() => {
    if (!done) return undefined;
    const hold = setTimeout(() => {
      if (animate)
        fade.value = withTiming(0, {
          duration: THANKS_FADE_MS,
          easing: motionTokens.easing.standard,
        });
    }, THANKS_HOLD_MS);
    const finish = setTimeout(
      onThanksFinished,
      THANKS_HOLD_MS + (animate ? THANKS_FADE_MS : 0),
    );
    return () => {
      clearTimeout(hold);
      clearTimeout(finish);
    };
  }, [animate, done, fade, onThanksFinished]);
  const fadeStyle = useAnimatedStyle(() => ({
    opacity: fade.value,
    transform: [{ translateY: (1 - fade.value) * 4 }],
  }));

  // The star pops when pressed (acknowledging the press) and again when the star is confirmed.
  const popKey = props.state === 'pending' || done ? props.state : 'idle';

  // Gone once the star is confirmed; the card leaves by itself then.
  const close = done ? null : (
    <IconButton
      testID="session-supporter-ask-close"
      accessibilityLabel={t('common.close')}
      variant="plain"
      iconName="x"
      size={24}
      onPress={props.dismiss}
    />
  );

  return (
    <Animated.View style={fadeStyle}>
      <SurfaceCard testID="session-supporter-ask" padding="sm" style={styles.floating}>
        <View
          style={[styles.content, stacked ? styles.contentStacked : null]}
          role="status"
          accessibilityLiveRegion="polite"
        >
          <View style={[styles.top, stacked ? null : styles.topWide]}>
            <View style={styles.words}>
              {/* The mark sits on the title's first line only; everything under it starts flush left. */}
              <View style={styles.titleRow}>
                <View style={styles.titleMark}>
                  <Icon
                    name={supporter ? 'heart' : 'star'}
                    weight="fill"
                    size={16}
                    color={theme.colors.supporter.accent}
                  />
                </View>
                <Text style={styles.title}>
                  {t(
                    supporter
                      ? 'supporterAsk.supportTitle'
                      : 'supporterAsk.starTitle',
                  )}
                </Text>
              </View>
              {/* Never truncated: longer locales wrap instead. */}
              <Text style={styles.body}>
                {t(
                  supporter
                    ? 'supporterAsk.supportBody'
                    : 'supporterAsk.starBody',
                )}
              </Text>
              {who && !done ? (
                <Text style={styles.meta} numberOfLines={1} testID="session-supporter-ask-account">
                  {props.presentation.kind === 'star' && props.presentation.source === 'github'
                    ? t('supporterAsk.starringAsConnected', { login: who })
                    : t('supporterAsk.starringAs', { login: who })}
                </Text>
              ) : null}
            </View>
            {stacked ? close : null}
          </View>
          <View
            style={
              stacked
                ? styles.actionsStacked
                : [styles.side, done ? styles.sideCentred : null]
            }
          >
            {stacked ? null : close}
            {done ? (
              <View
                style={styles.thanksChip}
                testID="session-supporter-ask-thanks"
              >
                <PoppingStar popKey={popKey} animate={animate} filled />
                {count === null ? null : (
                  <RollingCount from={count} to={count + 1} animate={animate} />
                )}
                <Text style={styles.chipText}>
                  {count === null
                    ? t('supporterAsk.thankYou')
                    : `· ${t('supporterAsk.thankYou')}`}
                </Text>
              </View>
            ) : supporter ? (
              <RoundButton
                size="small"
                style={styles.button}
                testID="session-supporter-ask-support"
                title={t('supporterAsk.supportAction')}
                leading={
                  <Icon
                    name="heart"
                    weight="fill"
                    size={16}
                    color={theme.colors.supporter.accent}
                  />
                }
                onPress={props.primary}
              />
            ) : (
              <RoundButton
                size="small"
                display="secondary"
                style={styles.button}
                testID="session-supporter-ask-star"
                accessibilityLabel={
                  count === null
                    ? undefined
                    : t('supporterAsk.starWithCount', {
                        count: formatWithCachedNumberFormatter(count),
                      })
                }
                title={
                  props.state === 'pending'
                    ? t('supporterAsk.starring')
                    : props.state === 'web' || !who
                      ? t('supporterAsk.openGithub')
                      : t('supporterAsk.star')
                }
                leading={
                  props.state === 'pending' && !animate ? (
                    <ActivityIndicator
                      size="small"
                      color={theme.colors.text.secondary}
                    />
                  ) : (
                    <PoppingStar
                      popKey={popKey}
                      animate={animate}
                      filled={props.state === 'pending'}
                    />
                  )
                }
                trailing={
                  count === null ? undefined : (
                    <View style={styles.countSegment}>
                      <View style={styles.countRule} />
                      <Text style={styles.countText}>
                        {formatWithCachedNumberFormatter(count)}
                      </Text>
                    </View>
                  )
                }
                onPress={props.primary}
                disabled={props.state === 'pending'}
              />
            )}
          </View>
        </View>
      </SurfaceCard>
    </Animated.View>
  );
}

/** The star mark. Each new `popKey` lifts it and settles it back; reduced motion keeps it still. */
function PoppingStar(
  props: Readonly<{ popKey: string; animate: boolean; filled: boolean }>,
) {
  const { theme } = useUnistyles();
  const scale = useSharedValue(1);
  const first = React.useRef(true);
  React.useEffect(() => {
    if (first.current && props.popKey === 'idle') {
      first.current = false;
      return;
    }
    first.current = false;
    if (!props.animate) return;
    scale.value = withSequence(
      withTiming(STAR_POP_SCALE, {
        duration: STAR_POP_UP_MS,
        easing: motionTokens.easing.standard,
      }),
      withTiming(1, {
        duration: STAR_POP_DOWN_MS,
        easing: motionTokens.easing.standard,
      }),
    );
  }, [props.animate, props.popKey, scale]);
  const style = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));
  return (
    <Animated.View style={style}>
      <Icon
        name="star"
        weight={props.filled ? 'fill' : 'regular'}
        size={14}
        color={
          props.filled
            ? theme.colors.supporter.accent
            : theme.colors.text.secondary
        }
      />
    </Animated.View>
  );
}

/** The count rolling over by one: the old value lifts out as the new one rises into its place. */
function RollingCount(
  props: Readonly<{ from: number; to: number; animate: boolean }>,
) {
  const roll = useSharedValue(props.animate ? 0 : 1);
  React.useEffect(() => {
    if (!props.animate) return;
    roll.value = withDelay(
      COUNT_ROLL_DELAY_MS,
      withTiming(1, {
        duration: motionTokens.durationMs.base,
        easing: motionTokens.easing.standard,
      }),
    );
  }, [props.animate, roll]);
  const outgoing = useAnimatedStyle(() => ({
    opacity: 1 - roll.value,
    transform: [{ translateY: -roll.value * COUNT_ROLL_PX }],
  }));
  const incoming = useAnimatedStyle(() => ({
    opacity: roll.value,
    transform: [{ translateY: (1 - roll.value) * COUNT_ROLL_PX }],
  }));
  const next = formatWithCachedNumberFormatter(props.to);
  return (
    <View style={styles.roll}>
      {/* Sized by the new value; both layers sit over it. */}
      <Text style={[styles.countText, styles.chipText, styles.rollSizer]}>
        {next}
      </Text>
      <Animated.Text
        style={[styles.countText, styles.chipText, styles.rollLayer, outgoing]}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {formatWithCachedNumberFormatter(props.from)}
      </Animated.Text>
      <Animated.Text
        style={[styles.countText, styles.chipText, styles.rollLayer, incoming]}
      >
        {next}
      </Animated.Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // It floats in a corner over the page, so it carries a soft lift: it reads as above the page, not part of it.
  floating: { ...shadowLevelStyle(theme.colors.shadowLevels[2]) },
  // Two columns: the words take the room, the actions keep their size on the right.
  content: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s16 },
  contentStacked: {
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: theme.space.s12,
  },
  words: { flex: 1, minWidth: 0 },
  // The mark aligns to the title's first line (16 px mark on the heading line), so a wrapped title
  // keeps it on line 1.
  titleRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.space.s6,
  },
  titleMark: { marginTop: theme.space.s2 },
  title: {
    ...Typography.variant('heading', 'semiBold'),
    color: theme.colors.text.primary,
    flexShrink: 1,
  },
  body: {
    ...Typography.variant('body'),
    marginTop: theme.space.s4,
    color: theme.colors.text.secondary,
  },
  meta: {
    ...Typography.variant('meta'),
    marginTop: theme.space.s4,
    color: theme.colors.text.tertiary,
  },
  // The words and, on a narrow card, the × beside the title.
  top: {
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.space.s10,
  },
  topWide: { flex: 1 },
  // Wide: one slim right column, the × at the top (level with the title) and the ask at the bottom,
  // both flush to the card's right edge. With the × gone (Thank you), the ask centres on the row.
  side: {
    flexDirection: 'column',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    alignSelf: 'stretch',
    flexShrink: 0,
    gap: theme.space.s8,
  },
  sideCentred: { justifyContent: 'center' },
  // Narrow: the ask sits under the copy, right-aligned; the × stays beside the title.
  actionsStacked: { alignSelf: 'flex-end' },
  button: {
    minHeight: ACTION_HEIGHT_PX,
    borderRadius: theme.borderRadius.md,
    justifyContent: 'center',
  },
  // GitHub's count segment: a hairline, then the count in tabular figures so it never shifts.
  countSegment: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    marginLeft: theme.space.s2,
  },
  countRule: {
    width: StyleSheet.hairlineWidth,
    alignSelf: 'stretch',
    minHeight: 14,
    backgroundColor: theme.colors.border.strong,
  },
  countText: {
    ...Typography.variant('body', 'semiBold'),
    ...Typography.tabular(),
    color: theme.colors.text.primary,
  },
  // The confirmed state in the button's own footprint, so nothing around it moves.
  thanksChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    minHeight: ACTION_HEIGHT_PX,
    paddingHorizontal: theme.space.s12,
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.supporter.tint,
    backgroundColor: theme.colors.supporter.tint,
  },
  chipText: {
    ...Typography.variant('body', 'semiBold'),
    color: theme.colors.supporter.onTint,
  },
  roll: { overflow: 'hidden' },
  rollSizer: { opacity: 0 },
  rollLayer: { position: 'absolute', left: 0, top: 0 },
}));
