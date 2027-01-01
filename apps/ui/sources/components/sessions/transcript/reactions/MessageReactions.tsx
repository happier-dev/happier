import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type {
  MessageReactionChangeV1,
  MessageReactionV1,
  OpenedMessageReactionV1,
} from '@happier-dev/protocol/expressions/reactionsV1';
import {
  formatExpressionFallbackV1,
  type PackAssetExpressionRefV1,
} from '@happier-dev/protocol/expressions/expressionRefV1';
import { resolveMessageReactionToggle } from '@happier-dev/plugin-ui/data';
import {
  HAPPIER_PAGE_METRICS,
  HappierPressable,
} from '@happier-dev/plugin-ui/presentation';

import { discussionFailureLabel } from '@/components/discussions/discussionFailureLabel';
import { packAssetKey } from '@/components/store/catalog/resolveAssetPackPickerData';
import { findUnicodeEmoji } from '@/components/expressions/unicodeEmojiCatalog';
import { useExactPackAssetUris } from '@/components/expressions/useExactPackAssetUris';
import { PackEmojiGlyph } from '@/components/expressions/PackEmojiGlyph';
import { Text } from '@/components/ui/text/Text';
import { EMOJI_TYPOGRAPHY } from '@/constants/Typography';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { getSessionInputFailureLabelKey } from '@/components/sessions/pending/pendingMessageVisualState';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveMachineAccessWithdrawalCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { t } from '@/text';

import {
  messageReactionKey,
  summarizeMessageReactions,
  type MessageReactionPendingChange,
  type MessageReactionPillModel,
} from './messageReactionSummary';

/** The one change a reaction control asks its owner for; the owner seals, writes and settles it. */
export type MessageReactionChange = MessageReactionChangeV1;
export type MessageReactionMutateOutcome = Readonly<{
  kind: string;
  errorCode?: string;
  failureCause?: ActionFailureCauseV1;
  message?: string;
  wakeStatus?: 'fact_only' | 'queued' | 'removed' | 'already_delivered' | 'delivery_unknown';
}>;
export type MessageReactionMutate = (
  change: MessageReactionChange,
) => Promise<MessageReactionMutateOutcome>;

function presentReactionFailureNotice(
  messageId: string,
  outcome: MessageReactionMutateOutcome,
): Readonly<{ key: string; severity: 'warning' | 'error'; code?: string; message: string }> | null {
  const { errorCode: code, failureCause } = outcome;
  if (code === 'canceled') return null;
  if (code === 'outcome_unknown') {
    return {
      key: `message-reaction-failed:${messageId}`,
      severity: 'warning',
      code,
      message: outcome.message ?? t('session.access.outcomeUnknown'),
    };
  }
  const admissionLabel = getSessionInputFailureLabelKey({ code });
  const message = outcome.message
    ?? resolveMachineAccessWithdrawalCopy(failureCause?.errorCode)
    ?? (admissionLabel ? t(admissionLabel)
      : code === 'discussion_content_unavailable' ? discussionFailureLabel(code)
      : code === 'session_content_unavailable' ? t('session.access.unavailable')
      : t('committedMessageActions.reactionFailed'));
  return {
    key: `message-reaction-failed:${messageId}`,
    severity: 'error',
    ...(code ? { code } : {}),
    message,
  };
}

export function reportMessageReactionMutationOutcome(messageId: string, outcome: MessageReactionMutateOutcome): void {
  if (outcome.kind !== 'succeeded') {
    const notice = presentReactionFailureNotice(messageId, outcome);
    if (notice) publishPresentationNotice(notice);
  } else if (outcome.wakeStatus === 'delivery_unknown') {
    publishPresentationNotice({
      key: `message-reaction-wake-unknown:${messageId}`,
      severity: 'warning',
      code: 'delivery_unknown',
      message: t('committedMessageActions.reactionWakeDeliveryUnknown'),
    });
  } else if (outcome.wakeStatus === 'removed') {
    publishPresentationNotice({
      key: `message-reaction-wake-removed:${messageId}`,
      severity: 'info',
      message: t('committedMessageActions.reactionWakeRemoved'),
    });
  }
}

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
    React.useState<MessageReactionPendingChange | { operation: 'replace' } | null>(null);
  const optimisticChange = pending?.operation === 'replace' ? null : pending;
  const pills = React.useMemo(
    () =>
      summarizeMessageReactions(
        input.reactions,
        input.viewerAccountId,
        optimisticChange,
      ),
    [input.reactions, input.viewerAccountId, optimisticChange],
  );
  const { messageId, mutate } = input;
  const pillsRef = React.useRef(pills);
  pillsRef.current = pills;
  const busy = pending !== null;
  const settle = React.useCallback(async (
    change: MessageReactionChange,
    presentation: NonNullable<typeof pending>,
  ) => {
    setPending(presentation);
    try {
      reportMessageReactionMutationOutcome(messageId, await mutate(change));
    } finally {
      setPending(null);
    }
  }, [messageId, mutate]);
  const toggle = React.useCallback(
    async (reaction: MessageReactionV1) => {
      if (busy) return;
      const { key, change } = resolveMessageReactionToggle(pillsRef.current, reaction);
      await settle(change,
        change.operation === 'add'
          ? { key, operation: 'add', reaction }
          : { key, operation: 'remove' },
      );
    },
    [busy, settle],
  );
  const replace = React.useCallback(async (replacesEqualityToken: string, reaction: MessageReactionV1) => {
    if (busy) return;
    const previous = pillsRef.current.find((pill) => pill.viewerToken === replacesEqualityToken);
    if (!previous || previous.key === messageReactionKey(reaction)) return;
    await settle({ operation: 'replace', reaction, replacesEqualityToken }, { operation: 'replace' });
  }, [busy, settle]);
  return { pills, toggle, replace, busy };
}

/** Keep an open list across an optimistic change, then close when its settled list is empty. */
export function useMessageReactorSelection(hasReactors: boolean, busy: boolean) {
  const [reactorsTab, setReactorsTab] = React.useState<Readonly<{ key: string | null }> | null>(null);
  if (reactorsTab !== null && !hasReactors && !busy) setReactorsTab(null);
  const openReactors = React.useCallback((key: string | null) => setReactorsTab({ key }), []);
  const closeReactors = React.useCallback(() => setReactorsTab(null), []);
  return { reactorsTab, openReactors, closeReactors };
}

export type ReactionAssetUriResolver = (reaction: PackAssetExpressionRefV1) => string | null;

export function useResolvedReactionAssetUris(
  pills: readonly MessageReactionPillModel[],
  accountLifetime?: ServerAccountScopeLifetime,
  override?: ReactionAssetUriResolver,
): ReactionAssetUriResolver | undefined {
  const packRefs = React.useMemo(
    () => pills.flatMap((pill) => (pill.reaction.kind === 'pack_asset' ? [pill.reaction] : [])),
    [pills],
  );
  const resolved = useExactPackAssetUris(packRefs, accountLifetime, !override);
  return React.useMemo(() => {
    if (override) return override;
    if (resolved.size === 0) return undefined;
    return (reaction: PackAssetExpressionRefV1) => resolved.get(packAssetKey(reaction)) ?? null;
  }, [override, resolved]);
}

export function formatMessageReactionLabel(reaction: MessageReactionV1): string {
  return reaction.kind === 'unicode'
    ? findUnicodeEmoji(reaction.emoji)?.name ?? reaction.emoji
    : formatExpressionFallbackV1(reaction);
}

/** A reaction's face: Unicode as itself; an authorized pack emoji as its image, falling back to `:label:` (Owner Q1). */
export function MessageReactionGlyph(
  props: Readonly<{ reaction: MessageReactionV1; assetUri?: string | null }>,
) {
  if (props.reaction.kind === 'unicode') {
    return (
      <Text variant="body" style={styles.emoji}>
        {props.reaction.emoji}
      </Text>
    );
  }
  return <PackEmojiGlyph expression={props.reaction} assetUri={props.assetUri} />;
}

/** One reaction pill: the transcript's shared chip, the small control's height, pressed while it is yours. */
export function MessageReactionPill(
  props: Readonly<{
    testID: string;
    pill: MessageReactionPillModel;
    disabled?: boolean;
    assetUri?: string | null;
    onToggle?: (reaction: MessageReactionV1) => void | Promise<void>;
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
      accessibilityLabel={formatMessageReactionLabel(pill.reaction)}
      accessibilityValue={{ text: String(pill.count) }}
      selected={pill.mine}
      disabled={props.disabled}
      onPress={props.onToggle ? () => props.onToggle?.(pill.reaction) : () => props.onOpenReactors?.(pill.key)}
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
      <MessageReactionGlyph reaction={pill.reaction} assetUri={props.assetUri} />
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
    accountLifetime?: ServerAccountScopeLifetime;
    resolveAssetUri?: ReactionAssetUriResolver;
    onOpenReactors?: (key: string) => void;
  }>,
) {
  const { pills, toggle, busy } = useMessageReactionToggle(props);
  const resolveAssetUri = useResolvedReactionAssetUris(pills, props.accountLifetime, props.resolveAssetUri);
  if (pills.length === 0) return null;
  return (
    <MessageReactionPills
      testID={props.testID}
      pills={pills}
      disabled={busy}
      resolveAssetUri={resolveAssetUri}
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
    resolveAssetUri?: ReactionAssetUriResolver;
    onToggle?: (reaction: MessageReactionV1) => void | Promise<void>;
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
          assetUri={
            pill.reaction.kind === 'pack_asset'
              ? props.resolveAssetUri?.(pill.reaction) ?? null
              : null
          }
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
  emoji: { color: theme.colors.text.primary, ...EMOJI_TYPOGRAPHY },
  count: { fontVariant: ['tabular-nums'] },
}));
