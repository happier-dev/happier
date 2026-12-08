import * as React from 'react';
import { Animated, Platform, View } from 'react-native';

import {
  useOptionalHappierUiAccessibility,
  useOptionalHappierUiTheme,
} from '../../environment/context.js';

/** The dots' geometry per kind, and the one duration the current dot widens in. */
export const HAPPIER_STEP_DOTS_METRICS = Object.freeze({
  pager: Object.freeze({ dotPx: 7, currentWidthPx: 14 }),
  flow: Object.freeze({ dotPx: 6, currentWidthPx: 16 }),
  gapPx: 6,
  /** The pager's row; a flow's dots stand at their own height in the sheet head (deploy-flow-final: 16 down, title 12 under). */
  minHeightPx: 20,
  maxVisibleDots: 5,
  durationMs: 200,
});

/**
 * `pager`: where you are in a deck of slides; only the current dot stands out.
 * `flow`: a flow's steps; finished steps are ink, the current one a short ink pill, the steps ahead faint.
 */
export type HappierStepDotsKind = 'pager' | 'flow';
export type HappierStepDotState = 'done' | 'current' | 'upcoming';

/** The inks the dots are drawn in; absent, the environment theme's text, secondary text and border inks. */
export type HappierStepDotsColors = Readonly<{
  ink?: string;
  secondary?: string;
  faint?: string;
}>;

export type HappierStepDotsProps = Readonly<{
  currentStepIndex: number;
  stepCount: number;
  maxVisibleDots?: number;
  /** Absent, `pager`. */
  kind?: HappierStepDotsKind;
  /** `flow` only: every step is finished (a result sheet). Every dot is filled and none is current. */
  complete?: boolean;
  /** The bar's spoken name ("Step 2 of 3"). */
  accessibilityLabel?: string;
  colors?: HappierStepDotsColors;
  gap?: number;
  /** Absent, the environment's reduced-motion preference. */
  reducedMotion?: boolean;
  /** Each dot is `${testID}.${state}` (a pager names only its current dot). Absent, `step-dots`. */
  testID?: string;
}>;

/** The state of the dot at `index`. */
export function resolveHappierStepDotState(
  input: Readonly<{
    index: number;
    currentStepIndex: number;
    complete: boolean;
  }>,
): HappierStepDotState {
  if (input.complete || input.index < input.currentStepIndex) return 'done';
  return input.index === input.currentStepIndex ? 'current' : 'upcoming';
}

function resolveVisibleDotRange(
  total: number,
  activeIndex: number,
  maxVisibleDots: number,
) {
  if (total <= maxVisibleDots) return { start: 0, end: total };
  const halfWindow = Math.floor(maxVisibleDots / 2);
  const start = Math.max(
    0,
    Math.min(activeIndex - halfWindow, total - maxVisibleDots),
  );
  return { start, end: start + maxVisibleDots };
}

type DotPaint = Readonly<{ color: string; opacity: number }>;

function resolveDotPaint(
  kind: HappierStepDotsKind,
  state: HappierStepDotState,
  complete: boolean,
  inks: Readonly<{ ink: string; secondary: string; faint: string }>,
): DotPaint {
  if (kind === 'pager') {
    return state === 'current'
      ? { color: inks.ink, opacity: 0.35 }
      : { color: inks.secondary, opacity: 0.35 };
  }
  if (state === 'upcoming') return { color: inks.faint, opacity: 1 };
  // A finished flow fills every dot; mid-flow the finished steps step back behind the current one.
  return { color: inks.ink, opacity: state === 'done' && !complete ? 0.55 : 1 };
}

/**
 * Small centred step dots: the flow stepper (style C) and the slide pager. The current dot widens to a short pill;
 * on the web its width is projected straight onto the host element, so the animation never commits React frames.
 */
export function HappierStepDots(props: HappierStepDotsProps) {
  const theme = useOptionalHappierUiTheme();
  const accessibility = useOptionalHappierUiAccessibility();
  const kind = props.kind ?? 'pager';
  const complete = kind === 'flow' && props.complete === true;
  const total = Math.max(0, props.stepCount);
  const activeIndex = complete
    ? total - 1
    : Math.max(0, Math.min(props.currentStepIndex, total - 1));
  const maxVisibleDots = Math.max(
    1,
    props.maxVisibleDots ?? HAPPIER_STEP_DOTS_METRICS.maxVisibleDots,
  );
  const range = resolveVisibleDotRange(total, activeIndex, maxVisibleDots);
  const reducedMotion =
    props.reducedMotion ?? accessibility?.reducedMotion ?? false;
  const inks = {
    ink: props.colors?.ink ?? theme?.colors.text ?? '#000000',
    secondary:
      props.colors?.secondary ?? theme?.colors.secondaryText ?? '#666666',
    faint: props.colors?.faint ?? theme?.colors.border ?? '#cccccc',
  };
  const geometry = HAPPIER_STEP_DOTS_METRICS[kind];
  const testID = props.testID ?? 'step-dots';

  return (
    <View
      testID={testID}
      accessibilityRole="progressbar"
      accessibilityLabel={props.accessibilityLabel}
      accessibilityValue={{ now: activeIndex + 1, min: 1, max: total }}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: props.gap ?? HAPPIER_STEP_DOTS_METRICS.gapPx,
        ...(kind === 'pager' ? { minHeight: HAPPIER_STEP_DOTS_METRICS.minHeightPx } : null),
      }}
    >
      {Array.from({ length: range.end - range.start }).map((_, offset) => {
        const index = range.start + offset;
        const state = resolveHappierStepDotState({
          index,
          currentStepIndex: activeIndex,
          complete,
        });
        const named = kind === 'flow' || state === 'current';
        return (
          <StepDot
            // eslint-disable-next-line react/no-array-index-key
            key={index}
            testID={named ? `${testID}.${state}` : undefined}
            current={state === 'current'}
            paint={resolveDotPaint(kind, state, complete, inks)}
            dotPx={geometry.dotPx}
            currentWidthPx={geometry.currentWidthPx}
            reducedMotion={reducedMotion}
          />
        );
      })}
    </View>
  );
}

type StepDotProps = Readonly<{
  testID: string | undefined;
  current: boolean;
  paint: DotPaint;
  dotPx: number;
  currentWidthPx: number;
  reducedMotion: boolean;
}>;

function StepDot(props: StepDotProps) {
  const progress = React.useRef(
    new Animated.Value(props.current ? 1 : 0),
  ).current;
  const element = React.useRef<View>(null);
  const initialWidth = React.useRef(
    props.current ? props.currentWidthPx : props.dotPx,
  ).current;
  const { dotPx, currentWidthPx } = props;

  React.useEffect(() => {
    if (Platform.OS !== 'web') return;
    // RNW Animated.View schedules React on every JS-driver frame. Keep the same timing and interpolation,
    // projecting only the width onto its host element.
    const listener = progress.addListener(({ value }) => {
      const host = element.current as unknown as HTMLElement | null;
      if (host)
        host.style.width = `${dotPx + value * (currentWidthPx - dotPx)}px`;
    });
    return () => progress.removeListener(listener);
  }, [progress, dotPx, currentWidthPx]);

  React.useEffect(() => {
    if (props.reducedMotion) {
      progress.setValue(props.current ? 1 : 0);
      return;
    }
    Animated.timing(progress, {
      toValue: props.current ? 1 : 0,
      duration: HAPPIER_STEP_DOTS_METRICS.durationMs,
      useNativeDriver: false,
    }).start();
  }, [props.current, progress, props.reducedMotion]);

  const base = {
    height: dotPx,
    borderRadius: 999,
    backgroundColor: props.paint.color,
    opacity: props.paint.opacity,
  } as const;

  if (Platform.OS === 'web') {
    return (
      <View
        testID={props.testID}
        ref={element}
        style={[base, { width: initialWidth }]}
      />
    );
  }
  return (
    <Animated.View
      testID={props.testID}
      style={[
        base,
        {
          width: progress.interpolate({
            inputRange: [0, 1],
            outputRange: [dotPx, currentWidthPx],
          }),
        },
      ]}
    />
  );
}

export type HappierFlowResultLineProps = Readonly<{
  /** The flow's step count: every dot is drawn done. */
  stepCount: number;
  /** The one fact line under the dots ("Deployed in 2 min · Deploy log"), drawn by the host's text. */
  fact?: React.ReactNode;
  accessibilityLabel?: string;
  colors?: HappierStepDotsColors;
  gap?: number;
  testID?: string;
}>;

/**
 * A multi-step flow's result head: the finished step dots with one fact line under them, set in the question head's
 * top slot above the result's title. A result never draws a standalone success icon.
 */
export function HappierFlowResultLine(props: HappierFlowResultLineProps) {
  const testID = props.testID ?? 'flow-result-line';
  return (
    <View
      testID={testID}
      style={{
        alignItems: 'center',
        gap: props.gap ?? HAPPIER_STEP_DOTS_METRICS.gapPx,
      }}
    >
      <HappierStepDots
        kind="flow"
        complete
        currentStepIndex={props.stepCount - 1}
        stepCount={props.stepCount}
        accessibilityLabel={props.accessibilityLabel}
        colors={props.colors}
        testID={`${testID}.dots`}
      />
      {props.fact ?? null}
    </View>
  );
}
