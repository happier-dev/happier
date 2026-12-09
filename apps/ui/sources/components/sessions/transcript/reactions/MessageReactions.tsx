import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type {
  MessageReactionV1,
  OpenedMessageReactionV1,
} from '@happier-dev/protocol/expressions/reactionsV1';
import { formatExpressionFallbackV1 } from '@happier-dev/protocol/expressions/expressionRefV1';
import {
  HAPPIER_PAGE_METRICS,
  HappierPressable,
} from '@happier-dev/plugin-ui/presentation';

import { Text } from '@/components/ui/text/Text';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { t } from '@/text';

import {
  messageReactionKey,
  summarizeMessageReactions,
  type MessageReactionPendingChange,
  type MessageReactionPillModel,
} from './messageReactionSummary';

/** The one change a reaction control asks its owner for; the owner seals, writes and settles it. */
export type MessageReactionChange = Readonly<
  | { operation: 'add'; reaction: MessageReactionV1 }
  | { operation: 'remove'; equalityToken: string }
>;
export type MessageReactionMutate = (
  change: MessageReactionChange,
) => Promise<Readonly<{ kind: string }>>;

/**
 * The viewer's reaction toggle on one message: the change shows at once and the owner's settled facts replace it.
 * One change is in flight per message; a refusal restores the settled pills and says so once.
 */
export function useMessageReactionToggle(
  input: Readonly<{
    messageId: string;
    reactions: readonly OpenedMessageReactionV1[];
    viewerAccountId: string;
    mutate: MessageReactionMutate;
  }>,
) {
  const [pending, setPending] =
    React.useState<MessageReactionPendingChange | null>(null);
  const pills = React.useMemo(
    () =>
      summarizeMessageReactions(
        input.reactions,
        input.viewerAccountId,
        pending,
      ),
    [input.reactions, input.viewerAccountId, pending],
  );
  const { messageId, mutate } = input;
  const pillsRef = React.useRef(pills);
  pillsRef.current = pills;
  const busy = pending !== null;
  const toggle = React.useCallback(
    async (reaction: MessageReactionV1) => {
      if (busy) return;
      const key = messageReactionKey(reaction);
      const own = pillsRef.current.find(
        (pill) => pill.key === key && pill.mine && pill.viewerToken,
      );
      const change: MessageReactionChange = own?.viewerToken
        ? { operation: 'remove', equalityToken: own.viewerToken }
        : { operation: 'add', reaction };
      setPending(
        change.operation === 'add'
          ? { key, operation: 'add', reaction }
          : { key, operation: 'remove' },
      );
      try {
        const outcome = await mutate(change);
        if (outcome.kind !== 'succeeded') {
          publishPresentationNotice({
            key: `message-reaction-failed:${messageId}`,
            severity: 'error',
            message: t('committedMessageActions.reactionFailed'),
          });
        }
      } finally {
        setPending(null);
      }
    },
    [busy, messageId, mutate],
  );
  return { pills, toggle, busy };
}

/** A reaction's face: Unicode as itself; a pack emoji as its `:label:` (also what an outsider sees, Owner Q1). */
export function MessageReactionGlyph(
  props: Readonly<{ reaction: MessageReactionV1 }>,
) {
  return props.reaction.kind === 'unicode' ? (
    <Text variant="body" style={styles.emoji}>
      {props.reaction.emoji}
    </Text>
  ) : (
    <Text variant="meta" style={styles.packLabel} numberOfLines={1}>
      {formatExpressionFallbackV1(props.reaction)}
    </Text>
  );
}

/** One reaction pill: the transcript's shared chip, the small control's height, pressed while it is yours. */
export function MessageReactionPill(
  props: Readonly<{
    testID: string;
    pill: MessageReactionPillModel;
    disabled?: boolean;
    onToggle: (reaction: MessageReactionV1) => void | Promise<void>;
    onOpenReactors?: (key: string) => void;
  }>,
) {
  const { theme } = useUnistyles();
  const { pill } = props;
  const active = theme.colors.state.active;
  return (
    <HappierPressable
      testID={props.testID}
      accessibilityRole="button"
      accessibilityLabel={
        pill.reaction.kind === 'unicode'
          ? pill.reaction.emoji
          : formatExpressionFallbackV1(pill.reaction)
      }
      accessibilityValue={{ text: String(pill.count) }}
      selected={pill.mine}
      disabled={props.disabled}
      onPress={() => props.onToggle(pill.reaction)}
      onLongPress={
        props.onOpenReactors ? () => props.onOpenReactors!(pill.key) : undefined
      }
      onContextMenu={
        props.onOpenReactors
          ? (event: unknown) => {
              (event as { preventDefault?: () => void })?.preventDefault?.();
              props.onOpenReactors!(pill.key);
            }
          : undefined
      }
      style={[
        styles.pill,
        pill.mine
          ? {
              backgroundColor: active.background,
              borderColor: active.foreground,
            }
          : { borderColor: theme.colors.border.default },
      ]}
    >
      <MessageReactionGlyph reaction={pill.reaction} />
      {pill.count > 1 ? (
        <Text
          variant="meta"
          emphasis="semiBold"
          style={[
            styles.count,
            {
              color: pill.mine
                ? active.foreground
                : theme.colors.text.secondary,
            },
          ]}
        >
          {pill.count}
        </Text>
      ) : null}
    </HappierPressable>
  );
}

/**
 * The pills under a message (Design Lab 4): one per expression, in the order people first reacted. Pressing one adds
 * or removes yours; a long press (a right click on the web) opens who reacted.
 */
export function MessageReactions(
  props: Readonly<{
    testID: string;
    messageId: string;
    reactions: readonly OpenedMessageReactionV1[];
    viewerAccountId: string;
    mutate: MessageReactionMutate;
    onOpenReactors?: (key: string) => void;
  }>,
) {
  const { pills, toggle, busy } = useMessageReactionToggle(props);
  if (pills.length === 0) return null;
  return (
    <MessageReactionPills
      testID={props.testID}
      pills={pills}
      disabled={busy}
      onToggle={toggle}
      onOpenReactors={props.onOpenReactors}
    />
  );
}

export function MessageReactionPills(
  props: Readonly<{
    testID: string;
    pills: readonly MessageReactionPillModel[];
    disabled?: boolean;
    onToggle: (reaction: MessageReactionV1) => void | Promise<void>;
    onOpenReactors?: (key: string) => void;
  }>,
) {
  if (props.pills.length === 0) return null;
  return (
    <View testID={props.testID} style={styles.row}>
      {props.pills.map((pill) => (
        <MessageReactionPill
          key={pill.key}
          testID={`${props.testID}:pill:${pill.key}`}
          pill={pill}
          disabled={props.disabled}
          onToggle={props.onToggle}
          onOpenReactors={props.onOpenReactors}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.space.s4,
    marginTop: theme.space.s6,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
    minHeight: HAPPIER_PAGE_METRICS.smallControlHeightPx,
    paddingHorizontal: theme.space.s8,
    borderRadius: HAPPIER_PAGE_METRICS.smallControlHeightPx / 2,
    borderWidth: StyleSheet.hairlineWidth,
  },
  emoji: { color: theme.colors.text.primary },
  packLabel: { color: theme.colors.text.secondary, flexShrink: 1 },
  count: { fontVariant: ['tabular-nums'] },
}));
