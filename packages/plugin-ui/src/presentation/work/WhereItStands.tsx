import { memo } from 'react';
import { View, type ViewStyle } from 'react-native';
import { Circle, Path } from 'react-native-svg';

import { useOptionalHappierUiAccessibility } from '../../environment/context.js';
import { HappierDecorativeSvg as Svg } from '../content/DecorativeSvg.js';
import { HappierSpinner } from '../feedback/Spinner.js';
import { HAPPIER_MOTION_V1 } from '../interaction/motion.js';
import { resolveHappierWorkHost, useHappierWorkTheme, type HappierWorkHost, type HappierWorkTheme } from './workTheme.js';

export type WhereItStandsState = 'open' | 'busy' | 'done' | 'half' | 'bad';

export type WhereItStandsStep = Readonly<{
  key: string;
  /** Names the step as it stands: what is to do while it is open ("Merge"), what happened once it did ("Merged"). */
  label: string;
  /** Who, where or when ("into main", "by you, 14:07"). */
  detail?: string;
  state: WhereItStandsState;
  /** What came after it, without undoing it ("Taken back in #61"). */
  note?: string;
}>;

export type WhereItStandsProps = Readonly<{
  /** Only steps that exist, in their order. None draws nothing. */
  steps: readonly WhereItStandsStep[];
  /** Names the line for a screen reader ("Where it stands"). */
  accessibilityLabel: string;
  /** A phone or a narrow pane. Steps that say more than one short name each then stand below each other. */
  narrow?: boolean;
  /** Stands on its own instead of closing a card: no hairline above it and no inset at its sides. */
  bare?: boolean;
  /** Happier core passes its own; a plugin surface draws in its environment's. */
  theme?: HappierWorkTheme;
  host?: HappierWorkHost;
  testID?: string;
}>;

/** Lab agents-at-work-1227, story 10 (`.cm-st`). */
const MARK_PX = 16;
const LINE_PX = 2;
const RING_PX = 1.75;
const BAD_RING_PX = 2;
/** Beside each other on a phone there is room for this much. */
const NARROW_STEPS = 4;
const NARROW_LABEL_CHARACTERS = 16;
/** A word of a detail that would break in two beside three others: a host name, an address. */
const NARROW_WORD_CHARACTERS = 11;

type WebTransition = ViewStyle & { transitionProperty?: string; transitionDuration?: string; transitionTimingFunction?: string };
const FILL_TRANSITION: WebTransition = {
  transitionProperty: 'transform',
  transitionDuration: `${HAPPIER_MOTION_V1.slowMs}ms`,
  transitionTimingFunction: HAPPIER_MOTION_V1.standardEasingCss,
};

function StepMark(props: Readonly<{ state: WhereItStandsState; next: boolean; theme: HappierWorkTheme }>) {
  const { colors } = props.theme;
  if (props.state === 'busy') {
    return <View aria-hidden style={{ width: MARK_PX, height: MARK_PX, alignItems: 'center', justifyContent: 'center' }}>
      <HappierSpinner size={14} color={colors.text} />
    </View>;
  }
  const half = MARK_PX / 2;
  const done = props.state === 'done';
  const width = done ? 0 : props.state === 'bad' ? BAD_RING_PX : RING_PX;
  const ink = props.state === 'bad' ? colors.attention.foreground : props.state === 'half' ? colors.secondaryText
    : done || props.next ? colors.text : colors.mutedText;
  return (
    <Svg width={MARK_PX} height={MARK_PX} viewBox={`0 0 ${MARK_PX} ${MARK_PX}`}>
      <Circle cx={half} cy={half} r={half - width / 2} fill={done ? ink : 'none'} stroke={ink} strokeWidth={width} />
      {props.state === 'half' ? <Path d={`M${half} 0a${half} ${half} 0 0 0 0 ${MARK_PX}z`} fill={ink} /> : null}
      {done ? <Path d="m4.9 8.2 2.1 2.1 4.1-4.4" fill="none" stroke={colors.surface} strokeWidth={1.2} strokeLinecap="round" strokeLinejoin="round" /> : null}
    </Svg>
  );
}

/**
 * Where a thing stands: one quiet line of the steps it goes through, each said by the one who knows it. It reads
 * nothing itself and knows nothing about what the thing is. The first open step after one that happened is the next one.
 */
export const WhereItStands = memo(function WhereItStands(props: WhereItStandsProps) {
  const theme = useHappierWorkTheme(props.theme);
  const { Text } = resolveHappierWorkHost(props.host);
  const still = useOptionalHappierUiAccessibility()?.reducedMotion === true;
  const { steps } = props;
  if (steps.length === 0) return null;
  const { colors } = theme;
  const narrow = props.narrow === true;
  const below = narrow && (steps.length > NARROW_STEPS
    || steps.some(step => step.note !== undefined || step.label.length > NARROW_LABEL_CHARACTERS
      || steps.length === NARROW_STEPS && step.detail?.split(' ').some(word => word.length > NARROW_WORD_CHARACTERS)));
  // Before anything happened no step stands out: the page's own button says what comes first.
  const first = steps.findIndex(step => step.state !== 'done' && step.state !== 'half');
  const next = first > 0 && steps[first]?.state === 'open' ? first : -1;
  const inset = props.bare === true ? 0 : narrow ? 14 : 16;
  return (
    <View testID={props.testID} role="list" aria-label={props.accessibilityLabel}
      style={{
        flexDirection: below ? 'column' : 'row',
        paddingHorizontal: inset,
        ...(props.bare === true ? { paddingTop: 16, paddingBottom: 2 }
          : { borderTopWidth: 1, borderTopColor: theme.palette.rowDivider,
            paddingTop: below ? 12 : narrow ? 13 : 14, paddingBottom: below ? 5 : narrow ? 14 : 15 }),
      }}>
      {steps.map((step, index) => {
        const isNext = index === next;
        const quiet = step.state === 'open' && !isNext;
        const following = steps[index + 1];
        const reached = following?.state === 'done' || following?.state === 'busy';
        const title = <Text role={below ? 'standsRowTitle' : 'standsTitle'}
          style={{ color: quiet ? colors.secondaryText : colors.text, ...(below ? {} : { textWrap: 'balance' }) }}>{step.label}</Text>;
        const detail = step.detail === undefined ? null : <Text role="standsDetail"
          style={{ color: colors.secondaryText, ...(below ? { flexGrow: 1, flexShrink: 1, textAlign: 'right' } : { marginTop: 1, textWrap: 'balance' }) }}>{step.detail}</Text>;
        const note = step.note === undefined ? null : (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, ...(below ? { flexBasis: '100%', marginTop: 1 } : { marginTop: 4 }) }}>
            <Svg width={11} height={11} viewBox="0 0 24 24">
              <Path d="M19.500 12h-15m0 0 6 6m-6-6 6-6" fill="none" stroke={colors.attention.textForeground ?? colors.attention.foreground} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
            </Svg>
            <Text role="standsNote" style={{ flexShrink: 1, color: colors.attention.textForeground ?? colors.attention.foreground }}>{step.note}</Text>
          </View>
        );
        const fill: WebTransition = {
          position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: 1, backgroundColor: colors.text,
          transform: [below ? { scaleY: reached ? 1 : 0 } : { scaleX: reached ? 1 : 0 }],
          transformOrigin: below ? '50% 0%' : '0% 50%',
          ...(still ? {} : FILL_TRANSITION),
        };
        return (
          <View key={step.key} role="listitem" testID={props.testID === undefined ? undefined : `${props.testID}.${step.key}`}
            {...(isNext || step.state === 'busy' ? { 'aria-current': 'step' } : {})}
            {...(step.state === 'busy' ? { 'aria-busy': true } : {})}
            style={below ? { flexDirection: 'row', gap: 11, paddingBottom: 9 }
              : { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0, paddingRight: narrow ? 6 : 10 }}>
            {following === undefined ? null : (
              <View aria-hidden style={{ position: 'absolute', borderRadius: 1, backgroundColor: colors.border,
                ...(below ? { left: (MARK_PX - LINE_PX) / 2, top: MARK_PX + 4, bottom: 2, width: LINE_PX }
                  : { top: (MARK_PX - LINE_PX) / 2, left: MARK_PX + 6, right: 6, height: LINE_PX }) }}>
                <View style={fill} />
              </View>
            )}
            <StepMark state={step.state} next={isNext} theme={theme} />
            {below ? (
              <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 8 }}>
                {title}{detail}{note}
              </View>
            ) : <View style={{ marginTop: 7 }}>{title}{detail}{note}</View>}
          </View>
        );
      })}
    </View>
  );
});
