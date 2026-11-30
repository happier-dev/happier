import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type {
  ActivityItemForm,
  ActivityNodeState,
} from '@/activity/presentation/activityItemForm';
import { formatAgentActivityElapsed } from '@/components/sessions/agents/presentation/sessionAgentActivityPresentation';
import { useAgentActivityClockNow } from '@/components/sessions/agents/presentation/agentActivityClock';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';

import { useNotchPlanePaint } from '../notch/NotchShape';

/**
 * The notch's drawings of the "Quiet forms" grammar (`activityItemForm.ts`), the same shapes the island draws in
 * SwiftUI (`HappierActivityDesign.swift`): the Workflow rail of nodes, the Review seal, the Triage queue's receding
 * bars and the Execution run's branch. Every form is ink; a failed node is the only rose, and it is crossed so it
 * reads without hue. Amber belongs to the needs-you dot and the wait alone.
 */

/** One node of a rail or branch (the island's 10 pt node). */
const NODE_SIZE = 10;
/** The hairline between nodes. */
const CONNECTOR_THICKNESS = 1.5;
/**
 * A drawn measure (the Review seal, the Triage queue) at the size the island settled on for a form that reads beside
 * an action (`LiveActivityFormRow.tokenSize`). The 14 pt ruling of 2026-11-18 covers identity marks and chrome, not
 * measures: at 14 pt the seal's scallops vanish and it reads as a lone ring (LA-NOTCH-ACCEPT #3).
 */
export const NOTCH_FORM_GLYPH_SIZE = 20;
/** The receding bars of a Triage queue, as the island draws them (`ActivityQueueBars`, width 0.8 of the form). */
const QUEUE_BAR_WIDTH = NOTCH_FORM_GLYPH_SIZE * 0.8;
const QUEUE_BAR_THICKNESS = 2;
const QUEUE_BAR_GAP = Math.round(QUEUE_BAR_WIDTH * 0.18);

export function NotchActivityNode(
  props: Readonly<{ state: ActivityNodeState; testID?: string; size?: number }>,
): React.ReactElement {
  const { theme } = useUnistyles();
  const plane = useNotchPlanePaint();
  const size = props.size ?? NODE_SIZE;
  const ink = theme.colors.text.primary;
  const fill = (scale: number, color: string) => ({
    width: size * scale,
    height: size * scale,
    borderRadius: (size * scale) / 2,
    backgroundColor: color,
  });
  return (
    <View
      testID={props.testID}
      style={[styles.node, { width: size, height: size }]}
    >
      {props.state === 'done' ? <View style={fill(0.6, ink)} /> : null}
      {props.state === 'current' || props.state === 'held' ? (
        <View
          style={[
            styles.ring,
            {
              width: size,
              height: size,
              borderRadius: size / 2,
              borderColor: ink,
            },
          ]}
        >
          {props.state === 'current' ? <View style={fill(0.4, ink)} /> : null}
        </View>
      ) : null}
      {props.state === 'failed' ? (
        <View
          style={[
            fill(1, theme.colors.state.danger.foreground),
            styles.centred,
          ]}
        >
          <Icon name="x" size={size * 0.6} color={plane} />
        </View>
      ) : null}
      {props.state === 'ahead' ? (
        <View style={fill(0.4, theme.colors.text.tertiary)} />
      ) : null}
    </View>
  );
}

/** The Workflow rail: a node per step on a hairline, travelled in full ink, ahead (and into a held step) faint. */
export function NotchActivityRail(
  props: Readonly<{
    form: Extract<ActivityItemForm, { kind: 'rail' }>;
    testID?: string;
  }>,
): React.ReactElement {
  const { theme } = useUnistyles();
  const { states } = props.form;
  return (
    <View
      testID={props.testID}
      accessible
      accessibilityLabel={props.form.words}
      style={styles.rail}
    >
      {states.map((state, index) => (
        <React.Fragment key={index}>
          {index > 0 ? (
            <View
              style={[
                styles.connector,
                {
                  backgroundColor:
                    state === 'ahead' || state === 'held'
                      ? theme.colors.text.tertiary
                      : theme.colors.text.primary,
                },
              ]}
            />
          ) : null}
          <NotchActivityNode
            state={state}
            testID={
              props.testID
                ? `${props.testID}-node-${index}-${state}`
                : undefined
            }
          />
        </React.Fragment>
      ))}
    </View>
  );
}

/**
 * The Review seal: an empty outline while a verdict is owed, the finding count inside while it only reports, stamped
 * once given (`ActivitySealView`). Its words say the tally.
 */
export function NotchActivitySeal(
  props: Readonly<{
    form: Extract<ActivityItemForm, { kind: 'seal' }>;
    testID?: string;
  }>,
): React.ReactElement {
  const { theme } = useUnistyles();
  return (
    <View
      testID={props.testID}
      accessible
      accessibilityLabel={props.form.words ?? undefined}
      style={styles.seal}
    >
      <Icon
        name={props.form.stamped ? 'seal-check' : 'seal'}
        size={NOTCH_FORM_GLYPH_SIZE}
        color={theme.colors.text.primary}
      />
      {!props.form.owed && !props.form.stamped && props.form.findings > 0 ? (
        <View style={styles.sealCount} pointerEvents="none">
          <Text
            testID={props.testID ? `${props.testID}-count` : undefined}
            variant="micro"
            emphasis="semiBold"
            style={styles.sealCountText}
          >
            {props.form.findings}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/** The Triage queue's token: three receding bars, the head the longest and in full ink, then the depth ("4", "25+"). */
export function NotchActivityQueue(
  props: Readonly<{
    form: Extract<ActivityItemForm, { kind: 'queue' }>;
    showsCount?: boolean;
    testID?: string;
  }>,
): React.ReactElement {
  const { theme } = useUnistyles();
  const bar = (scale: number, color: string) => (
    <View
      style={{
        width: QUEUE_BAR_WIDTH * scale,
        height: QUEUE_BAR_THICKNESS,
        borderRadius: QUEUE_BAR_THICKNESS / 2,
        backgroundColor: color,
      }}
    />
  );
  return (
    <View
      testID={props.testID}
      accessible
      accessibilityLabel={props.form.words ?? undefined}
      style={styles.queue}
    >
      <View style={styles.bars}>
        {bar(1, theme.colors.text.primary)}
        {bar(0.72, theme.colors.text.secondary)}
        {bar(0.45, theme.colors.text.tertiary)}
      </View>
      {props.showsCount !== false && props.form.countLabel ? (
        <Text
          testID={props.testID ? `${props.testID}-count` : undefined}
          variant="meta"
          emphasis="medium"
          style={styles.queueCount}
        >
          {props.form.countLabel}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * The queue's tail under its head: up to two lines, each in a lighter ink. The queue's bars stand on the decision row,
 * so the tail draws no bar-like markers of its own: the queue is drawn once (LA-NOTCH-ACCEPT #13).
 */
export function NotchActivityQueueTail(
  props: Readonly<{ tail: readonly string[] }>,
): React.ReactElement | null {
  const { theme } = useUnistyles();
  if (props.tail.length === 0) return null;
  return (
    <View style={styles.tail}>
      {props.tail.map((title, index) => {
        const color =
          index === 0
            ? theme.colors.text.secondary
            : theme.colors.text.tertiary;
        return (
          <View key={index} style={styles.tailLine}>
            <Text
              variant="meta"
              numberOfLines={1}
              style={[styles.tailText, { color }]}
            >
              {title}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

/**
 * An Execution run hanging from its parent Session: an elbow from the parent's mark column and one node per subagent,
 * the waiting one hollow. A stalled run never turns rose: it has not failed.
 */
export function NotchActivityBranch(
  props: Readonly<{
    form: Extract<ActivityItemForm, { kind: 'branch' }>;
    testID?: string;
  }>,
): React.ReactElement {
  const { theme } = useUnistyles();
  return (
    <View testID={props.testID} style={styles.branch}>
      <View
        style={[
          styles.elbow,
          { borderColor: theme.colors.text.tertiary },
          props.form.stalled ? styles.elbowStalled : null,
        ]}
      />
      <View style={styles.branchNodes}>
        {props.form.nodes.map((state, index) => (
          <NotchActivityNode
            key={index}
            state={state}
            size={NODE_SIZE - 2}
            testID={
              props.testID
                ? `${props.testID}-node-${index}-${state}`
                : undefined
            }
          />
        ))}
      </View>
    </View>
  );
}

/**
 * How long something has waited on you, in amber: with the dot on the mark, the one amber a waiting row carries.
 * One shared second serves every clock on screen and stops while the island is hidden. Once the person answers
 * (`stoppedAtMs`, from the press) it no longer waits on them: the figure stops there, in ink, and reads no clock
 * (the island's `Text(timerInterval:pauseTime:)`).
 */
export function NotchWaitTimer(
  props: Readonly<{ sinceMs: number; stoppedAtMs?: number | null; testID?: string; variant?: 'meta' | 'body' }>,
): React.ReactElement {
  if (props.stoppedAtMs != null) {
    return (
      <Text
        testID={props.testID ? `${props.testID}-stopped` : undefined}
        variant={props.variant ?? 'meta'}
        numberOfLines={1}
        style={[styles.wait, styles.waitStopped]}
      >
        {formatAgentActivityElapsed(props.stoppedAtMs - props.sinceMs)}
      </Text>
    );
  }
  return <NotchRunningWait {...props} />;
}

function NotchRunningWait(
  props: Readonly<{ sinceMs: number; testID?: string; variant?: 'meta' | 'body' }>,
): React.ReactElement {
  const nowMs = useAgentActivityClockNow();
  return (
    <Text
      testID={props.testID}
      variant={props.variant ?? 'meta'}
      numberOfLines={1}
      style={styles.wait}
    >
      {formatAgentActivityElapsed(nowMs - props.sinceMs)}
    </Text>
  );
}

const styles = StyleSheet.create((theme) => ({
  node: {
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  ring: {
    borderWidth: CONNECTOR_THICKNESS,
    alignItems: 'center',
    justifyContent: 'center',
  },
  centred: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  // The rail spans the line it stands on, ends on the content edges (or the one action), as on the island.
  rail: {
    flexDirection: 'row',
    alignItems: 'center',
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
  },
  connector: {
    flex: 1,
    minWidth: theme.space.s6,
    height: CONNECTOR_THICKNESS,
    marginHorizontal: theme.space.s2,
    borderRadius: CONNECTOR_THICKNESS / 2,
  },
  // The seal stands on the title's edge: its frame is the glyph, with no inset of its own (LA-NOTCH-ACCEPT #14).
  seal: {
    width: NOTCH_FORM_GLYPH_SIZE,
    height: NOTCH_FORM_GLYPH_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sealCount: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sealCountText: {
    color: theme.colors.text.primary,
    fontVariant: ['tabular-nums'],
  },
  queue: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
  },
  bars: {
    width: QUEUE_BAR_WIDTH,
    gap: QUEUE_BAR_GAP,
  },
  queueCount: {
    color: theme.colors.text.primary,
    fontVariant: ['tabular-nums'],
  },
  tail: {
    gap: theme.space.s2,
  },
  tailLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    minWidth: 0,
  },
  tailText: {
    flexShrink: 1,
  },
  branch: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: theme.space.s4,
  },
  elbow: {
    width: theme.space.s8,
    height: theme.space.s8,
    borderLeftWidth: CONNECTOR_THICKNESS,
    borderBottomWidth: CONNECTOR_THICKNESS,
    borderBottomLeftRadius: theme.space.s4,
    marginBottom: (NODE_SIZE - 2) / 2,
  },
  elbowStalled: {
    borderStyle: 'dashed',
  },
  branchNodes: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
  },
  wait: {
    color: theme.colors.state.attention.textForeground,
    fontVariant: ['tabular-nums'],
    flexShrink: 0,
  },
  waitStopped: {
    color: theme.colors.text.secondary,
  },
}));
