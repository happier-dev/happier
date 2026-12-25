import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { MessageReactionV1 } from '@happier-dev/protocol/expressions/reactionsV1';
import {
  HAPPIER_PAGE_METRICS,
  HappierFilterChip,
  HappierPressable,
} from '@happier-dev/plugin-ui/presentation';

import { Avatar } from '@/components/ui/avatar/Avatar';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import {
  MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS,
  Popover,
} from '@/components/ui/popover';
import { Text } from '@/components/ui/text/Text';
import { EMOJI_TYPOGRAPHY } from '@/constants/Typography';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { ExpressionPicker } from '@/components/expressions/ExpressionPicker';
import { isEmojiPack, projectExpressionPackBrowse } from '@/components/expressions/expressionCatalog';
import { recordExpressionRecent, useExpressionRecents } from '@/components/expressions/expressionRecents';
import { packAssetKey } from '@/components/store/catalog/resolveAssetPackPickerData';
import { useInstalledAssetPacks } from '@/components/store/catalog/storeAssetsInstalled';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { AgentInputContentPopover } from '@/components/sessions/agentInput/components/AgentInputContentPopover';

import { formatMessageReactionLabel, MessageReactionGlyph, type ReactionAssetUriResolver } from './MessageReactions';
import { messageReactionKey, type MessageReactionPillModel } from './messageReactionSummary';

const REACTOR_AVATAR_PX = 28;
const REACTOR_LIST_WIDTH_PX = 320;
const QUICK_BAR_PORTAL_OPTIONS = { ...MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS, sizeToContent: true, anchorAlignVertical: 'start' } as const;
const REACTOR_LIST_PORTAL_OPTIONS = { ...MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS, anchorAlign: 'auto' } as const;

/**
 * The quick bar ☺+ opens (Design Lab 4): six reactions and + for the full picker, beside the pressed control so it
 * never covers the message or its pills. Opened only on press; it holds reactions only.
 */
export function MessageQuickReactionPopover(
  props: Readonly<{
    testID: string;
    open: boolean;
    anchorRef: React.RefObject<View | null>;
    quickReactions: readonly string[];
    accountLifetime?: ServerAccountScopeLifetime | null;
    onClose: () => void;
    onPick: (reaction: MessageReactionV1) => void;
    /** Opens the Expression Picker in reaction mode; omitted while the picker cannot open here. */
    onMore?: () => void;
  }>,
) {
  const { theme } = useUnistyles();
  // Desktop cells take the control height; a phone's take its toolbar row (Lab 4 Round 4).
  const cellPx = useDeviceType() === 'phone'
    ? HAPPIER_PAGE_METRICS.collectionToolbarHeightPx
    : HAPPIER_PAGE_METRICS.controlHeightPx;
  const cell = { width: cellPx, height: cellPx };
  const lifetime = props.accountLifetime ?? null;
  const recents = useExpressionRecents(props.open && lifetime?.isCurrent() ? lifetime.scope : null);
  const recentPackIds = React.useMemo(
    () => recents.flatMap(recent => recent.kind === 'pack_asset' ? [recent.packId] : []),
    [recents],
  );
  const packs = useInstalledAssetPacks(props.open, lifetime, recentPackIds);
  const choices = React.useMemo(() => {
    const { installed } = projectExpressionPackBrowse(packs.filter(isEmojiPack));
    const entries = new Map<string, Readonly<{ reaction: MessageReactionV1; assetUri?: string }>>();
    for (const recent of recents) {
      if (recent.kind === 'unicode') {
        entries.set(messageReactionKey(recent), { reaction: recent });
      } else {
        const item = installed.get(packAssetKey(recent));
        if (item) entries.set(messageReactionKey(item.ref), { reaction: item.ref, assetUri: item.uri });
      }
    }
    for (const emoji of props.quickReactions) {
      const reaction = { kind: 'unicode', emoji } as const;
      const key = messageReactionKey(reaction);
      if (!entries.has(key)) entries.set(key, { reaction });
    }
    return [...entries].slice(0, props.quickReactions.length);
  }, [packs, props.quickReactions, recents]);
  return (
    <Popover
      open={props.open}
      anchorRef={props.anchorRef as React.RefObject<View>}
      placement="right"
      gap={theme.space.s4}
      onRequestClose={props.onClose}
      // Sized to its six reactions and +, not to the popover width cap (W5 QA: ~512 px of trailing space).
      portal={QUICK_BAR_PORTAL_OPTIONS}
    >
      {() => (
        <FloatingOverlay surfaceChrome="theme" scrollEnabled={false}>
          <View
            testID={props.testID}
            style={styles.quickRow}
            accessibilityRole="toolbar"
          >
            {choices.map(([key, { reaction, assetUri }]) => (
              <HappierPressable
                key={key}
                testID={`${props.testID}:${reaction.kind === 'unicode' ? reaction.emoji : key}`}
                accessibilityRole="button"
                accessibilityLabel={formatMessageReactionLabel(reaction)}
                style={[styles.quickCell, cell]}
                onPress={() => {
                  if (lifetime?.isCurrent()) recordExpressionRecent(lifetime.scope, reaction);
                  props.onPick(reaction);
                  props.onClose();
                }}
              >
                {reaction.kind === 'unicode' ? (
                  <Text variant="title" style={styles.quickEmoji}>{reaction.emoji}</Text>
                ) : <MessageReactionGlyph reaction={reaction} assetUri={assetUri} />}
              </HappierPressable>
            ))}
            {props.onMore ? (
              <>
                <View style={styles.quickDivider} />
                <HappierPressable
                  testID={`${props.testID}:more`}
                  accessibilityRole="button"
                  accessibilityLabel={t(
                    'committedMessageActions.moreReactions',
                  )}
                  hasPopup="dialog"
                  style={[styles.quickCell, cell]}
                  onPress={() => {
                    props.onClose();
                    props.onMore!();
                  }}
                >
                  <Icon
                    name="plus"
                    size={ICON_SIZE.xs}
                    color={theme.colors.text.secondary}
                  />
                </HappierPressable>
              </>
            ) : null}
          </View>
        </FloatingOverlay>
      )}
    </Popover>
  );
}

/**
 * The quick bar's +: the Expression Picker in reaction mode (titled React, Emoji only), in the composer
 * picker's own frame (its capped panel beside the control, its sheet on a phone). Stickers and GIFs are messages, not
 * reactions, so they never offer themselves here.
 */
export function MessageReactionPickerPopover(props: Readonly<{
  testID: string;
  open: boolean;
  anchorRef: React.RefObject<View | null>;
  onClose: () => void;
  onPick: (reaction: MessageReactionV1) => void;
  accountLifetime?: ServerAccountScopeLifetime | null;
}>) {
  const { onClose, onPick } = props;
  const pick = React.useCallback((reaction: MessageReactionV1) => {
    onPick(reaction);
    onClose();
  }, [onClose, onPick]);
  return (
    <AgentInputContentPopover
      open={props.open}
      anchorRef={props.anchorRef}
      onRequestClose={onClose}
      scrollEnabled={false}
      phonePresentation="sheet"
      header={{ title: t('agentInput.expressions.react'), placement: 'label' }}
      testID={`${props.testID}:popover`}
      content={({ maxHeight }) => (
        <View style={{ height: maxHeight }}>
          <ExpressionPicker testID={props.testID} mode="react" onPick={pick} onClose={onClose} accountLifetime={props.accountLifetime} />
        </View>
      )}
    />
  );
}

export type MessageReactorPresentation = Readonly<{
  label: string;
  avatar: Readonly<{ id: string; imageUrl: string | null | undefined }>;
}>;

/**
 * Who reacted (Lab 4 Round 3): opened on press only, a tab per expression, each person's Account avatar. The viewer's
 * own row says how to take a reaction back, and pressing one of their reactions there removes it.
 */
export function MessageReactorListPopover(
  props: Readonly<{
    testID: string;
    open: boolean;
    anchorRef: React.RefObject<View | null>;
    pills: readonly MessageReactionPillModel[];
    /** The tab to open on; null opens All. */
    initialKey: string | null;
    viewerAccountId: string;
    resolveActor: (accountId: string) => MessageReactorPresentation;
    resolveAssetUri?: ReactionAssetUriResolver;
    onToggle?: (reaction: MessageReactionV1) => void;
    onReplace?: (token: string) => void;
    onClose: () => void;
  }>,
) {
  const { theme } = useUnistyles();
  const [tab, setTab] = React.useState<string | null>(props.initialKey);
  React.useEffect(() => {
    if (props.open) setTab(props.initialKey);
  }, [props.initialKey, props.open]);
  const shown =
    tab === null ? props.pills : props.pills.filter((pill) => pill.key === tab);
  const actors = React.useMemo(() => {
    const byActor = new Map<string, MessageReactionPillModel[]>();
    for (const pill of shown)
      for (const actorId of pill.actorIds)
        byActor.set(actorId, [...(byActor.get(actorId) ?? []), pill]);
    // You first, as the one row you can act on; everyone else in the order they reacted.
    return [...byActor].sort(
      ([left], [right]) =>
        Number(right === props.viewerAccountId) -
        Number(left === props.viewerAccountId),
    );
  }, [props.viewerAccountId, shown]);
  const renderGlyph = (reaction: MessageReactionV1) => (
    <MessageReactionGlyph
      reaction={reaction}
      assetUri={reaction.kind === 'pack_asset' ? props.resolveAssetUri?.(reaction) : undefined}
    />
  );
  const total = props.pills.reduce((sum, pill) => sum + pill.count, 0);
  const active = theme.colors.state.active;
  const tabChip = (
    key: string | null,
    content: React.ReactNode,
    label: string,
  ) => {
    const selected = tab === key;
    return (
      <HappierFilterChip
        key={key ?? 'all'}
        gap={theme.space.s4}
        testID={`${props.testID}:tab:${key ?? 'all'}`}
        accessibilityRole="tab"
        selected={selected}
        accessibilityLabel={label}
        onPress={() => setTab(key)}
        style={{
          borderColor: selected
            ? active.foreground
            : theme.colors.border.default,
          backgroundColor: selected ? active.background : 'transparent',
        }}
      >
        {content}
      </HappierFilterChip>
    );
  };
  return (
    <Popover
      open={props.open}
      anchorRef={props.anchorRef as React.RefObject<View>}
      placement="bottom"
      gap={theme.space.s4}
      maxWidthCap={REACTOR_LIST_WIDTH_PX}
      onRequestClose={props.onClose}
      portal={REACTOR_LIST_PORTAL_OPTIONS}
    >
      {({ maxHeight }) => (
        <FloatingOverlay
          surfaceChrome="theme"
          maxHeight={maxHeight}
          header={
            <View
              testID={`${props.testID}:tabs`}
              accessibilityRole="tablist"
              style={styles.tabs}
            >
              {tabChip(
                null,
                <Text
                  variant="meta"
                  emphasis="semiBold"
                  style={styles.ink}
                >{`${t('committedMessageActions.reactionsAll')} ${total}`}</Text>,
                t('committedMessageActions.reactionsAll'),
              )}
              {props.pills.map((pill) =>
                tabChip(
                  pill.key,
                  <>
                    {renderGlyph(pill.reaction)}
                    <Text variant="meta" style={styles.tabCount}>
                      {pill.count}
                    </Text>
                  </>,
                  formatMessageReactionLabel(pill.reaction),
                ),
              )}
            </View>
          }
        >
          <View testID={props.testID} style={styles.list}>
            {actors.map(([actorId, reacted]) => {
              const you = actorId === props.viewerAccountId;
              const actor = props.resolveActor(actorId);
              return (
                <View
                  key={actorId}
                  testID={`${props.testID}:actor:${actorId}`}
                  style={styles.actorRow}
                >
                  <Avatar
                    id={actor.avatar.id}
                    imageUrl={actor.avatar.imageUrl}
                    size={REACTOR_AVATAR_PX}
                  />
                  <View style={styles.actorText}>
                    <Text variant="body" style={styles.ink} numberOfLines={1}>
                      {actor.label}
                    </Text>
                    {you && props.onToggle ? (
                      <Text variant="meta" style={styles.hint}>
                        {t('committedMessageActions.removeOwnReaction')}
                      </Text>
                    ) : null}
                  </View>
                  <View style={styles.actorGlyphs}>
                    {reacted.map((pill) => (
                      <React.Fragment key={pill.key}>
                        {you && props.onToggle ? (
                          <HappierPressable
                            testID={`${props.testID}:remove:${pill.key}`}
                            accessibilityRole="button"
                            accessibilityLabel={t('committedMessageActions.removeOwnReaction')}
                            onPress={() => props.onToggle?.(pill.reaction)}
                            style={styles.ownGlyph}
                          >
                            {renderGlyph(pill.reaction)}
                          </HappierPressable>
                        ) : renderGlyph(pill.reaction)}
                        {you && pill.viewerToken && props.onReplace ? (
                          <HappierPressable
                            testID={`${props.testID}:replace:${pill.key}`}
                            accessibilityRole="button"
                            accessibilityLabel={t('committedMessageActions.changeOwnReaction', {
                              reaction: formatMessageReactionLabel(pill.reaction),
                            })}
                            hasPopup="dialog"
                            onPress={() => props.onReplace?.(pill.viewerToken!)}
                            style={styles.ownGlyph}
                          >
                            <Icon name="pencil-simple" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
                          </HappierPressable>
                        ) : null}
                      </React.Fragment>
                    ))}
                  </View>
                </View>
              );
            })}
          </View>
        </FloatingOverlay>
      )}
    </Popover>
  );
}

const styles = StyleSheet.create((theme) => ({
  quickRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s2,
    padding: theme.space.s4,
  },
  quickCell: {
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: theme.borderRadius.sm,
  },
  quickEmoji: { color: theme.colors.text.primary, ...EMOJI_TYPOGRAPHY },
  quickDivider: {
    width: StyleSheet.hairlineWidth,
    alignSelf: 'stretch',
    marginHorizontal: theme.space.s2,
    backgroundColor: theme.colors.border.default,
  },
  tabs: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.space.s4,
    padding: theme.space.s8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border.default,
  },
  ink: { color: theme.colors.text.primary },
  tabCount: {
    color: theme.colors.text.secondary,
    fontVariant: ['tabular-nums'],
  },
  list: { paddingVertical: theme.space.s4 },
  actorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s10,
    paddingHorizontal: theme.space.s12,
    paddingVertical: theme.space.s6,
  },
  actorText: { flex: 1, minWidth: 0 },
  hint: { color: theme.colors.text.tertiary },
  actorGlyphs: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s2,
  },
  ownGlyph: {
    borderRadius: theme.borderRadius.sm,
    paddingHorizontal: theme.space.s2,
  },
}));
