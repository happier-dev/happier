import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { DeploymentStepV1 } from '@happier-dev/deployments/contracts/v1';

import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { WorkStatusGlyph } from '@/components/work/status/WorkStatusGlyph';
import { Typography } from '@/constants/Typography';
import { useElapsedTime } from '@/hooks/ui/useElapsedTime';
import { t } from '@/text';

import { deploymentStepWorkStatus } from './deploymentPresentation';

/**
 * A content-sized track's minimum width, derived from the longest four-stage label: "Install Happier" in semibold meta
 * (about 84 px) plus its share of the rails between circles, so four tracks make the 482 px run surface of
 * machine-pick-1204 round 8. A longer name widens only its own track. UI SYSTEM ORCH ruling 2026-12-04 14:45Z.
 */
const CONTENT_TRACK_MIN_WIDTH_PX = 112;

/** Every step time uses seconds below a minute, then m:ss (UI SYSTEM ORCH, 2026-12-05). */
export function formatActiveStepElapsed(ms: number): string {
  const totalSeconds = Math.floor(Math.max(0, ms) / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/** In a cancelled deploy, any step after the cancelled step stays pending (numbered, never checked or timed). */
export function normalizeCancelledSteps(steps: readonly DeploymentStepV1[]): readonly DeploymentStepV1[] {
  const cancelledIndex = steps.findIndex((step) => step.state === 'cancelled');
  if (cancelledIndex < 0) return steps;
  let changed = false;
  const normalized = steps.map((step, index) => {
    if (index <= cancelledIndex) return step;
    if (step.state === 'pending' && step.durationMs === undefined) return step;
    changed = true;
    const { durationMs: _durationMs, ...rest } = step;
    return { ...rest, state: 'pending' as const };
  });
  return changed ? normalized : steps;
}

/** A step that did not apply (a health check nobody set up) says so, instead of standing open like one still to come. */
const skippedStep = (steps: readonly DeploymentStepV1[]) => steps.find((step) => step.state === 'skipped') ?? null;

/** The step a person is waiting on: the one running, failed or unconfirmed. */
export function currentStep(
  steps: readonly DeploymentStepV1[],
): DeploymentStepV1 | null {
  return (
    steps.find(
      (step) =>
        step.state === 'running' ||
        step.state === 'failed' ||
        step.state === 'outcome_unknown',
    ) ?? null
  );
}

/**
 * The caption a compact strip carries (lab `dk-strip`): the step being waited on and its time, or that every
 * step passed. Nothing when neither is true.
 */
export function deploymentStepCaption(
  steps: readonly DeploymentStepV1[],
): string | null {
  const current = currentStep(steps);
  if (current) {
    return current.durationMs !== undefined
      ? `${current.label} · ${formatActiveStepElapsed(current.durationMs)}`
      : current.label;
  }
  return steps.length > 0 && steps.every((step) => step.state === 'succeeded')
    ? t('projects.deployments.allStepsPassed', { count: steps.length })
    : null;
}

/**
 * One projection of a deployment's steps (lab `dk-strip`, `siaR3` Q8 strip), drawn where a deploy is summarized: the
 * rail row (`compact`: a glyph per step, joined) and the Environment's deploy card (`full`: one equal track per step
 * that fills as the step does, its glyph, name and time beneath). Done tracks settle to quiet ink, the running one
 * carries the only spinner, a failed one its state colour. A phone draws `dots`, with the step it is at named beside them. The receipt page draws its own step rows instead, so the
 * same steps never appear twice on one page.
 */
export const DeploymentStepStrip = React.memo(function DeploymentStepStrip(
  props: Readonly<{
    steps: readonly DeploymentStepV1[];
    /**
     * `dots`: a run surface on a phone (machine-pick-1204 t-running-390): a dot per step joined by short rails, then the
     * step being waited on named with its time. Done dots are quiet ink, the current one full ink, a failed one danger.
     */
    variant: 'compact' | 'full' | 'dots';
    /**
     * A full strip's width. `fill` (default) shares its container in equal tracks with centred names (the deploy
     * card). `content` sizes each track to its name at the strip's minimum track width and anchors the first and last
     * step to the strip's edges, so a content-sized run surface keeps one left and one right edge (machine-pick-1204
     * t-running: title, strip and caption on one inset).
     */
    fit?: 'fill' | 'content';
    testID: string;
    /** A compact strip that stands alone (a phone's serving receipt) carries its own caption. */
    captioned?: boolean;
    /** Dimmed presentation for a cancelled deploy (deploy-flow-final-1203 f-e3). */
    dimmed?: boolean;
    /** When the active step started (for live m:ss ticking under the running step when durationMs is absent). */
    activeStepStartedAtMs?: number | null;
  }>,
) {
  if (props.variant === 'full') {
    return (
      <DeploymentStepTracks
        steps={props.steps}
        testID={props.testID}
        dimmed={props.dimmed === true}
        content={props.fit === 'content'}
        activeStepStartedAtMs={props.activeStepStartedAtMs ?? null}
      />
    );
  }
  if (props.variant === 'dots') {
    return <DeploymentStepDots steps={props.steps} testID={props.testID} dimmed={props.dimmed === true}
      activeStepStartedAtMs={props.activeStepStartedAtMs ?? null} />;
  }
  const caption = props.captioned ? deploymentStepCaption(props.steps) : null;
  return (
    <View
      testID={props.testID}
      accessibilityRole="list"
      accessibilityLabel={t('projects.deployments.steps')}
      style={styles.compact}
    >
      {props.steps.map((step, index) => {
        const status = deploymentStepWorkStatus(step);
        return (
          <React.Fragment key={step.id}>
            {index > 0 ? <View style={styles.connector} /> : null}
            <View accessibilityLabel={`${step.label}: ${status.word}`}>
              <WorkStatusGlyph
                status={status}
                testIDSuffix={`deployment-strip-${step.id}`}
              />
            </View>
          </React.Fragment>
        );
      })}
      {caption ? (
        <Text numberOfLines={1} style={styles.caption}>
          {caption}
        </Text>
      ) : null}
    </View>
  );
});

type TrackTone = 'pending' | 'done' | 'now' | 'failed' | 'unknown' | 'stopped' | 'skipped';

function trackTone(step: DeploymentStepV1): TrackTone {
  switch (step.state) {
    case 'succeeded':
      return 'done';
    case 'running':
      return 'now';
    case 'failed':
      return 'failed';
    // It may still finish: it needs a look, not a failure's colour.
    case 'outcome_unknown':
      return 'unknown';
    case 'cancelled':
      return 'stopped';
    case 'skipped':
      return 'skipped';
    case 'pending':
      return 'pending';
  }
}

/** Live elapsed time leaf for the active running step, so ticking never re-renders the enclosing card. */
function ActiveStepElapsed(props: Readonly<{ startedAtMs: number; testID?: string }>) {
  const seconds = useElapsedTime(props.startedAtMs);
  return (
    <Text numberOfLines={1} style={[styles.duration, styles.durationRun]} testID={props.testID}>
      {formatActiveStepElapsed(seconds * 1000)}
    </Text>
  );
}

function DeploymentStepTracks(
  props: Readonly<{ steps: readonly DeploymentStepV1[]; testID: string; dimmed: boolean; content: boolean; activeStepStartedAtMs: number | null }>,
) {
  const { theme } = useUnistyles();
  // Numbered circles with a hairline through their centres, label + tabular duration centred beneath
  // (deploy-flow-final-1203 r3.css `.ns.under`, ds.css `.ns.under .col.todo.stop .lb`).
  return (
    <View style={[props.content ? null : styles.tracksBlock, props.dimmed ? styles.tracksDimmed : null]}>
      <View
        testID={props.testID}
        accessibilityRole="list"
        accessibilityLabel={t('projects.deployments.steps')}
        style={styles.tracks}
      >
        {props.steps.map((step, index) => {
          const status = deploymentStepWorkStatus(step);
          const tone = trackTone(step);
          const prevDone = index > 0 && trackTone(props.steps[index - 1]!) === 'done';
          const joined = tone === 'done';
          // A content-sized strip anchors its first and last step to its edges; the rails between them stay joined.
          const edge = !props.content ? null : index === 0 ? 'start' : index === props.steps.length - 1 ? 'end' : null;
          return (
            <View
              key={step.id}
              testID={`${props.testID}.${step.id}`}
              accessibilityLabel={`${step.label}: ${status.word}`}
              style={[styles.track, props.content ? styles.trackContent : null,
                edge === 'start' ? styles.trackStart : edge === 'end' ? styles.trackEnd : null]}
            >
              <View style={styles.railRow}>
                <View
                  style={[
                    styles.railHalf,
                    styles.railHalfLeft,
                    index === 0 ? styles.railHidden : prevDone ? styles.railDone : styles.railPending,
                    edge === 'start' ? styles.railCollapsed : null,
                  ]}
                />
                <View
                  testID={`${props.testID}.${step.id}.badge`}
                  style={[
                    styles.badge,
                    tone === 'done' ? styles.badgeDone
                      : tone === 'now' ? styles.badgeRun
                        : tone === 'failed' ? styles.badgeFail
                          : tone === 'unknown' ? styles.badgeUnknown
                          : styles.badgeTodo,
                  ]}
                >
                  {tone === 'done' ? (
                    <Icon name="check" size={12} color={theme.colors.text.secondary} />
                  ) : tone === 'skipped' ? (
                    <Icon name="minus" size={12} color={theme.colors.text.tertiary} />
                  ) : (
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.badgeText,
                        tone === 'now' ? styles.badgeTextRun
                          : tone === 'failed' ? styles.badgeTextFail
                            : tone === 'unknown' ? styles.badgeTextUnknown
                            : styles.badgeTextTodo,
                      ]}
                    >
                      {tone === 'failed' ? '!' : tone === 'unknown' ? '?' : String(index + 1)}
                    </Text>
                  )}
                </View>
                <View
                  style={[
                    styles.railHalf,
                    styles.railHalfRight,
                    index === props.steps.length - 1 ? styles.railHidden : joined ? styles.railDone : styles.railPending,
                    edge === 'end' ? styles.railCollapsed : null,
                  ]}
                />
              </View>
              <Text
                numberOfLines={1}
                style={[
                  styles.label,
                  edge === 'start' ? styles.labelStart : edge === 'end' ? styles.labelEnd : null,
                  tone === 'done' ? styles.labelDone
                    : tone === 'now' ? styles.labelNow
                      : tone === 'failed' ? styles.labelFail
                        : tone === 'unknown' ? styles.labelUnknown
                        : tone === 'stopped' ? styles.labelStopped
                          : null,
                ]}
              >
                {step.label}
              </Text>
              {tone === 'now' ? (
                step.durationMs !== undefined ? (
                  <Text
                    numberOfLines={1}
                    style={[styles.duration, styles.durationRun]}
                    testID={`${props.testID}.${step.id}.duration`}
                  >
                    {formatActiveStepElapsed(step.durationMs)}
                  </Text>
                ) : props.activeStepStartedAtMs !== null ? (
                  <ActiveStepElapsed
                    startedAtMs={step.startedAtMs ?? props.activeStepStartedAtMs}
                    testID={`${props.testID}.${step.id}.duration`}
                  />
                ) : null
              ) : tone === 'skipped' ? (
                <Text numberOfLines={1} style={styles.duration} testID={`${props.testID}.${step.id}.skipped`}>
                  {t('projects.deployments.stateSkipped')}
                </Text>
              ) : step.durationMs !== undefined ? (
                <Text
                  numberOfLines={1}
                  style={styles.duration}
                  testID={`${props.testID}.${step.id}.duration`}
                >
                  {formatActiveStepElapsed(step.durationMs)}
                </Text>
              ) : null}
            </View>
          );
        })}
      </View>
    </View>
  );
}

/** The live time of the step being waited on, in its own leaf so ticking never re-renders the strip. */
function ActiveStepElapsedWords(props: Readonly<{ label: string; startedAtMs: number }>) {
  const seconds = useElapsedTime(props.startedAtMs);
  return <>{`${props.label} · ${formatActiveStepElapsed(seconds * 1000)}`}</>;
}

function DeploymentStepDots(
  props: Readonly<{ steps: readonly DeploymentStepV1[]; testID: string; dimmed: boolean; activeStepStartedAtMs: number | null }>,
) {
  // A canceled run names the step it stopped at, as it names the one it runs; a finished one only a step that was skipped.
  const current = currentStep(props.steps) ?? props.steps.find((step) => step.state === 'cancelled') ?? skippedStep(props.steps);
  const currentTone = current ? trackTone(current) : null;
  return (
    <View testID={props.testID} accessibilityRole="list" accessibilityLabel={t('projects.deployments.steps')}
      style={[styles.dots, props.dimmed ? styles.tracksDimmed : null]}>
      {props.steps.map((step, index) => {
        const tone = trackTone(step);
        return (
          <React.Fragment key={step.id}>
            {index > 0 ? <View style={[styles.dotRail,
              trackTone(props.steps[index - 1]!) === 'done' ? styles.railDone : styles.railPending]} /> : null}
            <View testID={`${props.testID}.${step.id}.dot`} accessibilityLabel={`${step.label}: ${deploymentStepWorkStatus(step).word}`}
              style={[styles.dot, tone === 'done' ? styles.dotDone : tone === 'now' ? styles.dotNow
                : tone === 'failed' ? styles.dotFailed : tone === 'unknown' ? styles.dotUnknown : styles.dotTodo]} />
          </React.Fragment>
        );
      })}
      {current ? (
        <Text testID={`${props.testID}.caption`} numberOfLines={1} style={[styles.dotsCaption, currentTone === 'failed' ? styles.labelFail
          : currentTone === 'unknown' ? styles.labelUnknown : null]}>
          {current.state === 'skipped' ? `${current.label} · ${t('projects.deployments.stateSkipped')}`
            : current.durationMs !== undefined
            ? `${current.label} · ${formatActiveStepElapsed(current.durationMs)}`
            : current.state === 'running' && props.activeStepStartedAtMs !== null
              ? <ActiveStepElapsedWords label={current.label} startedAtMs={current.startedAtMs ?? props.activeStepStartedAtMs} />
              : current.label}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  compact: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  connector: {
    width: 6,
    height: StyleSheet.hairlineWidth * 2,
    marginHorizontal: 2,
    backgroundColor: theme.colors.border.default,
  },
  tracksBlock: {
    width: '100%',
  },
  tracksDimmed: {
    opacity: 0.55,
  },
  tracks: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    width: '100%',
  },
  track: {
    flex: 1,
    minWidth: 0,
    alignItems: 'center',
    gap: theme.space.s6,
  },
  // A content-sized track is as wide as its name, never under the strip's track minimum (machine-pick-1204 t-running).
  trackContent: {
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: 'auto',
    minWidth: CONTENT_TRACK_MIN_WIDTH_PX,
  },
  trackStart: {
    alignItems: 'flex-start',
  },
  trackEnd: {
    alignItems: 'flex-end',
  },
  labelStart: {
    textAlign: 'left',
  },
  labelEnd: {
    textAlign: 'right',
  },
  railCollapsed: {
    flex: 0,
    marginLeft: 0,
    marginRight: 0,
  },
  dots: {
    flexDirection: 'row',
    alignItems: 'center',
    minWidth: 0,
  },
  dotRail: {
    width: theme.space.s16,
    height: 1,
  },
  dot: {
    width: theme.space.s6,
    height: theme.space.s6,
    borderRadius: theme.space.s6 / 2,
  },
  dotDone: {
    backgroundColor: theme.colors.text.secondary,
  },
  dotNow: {
    width: theme.space.s4,
    height: theme.space.s4,
    margin: (theme.space.s6 - theme.space.s4) / 2,
    backgroundColor: theme.colors.text.primary,
    boxShadow: `0 0 0 3px ${theme.colors.surface.selected}`,
  },
  dotFailed: {
    backgroundColor: theme.colors.state.danger.textForeground,
  },
  dotUnknown: {
    backgroundColor: theme.colors.state.warning.foreground,
  },
  dotTodo: {
    backgroundColor: theme.colors.border.strong,
  },
  dotsCaption: {
    ...Typography.variant('meta', 'semiBold'),
    color: theme.colors.text.primary,
    marginLeft: theme.space.s12,
    flexShrink: 1,
  },
  railRow: {
    flexDirection: 'row',
    alignItems: 'center',
    width: '100%',
    height: theme.space.s20,
  },
  railHalf: {
    flex: 1,
    height: 1,
  },
  railHalfLeft: {
    marginRight: theme.space.s4,
  },
  railHalfRight: {
    marginLeft: theme.space.s4,
  },
  railHidden: {
    backgroundColor: 'transparent',
  },
  railPending: {
    backgroundColor: theme.colors.border.strong,
  },
  railDone: {
    backgroundColor: theme.colors.text.tertiary,
  },
  badge: {
    width: theme.space.s20,
    height: theme.space.s20,
    borderRadius: theme.space.s10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeTodo: {
    borderWidth: 1,
    borderColor: theme.colors.border.strong,
    backgroundColor: theme.colors.surface.float,
  },
  badgeDone: {
    backgroundColor: theme.colors.surface.selected,
  },
  badgeRun: {
    borderWidth: 1.5,
    borderColor: theme.colors.border.strong,
    borderTopColor: theme.colors.text.primary,
    borderRightColor: theme.colors.text.primary,
    backgroundColor: theme.colors.surface.float,
  },
  badgeFail: {
    borderWidth: 1,
    borderColor: theme.colors.state.danger.textForeground,
    backgroundColor: theme.colors.surface.float,
  },
  badgeUnknown: {
    borderWidth: 1,
    borderColor: theme.colors.state.warning.foreground,
    backgroundColor: theme.colors.surface.float,
  },
  badgeText: {
    ...Typography.variant('micro'),
    lineHeight: theme.space.s12,
    fontVariant: ['tabular-nums'],
  },
  badgeTextTodo: {
    color: theme.colors.text.tertiary,
  },
  badgeTextRun: {
    color: theme.colors.text.primary,
    ...Typography.default('semiBold'),
  },
  badgeTextFail: {
    color: theme.colors.state.danger.textForeground,
    ...Typography.default('semiBold'),
  },
  label: {
    ...Typography.variant('meta'),
    color: theme.colors.text.tertiary,
    textAlign: 'center',
    maxWidth: '100%',
  },
  labelDone: {
    color: theme.colors.text.secondary,
  },
  labelNow: {
    color: theme.colors.text.primary,
    ...Typography.default('semiBold'),
  },
  labelFail: {
    color: theme.colors.state.danger.textForeground,
    ...Typography.default('semiBold'),
  },
  badgeTextUnknown: {
    color: theme.colors.state.warning.textForeground,
    ...Typography.default('semiBold'),
  },
  labelUnknown: {
    color: theme.colors.state.warning.textForeground,
    ...Typography.default('semiBold'),
  },
  labelStopped: {
    color: theme.colors.text.tertiary,
  },
  caption: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
    marginLeft: theme.space.s8,
    flexShrink: 1,
  },
  duration: {
    ...Typography.variant('meta'),
    color: theme.colors.text.tertiary,
    fontVariant: ['tabular-nums'],
    marginTop: -theme.space.s4,
  },
  durationRun: {
    color: theme.colors.text.secondary,
  },
}));
