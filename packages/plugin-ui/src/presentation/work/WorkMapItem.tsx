import { memo, useCallback, useState, type ReactElement, type ReactNode } from 'react';
import { StyleSheet, View, type ViewStyle } from 'react-native';
import { HappierRowActionRevealSlot } from '../collection/RowActionRevealSlot.js';
import type { HappierFocusable, HappierGestureResponderEvent, HappierLayoutChangeEvent, HappierStyleProp } from '../portableTypes.js';
import type { HappierWorkMapNode } from './workMap.js';
import { resolveHappierWorkStatusSurfaceStyle, softenHappierWorkColor, type HappierWorkStatusTone } from './workStatus.js';
import type { HappierWorkColors, HappierWorkHost, HappierWorkTextRole, HappierWorkTheme } from './workTheme.js';
import type { HappierWorkMapNodeAppearance, HappierWorkMapNodePresentation, WorkMapStyles } from './WorkMapView.js';
import { useMapNodeSelected, type MapSelection } from './mapSelection.js';
import { HappierPressable } from '../interaction/Pressable.js';
import { useHappierMaterialColorResolver } from '../layout/Surface.js';

/**
 * The open card keeps its own ground and tone and is ringed (lab `.wm-node.on`, `.wm-node.need.on`): a
 * paper gap, then a held step's amber, or the ink. A grey fill would bury a held step's amber.
 */
function selectedCardRing(colors: HappierWorkColors, tone: HappierWorkStatusTone) {
  // A held step's ring is its card ring strengthened (the hue at 70%), so selection reads as the same hue, not a darker one.
  const ring = tone === 'attention' ? softenHappierWorkColor(colors.attention.border, 0.7) ?? colors.attention.border : colors.text;
  return { boxShadow: `0 0 0 2px ${colors.surface}, 0 0 0 3.5px ${ring}` };
}

/**
 * A held card is warmed amber; a failed one stays paper. In a list of rows its status glyph alone says the failure;
 * on the spine, where a card stands by itself, its edge is rose too (lab `.wc-node.st-fail`).
 */
function cardToneSurface(tone: HappierWorkStatusTone, colors: HappierWorkColors, onSpine: boolean) {
  if (tone !== 'danger') return resolveHappierWorkStatusSurfaceStyle(tone, colors);
  if (!onSpine) return null;
  const edge = softenHappierWorkColor(colors.danger.foreground, 0.55) ?? colors.danger.border;
  const lift = softenHappierWorkColor(colors.danger.foreground, 0.1);
  return { borderColor: edge, boxShadow: `0 0 0 0.5px ${edge}${lift === null ? '' : `, 0 6px 18px ${lift}`}` };
}

/** What a card's edge and ground say: its tone, that it is stepped back, and that it is the open one. */
function cardSurfaceStyle(card: Readonly<{
  tone: HappierWorkStatusTone; muted: boolean; inset: boolean; selected: boolean; onSpine: boolean;
  colors: HappierWorkColors; surface: string; styles: WorkMapStyles;
}>) {
  return [
    cardToneSurface(card.tone, card.colors, card.onSpine),
    card.muted ? card.styles.cardMuted : null,
    card.inset ? { borderColor: 'transparent', backgroundColor: card.colors.inset } : null,
    card.selected ? selectedCardRing({ ...card.colors, surface: card.surface }, card.tone) : null,
  ];
}

function detailRole(compact: boolean): HappierWorkTextRole {
  return compact ? 'mapDetailCompact' : 'mapDetail';
}

function labelRole(appearance: HappierWorkMapNodeAppearance, compact: boolean): HappierWorkTextRole {
  if (appearance === 'lane') return 'mapLane';
  if (appearance === 'card') return compact ? 'mapLabelCompact' : 'mapLabel';
  return compact ? 'mapHeadingCompact' : 'mapHeading';
}

type WorkMapItemProps<TNode extends HappierWorkMapNode> = Readonly<{
  node: TNode;
  presentation: HappierWorkMapNodePresentation;
  selection: Pick<MapSelection, 'isSelected' | 'subscribe'>;
  readOnly: boolean;
  disabled: boolean;
  accessibilityLabel: string;
  onOpen: (node: TNode, event: HappierGestureResponderEvent) => void;
  theme: HappierWorkTheme;
  Text: HappierWorkHost['Text'];
  styles: WorkMapStyles;
  testIDPrefix: string;
  compact: boolean;
  inLane: boolean;
  /** The structure squeezed this node's insets (deep nesting): its card stacks its status. */
  compressed: boolean;
  /** The row's width inside its own padding and border; null until the map is measured. */
  copyRoom: number | null;
  /** The renderer's gap after the leading slot, and that slot's least width before it is measured. */
  leadingGap: number;
  leadingMinWidth: number;
  /** The readable width a name keeps beside its leading (a card: the narrowest lane's name width, in text). */
  copyFloor: number;
  /** The same beside a drawn state or time, which goes under the name short of it. */
  besideStatusCopyFloor: number;
  framePadding: number;
  scale: number;
  rootSequencePosition: number | undefined;
  leading: ReactNode;
  rowDecoration?: ReactNode;
  /** The producer's title in place (a rename field); the card does not open while it is shown. */
  labelEditor?: ReactNode;
  onNodeKeyDown?: (node: TNode, key: string, event: unknown) => boolean;
  graph?: Readonly<{
    height: number;
    /** At the end of the name's row. */
    end?: ReactNode;
    /** Kept free at the card's end for what the graph draws there. */
    footHeight?: number;
    /** How many lines of the name the card has room for. */
    labelLines?: number;
    /** It stands on the page itself, with a control's edge and low shadow, not on a canvas. */
    raised?: boolean;
    expanded: boolean | undefined;
    tabIndex: -1 | 0;
    /** Around the card, over its own edge. */
    ring: string | undefined;
    onFocusChange: (focused: boolean) => void;
    onHoverChange: (hovered: boolean) => void;
    controlRef: (target: HappierFocusable | null) => void;
  }>;
  /** The name's quiet fact (`labelDetail`) stands on its own line under the name, not after it. */
  detailBelow: boolean;
  subtitle: ReactNode;
  status: ReactNode;
  /** The node's own controls (its ⋯), beside its press; `null` draws none. */
  controls: ReactNode;
  /** A pointer that can hover reveals the controls; any other sees them at rest, in the room the row keeps for them. */
  controlsOnHover: boolean;
  detail: ReactNode;
  /** What the card holds under its row, inside its own edge and beside its press; `null` leaves the card its row alone. */
  cardBody?: ReactNode;
  children: ReactNode;
  joinCaption?: ReactNode;
  /** The renderer's own frame ground and padding (the editable spine), in place of the default frame. */
  frameStyle?: ViewStyle | readonly (ViewStyle | null)[];
  /** The renderer's colour for the name in place of its appearance's ink (a failure path's rose heading). */
  labelColor?: string;
  /** The renderer's own text step for the name in place of its appearance's (a lane's name on the spine). */
  labelRole?: HappierWorkTextRole;
  /** The renderer's own row in place of its appearance's (the spine's "Side by side" pill, an error branch's head). */
  rowStyle?: HappierStyleProp;
  /** The heading is its words alone: its quiet fact is said by what stands under it. */
  hidesLabelDetail?: boolean;
  /** The controls stand before the row, so a row anchored at its end keeps its place. */
  controlsLead?: boolean;
}>;

/** The shared row boundary consumes retained producer slots with default prop identity semantics. */
function WorkMapItemView<TNode extends HappierWorkMapNode>(props: Omit<WorkMapItemProps<TNode>,
  'children' | 'joinCaption' | 'detail' | 'cardBody' | 'controls' | 'controlsOnHover' | 'framePadding' | 'scale' | 'rootSequencePosition' | 'frameStyle' | 'controlsLead'>
  & Readonly<{ keepsControlsRoom: boolean; framed: boolean }>): ReactElement {
  const { node, presentation, readOnly, disabled, theme, Text, styles, testIDPrefix,
    compact, inLane, compressed, copyRoom, leading, subtitle, graph } = props;
  const selected = useMapNodeSelected(props.selection, node.nodeId);
  const resolveMaterialColor = useHappierMaterialColorResolver();
  const surfaceColor = resolveMaterialColor(theme.palette.sheet, theme.colors.border);
  const appearance = presentation.appearance ?? 'card';
  // The producer's leading is read at its drawn width (an ordinal before an Agent mark is wider than
  // one mark), so whether the name still has its readable width beside it is decided from the real slot.
  const [leadingWidth, setLeadingWidth] = useState<number | null>(null);
  const onLeadingLayout = useCallback((event: HappierLayoutChangeEvent) => {
    const next = Math.round(event.nativeEvent.layout.width);
    setLeadingWidth((current) => (current === next ? current : next));
  }, []);
  // The trailing state is read at its drawn width too: a wide state ("10 min ✓" at large text) beside a name
  // that only just keeps its floor would leave it a sliver. It is measured where it trails; while stacked
  // the last trailing width stands, so the decision never flips on its own measurement.
  const [trailingStatusWidth, setTrailingStatusWidth] = useState<number | null>(null);
  const onTrailingStatusLayout = useCallback((event: HappierLayoutChangeEvent) => {
    const next = Math.round(event.nativeEvent.layout.width);
    setTrailingStatusWidth((current) => (current === next ? current : next));
  }, []);
  const { copyFloor } = props;
  const leadingSpan = leading ? (leadingWidth ?? props.leadingMinWidth) + props.leadingGap : 0;
  const besideLeading = copyRoom === null ? null : copyRoom - leadingSpan;
  // A card keeps its mark beside its name while the name has its readable width there. Short of that
  // (a phone at large text, a narrow lane, deep nesting) the name drops under the mark at the row's full
  // width and its state stacks under it, rather than wrapping a word per line or clipping one.
  const cardAtFloor = appearance === 'card' && besideLeading !== null && besideLeading < copyFloor;
  // A frame or lane caption always lets its trailing fact wrap under the name.
  const wrapRow = graph === undefined && (appearance !== 'card' || cardAtFloor);
  const copyMinWidth = copyRoom === null ? 0 : cardAtFloor
    ? Math.min(copyFloor, copyRoom)
    : Math.min(copyFloor, Math.max(0, besideLeading ?? 0));
  // A full-width card trails its status on the name's row, so states line up down the map's right edge
  // (lab `map-M1`, `session-A2`); a narrow lane card, a compressed one or one at the floor stacks it.
  const statusSpan = trailingStatusWidth ? trailingStatusWidth + props.leadingGap : 0;
  const statusCrowdsName = appearance === 'card' && besideLeading !== null && statusSpan > 0
    && besideLeading - statusSpan < Math.max(copyFloor, props.besideStatusCopyFloor);
  // On the spine a card's second line holds its fact and, at its end, its state (lab `.wc-node .s`), so the name
  // keeps the row to itself.
  const statusOnSecondLine = appearance === 'card' && props.detailBelow && !cardAtFloor && Boolean(subtitle);
  const stackStatus = !statusOnSecondLine && appearance === 'card' && (inLane || compressed || wrapRow || statusCrowdsName);
  const tone = presentation.tone ?? 'neutral';
  const role = props.labelRole ?? labelRole(appearance, compact);
  // On the spine the quiet fact is a card's one small second line (lab `.wc-node .s`), never a second heading.
  const belowRole = 'mapDetailCompact';
  const editingLabel = props.labelEditor !== undefined;
  const labelLines = node.labelLines ?? (graph === undefined ? undefined : graph.labelLines ?? 2);
  const onNodeKeyDown = props.onNodeKeyDown;
  const ordinal = presentation.ordinal === undefined ? null : (
    <Text testID={`${testIDPrefix}-node-${node.nodeId}-label-ordinal`} role={graph === undefined && !compact ? 'mapOrdinal' : role}
      style={{ color: theme.colors.mutedText }}>{presentation.ordinal}</Text>
  );
  const nodeStyle = (pressed: boolean) => [
        appearance === 'card' ? styles.card : appearance === 'lane' ? styles.laneCaption : styles.headerRow,
        appearance === 'frame' && props.detailBelow && node.labelDetail !== undefined ? styles.headerRowDetailed : null,
        props.rowStyle ?? null,
        wrapRow ? styles.rowWrap : null,
        props.keepsControlsRoom ? styles.cardWithControls : null,
        graph?.raised ? { borderColor: theme.palette.controlBorder, ...theme.palette.segmentThumbLift } : null,
        appearance !== 'card' ? [presentation.muted ? styles.cardMuted : null,
          presentation.inset ? { borderColor: 'transparent', backgroundColor: theme.colors.inset } : null, selected ? styles.rowSelected : null]
          : props.framed ? styles.cardRowInFrame : cardSurfaceStyle({ tone, muted: presentation.muted === true, inset: presentation.inset === true,
            selected, onSpine: props.detailBelow, colors: theme.colors, surface: surfaceColor, styles }),
        pressed && !disabled && !editingLabel ? styles.rowPressed : null,
        graph === undefined ? null : {
          height: graph.height,
          ...(graph.footHeight === undefined ? {} : { paddingBottom: graph.footHeight }),
          ...(graph.ring === undefined ? {} : { boxShadow: graph.ring }),
        },
  ];
  const content = (
    <>
      {props.rowDecoration ? (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          {props.rowDecoration}
        </View>
      ) : null}
      {leading ? (
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          testID={`${testIDPrefix}-node-${node.nodeId}-mark`}
          style={appearance === 'card' ? styles.mark : styles.glyph}
          onLayout={graph === undefined ? onLeadingLayout : undefined}
        >
          {leading}
        </View>
      ) : null}
      <View style={[styles.copy, wrapRow ? { minWidth: copyMinWidth } : null]}>
        {editingLabel ? (
          // The number stays while the name is edited, so the name doesn't move under the caret.
          <View style={styles.labelEditorRow}>{ordinal}{props.labelEditor}</View>
        ) : <Text
          testID={`${testIDPrefix}-node-${node.nodeId}-label`}
          role={role}
          strong={selected}
          {...(labelLines === undefined ? {} : { numberOfLines: labelLines })}
          // An authored name is read in full (DESIGN-9 P5): the node grows rather than ellipsizing it. A compact map's
          // card is one line while its name fits (lab `.wm.sm .wm-node`); a longer name, or a heading with
          // what it tests, wraps instead of being cut. Words keep whole because the copy keeps its floor
          // (`copyMinWidth`); only a token wider than the whole row breaks inside itself (web's default
          // `overflow-wrap: break-word`), rather than being clipped (QA-LAYOUT V1).
          style={{ color: props.labelColor ?? (appearance === 'lane' ? theme.colors.secondaryText : theme.colors.text), overflow: 'hidden' }}
        >
          {ordinal}
          {ordinal === null ? null : '\u2002'}
          {node.label}
          {node.labelDetail === undefined || props.detailBelow || props.hidesLabelDetail ? null : (
            <Text role={detailRole(compact)} style={{ color: theme.colors.secondaryText }}>{` \u00b7 ${node.labelDetail}`}</Text>
          )}
        </Text>}
        {node.labelDetail === undefined || !props.detailBelow ? null : (
          <Text testID={`${testIDPrefix}-node-${node.nodeId}-detail`} role={belowRole} numberOfLines={2}
            style={{ color: theme.colors.secondaryText }}>{node.labelDetail}</Text>
        )}
        {statusOnSecondLine ? (
          <View style={styles.secondLine}>
            <View style={styles.secondLineFact}>{subtitle}</View>
            {props.status}
          </View>
        ) : subtitle ? <View style={styles.subtitle}>{subtitle}</View> : null}
        {stackStatus ? (
          <View style={styles.stackedStatus}>{props.status}</View>
        ) : null}
      </View>
      {stackStatus || statusOnSecondLine ? null : appearance === 'card'
        ? <View style={styles.trailingStatus} onLayout={graph === undefined ? onTrailingStatusLayout : undefined}>{props.status}</View>
        : props.status}
      {graph?.end}
    </>
  );
  // A read-only map, or a card whose title is being edited, is not a control: it carries no button semantics.
  if (readOnly || editingLabel) {
    return <View testID={`${testIDPrefix}-node-${node.nodeId}`} accessible={editingLabel ? false : undefined}
      accessibilityLabel={editingLabel ? undefined : props.accessibilityLabel}
      style={nodeStyle(false)}
      {...(graph === undefined ? {} : {
        ref: graph.controlRef,
        tabIndex: graph.tabIndex,
        onFocus: () => graph.onFocusChange(true),
        onBlur: () => graph.onFocusChange(false),
        onPointerEnter: () => graph.onHoverChange(true),
        onPointerLeave: () => graph.onHoverChange(false),
        onKeyDown: (event: Readonly<{ key: string; preventDefault: () => void; stopPropagation: () => void }>) => {
          if (onNodeKeyDown?.(node, event.key, event)) {
            event.preventDefault();
            event.stopPropagation();
          }
        },
      })}
    >{content}</View>;
  }
  return (
    <HappierPressable
      testID={`${testIDPrefix}-node-${node.nodeId}`}
      // The open node is the current item (aria-current on the web, the selected state on native).
      current={selected ? true : undefined}
      disabled={disabled}
      accessibilityLabel={props.accessibilityLabel}
      onPress={event => props.onOpen(node, event ?? { nativeEvent: null })}
      onKeyDown={disabled || onNodeKeyDown === undefined ? undefined : (key, event) => onNodeKeyDown(node, key, event)}
      {...(graph === undefined ? {} : {
        expanded: graph.expanded,
        tabIndex: graph.tabIndex,
        controlRef: graph.controlRef,
        onFocusChange: graph.onFocusChange,
        hoverWithin: true,
        onHoverChange: graph.onHoverChange,
      })}
      style={({ pressed }) => nodeStyle(pressed)}
    >
      {content}
    </HappierPressable>
  );
}

/** A node's press with its own controls beside it, never inside it: one button must not hold another. */
function WorkMapItemControls(props: Readonly<{
  card: boolean;
  onHover: boolean;
  lead: boolean;
  controls: ReactNode;
  styles: WorkMapStyles;
  children: ReactNode;
}>): ReactElement {
  const { card, styles } = props;
  const [hovered, setHovered] = useState(false);
  return (
    <View
      style={card ? null : props.lead ? styles.controlledRowLead : styles.controlledRow}
      {...(props.onHover ? { onPointerEnter: () => setHovered(true), onPointerLeave: () => setHovered(false) } : {})}
    >
      {card ? props.children : <View style={styles.controlledRowPress}>{props.children}</View>}
      <HappierRowActionRevealSlot revealed={hovered || !props.onHover} style={card ? styles.cardControls : null}>
        {props.controls}
      </HappierRowActionRevealSlot>
    </View>
  );
}

/** A card that holds more than its row: the card's edge runs around both, and only the row is its press. */
function WorkMapCardFrame<TNode extends HappierWorkMapNode>(props: Pick<WorkMapItemProps<TNode>,
  'node' | 'presentation' | 'selection' | 'theme' | 'styles' | 'testIDPrefix' | 'detailBelow' | 'cardBody' | 'children'>): ReactElement {
  const { node, presentation, theme, styles } = props;
  const selected = useMapNodeSelected(props.selection, node.nodeId);
  const surface = useHappierMaterialColorResolver()(theme.palette.sheet, theme.colors.border);
  return (
    <View style={[styles.cardFrame, cardSurfaceStyle({ tone: presentation.tone ?? 'neutral', muted: presentation.muted === true,
      inset: presentation.inset === true, selected, onSpine: props.detailBelow, colors: theme.colors, surface, styles })]}>
      {props.children}
      <View testID={`${props.testIDPrefix}-node-${node.nodeId}-body`} style={styles.cardBody}>{props.cardBody}</View>
    </View>
  );
}

// Child-tree identity must not invalidate the node's own row when a sibling is selected.
const WorkMapItemRow = memo(WorkMapItemView) as typeof WorkMapItemView;

function WorkMapItemLayout<TNode extends HappierWorkMapNode>(props: WorkMapItemProps<TNode>): ReactElement {
  const { children, joinCaption, detail, cardBody, controls, controlsOnHover, framePadding, scale, rootSequencePosition, frameStyle, controlsLead, ...rowProps } = props;
  const { node, presentation, styles, testIDPrefix } = props;
  const appearance = presentation.appearance ?? 'card';
  const framed = appearance === 'card' && cardBody !== undefined && cardBody !== null;
  const row = controls === null ? <WorkMapItemRow {...rowProps} keepsControlsRoom={false} framed={framed} /> : (
    <WorkMapItemControls card={appearance === 'card'} onHover={controlsOnHover} lead={controlsLead === true} controls={controls} styles={styles}>
      <WorkMapItemRow {...rowProps} keepsControlsRoom={appearance === 'card' && !controlsOnHover} framed={framed} />
    </WorkMapItemControls>
  );
  const item = (
    <View
      testID={`${testIDPrefix}-item-${node.nodeId}`}
      role="listitem"
      style={[styles.item, appearance === 'frame'
        ? frameStyle ?? [styles.frame, scale === 1 ? null : { paddingHorizontal: framePadding }]
        : null]}
    >
      {framed ? (
        <WorkMapCardFrame node={node} presentation={presentation} selection={props.selection} theme={props.theme} styles={styles}
          testIDPrefix={testIDPrefix} detailBelow={props.detailBelow} cardBody={cardBody}>{row}</WorkMapCardFrame>
      ) : row}
      {detail}
      {children}
      {joinCaption}
    </View>
  );
  return rootSequencePosition === undefined ? item : (
    <View>
      {rootSequencePosition === 0 ? null : (
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.spine} />
      )}
      {item}
    </View>
  );
}

export const WorkMapItem = memo(WorkMapItemLayout) as typeof WorkMapItemLayout;
