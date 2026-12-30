import type { ReactElement, ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import {
  resolveHappierUiPalette,
  useOptionalHappierUiPalette,
} from '../../environment/context.js';
import { HAPPIER_SPACE_STEPS } from '../../environment/spacing.js';
import {
  HappierMetadata,
  type HappierMetadataEntry,
} from '../../presentation/content/Foundation.js';
import { HappierText } from '../../presentation/text/Text.js';
import { Button } from '../Button.js';
import { Icon } from '../Icon.js';
import { Stack } from '../Layout.js';
import { usePluginTheme, usePluginTranslation } from '../PluginUiProvider.js';
import { SetupSteps, type SetupStep } from '../Setup.js';
import { Text } from '../Text.js';

const K = 'happier.plugin-ui.alwaysOn.wake';

/** The five custody steps, in order: three on the Home, two on the person's machine. */
export const ALWAYS_ON_WAKE_STEPS = [
  'received',
  'statusNoteSent',
  'waking',
  'agentWorking',
  'replied',
] as const;
export type AlwaysOnWakeStep = (typeof ALWAYS_ON_WAKE_STEPS)[number];

export type AlwaysOnWakeMessage = Readonly<{
  kind: 'incoming' | 'statusNote' | 'reply';
  text: string;
  /** Who and when, under the message ("Ana · 02:13"). */
  meta: string;
}>;

export type AlwaysOnWakeViewProps = Readonly<{
  /** The Home that received the message, by its display name. */
  homeName: string;
  /** The step being worked on; every earlier step is done, `replied` finishes the rail. */
  current: AlwaysOnWakeStep;
  /** Recorded completions. A skipped step stays unmarked. */
  completed?: readonly AlwaysOnWakeStep[];
  /** A plaintext Account names the machine without an encryption label. */
  plainMachineLabel?: string;
  /** When each finished step happened ("02:13:08"). */
  stepTimes?: Partial<Record<AlwaysOnWakeStep, string | undefined>>;
  machine: Readonly<{
    title: string;
    summary: string;
    elapsed?: string;
    mark?: ReactNode;
    facts: readonly HappierMetadataEntry[];
    /** The one step that helps while the machine waits for the reader. */
    action?: Readonly<{ label: string; onPress(): void }>;
  }>;
  channel: Readonly<{
    mark?: ReactNode;
    title: string;
    messages: readonly AlwaysOnWakeMessage[];
    agentTyping: boolean;
  }>;
  /** Phone: the five steps stack as a list, since one line of five cannot fit at 390. */
  compact?: boolean;
  testID?: string;
}>;

function useStepTitles(): Record<AlwaysOnWakeStep, string> {
  const t = usePluginTranslation();
  return {
    received: t(`${K}.step.received`, 'Received'),
    statusNoteSent: t(`${K}.step.statusNoteSent`, 'Status note sent'),
    waking: t(`${K}.step.waking`, 'Waking the machine'),
    agentWorking: t(`${K}.step.agentWorking`, 'Agent working'),
    replied: t(`${K}.step.replied`, 'Replied'),
  };
}

/**
 * The 2 AM wake, as it happens: who holds the message at each step (the Home receives it, notes it and wakes the
 * target; the person's machine reads it end-to-end encrypted, runs the agent and replies), the machine's state, and
 * the conversation the person sees in their chat app. Read-only: every fact comes from the delivery's lifecycle owner.
 */
export function AlwaysOnWakeView(props: AlwaysOnWakeViewProps): ReactElement {
  const theme = usePluginTheme();
  const palette =
    useOptionalHappierUiPalette(theme) ?? resolveHappierUiPalette(theme);
  const t = usePluginTranslation();
  const titles = useStepTitles();
  const currentIndex = ALWAYS_ON_WAKE_STEPS.indexOf(props.current);
  const finished = props.current === 'replied';
  const steps: SetupStep[] = ALWAYS_ON_WAKE_STEPS.map((key, index) => {
    const done = props.completed?.includes(key) ?? (index < currentIndex || (finished && index === currentIndex));
    const time = props.stepTimes?.[key];
    return {
      key,
      state: done ? 'done' : index === currentIndex ? 'running' : 'upcoming',
      title: titles[key],
      ...(time ? { meta: time } : {}),
      testID: `${props.testID ?? 'always-on-wake'}-step-${key}`,
    };
  });
  const border = { borderColor: palette.controlBorder };
  const hasMachineFacts = props.machine.facts.length > 0;
  const showMachine = Boolean(props.machine.summary || props.machine.elapsed || props.machine.mark || hasMachineFacts);
  const showChat = props.channel.messages.length > 0 || props.channel.agentTyping;
  return (
    <Stack gap="large" testID={props.testID ?? 'always-on-wake'}>
      <View style={[styles.card, border]}>
        <View style={styles.brackets}>
          <View
            style={[styles.bracket, border]}
            testID={`${props.testID ?? 'always-on-wake'}-home`}
          >
            <Text
              value={t(`${K}.home.title`, 'On {home}', {
                home: props.homeName,
              })}
              variant="body"
              emphasis="medium"
            />
            <Text
              value={t(
                `${K}.home.detail`,
                'Receives the message, sends the status note, wakes the target.',
              )}
              variant="meta"
              tone="secondary"
            />
          </View>
          <View
            style={[
              styles.bracket,
              styles.bracketEnd,
              { borderColor: theme.colors.success },
            ]}
            testID={`${props.testID ?? 'always-on-wake'}-machine`}
          >
            <Text
              value={props.plainMachineLabel ?? t(
                `${K}.machine.title`,
                'On your machine · end-to-end encrypted',
              )}
              variant="body"
              emphasis="medium"
            />
            <Text
              value={t(
                `${K}.machine.detail`,
                'Reads the message, runs the agent, writes the reply.',
              )}
              variant="meta"
              tone="secondary"
            />
          </View>
        </View>
        <SetupSteps
          variant={props.compact ? 'compact' : 'strip'}
          steps={steps}
          testID={`${props.testID ?? 'always-on-wake'}-rail`}
        />
      </View>
      {showMachine || showChat ? (
        <View style={styles.grid}>
          {showMachine ? (
            <View style={[styles.card, styles.cell, border]}>
              <View style={styles.machineHead}>
                {props.machine.mark ?? null}
                <View style={styles.grow}>
                  <Text value={props.machine.title} variant="label" />
                  {props.machine.summary ? (
                    <Text value={props.machine.summary} variant="body" tone="secondary" />
                  ) : null}
                </View>
                {props.machine.elapsed ? (
                  <Text value={props.machine.elapsed} variant="meta" tone="muted" />
                ) : null}
              </View>
              {props.machine.action ? (
                <View style={styles.machineAction}>
                  <Button
                    title={props.machine.action.label}
                    variant="secondary"
                    size="small"
                    onPress={props.machine.action.onPress}
                    testID={`${props.testID ?? 'always-on-wake'}-machine-action`}
                  />
                </View>
              ) : null}
              {hasMachineFacts ? (
                <>
                  <View style={[styles.rule, { backgroundColor: palette.rowDivider }]} />
                  <HappierMetadata theme={theme} entries={props.machine.facts} />
                </>
              ) : null}
            </View>
          ) : null}
          {showChat ? (
            <View
              style={[styles.card, styles.cell, border]}
              testID={`${props.testID ?? 'always-on-wake'}-chat`}
            >
              <View style={styles.chatHead}>
                {props.channel.mark ?? null}
                <Text value={props.channel.title} variant="meta" tone="secondary" />
              </View>
              <Stack gap="small">
                {props.channel.messages.map((message, index) => (
                  <View
                    key={index}
                    style={[
                      styles.bubble,
                      message.kind === 'incoming'
                        ? [
                            styles.bubbleIncoming,
                            { backgroundColor: theme.colors.text },
                          ]
                        : [border, styles.bubbleOutgoing],
                    ]}
                  >
                    {message.kind === 'incoming' ? (
                      // The person's own message, as their chat app draws it: ink bubble, page-coloured words.
                      <HappierText variant="body" style={{ color: palette.page }}>{message.text}</HappierText>
                    ) : (
                      <Text value={message.text} variant="body" />
                    )}
                    <View style={styles.bubbleMeta}>
                      {message.kind === 'statusNote' ? (
                        <Icon name="run" size="small" tone="secondary" />
                      ) : null}
                      {message.kind === 'reply' && !props.plainMachineLabel ? (
                        <Icon name="locked" size="small" tone="secondary" />
                      ) : null}
                      {message.kind === 'incoming' ? (
                        <HappierText variant="meta" style={{ color: palette.page, opacity: 0.7 }}>{message.meta}</HappierText>
                      ) : (
                        <Text value={message.meta} variant="meta" tone="secondary" />
                      )}
                    </View>
                  </View>
                ))}
                {props.channel.agentTyping ? (
                  <Text
                    value={t(`${K}.typing`, 'The agent is writing…')}
                    variant="meta"
                    tone="muted"
                    testID={`${props.testID ?? 'always-on-wake'}-typing`}
                  />
                ) : null}
              </Stack>
            </View>
          ) : null}
        </View>
      ) : null}
    </Stack>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
    padding: HAPPIER_SPACE_STEPS.s20,
    gap: HAPPIER_SPACE_STEPS.s16,
  },
  brackets: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: HAPPIER_SPACE_STEPS.s12,
  },
  bracket: {
    flexGrow: 3,
    flexBasis: 260,
    borderWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: 0,
    borderTopLeftRadius: 6,
    borderTopRightRadius: 6,
    paddingHorizontal: HAPPIER_SPACE_STEPS.s10,
    paddingTop: HAPPIER_SPACE_STEPS.s6,
    gap: HAPPIER_SPACE_STEPS.s2,
  },
  bracketEnd: { flexGrow: 2, flexBasis: 200 },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: HAPPIER_SPACE_STEPS.s16,
  },
  cell: { flexGrow: 1, flexBasis: 300 },
  machineHead: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: HAPPIER_SPACE_STEPS.s12,
  },
  grow: { flex: 1, gap: HAPPIER_SPACE_STEPS.s2 },
  machineAction: { flexDirection: 'row' },
  rule: { height: StyleSheet.hairlineWidth },
  chatHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: HAPPIER_SPACE_STEPS.s8,
  },
  bubble: {
    borderRadius: 12,
    paddingHorizontal: HAPPIER_SPACE_STEPS.s12,
    paddingVertical: HAPPIER_SPACE_STEPS.s10,
    gap: HAPPIER_SPACE_STEPS.s4,
    maxWidth: '86%',
  },
  bubbleIncoming: { alignSelf: 'flex-end' },
  bubbleOutgoing: {
    alignSelf: 'flex-start',
    borderWidth: StyleSheet.hairlineWidth,
  },
  bubbleMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: HAPPIER_SPACE_STEPS.s4,
  },
});
