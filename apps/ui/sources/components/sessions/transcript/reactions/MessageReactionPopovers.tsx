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
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { ExpressionPicker } from '@/components/expressions/ExpressionPicker';
import { AGENT_INPUT_POPOVER_WIDTH_PX } from '@/components/sessions/agentInput/selection/useAgentInputPopoverLayout';

import { MessageReactionGlyph } from './MessageReactions';
import type { MessageReactionPillModel } from './messageReactionSummary';

const REACTOR_AVATAR_PX = 28;
const REACTOR_LIST_WIDTH_PX = 320;
const QUICK_BAR_PORTAL_OPTIONS = { ...MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS, sizeToContent: true } as const;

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
  return (
    <Popover
      open={props.open}
      anchorRef={props.anchorRef as React.RefObject<View>}
      placement="right"
      anchorAlignVertical="start"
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
            {props.quickReactions.map((emoji) => (
              <HappierPressable
                key={emoji}
                testID={`${props.testID}:${emoji}`}
                accessibilityRole="button"
                accessibilityLabel={emoji}
                style={[styles.quickCell, cell]}
                onPress={() => {
                  props.onPick({ kind: 'unicode', emoji });
                  props.onClose();
                }}
              >
                <Text variant="body" style={styles.quickEmoji}>
                  {emoji}
                </Text>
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
 * The quick bar's +: the Expression Picker in reaction mode (titled React, Emoji only), at the composer picker's
 * bounds and beside the same control, so stickers and GIFs (messages, not reactions) never offer themselves here.
 */
export function MessageReactionPickerPopover(props: Readonly<{
  testID: string;
  open: boolean;
  anchorRef: React.RefObject<View | null>;
  onClose: () => void;
  onPick: (reaction: MessageReactionV1) => void;
}>) {
  const { theme } = useUnistyles();
  const { onClose, onPick } = props;
  const pick = React.useCallback((reaction: MessageReactionV1) => {
    onPick(reaction);
    onClose();
  }, [onClose, onPick]);
  return (
    <Popover open={props.open} anchorRef={props.anchorRef as React.RefObject<View>} placement="right"
      anchorAlignVertical="start" gap={theme.space.s4} maxWidthCap={AGENT_INPUT_POPOVER_WIDTH_PX}
      onRequestClose={onClose} portal={MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS}
      // The composer picker's phone shape: the screen width less its gutters, above or below the control.
      phonePresentation="panel">
      {({ maxHeight }) => (
        <FloatingOverlay surfaceChrome="theme" scrollEnabled={false} maxHeight={maxHeight}>
          {/* The panel owns the width (the composer picker's cap on desktop, the screen on a phone). */}
          <View style={{ height: maxHeight }}>
            <ExpressionPicker testID={props.testID} mode="react" onPick={pick} onClose={onClose} />
          </View>
        </FloatingOverlay>
      )}
    </Popover>
  );
}

export type MessageReactorPresentation = Readonly<{
  label: string;
  avatar: Readonly<{ id: string; imageUrl: string | null }>;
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
      anchorAlign="auto"
      gap={theme.space.s4}
      maxWidthCap={REACTOR_LIST_WIDTH_PX}
      onRequestClose={props.onClose}
      portal={MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS}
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
                >{`${t('committedMessageActions.reactionsAll')} ${total}`}</Text>,
                t('committedMessageActions.reactionsAll'),
              )}
              {props.pills.map((pill) =>
                tabChip(
                  pill.key,
                  <>
                    <MessageReactionGlyph reaction={pill.reaction} />
                    <Text variant="meta" style={styles.tabCount}>
                      {pill.count}
                    </Text>
                  </>,
                  pill.reaction.kind === 'unicode'
                    ? pill.reaction.emoji
                    : pill.reaction.label,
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
                    <Text variant="body" numberOfLines={1}>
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
                            <MessageReactionGlyph reaction={pill.reaction} />
                          </HappierPressable>
                        ) : <MessageReactionGlyph reaction={pill.reaction} />}
                        {you && pill.viewerToken && props.onReplace ? (
                          <HappierPressable
                            testID={`${props.testID}:replace:${pill.key}`}
                            accessibilityRole="button"
                            accessibilityLabel={t('committedMessageActions.changeOwnReaction', {
                              reaction: pill.reaction.kind === 'unicode' ? pill.reaction.emoji : pill.reaction.label,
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
  quickEmoji: { color: theme.colors.text.primary },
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
