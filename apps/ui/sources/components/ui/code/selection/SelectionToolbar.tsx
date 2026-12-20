import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import type { Rect } from '@/components/ui/code/editor/codeEditorTypes';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { MENU_ROW_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Popover } from '@/components/ui/popover';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useKeyboardShortcutLabel } from '@/keyboard/shortcutLabels';
import { t } from '@/text';
import { HAPPIER_RADIUS_V1 } from '@happier-dev/plugin-ui/environment';

export type SelectionToolbarMenuItem = Readonly<{
  id: string;
  label: string;
  run: () => unknown;
}>;

export type SelectionToolbarAction = Readonly<{
  id: string;
  label: string;
  icon: IconName;
  /** The surface's main action: the one the selection's Ask shortcut runs, so its key is shown beside it. */
  primary?: boolean;
  onPress: () => unknown;
}>;

export type SelectionToolbarProps = Readonly<{
  /** Window rect from the selection's first character down to its last line; the toolbar grows from its start. Null hides the toolbar. */
  anchor: Rect | null;
  /** Window rects of the selection surface's own floating widgets (an editor's Find box) the toolbar must not cover. */
  keepClear?: readonly Rect[];
  /** Absent when no target can receive the question (Ask is hidden, Comment/Copy remain). */
  onAsk?: (() => unknown) | null;
  /** Other ways to ask (Ask in a side run); drawn behind the chevron beside Ask. */
  askMenuItems?: readonly SelectionToolbarMenuItem[];
  /** Absent for unanchored sources (terminal, transcript, rendered Markdown). */
  onComment?: (() => unknown) | null;
  onCopy: () => unknown;
  testID?: string;
  /** Surface-owned actions replace Ask and Comment; Copy keeps its place after them. */
  actions?: readonly SelectionToolbarAction[] | null;
}>;

/**
 * The floating toolbar over a text selection in code, diffs, Markdown, the terminal and transcript code
 * (lab AS1 A1: `Ask ⌘I · Comment · Copy`). It owns chrome only; the selection, the draft and the
 * destination stay with `useAskSelection`. Non-modal: the selection and the page stay interactive.
 */
/** One row of menu-row items: the toolbar needs this much room on its side of the selection. */
const TOOLBAR_HEIGHT_CAP_PX = MENU_ROW_METRICS.minHeightPx * 2;
const TOOLBAR_GAP_PX = 6;

/**
 * The toolbar rises above the selection unless one of the surface's own widgets holds that band; then it hangs
 * below the selection's last line. Either way it stays off the selection, and the Popover still flips for room.
 */
function placeToolbar(anchor: Rect, keepClear: readonly Rect[] | undefined): 'top' | 'bottom' {
  const bandTop = anchor.y - TOOLBAR_GAP_PX - TOOLBAR_HEIGHT_CAP_PX;
  return keepClear?.some((widget) => widget.y < anchor.y && widget.y + widget.height > bandTop) ? 'bottom' : 'top';
}

export function SelectionToolbar(
  props: SelectionToolbarProps,
): React.ReactElement | null {
  const { theme } = useUnistyles();
  const shortcut = useKeyboardShortcutLabel('editor.selection.ask');
  const [menuOpen, setMenuOpen] = React.useState(false);
  const anchor = props.anchor;
  const popoverAnchor = React.useMemo(
    () =>
      anchor
        ? {
            kind: 'rect' as const,
            // The selection's start and its height: above, the toolbar rises from the top-left of the first
            // line; below, it hangs under the last line rather than over the selection.
            rect: { left: anchor.x, top: anchor.y, width: 1, height: Math.max(1, anchor.height) },
            coordinateSpace: 'window' as const,
          }
        : null,
    [anchor?.x, anchor?.y, anchor?.height],
  );
  if (!anchor || !popoverAnchor) return null;
  const askMenuItems = props.askMenuItems ?? [];
  const glyph = (name: IconName) => (
    <Icon
      name={name}
      size={MENU_ROW_METRICS.iconGlyphSizePx}
      color={theme.colors.text.secondary}
    />
  );
  return (
    <Popover
      open
      anchor={popoverAnchor}
      backdrop={false}
      boundaryRef={null}
      portal={{
        web: true,
        native: true,
        matchAnchorWidth: false,
        anchorAlign: 'start',
        sizeToContent: 'available',
      }}
      placement={placeToolbar(anchor, props.keepClear)}
      flip
      maxHeightCap={TOOLBAR_HEIGHT_CAP_PX}
      placementMinSpace={TOOLBAR_HEIGHT_CAP_PX}
      gap={TOOLBAR_GAP_PX}
      minWidth={0}
    >
      {() => (
        <FloatingOverlay
          scrollEnabled={false}
          maxHeight={TOOLBAR_HEIGHT_CAP_PX}
        >
          <View
            style={styles.row}
            accessibilityRole="toolbar"
            accessibilityLabel={t('files.askSelection.toolbarLabel')}
            testID={props.testID ?? 'selection-toolbar'}
          >
            {props.actions ? props.actions.map((action) => (
              <SelectionToolbarItem
                key={action.id}
                label={action.label}
                icon={glyph(action.icon)}
                shortcut={action.primary ? shortcut : undefined}
                onPress={action.onPress}
                testID={`selection-toolbar-${action.id}`}
              />
            )) : <>
            {props.onAsk ? (
              <View style={styles.askGroup}>
                <SelectionToolbarItem
                  label={t('files.askSelection.ask')}
                  icon={glyph('sparkle')}
                  shortcut={shortcut}
                  onPress={props.onAsk}
                  testID="selection-toolbar-ask"
                  joinedEnd={askMenuItems.length > 0}
                />
                {askMenuItems.length > 0 ? (
                  <DropdownMenu
                    open={menuOpen}
                    onOpenChange={setMenuOpen}
                    items={askMenuItems.map((item) => ({
                      id: item.id,
                      title: item.label,
                      testID: `selection-toolbar-menu-${item.id}`,
                    }))}
                    onSelect={(id) => {
                      setMenuOpen(false);
                      void askMenuItems.find((item) => item.id === id)?.run();
                    }}
                    matchTriggerWidth={false}
                    placement="bottom"
                    popoverAnchorAlign="start"
                    trigger={({ toggle }) => (
                      <SelectionToolbarItem
                        accessibilityLabel={t(
                          'files.askSelection.moreWaysToAsk',
                        )}
                        icon={glyph('caret-down')}
                        onPress={toggle}
                        testID="selection-toolbar-ask-menu"
                        joinedStart
                      />
                    )}
                  />
                ) : null}
              </View>
            ) : null}
            {props.onComment ? (
              <SelectionToolbarItem
                label={t('files.askSelection.comment')}
                icon={glyph('chat')}
                onPress={props.onComment}
                testID="selection-toolbar-comment"
              />
            ) : null}
            </>}
            {props.actions?.length || props.onAsk || props.onComment ? (
              <View style={styles.separator} />
            ) : null}
            <SelectionToolbarItem
              label={t('files.askSelection.copy')}
              icon={glyph('copy')}
              onPress={props.onCopy}
              testID="selection-toolbar-copy"
            />
          </View>
        </FloatingOverlay>
      )}
    </Popover>
  );
}

function SelectionToolbarItem(
  props: Readonly<{
    label?: string;
    accessibilityLabel?: string;
    icon: React.ReactNode;
    shortcut?: string;
    onPress: () => unknown;
    testID: string;
    joinedStart?: boolean;
    joinedEnd?: boolean;
  }>,
) {
  return (
    <HappierPressable
      testID={props.testID}
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      onPress={() => {
        void props.onPress();
      }}
      style={({ hovered, pressed }) => [
        styles.item,
        props.label ? null : styles.iconItem,
        props.joinedStart ? styles.joinedStart : null,
        props.joinedEnd ? styles.joinedEnd : null,
        pressed ? styles.pressed : hovered ? styles.hovered : null,
      ]}
    >
      <View pointerEvents="none">{props.icon}</View>
      {props.label ? (
        <Text
          variant="label"
          emphasis="medium"
          style={styles.label}
          numberOfLines={1}
        >
          {props.label}
        </Text>
      ) : null}
      {props.shortcut ? (
        <Text variant="meta" style={styles.shortcut} numberOfLines={1}>
          {props.shortcut}
        </Text>
      ) : null}
    </HappierPressable>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    padding: theme.space.s4,
    gap: theme.space.s2,
  },
  askGroup: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    maxWidth: '100%',
    gap: theme.space.s6,
    minHeight: MENU_ROW_METRICS.minHeightPx - theme.space.s4,
    paddingHorizontal: theme.space.s10,
    borderRadius: HAPPIER_RADIUS_V1.sm,
  },
  iconItem: {
    paddingHorizontal: theme.space.s6,
  },
  joinedStart: {
    borderTopLeftRadius: 0,
    borderBottomLeftRadius: 0,
  },
  joinedEnd: {
    borderTopRightRadius: 0,
    borderBottomRightRadius: 0,
    paddingRight: theme.space.s6,
  },
  hovered: {
    backgroundColor: theme.colors.surface.pressed,
  },
  pressed: {
    backgroundColor: theme.colors.surface.selected,
  },
  label: {
    color: theme.colors.text.primary,
    flexShrink: 1,
  },
  shortcut: {
    color: theme.colors.text.tertiary,
    ...Typography.mono(),
  },
  separator: {
    width: StyleSheet.hairlineWidth,
    alignSelf: 'stretch',
    marginVertical: theme.space.s6,
    marginHorizontal: theme.space.s2,
    backgroundColor: theme.colors.border.subtle,
  },
}));
