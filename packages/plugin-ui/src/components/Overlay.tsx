import { usePropertyCommit } from './propertyCommit.js';
import { useOptionalPluginHostApi } from '../hostApi/context.js';
import type { PluginUiActionBinding } from '@happier-dev/plugin-sdk/ui';
import { Avatar } from './Avatar.js';
import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactElement, type ReactNode, type RefObject } from 'react';
import { Platform, View } from 'react-native';

import {
  useOptionalPluginUiPresentationHost,
  useOptionalPluginUiPopoverScrollSource,
  type PluginUiPopoverContentControls,
  type PluginUiPopoverPresentation,
  type PluginUiMenuPresentation,
} from '../presentationHost/context.js';
import { HappierPressable, type HappierPressableStyleState } from '../presentation/interaction/Pressable.js';
import { HappierScrollArea, HappierStack } from '../presentation/layout/Layout.js';
import { HappierText } from '../presentation/text/Text.js';
import { useHappierTypeRoleStyle } from '../presentation/text/typeRole.js';
import { HappierBadge, HappierDivider } from '../presentation/content/Foundation.js';
import { resolveHappierCollectionTreeChildIndentPx } from '../presentation/collection/CollectionList.js';
import {
  HAPPIER_MENU_ROW_METRICS,
  HAPPIER_MENU_ROW_SHAPE,
  HAPPIER_MENU_ROW_TEXT,
  matchesHappierMenuQuery,
  resolveHappierMenuContent,
  resolveHappierMenuRadioGroups,
  useHappierMenuInteraction,
  type HappierMenuEntry,
} from '../presentation/interaction/Menu.js';
import { HAPPIER_TONE_COLOR_TOKEN, resolveHappierMarkColor, type HappierMarkColor, type HappierTextVariant, type HappierTone } from '../presentation/semantics.js';
import { HappierStatusDot } from '../presentation/status/StatusDot.js';
import { HAPPIER_PRESS_FEEDBACK_V1, happierInteractionTransitionStyle } from '../presentation/interaction/pressFeedback.js';
import { HAPPIER_FOCUS_RING_DELEGATED_STYLE, happierFocusRingStyle } from '../presentation/interaction/focusVisible.js';
import { settleHappierRaisedEdge } from '../presentation/layout/raisedEdge.js';
import { HAPPIER_ICON_BUTTON_SIZE, HAPPIER_ICON_BUTTON_WELL_SIZE, resolveHappierIconButtonChrome } from '../presentation/interaction/iconButtonChrome.js';
import {
  HappierFieldBoxChevron,
  HappierFieldBoxTrigger,
  resolveHappierFieldBoxLabel,
} from '../presentation/form/FieldBox.js';
import { HappierFieldBoxFact } from '../presentation/form/FieldBoxFact.js';
import { useHappierFieldReadOnly } from '../presentation/form/fieldReadOnly.js';
import { HappierTextField } from '../presentation/form/Fields.js';
import { resolveHappierUiPalette, useOptionalHappierUiPalette, useOptionalHappierUiTypography } from '../environment/context.js';
import { resolveHappierTextStepStyle } from '../presentation/layout/pageText.js';
import { resolveHappierIconSize } from '../presentation/content/Icon.js';
import { PluginUiPhoneSheetActionContext, useButtonFace, usePhoneFootIconFrameStyle, usePluginIconButtonColors } from './Button.js';
import { ComposerStatusBadge, type ComposerStatusBadgeProps } from './ComposerStatusBadge.js';
import { Icon, PluginUiIconGlyph, type IconName } from './Icon.js';
import { TaskStatusGlyph, type TaskStatusCategory } from './TaskStatusGlyph.js';
import { OverlayFieldTriggerContext, PopoverTriggerShortcutContext } from './overlayFieldTrigger.js';
import { Surface } from './Surface.js';
import type { HappierFloatingRole } from '../presentation/layout/Surface.js';
import { SURFACE_PADDING_BY_SIZE } from './surfacePadding.js';
import { HAPPIER_PAGE_CHROME_CONTEXT_INTERNAL } from '../presentation/layout/pageChrome.js';
import { HappierTitleRowControlContext } from '../presentation/layout/shellTitleRow.js';
import { HappierFloatingSurfaceContext } from '../presentation/layout/floatingSurface.js';
import { resolveVerticalScrollEdgeMaskStyle } from '../presentation/layout/scrollEdgeMask.js';
import type { HappierFocusable, HappierLayoutChangeEvent, HappierScrollEvent } from '../presentation/portableTypes.js';
import { COLLECTION_ADD_MENU_SEARCH_THRESHOLD } from '../presentation/collection/CollectionAddMenu.js';
import { usePluginTheme, usePluginTranslation } from './PluginUiProvider.js';

export type PopoverProps = Readonly<{
  open: boolean;
  onOpenChange(open: boolean): void;
  /**
   * Visible text for Popover's one built-in interactive trigger.
   *
   * Do not pass Button, IconButton, Action, Pressable, or another element here:
   * this Popover owns activation, focus return, keyboard state, and accessible
   * expanded state for its trigger.
   */
  trigger: string;
  /** A composed control (for example a selection bar) owns activation while this chooser stays mounted. */
  triggerHidden?: boolean;
  /** Bounded semantic typography for the text inside Popover's owned trigger. */
  triggerTextVariant?: HappierTextVariant;
  /** Bounded semantic colour for the text inside Popover's owned trigger, or the glyph of an icon-only one. */
  triggerTextTone?: HappierTone;
  /**
   * `text` (the default) draws the trigger as plain text. `control` draws it as
   * a compact control on the theme's control surface — the look of a toolbar
   * picker such as a view, sort or filter menu. `primary` draws it as the
   * view's one primary button, for a primary action that is a choice ("Add a
   * source" opening the sources that can be added). `well` is the glyph alone in a round resting fill
   * (needs `triggerIcon`): the phone toolbar's Filters and ⋯ beside the search, where the buttons are the
   * object on their row. `status` is a quiet status line that opens its own explanation (a pull request's
   * merge readiness beside Merge): optional `triggerMarks`, the words, a quieter `triggerDetail` clause and a
   * caret, on the plain button's hover fill. `composerStatus` reuses the composer's status badge
   * inside this same owned trigger. `segment` is one part of a composed control (a filter token's property, operator
   * or value): its words, after `triggerIcon` when given, with no caret; the hover and open fill mark it as a trigger.
   */
  triggerAppearance?: 'text' | 'control' | 'primary' | 'well' | 'status' | 'composerStatus' | 'segment';
  /**
   * A primary or icon-only trigger's size, the page's by default. A `control` trigger is small by default; `normal`
   * lines it up with the page-size Buttons beside it.
   */
  triggerSize?: 'normal' | 'small';
  /** The side a primary trigger shares with its Button in a split button (Fix | ⌄). */
  triggerJoinedEdge?: 'start' | 'end';
  /**
   * `text` only: what the trigger shows when its words alone don't show the value (a property's label chips).
   * `trigger` and `triggerAccessibilityLabel` still name it.
   */
  triggerContent?: ReactNode;
  /** `composerStatus` only: the badge's existing semantic tone and emphasis. */
  triggerComposerStatus?: Pick<ComposerStatusBadgeProps, 'tone' | 'emphasis'>;
  /**
   * Draws a caret after a plain `text` trigger, so a title that opens a menu reads as one ("Entry ⌄" in
   * a table's column header). A `control` takes it where its words alone don't say that they open a choice (the
   * place a new task goes to, "Happier tasks ⌄").
   */
  triggerDisclosure?: boolean;
  /**
   * The trigger's glyph. With the default `text` appearance the trigger is this glyph alone, an icon
   * button (a pane header's "+", a row's ⋯), and `trigger` stays the words it stands for. With a
   * labelled appearance (`control`, `primary`) the glyph leads the visible words, as a `Button`'s
   * leading icon does ("+ Link a PR or issue"). `triggerAccessibilityLabel` names the control either way.
   */
  triggerIcon?: IconName;
  /**
   * Draws the trigger's glyph as a task's status (`TaskStatusGlyph`) instead of `triggerIcon`: alone as an icon
   * button with the default `text` appearance (a task row's status, whose menu is the source's workflow), or
   * leading the words of a labelled appearance (a detail's Status button: glyph + "In Review"). The glyph is
   * decoration; `triggerAccessibilityLabel` names the control ("Change status, In Review").
   */
  triggerTaskStatus?: TaskStatusCategory;
  /**
   * An identity mark (a source's brand mark) leading a labelled appearance's words, as a `Button`'s icon does
   * ("[mark] Happier tasks"). Decoration: `trigger` and `triggerAccessibilityLabel` name the control.
   */
  triggerMark?: ReactNode;
  triggerAccessibilityLabel: string;
  /** `status` only: the quieter clause after the words, on the same line ("1 approval needed"). */
  triggerDetail?: string;
  /**
   * `status` only: one small mark per tracked condition, before the words, in its tone (`danger` failed,
   * `attention` needs the reader, `secondary` met, `muted` still waiting). Decoration: the words and the
   * opened content carry the meaning.
   */
  triggerMarks?: readonly HappierTone[];
  /**
   * On a phone, the host's bottom sheet titled `title` (with `footer` pinned under the content) instead of an anchored
   * popover. `header: 'none'` is for content that leads with its own title (a filter editor's "Filter · Clear"): the
   * sheet then draws no title band and `title` only names it.
   */
  sheet?: PopoverSheet;
  /** Accessible name for the non-menu dialog surface; defaults to the trigger label. */
  contentAccessibilityLabel?: string;
  /**
   * Accepted for compatibility and no longer changes the paint: every anchored popover, menu and panel is the host's
   * menu glass (owner, 2026-11-11), legible through its blur and the host's solved coat. Dialogs carry their own
   * material. The host owns the paint.
   */
  floatingRole?: HappierFloatingRole;
  children?: ReactNode;
  placement?: 'auto' | 'top' | 'bottom' | 'left' | 'right';
  disabled?: boolean;
  testID?: string;
  /** Optional composite-owner tab stop for the built-in trigger. */
  triggerTabIndex?: -1 | 0;
  /** Optional composite-owner focus target used when the overlay closes. */
  focusReturnRef?: RefObject<unknown>;
}>;

type OverlayTriggerMode = 'toggle' | 'context';

type TriggerControl = Readonly<{
  triggerControlRef?: ((node: HappierFocusable | null) => void) | undefined;
}>;

type BusyMenuTrigger = Readonly<{
  /** A pending trigger refuses activation, keeps keyboard focus on web, and uses custom trigger content as supplied. */
  triggerBusy?: boolean;
}>;

type PopoverPresentationProps = PopoverProps & TriggerControl & BusyMenuTrigger & Readonly<{
  /** Private composition flag: menus ask the incumbent host to focus their first item. */
  autoFocusOnOpen?: boolean;
  triggerMode?: OverlayTriggerMode;
  presentation?: PluginUiPopoverPresentation;
  /** The app Popover owns focus; menu content only nominates its active row. */
  initialFocusRef?: RefObject<unknown>;
  /** Private menu-content bridge for the incumbent Popover close lifecycle. */
  renderContent?: (controls: PluginUiPopoverContentControls) => ReactNode;
  /** Private: how many choices are in force, drawn as a count on a `well` trigger. */
  triggerCount?: number;
  menu?: PluginUiMenuPresentation;
}>;

/** A divider between a menu's sections runs edge to edge, the menu's group spacing on each side (as between two rows' words). */
const menuSectionDividerStyle = { marginVertical: HAPPIER_MENU_ROW_METRICS.groupSeparatorSpacingPx } as const;

/** A group heading starts on the rows' own text edge, with the menu's row rhythm above it. */
const groupLabelStyle = {
  paddingHorizontal: HAPPIER_MENU_ROW_METRICS.paddingHorizontalPx,
  paddingTop: HAPPIER_MENU_ROW_METRICS.paddingVerticalPx,
} as const;

/** A text trigger's words and caret on one line, the caret kept close like a sorted title's arrow. */
/** Words and caret: words longer than the trigger's room end in an ellipsis before the caret, never past the column. */
const disclosureTriggerStyle = { flexDirection: 'row', alignItems: 'center', gap: 3, minWidth: 0, maxWidth: '100%' } as const;

/** A status trigger: marks, words and caret on one line, the words free to shrink before the caret does. */
const statusTriggerStyle = { flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0 } as const;
const statusMarksStyle = { flexDirection: 'row', alignItems: 'center', gap: 3 } as const;
const statusMarkStyle = { width: 6, height: 6, borderRadius: 3 } as const;
const statusWordsStyle = { flexShrink: 1 } as const;
const segmentAnchorStyle = { flexShrink: 1, minWidth: 0 } as const;
/**
 * A hidden trigger still gives its chooser a place: a control-sized box ending at the trigger's spot and centred on
 * its line (a row stretches the empty slot to its neighbours' height), out of the layout, unseen and inert. An empty slot measures 0×0, which the host refuses as an anchor, so the chooser stayed
 * unplaced and invisible above the window (DBW-QA-DEPLOYED-1214, Export opened from the selection bar).
 */
const hiddenTriggerAnchorStyle = {
  position: 'absolute', end: 0, top: '50%', marginTop: -HAPPIER_ICON_BUTTON_SIZE / 2,
  width: HAPPIER_ICON_BUTTON_SIZE, height: HAPPIER_ICON_BUTTON_SIZE, opacity: 0,
} as const;
/** A composed control's part: as tall as a quiet token, its words and glyph on one line. */
const segmentTriggerStyle = {
  flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 26, paddingHorizontal: 8, minWidth: 0, flexShrink: 1,
} as const;

/** Met reads as quiet ink and still-waiting as a faint slot; only trouble takes a colour. */
function resolveStatusMarkColor(tone: HappierTone, colors: ReturnType<typeof usePluginTheme>['colors']): string {
  if (tone === 'neutral' || tone === 'secondary') return colors.mutedText;
  if (tone === 'muted') return colors.divider;
  return colors[tone];
}

function requestContextOpen(event: unknown, onOpenChange: (open: boolean) => void) {
  const candidate = event as { preventDefault?: () => void; stopPropagation?: () => void } | null;
  candidate?.preventDefault?.();
  candidate?.stopPropagation?.();
  onOpenChange(true);
}

/**
 * Curated controlled popover. Positioning, portal selection, focus return,
 * outside dismissal, Escape and Android Back stay in Happier's incumbent
 * Popover owner, reached through the private presentation adapter.
 */
function PopoverPresentation({
  open,
  onOpenChange,
  trigger,
  triggerHidden = false,
  triggerTextVariant = 'meta',
  triggerTextTone = 'neutral',
  triggerAppearance = 'text',
  triggerSize: requestedTriggerSize,
  triggerJoinedEdge,
  triggerComposerStatus,
  triggerDisclosure = false,
  triggerIcon,
  triggerTaskStatus,
  triggerMark,
  triggerAccessibilityLabel,
  triggerDetail,
  triggerMarks,
  triggerContent,
  triggerBusy,
  contentAccessibilityLabel: requestedContentAccessibilityLabel,
  floatingRole: _floatingRole,
  children,
  placement,
  disabled,
  testID,
  triggerTabIndex,
  focusReturnRef: requestedFocusReturnRef,
  triggerControlRef,
  autoFocusOnOpen = false,
  triggerMode = 'toggle',
  presentation = 'popover',
  initialFocusRef,
  renderContent,
  sheet,
  triggerCount,
  menu,
}: PopoverPresentationProps): ReactElement {
  // TypeScript callers cannot supply an element, and this keeps the same
  // one-owner contract for untyped/plugin-bundle callers before React Native
  // can mount nested interactive hosts.
  if (typeof trigger !== 'string') {
    throw new TypeError('Popover requires a plain text trigger because it owns the trigger interaction.');
  }
  const triggerSize = requestedTriggerSize ?? 'normal';
  const theme = usePluginTheme();
  const host = useOptionalPluginUiPresentationHost();
  const followScrollRef = useOptionalPluginUiPopoverScrollSource();
  const fieldTrigger = useContext(OverlayFieldTriggerContext);
  // A field trigger's value takes the host's regular face, as `HappierChoiceField`'s and a text field's do.
  const fieldValueFace = useHappierTypeRoleStyle('meta', theme).fontFamily;
  const shortcut = useContext(PopoverTriggerShortcutContext);
  const triggerShortcut = Platform.OS === 'web' ? shortcut : null;
  const renderTriggerTooltip = host?.renderPassiveControlTooltip;
  const palette = useOptionalHappierUiPalette(theme) ?? resolveHappierUiPalette(theme);
  const anchorRef = useRef<View | null>(null);
  const hiddenTriggerAnchorRef = useRef<View | null>(null);
  // What the chooser hangs from: the trigger, or, while a composed control owns activation, the trigger's place.
  const placementAnchorRef = triggerHidden ? hiddenTriggerAnchorRef : anchorRef;
  // A field's choices hang from its drawn box, not from the wider row around it (as `HappierChoiceField`'s do).
  const fieldBoxRef = useRef<View | null>(null);
  // A menu held by a read-only field (a saved draft's Setup under its ask) shows its choice and does not open (R4-2).
  const fieldReadOnly = useHappierFieldReadOnly();
  const ownedFocusReturnRef = useRef<View | null>(null);
  const focusReturnRef = requestedFocusReturnRef ?? ownedFocusReturnRef;
  const bindTrigger = useCallback((node: HappierFocusable | null) => {
    if (requestedFocusReturnRef === undefined) ownedFocusReturnRef.current = node as View | null;
    triggerControlRef?.(node);
  }, [requestedFocusReturnRef, triggerControlRef]);
  const toggle = useCallback(() => onOpenChange(triggerMode === 'context' ? true : !open), [onOpenChange, open, triggerMode]);
  const openContextMenu = useCallback((event: unknown) => {
    requestContextOpen(event, onOpenChange);
  }, [onOpenChange]);
  const contentAccessibilityLabel = requestedContentAccessibilityLabel ?? triggerAccessibilityLabel;
  // Only the plain-text and well appearances turn a glyph into an icon button; a labelled one keeps its words.
  const hasGlyph = triggerIcon !== undefined || triggerTaskStatus !== undefined;
  const iconOnly = hasGlyph && (triggerAppearance === 'text' || triggerAppearance === 'well');
  const well = iconOnly && triggerAppearance === 'well';
  // A plain icon trigger in a row of one control size (a column header) takes that row's square and glyph.
  const titleRowControl = useContext(HappierTitleRowControlContext);
  const rowControl = iconOnly && !well && triggerSize !== 'small' ? titleRowControl : null;
  // A labelled trigger is a Button's face, glyph and all: the view's primary, or the secondary of a toolbar's
  // control row, small unless it stands among page-size Buttons (`triggerSize: 'normal'`). Both hooks
  // run on every render, whichever appearance draws.
  const primaryFace = useButtonFace('primary', triggerSize, disabled === true, triggerJoinedEdge);
  const controlFace = useButtonFace('secondary', requestedTriggerSize ?? 'small', disabled === true, triggerJoinedEdge);
  const statusFace = useButtonFace('plain', 'small', disabled === true);
  const statusTrigger = !fieldTrigger && !iconOnly && triggerAppearance === 'status';
  const segmentTrigger = !fieldTrigger && triggerAppearance === 'segment';
  const buttonFace = fieldTrigger ? null
    : triggerAppearance === 'primary' ? primaryFace
      : triggerAppearance === 'control' ? controlFace
        : statusTrigger ? statusFace : null;
  const iconColors = usePluginIconButtonColors();
  const footIconFrame = usePhoneFootIconFrameStyle();
  const iconChrome = (state: HappierPressableStyleState) => resolveHappierIconButtonChrome({
    size: well ? HAPPIER_ICON_BUTTON_WELL_SIZE : rowControl?.sizePx ?? HAPPIER_ICON_BUTTON_SIZE, variant: well ? 'well' : 'plain',
    selected: state.selected,
    hovered: state.hovered, pressed: state.pressed, focused: state.focused, disabled: state.disabled,
    colors: iconColors,
  });
  const hasContent = renderContent !== undefined || children !== undefined;
  const isMenuPresentation = presentation !== 'popover';
  const shouldAutoFocusOnOpen = hasContent || autoFocusOnOpen;
  const content = useCallback((controls: PluginUiPopoverContentControls) => {
    const renderedChildren = renderContent ? renderContent({ ...controls, anchorRef: placementAnchorRef }) : children;
    if (renderedChildren === undefined || renderedChildren === null) return null;
    // The host's phone sheet is the surface: it titles, scrolls and pins the footer itself.
    if (controls.presentation === 'sheet') {
      return (
        <OverlayFieldTriggerContext.Provider value={null}><PluginUiPhoneSheetActionContext.Provider value={false}>
          <HAPPIER_PAGE_CHROME_CONTEXT_INTERNAL.Provider value={null}>
            <HappierFloatingSurfaceContext.Provider value>
              <PopoverTriggerShortcutContext.Provider value={null}>
                <View style={isMenuPresentation ? sheetRowsInsetStyle : sheetContentInsetStyle}>{renderedChildren}</View>
              </PopoverTriggerShortcutContext.Provider>
            </HappierFloatingSurfaceContext.Provider>
          </HAPPIER_PAGE_CHROME_CONTEXT_INTERNAL.Provider>
        </PluginUiPhoneSheetActionContext.Provider></OverlayFieldTriggerContext.Provider>
      );
    }
    const contentBody = (
      <OverlayFieldTriggerContext.Provider value={null}><PluginUiPhoneSheetActionContext.Provider value={false}>
        {/* Anchored (a wide viewport, or a host without a sheet): the sheet's footer is pinned at the surface's end
            under the scrolling content, as the phone sheet pins it (D11, Plugin platform ruling 11-26). */}
        <PopoverTriggerShortcutContext.Provider value={null}>
          <FloatingScrollSurface maxHeight={controls.maxHeight} menu={isMenuPresentation}
            {...(sheet?.footer == null ? {} : { footer: sheet.footer })}>
            {renderedChildren}
          </FloatingScrollSurface>
        </PopoverTriggerShortcutContext.Provider>
      </PluginUiPhoneSheetActionContext.Provider></OverlayFieldTriggerContext.Provider>
    );
    return isMenuPresentation
      ? contentBody
      : (
        <View
          role="dialog"
          accessibilityLabel={contentAccessibilityLabel}
          aria-label={contentAccessibilityLabel}
        >
          {contentBody}
        </View>
      );
  }, [children, contentAccessibilityLabel, isMenuPresentation, placementAnchorRef, renderContent, sheet]);

  // Words (or an identity block) with a caret read as text: they start on their column's edge, never centred across
  // the column the way a bare control would be. Where the column aligns its content (an end-aligned header) it hugs.
  const textDisclosure = triggerDisclosure && !iconOnly && !buttonFace && !fieldTrigger && !statusTrigger;
  return (
    // A segment gives way inside the composed control that holds it (a token's value), so its words truncate there.
    <View ref={anchorRef} collapsable={false} style={segmentTrigger ? segmentAnchorStyle : undefined}>
      {triggerHidden ? (
        <View ref={hiddenTriggerAnchorRef} collapsable={false} pointerEvents="none" aria-hidden
          importantForAccessibility="no-hide-descendants" style={hiddenTriggerAnchorStyle} />
      ) : <HappierPressable
        themeSurface={buttonFace ? { surface: 'button', part: 'root' } : undefined}
        controlRef={bindTrigger}
        onPress={toggle}
        onLongPress={triggerMode === 'context' ? openContextMenu : undefined}
        onContextMenu={triggerMode === 'context' ? openContextMenu : undefined}
        disabled={disabled}
        busy={triggerBusy}
        readOnly={fieldReadOnly}
        selected={open}
        expanded={open}
        hasPopup={isMenuPresentation ? 'menu' : hasContent ? 'dialog' : undefined}
        keyboardShortcuts={triggerShortcut ?? undefined}
        overlay={triggerShortcut === null || renderTriggerTooltip === undefined ? undefined : (state) =>
          open || state.pressed || (!state.hovered && !state.focused) ? null : renderTriggerTooltip({
            anchorRef, label: triggerAccessibilityLabel ?? trigger, shortcut: triggerShortcut,
            activationKey: `${state.hovered}:${state.focused}`,
            hovered: state.hovered, focused: state.focused,
          })}
        accessibilityLabel={triggerAccessibilityLabel}
        accessibilityRole="button"
        tabIndex={triggerTabIndex}
        testID={testID}
        style={(state) => buttonFace ? buttonFace.style(state) : segmentTrigger ? ({
          ...segmentTriggerStyle,
          backgroundColor: state.hovered || state.pressed || open ? theme.colors.control : 'transparent',
          ...happierFocusRingStyle({ visible: state.focused, color: theme.colors.focus, placement: 'inset' }),
        }) : ({
          alignItems: textDisclosure ? 'flex-start' : 'center',
          justifyContent: 'center',
          // Like Happier's page field trigger: it hugs its choice beside a label, and under a label
          // on a narrow row it takes the row's width up to the field box's own maximum.
          // The field box inside draws the ring.
          ...(fieldTrigger ? { alignSelf: fieldTrigger.density === 'chip' ? 'flex-start' : 'stretch', alignItems: 'stretch', ...HAPPIER_FOCUS_RING_DELEGATED_STYLE } : {}),
          ...(!fieldTrigger && iconOnly ? { ...iconChrome(state).frame, ...footIconFrame } : {}),
          opacity: state.disabled ? 0.45 : state.pressed ? HAPPIER_PRESS_FEEDBACK_V1.opacity : 1,
          ...happierInteractionTransitionStyle(state, ['opacity']),
        })}
      >
        {segmentTrigger ? (
          <>
            {triggerIcon === undefined ? null : <Icon name={triggerIcon} size="small" tone={triggerTextTone} />}
            {triggerContent ?? <HappierText accessible={false} variant={triggerTextVariant} tone={triggerTextTone} numberOfLines={1} style={statusWordsStyle}>
              {trigger}
            </HappierText>}
          </>
        ) : fieldTrigger ? (state) => {
          // The field box shows the choice; the row title names the field.
          const label = resolveHappierFieldBoxLabel({
            value: fieldTrigger.value,
            placeholder: fieldTrigger.placeholder,
            colors: { valueColor: theme.colors.text, placeholderColor: palette.placeholder },
            ...(fieldValueFace === undefined ? {} : { face: fieldValueFace }),
          });
          return (
            <HappierFieldBoxTrigger
              boxRef={fieldBoxRef}
              span="column"
              {...(fieldTrigger.density === undefined ? {} : { density: fieldTrigger.density })}
              colors={{
                borderColor: palette.controlBorder,
                focusRing: state.focused ? theme.colors.focus : null,
                backgroundColor: fieldTrigger.density === 'chip' ? theme.colors.control : palette.fieldBackground,
                edge: fieldTrigger.density === 'chip' ? null : settleHappierRaisedEdge(palette.controlEdge, { focused: state.focused }),
              }}
              leading={fieldTrigger.leading}
              trailing={<>
                {fieldTrigger.fact ? (
                  <HappierFieldBoxFact fact={fieldTrigger.fact} theme={theme} {...(testID === undefined ? {} : { testID: `${testID}.fact` })} />
                ) : null}
                <HappierFieldBoxChevron open={open} color={theme.colors.secondaryText} />
              </>}
            >
              <HappierText accessible={false} numberOfLines={1} style={label.style}>{label.text}</HappierText>
            </HappierFieldBoxTrigger>
          );
        } : triggerAppearance === 'composerStatus' ? (
          <ComposerStatusBadge
            label={trigger}
            tone={triggerComposerStatus?.tone}
            emphasis={triggerComposerStatus?.emphasis}
            icon={triggerIcon}
            opensPopover
            expanded={open}
            testID={testID === undefined ? undefined : `${testID}:badge`}
          />
        ) : iconOnly ? (state) => (
          <View style={iconChrome(state).surface}>
            {triggerTaskStatus !== undefined
              ? <TaskStatusGlyph category={triggerTaskStatus} />
              : triggerIcon === undefined ? null : rowControl !== null
                ? <PluginUiIconGlyph name={triggerIcon} size={rowControl.glyphPx} tone={triggerTextTone} />
                : <Icon name={triggerIcon} size={triggerSize === 'small' ? 'small' : 'medium'} tone={triggerTextTone} />}
            {well && triggerCount !== undefined && triggerCount > 0 ? (
              <HappierBadge
                shape="capsule"
                color={theme.colors.onAccent}
                backgroundColor={theme.colors.accent}
                horizontalPadding={TRIGGER_COUNT_PADDING_X}
                verticalPadding={0}
                style={triggerCountStyle}
              >
                <HappierText accessible={false} variant="micro" tabularNumbers style={{ color: theme.colors.onAccent }}>
                  {String(triggerCount)}
                </HappierText>
              </HappierBadge>
            ) : null}
          </View>
        ) : statusTrigger ? (state) => statusFace.renderContent(state, {
          children: (
            <View style={statusTriggerStyle}>
              {triggerMarks === undefined || triggerMarks.length === 0 ? null : (
                <View style={statusMarksStyle}>
                  {triggerMarks.map((tone, index) => (
                    <View key={index} style={[statusMarkStyle, { backgroundColor: resolveStatusMarkColor(tone, theme.colors) }]} />
                  ))}
                </View>
              )}
              <HappierText accessible={false} variant={triggerTextVariant} tone={triggerTextTone} numberOfLines={1} style={statusWordsStyle}>
                {trigger}
                {triggerDetail === undefined || triggerDetail.length === 0 ? null : (
                  <HappierText accessible={false} variant={triggerTextVariant} tone="secondary">{`  ${triggerDetail}`}</HappierText>
                )}
              </HappierText>
              <HappierFieldBoxChevron open={open} color={theme.colors.secondaryText} />
            </View>
          ),
        }) : buttonFace ? (state) => buttonFace.renderContent(state, {
          // The glyph in the button's own ink, at a Button's leading-icon size.
          ...(triggerTaskStatus !== undefined ? { icon: <TaskStatusGlyph category={triggerTaskStatus} /> }
            : triggerMark !== undefined ? { icon: triggerMark }
            : triggerIcon === undefined ? {} : {
              icon: <PluginUiIconGlyph name={triggerIcon} size={resolveHappierIconSize('small')} color={buttonFace.foreground} />,
            }),
          children: triggerContent ?? trigger,
          keepContentWhileBusy: triggerBusy === true && triggerContent !== undefined,
          ...(triggerDisclosure && triggerAppearance === 'control' ? { opensChoice: { open } } : {}),
        }) : triggerDisclosure && !iconOnly ? (
          <View style={disclosureTriggerStyle}>
            {/* Composed content (an identity block) keeps the disclosure caret beside it, as plain words do. */}
            {triggerContent ?? (
              <HappierText accessible={false} variant={triggerTextVariant} tone={triggerTextTone} numberOfLines={1} style={statusWordsStyle}>
                {trigger}
              </HappierText>
            )}
            <HappierFieldBoxChevron open={open} color={theme.colors.secondaryText} />
          </View>
        ) : triggerContent !== undefined ? triggerContent : (
          <HappierText accessible={false} variant={triggerTextVariant} tone={triggerTextTone} numberOfLines={1}>
            {trigger}
          </HappierText>
        )}
      </HappierPressable>}
      {host && open
        ? host.renderPopover({
            open,
            anchorRef: (fieldTrigger ? fieldBoxRef : placementAnchorRef) as React.RefObject<unknown>,
            ...(followScrollRef ? { followScrollRef } : {}),
            focusReturnRef,
            initialFocusRef,
            placement: placement ?? 'auto',
            presentation,
            ...(menu === undefined ? {} : { menu }),
            // A field states its menu's width from the rows it owns (plain choices keep the box's width); other menus
            // open at their content's width.
            width: fieldTrigger?.menuWidth ?? 'content',
            autoFocusOnOpen: shouldAutoFocusOnOpen,
            // The phone sheet pins the footer itself, outside `content`: its actions take the sheet's height here.
            ...(sheet === undefined ? {} : { sheet: sheet.footer == null ? sheet : { ...sheet, footer: (
              <PluginUiPhoneSheetActionContext.Provider value>{sheet.footer}</PluginUiPhoneSheetActionContext.Provider>
            ) } }),
            onRequestClose: () => onOpenChange(false),
            content,
          })
        : null}
    </View>
  );
}

export function Popover(props: PopoverProps): ReactElement {
  return <PopoverPresentation {...props} />;
}

type MenuItemBase = Readonly<{
  /** Accessible explanation and passive hover text for a disabled choice. */
  disabledReason?: string | undefined;
  /** Executed by the host menu on selection; no raw onSelect execution fallback. */
  action?: PluginUiActionBinding<string>;
  id: string;
  label: string;
  /** The label is code (a statement, a path): it takes the host's mono face, as an `Item`'s `identifier` title does. */
  identifier?: boolean;
  /** Keep an in-place row open on selection. Checkboxes default to staying open. */
  keepMenuOpen?: boolean;
  /** A consequential operation uses the theme's danger tone. */
  destructive?: boolean;
  /** Identity glyph owned by the existing public icon catalog. */
  icon?: IconName;
  /** A task status's own glyph (`TaskStatusGlyph`) in place of `icon`: a status menu names each state by its mark. */
  taskStatus?: TaskStatusCategory;
  /** A colour this item names (a label colour menu), drawn as its swatch in place of `icon`. */
  swatch?: HappierMarkColor;
  /** The person this item names, drawn as their `Avatar` in place of `icon`. The label stays its accessible name. */
  person?: string;
  /** That person's Account on the surface's Home, when known. */
  personAccountId?: string;
  /** Supporting identity or consequence, kept separate from the action label. */
  subtitle?: string;
  /** A short quiet fact at the row's end (a designation such as "#877"), part of the row's accessible name. */
  meta?: string;
  /** Nest this row by the shared collection tree step. */
  treeDepth?: number;
  /**
   * What choosing this row costs ("Free", "+$4/mo"), at the row's end in the label role and ink, level with the label.
   * Part of the row's accessible name; a row shows a price or a `meta` fact, not both.
   */
  price?: string;
  disabled?: boolean;
}>;

export type MenuItem = MenuItemBase & (
  | Readonly<{
      kind?: 'action';
      checked?: never;
      radioGroupId?: never;
      /** Nested choices use the host's shared submenu: hover/Right on desktop, an in-sheet push on phones. */
      submenu?: MenuSubmenu;
    }>
  | Readonly<{
      kind: 'checkbox';
      /** Checkbox rows always publish an explicit checked state. */
      checked: boolean;
      radioGroupId?: never;
      submenu?: never;
    }>
  | Readonly<{
      kind: 'radio';
      radioGroupId: string;
      /** Radio checks derive only from MenuProps.radioGroups. */
      checked?: never;
      submenu?: never;
    }>
);

/**
 * A row's nested menu. `search` gives it its own field ("Status…"); `emptyLabel` says what an empty list means
 * ("No labels yet"); `onOpen` is the intent signal that it is being presented (load what its rows need, keep the
 * last-known rows meanwhile). `content` draws a form in the submenu's surface instead of rows (an absolute date).
 */
export type MenuSubmenu = Readonly<{
  items: readonly MenuItem[];
  /** Ordinary leaf choices read when this submenu is active. Selection uses the menu's onSelect. */
  readChoices?: () => readonly (MenuItem & Readonly<{ action?: never; submenu?: never; radioGroupId?: never }>)[];
  /** Replace the current panel with these selectable rows, as a form submenu does. */
  inPlace?: true;
  title?: string;
  search?: Readonly<{ placeholder: string }>;
  emptyLabel?: string;
  onOpen?: () => void;
  content?: (controls: Readonly<{ close: () => void; maxHeight: number }>) => ReactNode;
}>;

/** The one controlled selected id for a public radio-menu group. */
export type MenuRadioGroup = Readonly<{
  id: string;
  accessibilityLabel: string;
  selectedId: string | null;
}>;

/** A named public menu section whose item order stays menu-owned. */
export type MenuGroup = Readonly<{
  id: string;
  accessibilityLabel: string;
  /**
   * Draw this group's name as its heading (true) or keep it unheaded (false), whatever the menu's `showGroupLabels`
   * says: a chooser heads its first section ("One of your machines") and lets a single named choice stand alone.
   */
  showLabel?: boolean;
  items: readonly MenuItem[];
}>;

type MenuEntry = HappierMenuEntry<MenuItem>;

type MenuRenderEntry =
  | Readonly<{ kind: 'item'; entry: MenuEntry }>
  | Readonly<{ kind: 'radioGroup'; group: MenuRadioGroup; entries: readonly MenuEntry[] }>;

function createMenuRenderEntries(
  entries: readonly MenuEntry[],
  radioGroups: ReadonlyMap<string, MenuRadioGroup>,
): readonly MenuRenderEntry[] {
  const result: MenuRenderEntry[] = [];
  for (let entryIndex = 0; entryIndex < entries.length;) {
    const entry = entries[entryIndex]!;
    const item = entry.item;
    if (item.kind !== 'radio') {
      result.push({ kind: 'item', entry });
      entryIndex += 1;
      continue;
    }
    const group = radioGroups.get(item.radioGroupId);
    if (!group) throw new Error(`Radio menu item "${item.id}" has no resolved group.`);
    const radioEntries: MenuEntry[] = [];
    while (entries[entryIndex]?.item.kind === 'radio' && entries[entryIndex]?.item.radioGroupId === item.radioGroupId) {
      radioEntries.push(entries[entryIndex]!);
      entryIndex += 1;
    }
    result.push({ kind: 'radioGroup', group, entries: radioEntries });
  }
  return result;
}

type MenuContentProps =
  | Readonly<{
      /** Ungrouped rows render before any named semantic groups. */
      items: readonly MenuItem[];
      groups?: readonly MenuGroup[];
    }>
  | Readonly<{
      items?: never;
      groups: readonly MenuGroup[];
    }>;

export type MenuProps = Omit<PopoverProps, 'children' | 'floatingRole'> & MenuContentProps & BusyMenuTrigger & Readonly<{
  /** One controlled selected id per named radio group; radio rows never own checks locally. */
  radioGroups?: readonly MenuRadioGroup[];
  /** Draws each named group's heading above its rows (a Filters menu of labelled checkbox groups). */
  showGroupLabels?: boolean;
  /**
   * A controlled query that finds rows by label and supporting text; absent menus have no search field. `when: 'long'`
   * shows the field only once the menu's rows no longer fit at a glance (the shared add-menu threshold).
   */
  search?: Readonly<{ value: string; onValueChange(value: string): void; when?: 'always' | 'long'; placeholder?: string; filter?: false }>;
  onSelect(id: string, selection?: Pick<PluginUiPopoverContentControls, 'anchorRef'>): void;
}>;

type MenuPresentationKind = 'menu' | 'dropdown' | 'context';

type MenuRowsProps = Readonly<{
  ungroupedItems: readonly MenuItem[];
  groups: readonly MenuGroup[];
  radioGroups: readonly MenuRadioGroup[];
  onSelect(id: string): void;
  open: boolean;
  triggerAccessibilityLabel: string;
  controls: PluginUiPopoverContentControls;
  getPreparationSignal?(): AbortSignal;
  initialFocusRef: MutableRefObject<View | null>;
  search?: MenuProps['search'];
  testID?: string;
  /** Chooser sections have visible headings as well as their semantic group names. */
  showGroupLabels?: boolean;
  /**
   * A touch sheet draws no resting highlight on the current choice (its check already says it); keyboard focus
   * still draws its ring.
   */
  restingHighlight?: boolean;
}>;

function MenuRows({
  ungroupedItems,
  groups,
  radioGroups,
  onSelect,
  open,
  triggerAccessibilityLabel,
  controls,
  getPreparationSignal,
  initialFocusRef,
  search,
  testID,
  showGroupLabels = false,
  restingHighlight = true,
}: MenuRowsProps): ReactElement {
  const theme = usePluginTheme();
  const translate = usePluginTranslation();
  const sourceContent = useMemo(
    () => resolveHappierMenuContent({ items: ungroupedItems, groups }),
    [groups, ungroupedItems],
  );
  const resolvedRadioGroups = useMemo(
    () => resolveHappierMenuRadioGroups({ items: sourceContent.items, radioGroups }),
    [sourceContent.items, radioGroups],
  );
  const query = search?.filter === false ? undefined : search?.value;
  const content = useMemo(() => {
    if (query === undefined || query.trim() === '') return sourceContent;
    const matches = (item: MenuItem) => matchesHappierMenuQuery({
      label: item.label,
      ...(item.subtitle === undefined ? {} : { description: item.subtitle }),
      query,
    });
    return resolveHappierMenuContent({
      items: ungroupedItems.filter(matches),
      groups: groups.map(group => ({ ...group, items: group.items.filter(matches) })).filter(group => group.items.length > 0),
    });
  }, [groups, query, sourceContent, ungroupedItems]);
  const { items } = content;
  const ungroupedRenderEntries = useMemo(
    () => createMenuRenderEntries(content.ungroupedEntries, resolvedRadioGroups),
    [content.ungroupedEntries, resolvedRadioGroups],
  );
  const controlledInitialSelectedId = useMemo(() => {
    for (const item of items) {
      if (item.kind !== 'radio' || item.disabled) continue;
      if (resolvedRadioGroups.get(item.radioGroupId)?.selectedId === item.id) return item.id;
    }
    return null;
  }, [items, resolvedRadioGroups]);
  const itemRefs = useRef(new Map<string, View>());
  const focusItem = useCallback((index: number) => {
    const id = items[index]?.id;
    if (id) itemRefs.current.get(id)?.focus?.();
  }, [items]);
  const getItemLabel = useCallback((item: MenuItem) => item.label, []);
  const requestEscapeClose = useCallback(() => {
    controls.requestClose('escape');
  }, [controls]);
  const {
    selectedIndex,
    setSelectedIndex,
    handleKeyPress,
  } = useHappierMenuInteraction({
    items,
    open,
    initialSelectedId: controlledInitialSelectedId,
    onRequestClose: requestEscapeClose,
    getItemLabel,
    onKeyboardSelectionChange: focusItem,
  });
  const selectItem = useCallback((item: MenuItem) => {
    if (item.action) {
      const commit = controls.commitActionBinding;
      if (commit === undefined) return;
      const signal = getPreparationSignal?.();
      void commit(item.action, item.id, signal === undefined ? undefined : { signal });
    } else {
      onSelect(item.id);
    }
    if (!item.keepMenuOpen) controls.requestClose('selection');
  }, [controls, getPreparationSignal, onSelect]);
  const onItemKey = useCallback((key: string, currentIndex: number) => {
    return handleKeyPress(key, selectItem, currentIndex);
  }, [handleKeyPress, selectItem]);
  const activeItemId = items[selectedIndex]?.id;
  const registerItemRef = useCallback((id: string, node: View | null) => {
    if (node) itemRefs.current.set(id, node);
    else itemRefs.current.delete(id);
    if (search === undefined && id === activeItemId) initialFocusRef.current = node;
  }, [activeItemId, initialFocusRef, search]);
  // The one menu row type (`HAPPIER_MENU_ROW_TEXT`), in the host's face, as core's own menus draw it.
  const typography = useOptionalHappierUiTypography();
  const labelTextStyle = useMemo(() => resolveHappierTextStepStyle(HAPPIER_MENU_ROW_TEXT.label, typography), [typography]);
  const subtitleTextStyle = useMemo(() => ({
    ...resolveHappierTextStepStyle(HAPPIER_MENU_ROW_TEXT.subtitle, typography),
    marginTop: HAPPIER_MENU_ROW_METRICS.subtitleGapPx,
  }), [typography]);
  // A row's value (`meta`): right-aligned and muted on the label's line, as every menu row's value reads.
  const valueTextStyle = useMemo(() => ({
    ...resolveHappierTextStepStyle(HAPPIER_MENU_ROW_TEXT.value, typography),
    flexShrink: 1,
  }), [typography]);
  const renderItem = (entry: MenuEntry) => {
    const { item, index } = entry;
    const checked = item.kind === 'radio'
      ? resolvedRadioGroups.get(item.radioGroupId)?.selectedId === item.id
      : item.kind === 'checkbox' ? item.checked : undefined;
    return (
      <HappierPressable
        key={item.id}
        themeSurface={{ surface: 'menu', part: 'row' }}
        controlRef={(node) => registerItemRef(item.id, node as View | null)}
        accessibilityRole={item.kind === 'checkbox'
          ? 'checkbox'
          : item.kind === 'radio'
            ? 'radio'
            : 'menuitem'}
        webRole={item.kind === 'checkbox'
          ? 'menuitemcheckbox'
          : item.kind === 'radio'
            ? 'menuitemradio'
            : undefined}
        accessibilityLabel={item.action?.accessibilityLabel ?? [item.label, item.subtitle, item.price ?? item.meta].filter(Boolean).join(' · ')}
        checked={checked}
        highlighted={restingHighlight && index === selectedIndex}
        disabledReason={item.disabledReason}
        disabled={item.disabled || (item.action !== undefined && controls.commitActionBinding === undefined)}
        tabIndex={!item.disabled && index === selectedIndex ? 0 : -1}
        onKeyDown={(key) => onItemKey(key, index)}
        // Rows touch their neighbours and span the clipping menu surface: the row is its own hit area.
        hitReach={0}
        onPress={() => {
          if (item.disabled) return;
          setSelectedIndex(index);
          selectItem(item);
        }}
        style={(state) => ({
          minHeight: HAPPIER_MENU_ROW_METRICS.minHeightPx,
          paddingVertical: HAPPIER_MENU_ROW_METRICS.paddingVerticalPx,
          // The menu's edge-to-edge highlight, words on the menu's text edge.
          ...HAPPIER_MENU_ROW_SHAPE,
          ...(item.treeDepth ? { paddingStart: HAPPIER_MENU_ROW_METRICS.paddingHorizontalPx + item.treeDepth * resolveHappierCollectionTreeChildIndentPx() } : {}),
          borderWidth: 0,
          borderColor: 'transparent',
          // Inset: menu rows span the floating surface, whose scroll area clips anything outside it.
          ...happierFocusRingStyle({ visible: state.focused, color: theme.colors.focus, placement: 'inset' }),
          backgroundColor: state.highlighted || state.hovered ? theme.colors.control : 'transparent',
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: theme.spacing.small,
          opacity: state.disabled ? 0.45 : state.pressed ? HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle : 1,
        })}
      >
        {item.taskStatus !== undefined ? <TaskStatusGlyph category={item.taskStatus} />
          : item.person !== undefined ? (
            <View aria-hidden importantForAccessibility="no-hide-descendants">
              <Avatar name={item.person} accountId={item.personAccountId} size="small" testID="menu-item-face" />
            </View>
          )
          : item.swatch !== undefined ? (
            <View style={{ width: resolveHappierIconSize('small'), alignItems: 'center' }}>
              <HappierStatusDot color={resolveHappierMarkColor(theme, item.swatch)} />
            </View>
          )
          : item.icon ? <Icon name={item.icon} size="small" tone={item.destructive ? 'danger' : 'secondary'} /> : null}
        <View style={{ flex: 1, flexShrink: 1 }}>
          <HappierText tone={item.destructive ? 'danger' : 'neutral'} {...(item.identifier ? { variant: 'code' as const } : { style: labelTextStyle })}>{item.label}</HappierText>
          {item.subtitle ? <HappierText tone="secondary" style={subtitleTextStyle}>{item.subtitle}</HappierText> : null}
        </View>
        {item.price ? <HappierText variant="label" tone="neutral" numberOfLines={1}>{item.price}</HappierText>
          : item.meta ? <HappierText tone="secondary" style={valueTextStyle} numberOfLines={1}>{item.meta}</HappierText> : null}
        {/* The checked state is drawn, not only announced. */}
        {checked === true ? <Icon name="check" size="small" tone="accent" /> : null}
      </HappierPressable>
    );
  };
  const renderEntries = (entries: readonly MenuRenderEntry[]) => entries.map((entry) => entry.kind === 'radioGroup'
    ? (
      <View
        key={`radio-group:${entry.group.id}:${entry.entries[0]?.item.id ?? ''}`}
        role="group"
        accessibilityLabel={entry.group.accessibilityLabel}
        aria-label={entry.group.accessibilityLabel}
      >
        {entry.entries.map(renderItem)}
      </View>
    )
    : renderItem(entry.entry));

  const menu = (
    <View
      role="menu"
      accessibilityRole="menu"
      accessibilityLabel={triggerAccessibilityLabel}
    >
      {search !== undefined && items.length === 0 ? (
        <HappierText tone="secondary" style={menuTextEdgeStyle}>{translate('happier.plugin-ui.select.noMatches', 'No matches')}</HappierText>
      ) : null}
      {renderEntries(ungroupedRenderEntries)}
      {content.groups.map((group, index) => (
        <View
          key={`menu-group:${group.id}`}
          role="group"
          accessibilityLabel={group.accessibilityLabel}
          aria-label={group.accessibilityLabel}
        >
          {/* A section after other rows is parted from them edge to edge, so its rows never read as more of the ones
              above (R16-D6: "Fix this deploy" under "Edit action…" read as a fourth Investigate choice). */}
          {index > 0 || ungroupedRenderEntries.length > 0 ? (
            <HappierDivider color={theme.colors.divider} style={menuSectionDividerStyle} />
          ) : null}
          {(group.showLabel ?? showGroupLabels) ? (
            <HappierText variant="micro" tone="secondary" style={groupLabelStyle}>{group.accessibilityLabel}</HappierText>
          ) : null}
          {renderEntries(createMenuRenderEntries(group.entries, resolvedRadioGroups))}
        </View>
      ))}
    </View>
  );
  if (search === undefined) return menu;
  const searchLabel = search.placeholder ?? translate('happier.plugin-ui.select.search', 'Search');
  return (
    <HappierStack gap={theme.spacing.small}>
      <View style={menuTextEdgeStyle}><HappierTextField
        label={searchLabel}
        placeholder={searchLabel}
        value={search.value}
        onChangeText={search.onValueChange}
        appearance="search"
        autoCapitalize="none"
        autoCorrect={false}
        theme={theme}
        controlRef={(node) => { initialFocusRef.current = node as View | null; }}
        onEscape={() => { controls.requestClose('escape'); return true; }}
        {...(testID === undefined ? {} : { testID: `${testID}.search` })}
      /></View>
      {menu}
    </HappierStack>
  );
}

/** A phone bottom sheet's title (said in a band unless `header` is `none`) and its pinned footer. */
export type PopoverSheet = Readonly<{ title: string; footer?: ReactNode; header?: 'none' }>;

type MenuSheetProps = Readonly<{
  /** The phone sheet's title and its pinned footer. */
  sheet?: PopoverSheet;
  /** How many choices are in force, drawn on a `well` trigger. */
  triggerCount?: number;
}>;


function resolveMenuRowRetention<Item extends MenuItem>(item: Item): Item {
  return item.kind === 'checkbox' && item.keepMenuOpen === undefined
    ? { ...item, keepMenuOpen: true }
    : item;
}

/** Resolve row retention and bind Actions before either presentation receives the rows. */
function bindMenuActionItems(
  items: readonly MenuItem[],
  commit: Readonly<{ current: (apply: () => unknown) => Promise<boolean> }>,
): MenuItem[] {
  return items.map((input): MenuItem => {
    const item = resolveMenuRowRetention(input);
    const binding = item.action;
    const bound: MenuItem = binding ? { ...item, action: { ...binding,
      onSettled: execution => commit.current(async () => await binding.onSettled(execution) ?? execution),
    } } : item;
    if (bound.submenu) {
      const { readChoices } = bound.submenu;
      return { ...bound, submenu: {
        ...bound.submenu,
        items: bindMenuActionItems(bound.submenu.items, commit),
        ...(readChoices === undefined ? {} : { readChoices: () => readChoices().map(resolveMenuRowRetention) }),
      } };
    }
    return bound;
  });
}

const EMPTY_MENU_INPUTS = [] as const;

function MenuPresentation({
  items: ungroupedItems = EMPTY_MENU_INPUTS,
  groups = EMPTY_MENU_INPUTS,
  radioGroups = EMPTY_MENU_INPUTS,
  showGroupLabels = false,
  search: requestedSearch,
  onSelect,
  onOpenChange,
  kind,
  sheet,
  triggerCount,
  ...popover
}: MenuProps & MenuSheetProps & TriggerControl & Readonly<{ kind: MenuPresentationKind }>): ReactElement {
  const hostApi = useOptionalPluginHostApi();
  const write = usePropertyCommit(hostApi?.version().methods.includes('notify') && typeof hostApi.notify === 'function'
    ? message => hostApi.notify(message, { severity: 'warning' }) : undefined);
  const preparationLifetime = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => {
    preparationLifetime.current?.abort();
    preparationLifetime.current = null;
  }, []);
  const getPreparationSignal = useCallback(() => {
    preparationLifetime.current ??= new AbortController();
    return preparationLifetime.current.signal;
  }, []);
  // Rows bound to an Action settle through this menu's one commit. The binding reads the latest commit, so unchanged
  // rows keep their bound copies across renders (a search keystroke re-describes nothing; round-6 re-hunt P3 #4).
  const commitRef = useRef(write.commit);
  commitRef.current = write.commit;
  const boundItems = useMemo(() => bindMenuActionItems(ungroupedItems, commitRef), [ungroupedItems]);
  const boundGroups = useMemo(() => groups.map(group => ({ ...group, items: bindMenuActionItems(group.items, commitRef) })), [groups]);
  const initialFocusRef = useRef<View | null>(null);
  const placement = kind === 'dropdown' && popover.placement === undefined
    ? 'bottom'
    : popover.placement;
  const triggerMode: OverlayTriggerMode = kind === 'context' ? 'context' : 'toggle';
  const rowCount = ungroupedItems.length + groups.reduce((count, group) => count + group.items.length, 0);
  // A query in progress keeps its field, however few rows it leaves: unmounting it would swallow the next keystrokes.
  const search = requestedSearch?.when === 'long' && requestedSearch.value === '' && rowCount <= COLLECTION_ADD_MENU_SEARCH_THRESHOLD ? undefined : requestedSearch;

  return (
    <><PopoverPresentation
      {...popover}
      placement={placement}
      onOpenChange={onOpenChange}
      autoFocusOnOpen
      triggerMode={triggerMode}
      // One menu owner: a host draws every menu (its material, rows, search, keyboard and phone panel) from these
      // semantic rows. The package's own rows below are only for a host without a menu.
      menu={{ items: boundItems, groups: boundGroups, radioGroups, showGroupLabels, search, onSelect,
        accessibilityLabel: popover.triggerAccessibilityLabel, getPreparationSignal }}
      presentation={kind}
      initialFocusRef={initialFocusRef}
      {...(sheet === undefined ? {} : { sheet })}
      {...(triggerCount === undefined ? {} : { triggerCount })}
      renderContent={(controls) => (
        <MenuRows
          ungroupedItems={boundItems}
          getPreparationSignal={getPreparationSignal}
          groups={boundGroups}
          radioGroups={radioGroups}
          {...(search === undefined ? {} : { search })}
          {...(popover.testID === undefined ? {} : { testID: popover.testID })}
          onSelect={id => onSelect(id, { anchorRef: controls.anchorRef })}
          open={popover.open}
          triggerAccessibilityLabel={popover.triggerAccessibilityLabel}
          controls={controls}
          initialFocusRef={initialFocusRef}
          showGroupLabels={showGroupLabels}
          restingHighlight={controls.presentation !== 'sheet'}
        />
      )}
    />{write.notice}</>
  );
}

const FLOATING_SURFACE_INSET = SURFACE_PADDING_BY_SIZE.small;
/** In the host's phone sheet, menu rows take the menu's own inset highlight like every menu. */
const sheetRowsInsetStyle = {} as const;
/** Other content keeps the anchored popover's content edge in the phone sheet, so its words line up with the title. */
const sheetContentInsetStyle = { paddingHorizontal: FLOATING_SURFACE_INSET.horizontal } as const;
/**
 * An anchored sheet's footer, pinned under the scroller: a row's rhythm above it, on the content's own edge (a
 * menu's rows run edge to edge, other content stands on the floating inset), and the surface's inset below it.
 */
const anchoredSheetFooterStyle = {
  flexDirection: 'row',
  justifyContent: 'flex-end',
  alignItems: 'center',
  gap: 8,
  flexShrink: 0,
  paddingTop: HAPPIER_MENU_ROW_METRICS.paddingVerticalPx,
} as const;
const anchoredMenuFooterStyle = {
  ...anchoredSheetFooterStyle,
  paddingHorizontal: HAPPIER_MENU_ROW_METRICS.paddingHorizontalPx,
  paddingBottom: HAPPIER_MENU_ROW_METRICS.sectionPaddingVerticalPx,
} as const;
const anchoredContentFooterStyle = {
  ...anchoredSheetFooterStyle,
  paddingHorizontal: FLOATING_SURFACE_INSET.horizontal + HAPPIER_MENU_ROW_METRICS.paddingHorizontalPx,
  paddingBottom: FLOATING_SURFACE_INSET.vertical,
} as const;
/** With a pinned footer the scroller takes what the footer leaves of the height cap. */
const pinnedScrollStyle = { flexShrink: 1, minHeight: 0 } as const;
/** A count rides the round trigger's upper corner, clear of the glyph. */
const TRIGGER_COUNT_PADDING_X = 5;
const triggerCountStyle = {
  position: 'absolute',
  top: -3,
  right: -3,
  minWidth: 16,
  height: 16,
  justifyContent: 'center',
} as const;
const FLOATING_SURFACE_SCROLL_INSET = Object.freeze({
  paddingHorizontal: FLOATING_SURFACE_INSET.horizontal,
  paddingVertical: FLOATING_SURFACE_INSET.vertical,
});
/** A menu keeps its breathing room top and bottom; its rows run edge to edge at the sides (HAPPIER_MENU_ROW_SHAPE). */
const FLOATING_MENU_SCROLL_INSET = Object.freeze({
  paddingVertical: HAPPIER_MENU_ROW_METRICS.sectionPaddingVerticalPx,
});
/** Words that are not a row (a search field, "No matches") stand on the rows' text edge. */
const menuTextEdgeStyle = { paddingHorizontal: HAPPIER_MENU_ROW_METRICS.paddingHorizontalPx } as const;

/**
 * A floating layer's one surface: the rimmed Surface keeps its whole edge at the height cap and the
 * content scrolls inside it, so a long menu never ends in a flat cut. Floating content stands outside
 * the page column, so the page's sheet edge does not inset it either.
 */
function FloatingScrollSurface(props: Readonly<{ maxHeight: number; menu?: boolean; children: ReactNode; footer?: ReactNode }>): ReactElement {
  // The Surface's 1px border on each side sits outside the scroller.
  const scrollMaxHeight = Math.max(0, props.maxHeight - 2);
  const theme = usePluginTheme();
  // It stands on the host's menu step, as core's floating menus do; a host without one floats it flat.
  const lift = (useOptionalHappierUiPalette(theme) ?? resolveHappierUiPalette(theme)).menuLift;
  return (
    <HAPPIER_PAGE_CHROME_CONTEXT_INTERNAL.Provider value={null}>
      <View style={[{ borderRadius: theme.radii.panel }, lift ?? null]}>
        <Surface padding="none" materialRole="floating" themeSurface={props.menu ? { surface: 'menu', part: 'root' } : undefined}>
          {props.footer == null ? (
            <HappierScrollArea style={{ maxHeight: scrollMaxHeight }} contentContainerStyle={props.menu ? FLOATING_MENU_SCROLL_INSET : FLOATING_SURFACE_SCROLL_INSET}>
              <HappierFloatingSurfaceContext.Provider value>
                <HappierStack gap={4}>{props.children}</HappierStack>
              </HappierFloatingSurfaceContext.Provider>
            </HappierScrollArea>
          ) : (
            <View style={{ maxHeight: scrollMaxHeight }}>
              <PinnedFooterScroller menu={props.menu === true}>{props.children}</PinnedFooterScroller>
              <HappierFloatingSurfaceContext.Provider value>
                <View style={props.menu ? anchoredMenuFooterStyle : anchoredContentFooterStyle}>{props.footer}</View>
              </HappierFloatingSurfaceContext.Provider>
            </View>
          )}
        </Surface>
      </View>
    </HAPPIER_PAGE_CHROME_CONTEXT_INTERNAL.Provider>
  );
}

/** One figure of a platform scroll event (React Native and React Native Web both report these). */
export function scrollEventMetric(event: unknown, key: 'contentOffset' | 'contentSize' | 'layoutMeasurement', axis: 'y' | 'height'): number | null {
  const group = typeof event === 'object' && event !== null ? (event as Readonly<Record<string, unknown>>)[key] : undefined;
  const value = typeof group === 'object' && group !== null ? (group as Readonly<Record<string, unknown>>)[axis] : undefined;
  return typeof value === 'number' ? value : null;
}

/**
 * The scroller above a pinned footer: while content continues below it, its bottom edge fades into the footer through
 * the shared scroll-edge mask; at the end it stands whole. Only the "more below" fact is state, so scrolling within
 * the content re-renders nothing.
 */
function PinnedFooterScroller(props: Readonly<{ menu: boolean; children: ReactNode }>): ReactElement {
  const measure = useRef({ offset: 0, viewport: 0, content: 0 });
  const [moreBelow, setMoreBelow] = useState(false);
  const settle = () => {
    const { offset, viewport, content } = measure.current;
    setMoreBelow(viewport > 0 && offset + viewport < content - 1);
  };
  const onScroll = (event: HappierScrollEvent) => {
    const offset = scrollEventMetric(event.nativeEvent, 'contentOffset', 'y');
    const content = scrollEventMetric(event.nativeEvent, 'contentSize', 'height');
    const viewport = scrollEventMetric(event.nativeEvent, 'layoutMeasurement', 'height');
    measure.current = {
      offset: offset ?? measure.current.offset,
      content: content ?? measure.current.content,
      viewport: viewport ?? measure.current.viewport,
    };
    settle();
  };
  const mask = resolveVerticalScrollEdgeMaskStyle({ top: false, bottom: moreBelow, left: false, right: false });
  return (
    <HappierScrollArea style={mask ? [pinnedScrollStyle, mask] : pinnedScrollStyle} scrollEventThrottle={16} onScroll={onScroll}
      onLayout={(event: HappierLayoutChangeEvent) => { measure.current.viewport = event.nativeEvent.layout.height; settle(); }}
      contentContainerStyle={props.menu ? FLOATING_MENU_SCROLL_INSET : FLOATING_SURFACE_SCROLL_INSET}>
      {/* The scroll range is the content plus the scroller's own inset above and below it. */}
      <View onLayout={(event: HappierLayoutChangeEvent) => {
        measure.current.content = event.nativeEvent.layout.height
          + 2 * (props.menu ? HAPPIER_MENU_ROW_METRICS.sectionPaddingVerticalPx : FLOATING_SURFACE_INSET.vertical);
        settle();
      }}>
        <HappierFloatingSurfaceContext.Provider value>
          <HappierStack gap={4}>{props.children}</HappierStack>
        </HappierFloatingSurfaceContext.Provider>
      </View>
    </HappierScrollArea>
  );
}

export type HostedAnchoredMenuProps = Readonly<{
  anchorRef: RefObject<HTMLElement | null>;
  onOpenChange(open: boolean): void;
  accessibilityLabel: string;
  items: readonly MenuItem[];
  groups: readonly MenuGroup[];
  onSelect(id: string): void;
}>;

/** Hosted-realm anchor adapter. Native dialog owns modal focus/Escape; MenuRows owns choices. */
export function HostedAnchoredMenu(props: HostedAnchoredMenuProps): ReactElement {
  const dialog = useRef<HTMLDialogElement>(null);
  const initialFocusRef = useRef<View | null>(null);
  const items = useMemo(() => props.items.map(resolveMenuRowRetention), [props.items]);
  const groups = useMemo(() => props.groups.map(group => ({ ...group, items: group.items.map(resolveMenuRowRetention) })), [props.groups]);
  const theme = usePluginTheme();
  const margin = theme.spacing.small;
  const maxHeight = Math.max(0, (props.anchorRef.current?.ownerDocument.defaultView?.innerHeight ?? 0) - margin * 2);
  const controls = useMemo<PluginUiPopoverContentControls>(() => ({ requestClose: () => props.onOpenChange(false), maxHeight }), [maxHeight, props.onOpenChange]);
  useLayoutEffect(() => {
    const node = dialog.current;
    const anchor = props.anchorRef.current;
    if (!node || !anchor) return;
    const realm = anchor.ownerDocument.defaultView;
    const position = () => {
      const rect = anchor.getBoundingClientRect();
      node.style.left = `${Math.max(margin, Math.min(rect.left, (realm?.innerWidth ?? 0) - node.offsetWidth - margin))}px`;
      node.style.top = `${Math.max(margin, Math.min(rect.bottom, (realm?.innerHeight ?? 0) - node.offsetHeight - margin))}px`;
    };
    const onScroll = (event: Event) => {
      const target = event.target;
      if (
        target !== null
        && target !== realm
        && target !== anchor.ownerDocument
        && typeof (target as { contains?: unknown }).contains === 'function'
        && !(target as Node).contains(anchor)
      ) {
        return;
      }
      position();
    };
    node.showModal(); position();
    initialFocusRef.current?.focus?.();
    realm?.addEventListener('resize', position, { passive: true });
    realm?.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => {
      realm?.removeEventListener('resize', position);
      realm?.removeEventListener('scroll', onScroll, { capture: true });
      node.close();
      if (anchor.isConnected) anchor.focus();
    };
  }, [margin, props.anchorRef]);
  useLayoutEffect(() => { initialFocusRef.current?.focus?.(); }, [items, groups]);
  return <dialog ref={dialog} aria-label={props.accessibilityLabel}
    onCancel={event => { event.preventDefault(); props.onOpenChange(false); }}
    onClick={event => { if (event.target === event.currentTarget) props.onOpenChange(false); }}
    style={{ position: 'fixed', margin: 0, padding: 0, border: 0, background: 'transparent', color: 'inherit', maxWidth: `calc(100vw - ${margin * 2}px)` }}>
    <OverlayFieldTriggerContext.Provider value={null}>
      <FloatingScrollSurface maxHeight={maxHeight}>
        <MenuRows ungroupedItems={items} groups={groups} radioGroups={[]} onSelect={props.onSelect}
          open showGroupLabels triggerAccessibilityLabel={props.accessibilityLabel} controls={controls} initialFocusRef={initialFocusRef} />
      </FloatingScrollSurface>
    </OverlayFieldTriggerContext.Provider>
  </dialog>;
}

/** A bounded semantic menu over the shared Popover lifecycle. */
export function Menu(props: MenuProps): ReactElement {
  return <MenuPresentation {...props} kind="menu" />;
}

/** What a sheet's own content is told: how to close it, the height it has, and whether it is the phone sheet. */
export type SheetMenuContentControls = Readonly<{ close: () => void; maxHeight: number; sheet: boolean }>;

type SheetMenuShared = Readonly<{
  /** The phone sheet's title and the controls pinned under its rows (a quiet Clear, one primary that closes). */
  sheet: PopoverSheet;
  /** How many choices are in force, drawn as a count on a `well` trigger. */
  triggerCount?: number;
}>;

export type SheetMenuProps =
  | (MenuProps & SheetMenuShared & Readonly<{ content?: never }>)
  | (Omit<PopoverProps, 'children' | 'floatingRole' | 'sheet'> & SheetMenuShared & Readonly<{
      /**
       * The content slot: a form drawn in place of menu rows (`CollectionToolbar`'s folded Filters opens a page's
       * condition editor here). It applies its own edits and closes the sheet itself through `close`.
       */
      content: (controls: SheetMenuContentControls) => ReactNode;
    }>);

/**
 * A menu of several choices (checkbox and radio groups), or one form in its content slot, that a phone presents as
 * the host's bottom sheet — titled, the rows applying as they are touched, the footer pinned under them — and a
 * wider viewport anchors like any menu, the footer ending its surface. `CollectionToolbar`'s folded Filters is one.
 */
export function SheetMenu(props: SheetMenuProps): ReactElement {
  if (props.content === undefined) return <MenuPresentation {...props} kind="menu" />;
  const { content, onOpenChange, ...popover } = props;
  return (
    <PopoverPresentation
      {...popover}
      onOpenChange={onOpenChange}
      // Anchored (a wide viewport), a form hangs below its trigger, as a dropdown does, never over it.
      placement={popover.placement ?? 'bottom'}
      renderContent={(controls) => content({
        close: () => onOpenChange(false),
        maxHeight: controls.maxHeight,
        sheet: controls.presentation === 'sheet',
      })}
    />
  );
}

/** Dropdowns use the same selection owner but prefer a below-trigger presentation. */
export function Dropdown(props: MenuProps): ReactElement {
  return <MenuPresentation {...props} kind="dropdown" />;
}

/** Internal adapter for controls that already own a logical focus binding. */
export function DropdownTriggerInternal(props: MenuProps & TriggerControl): ReactElement {
  return <MenuPresentation {...props} kind="dropdown" />;
}

/** Context menus use the same selection owner, opened by click, right-click, or native long press. */
export function ContextMenu(props: MenuProps & Pick<MenuSheetProps, 'sheet'>): ReactElement {
  return <MenuPresentation {...props} kind="context" />;
}
