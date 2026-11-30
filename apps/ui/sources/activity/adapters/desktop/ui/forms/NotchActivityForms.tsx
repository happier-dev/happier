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
/** The receding bars of a Triage queue: the head's length, the bar's thickness. */
const QUEUE_BAR_WIDTH = 12;
const QUEUE_BAR_THICKNESS = 2;
/** The seal at the notch's glyph size (owner 2026-11-18: 14 pt marks on the island). */
export const NOTCH_FORM_GLYPH_SIZE = 14;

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

/** The Review seal: an outline while a verdict is owed or it reports, stamped once given. Its words say the tally. */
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

/** The queue's tail under its head: up to two lines, each in a lighter ink with a shorter marker. */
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
            <View
              style={{
                width: index === 0 ? 8 : 5,
                height: CONNECTOR_THICKNESS,
                borderRadius: 1,
                backgroundColor: color,
              }}
            />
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
 * One shared second serves every clock on screen and stops while the island is hidden.
 */
export function NotchWaitTimer(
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
  seal: {
    width: NOTCH_FORM_GLYPH_SIZE + theme.space.s4,
    height: NOTCH_FORM_GLYPH_SIZE + theme.space.s4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  queue: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
  },
  bars: {
    width: QUEUE_BAR_WIDTH,
    gap: theme.space.s2,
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
}));
