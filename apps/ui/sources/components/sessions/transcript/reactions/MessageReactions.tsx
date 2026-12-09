import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type {
  MessageReactionV1,
  OpenedMessageReactionV1,
} from '@happier-dev/protocol/expressions/reactionsV1';
import {
  formatExpressionFallbackV1,
  type PackAssetExpressionRefV1,
} from '@happier-dev/protocol/expressions/expressionRefV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import {
  HAPPIER_PAGE_METRICS,
  HappierPressable,
} from '@happier-dev/plugin-ui/presentation';

import { packAssetKey } from '@/components/store/catalog/resolveAssetPackPickerData';
import { MediaPicture } from '@/components/ui/media/MediaPicture';
import { Text } from '@/components/ui/text/Text';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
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
export type MessageReactionMutateOutcome = Readonly<{
  kind: string;
  errorCode?: string;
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
  const code = outcome.errorCode;
  if (code === 'canceled') return null;
  if (code === 'outcome_unknown') {
    return {
      key: `message-reaction-failed:${messageId}`,
      severity: 'warning',
      code,
      message: outcome.message ?? t('session.access.outcomeUnknown'),
    };
  }
  const message = outcome.message
    ?? (code === 'discussion_content_unavailable' || code === 'session_content_unavailable'
      ? t('errors.operationFailed')
      : t('committedMessageActions.reactionFailed'));
  return {
    key: `message-reaction-failed:${messageId}`,
    severity: 'error',
    ...(code ? { code } : {}),
    message,
  };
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
          const notice = presentReactionFailureNotice(messageId, outcome);
          if (notice) publishPresentationNotice(notice);
        } else if (outcome.wakeStatus === 'delivery_unknown') {
          publishPresentationNotice({
            key: `message-reaction-wake-unknown:${messageId}`,
            severity: 'warning',
            code: 'delivery_unknown',
            message: t('committedMessageActions.reactionWakeDeliveryUnknown'),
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

export type ReactionAssetUriResolver = (reaction: PackAssetExpressionRefV1) => string | null;

const EMPTY_ASSET_URIS: ReadonlyMap<string, string> = new Map();

function useResolvedReactionAssetUris(
  pills: readonly MessageReactionPillModel[],
  accountLifetime?: ServerAccountScopeLifetime,
  override?: ReactionAssetUriResolver,
): ReactionAssetUriResolver | undefined {
  const [resolved, setResolved] = React.useState<ReadonlyMap<string, string>>(EMPTY_ASSET_URIS);
  const packRefs = React.useMemo(
    () => pills.flatMap((pill) => (pill.reaction.kind === 'pack_asset' ? [pill.reaction] : [])),
    [pills],
  );
  const packSignature = React.useMemo(
    () => packRefs.map((ref) => packAssetKey(ref)).join('|'),
    [packRefs],
  );
  React.useEffect(() => {
    if (override || !accountLifetime?.isCurrent() || packRefs.length === 0) {
      setResolved(EMPTY_ASSET_URIS);
      return;
    }
    const abort = new AbortController();
    const retire = accountLifetime.onRetire(() => {
      abort.abort();
      setResolved(EMPTY_ASSET_URIS);
    });
    void import('@/components/discussions/readDiscussionAssetMember')
      .then(async ({ readDiscussionAssetMembers }) => {
        if (abort.signal.aborted) return;
        const members = await readDiscussionAssetMembers(accountLifetime.scope, packRefs, abort.signal);
        if (abort.signal.aborted) return;
        const next = new Map<string, string>();
        for (let i = 0; i < packRefs.length; i += 1) {
          const member = members[i];
          if (member) {
            next.set(packAssetKey(packRefs[i]!), `data:${member.mediaType};base64,${encodeBase64(member.bytes)}`);
          }
        }
        setResolved(next.size > 0 ? next : EMPTY_ASSET_URIS);
      })
      .catch(() => { /* Denied or purged pack members stay on their authored label. */ });
    return () => { abort.abort(); retire.dispose(); };
  }, [accountLifetime, override, packSignature]);
  return React.useMemo(() => {
    if (override) return override;
    if (resolved.size === 0) return undefined;
    return (reaction: PackAssetExpressionRefV1) => resolved.get(packAssetKey(reaction)) ?? null;
  }, [override, resolved]);
}

const packGlyphSize = { width: 18, height: 18 };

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
  if (props.assetUri) {
    return (
      <MediaPicture
        kind="image"
        uri={props.assetUri}
        size={packGlyphSize}
        accessibilityLabel={formatExpressionFallbackV1(props.reaction)}
      />
    );
  }
  return (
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
    assetUri?: string | null;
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
  if (pills.length === 0) return null;
  return (
    <MessageReactionPills
      testID={props.testID}
      pills={pills}
      disabled={busy}
      accountLifetime={props.accountLifetime}
      resolveAssetUri={props.resolveAssetUri}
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
    accountLifetime?: ServerAccountScopeLifetime;
    resolveAssetUri?: ReactionAssetUriResolver;
    onToggle: (reaction: MessageReactionV1) => void | Promise<void>;
    onOpenReactors?: (key: string) => void;
  }>,
) {
  const resolveAssetUri = useResolvedReactionAssetUris(
    props.pills,
    props.accountLifetime,
    props.resolveAssetUri,
  );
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
              ? resolveAssetUri?.(pill.reaction) ?? null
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
  emoji: { color: theme.colors.text.primary },
  packLabel: { color: theme.colors.text.secondary, flexShrink: 1 },
  count: { fontVariant: ['tabular-nums'] },
}));
