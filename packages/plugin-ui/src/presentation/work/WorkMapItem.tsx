import { memo, useCallback, useState, type ReactElement, type ReactNode } from 'react';
import { Pressable, StyleSheet, View, type ViewStyle } from 'react-native';
import type { HappierGestureResponderEvent, HappierLayoutChangeEvent } from '../portableTypes.js';
import type { HappierWorkMapNode } from './workMap.js';
import { resolveHappierWorkStatusSurfaceStyle, softenHappierWorkColor, type HappierWorkStatusTone } from './workStatus.js';
import type { HappierWorkColors, HappierWorkHost, HappierWorkTextRole, HappierWorkTheme } from './workTheme.js';
import type { HappierWorkMapNodeAppearance, HappierWorkMapNodePresentation, WorkMapStyles } from './WorkMapView.js';
import { useMapNodeSelected, type MapSelection } from './mapSelection.js';
import { readKeyboardEventKey } from '../interaction/Pressable.js';
import { useHappierMaterialColorResolver } from '../layout/Surface.js';

/**
 * The open card keeps its own ground and tone and is ringed (lab `.wm-node.on`, `.wm-node.need.on`): a
 * paper gap, then a held step's amber, or the ink. A grey fill would bury a held step's amber.
 */
function selectedCardRing(colors: HappierWorkColors, tone: HappierWorkStatusTone): ViewStyle {
  // A held step's ring is its card ring strengthened (the hue at 70%), so selection reads as the same hue, not a darker one.
  const ring = tone === 'attention' ? softenHappierWorkColor(colors.attention.border, 0.7) ?? colors.attention.border : colors.text;
  return { boxShadow: `0 0 0 2px ${colors.surface}, 0 0 0 3.5px ${ring}` };
}

/** A held card is warmed amber; a failed one stays paper, its failure said by its status glyph alone (red on the glyph only). */
function cardToneSurface(tone: HappierWorkStatusTone, colors: HappierWorkColors): ViewStyle | null {
  return tone === 'danger' ? null : resolveHappierWorkStatusSurfaceStyle(tone, colors) as ViewStyle | null;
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
  selection: MapSelection;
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
  framePadding: number;
  scale: number;
  rootSequencePosition: number | undefined;
  leading: ReactNode;
  rowDecoration?: ReactNode;
  /** The producer's title in place (a rename field); the card does not open while it is shown. */
  labelEditor?: ReactNode;
  onNodeKeyDown?: (node: TNode, key: string) => boolean;
  /** The name's quiet fact (`labelDetail`) stands on its own line under the name, not after it. */
  detailBelow: boolean;
  subtitle: ReactNode;
  status: ReactNode;
  detail: ReactNode;
  children: ReactNode;
  joinCaption?: ReactNode;
  /** The renderer's own frame ground and padding (the editable spine), in place of the default frame. */
  frameStyle?: ViewStyle | readonly (ViewStyle | null)[];
  /** The renderer's colour for the name in place of its appearance's ink (a failure path's rose heading). */
  labelColor?: string;
}>;

/** The shared row boundary consumes retained producer slots with default prop identity semantics. */
function WorkMapItemView<TNode extends HappierWorkMapNode>(props: Omit<WorkMapItemProps<TNode>,
  'children' | 'joinCaption' | 'detail' | 'framePadding' | 'scale' | 'rootSequencePosition' | 'frameStyle'>): ReactElement {
  const { node, presentation, readOnly, disabled, theme, Text, styles, testIDPrefix,
    compact, inLane, compressed, copyRoom, leading, subtitle } = props;
  const selected = useMapNodeSelected(props.selection, node.nodeId);
  const resolveMaterialColor = useHappierMaterialColorResolver();
  const surfaceColor = resolveMaterialColor(theme.colors.surface, theme.colors.border);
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
  const wrapRow = !compact && (appearance !== 'card' || cardAtFloor);
  const copyMinWidth = copyRoom === null ? 0 : cardAtFloor
    ? Math.min(copyFloor, copyRoom)
    : Math.min(copyFloor, Math.max(0, besideLeading ?? 0));
  // A full-width card trails its status on the name's row, so states line up down the map's right edge
  // (lab `map-M1`, `session-A2`); a narrow lane card, a compressed one or one at the floor stacks it.
  const statusSpan = trailingStatusWidth ? trailingStatusWidth + props.leadingGap : 0;
  const statusCrowdsName = appearance === 'card' && besideLeading !== null && besideLeading - statusSpan < copyFloor;
  const stackStatus = appearance === 'card' && (inLane || compressed || wrapRow || statusCrowdsName);
  const tone = presentation.tone ?? 'neutral';
  const role = labelRole(appearance, compact);
  const editingLabel = props.labelEditor !== undefined;
  return (
    <Pressable
      testID={`${testIDPrefix}-node-${node.nodeId}`}
      accessibilityRole={readOnly || editingLabel ? undefined : 'button'}
      accessibilityState={{ selected, ...(disabled && !readOnly ? { disabled: true } : {}) }}
      disabled={disabled}
      accessible={editingLabel ? false : undefined}
      tabIndex={editingLabel ? -1 : undefined}
      accessibilityLabel={props.accessibilityLabel}
      onPress={editingLabel ? undefined : (event) => props.onOpen(node, event)}
      {...(disabled || editingLabel || props.onNodeKeyDown === undefined ? {} : {
        onKeyDown: (event: Readonly<{ preventDefault(): void; stopPropagation(): void }>) => {
          const key = readKeyboardEventKey(event);
          if (key !== null && props.onNodeKeyDown?.(node, key)) {
            event.preventDefault();
            event.stopPropagation();
          }
        },
      })}
      style={({ pressed }) => [
        appearance === 'card' ? styles.card : appearance === 'lane' ? styles.laneCaption : styles.headerRow,
        appearance === 'frame' && props.detailBelow && node.labelDetail !== undefined ? styles.headerRowDetailed : null,
        wrapRow ? styles.rowWrap : null,
        appearance === 'card' ? cardToneSurface(tone, theme.colors) : null,
        presentation.muted ? styles.cardMuted : null,
        selected ? appearance === 'card' ? selectedCardRing({ ...theme.colors, surface: surfaceColor }, tone) : styles.rowSelected : null,
        pressed && !disabled && !editingLabel ? styles.rowPressed : null,
        props.rowDecoration ? styles.rowDecorated : null,
      ]}
    >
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
          onLayout={onLeadingLayout}
        >
          {leading}
        </View>
      ) : null}
      <View style={[styles.copy, wrapRow ? { minWidth: copyMinWidth } : null]}>
        {editingLabel ? props.labelEditor : <Text
          testID={`${testIDPrefix}-node-${node.nodeId}-label`}
          role={role}
          strong={selected}
          // A name is read in full (DESIGN-9 P5): the node grows rather than ellipsizing it. A compact map's
          // card is one line while its name fits (lab `.wm.sm .wm-node`); a longer name, or a heading with
          // what it tests, wraps instead of being cut. Words keep whole because the copy keeps its floor
          // (`copyMinWidth`); only a token wider than the whole row breaks inside itself (web's default
          // `overflow-wrap: break-word`), rather than being clipped (QA-LAYOUT V1).
          style={{ color: props.labelColor ?? (appearance === 'lane' ? theme.colors.secondaryText : theme.colors.text), overflow: 'hidden' }}
        >
          {presentation.ordinal === undefined ? null : (
            <Text testID={`${testIDPrefix}-node-${node.nodeId}-label-ordinal`} role={role}
              style={{ color: theme.colors.secondaryText }}>{presentation.ordinal}</Text>
          )}
          {presentation.ordinal === undefined ? null : ' '}
          {node.label}
          {node.labelDetail === undefined || props.detailBelow ? null : (
            <Text role={detailRole(compact)} style={{ color: theme.colors.secondaryText }}>{` \u00b7 ${node.labelDetail}`}</Text>
          )}
        </Text>}
        {node.labelDetail === undefined || !props.detailBelow ? null : (
          <Text testID={`${testIDPrefix}-node-${node.nodeId}-detail`} role={detailRole(compact)}
            style={{ color: theme.colors.secondaryText }}>{node.labelDetail}</Text>
        )}
        {subtitle ? <View style={styles.subtitle}>{subtitle}</View> : null}
        {stackStatus ? (
          <View style={styles.stackedStatus}>{props.status}</View>
        ) : null}
      </View>
      {stackStatus ? null : appearance === 'card'
        ? <View style={styles.trailingStatus} onLayout={onTrailingStatusLayout}>{props.status}</View>
        : props.status}
    </Pressable>
  );
}

// Child-tree identity must not invalidate the node's own row when a sibling is selected.
const WorkMapItemRow = memo(WorkMapItemView) as typeof WorkMapItemView;

function WorkMapItemLayout<TNode extends HappierWorkMapNode>(props: WorkMapItemProps<TNode>): ReactElement {
  const { children, joinCaption, detail, framePadding, scale, rootSequencePosition, frameStyle, ...rowProps } = props;
  const { node, presentation, styles, testIDPrefix } = props;
  const appearance = presentation.appearance ?? 'card';
  const item = (
    <View
      testID={`${testIDPrefix}-item-${node.nodeId}`}
      role="listitem"
      style={[styles.item, appearance === 'frame'
        ? frameStyle ?? [styles.frame, scale === 1 ? null : { paddingHorizontal: framePadding }]
        : null]}
    >
      <WorkMapItemRow {...rowProps} />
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
