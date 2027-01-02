import * as React from 'react';
import { Platform, View, type LayoutChangeEvent, type ViewStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { CompactAppDestination } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { SPLIT_CANVAS_DIVIDER_SIZE_PX } from '@/components/appShell/splitCanvas/components/SplitCanvasDivider';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { ChromeGlyph } from '@/components/ui/icons/chromeGlyphInk';
import { DETAILS_TAB_STRIP_METRICS as M } from '@/components/appShell/panes/details/header/detailsTabHeaderMetrics';
import { DOCUMENT_TAB_BAR_METRICS as B } from '@/components/ui/navigation/DocumentTabStrip';
import { t } from '@/text';
import { useOptionalWorkspaceNavigation, useWorkspacePresentationVisibility, type WorkspaceNavigationContextValue } from '../WorkspaceNavigationContext';
import { selectWorkspaceVisibleGroup } from '../workspaceState';
import { executeWorkspaceUiAction } from '../workspaceActionRuntime';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { WORKSPACE_BAR_ROW_LEAST_WIDTH_PX, WorkspaceGroupTabs } from './WorkspaceGroupTabs';
import {
    resolveWorkspaceBarReservedEndPx, resolveWorkspaceTopRowGroupIds, resolveWorkspaceBarSegmentFrame, WORKSPACE_BAR_CONTROL_GAP_PX,
    useWorkspaceBarFrames, WorkspaceBarGeometryContext, type WorkspaceBarGeometry,
} from './workspaceBarGeometry';

/** A pane's segment ends one group break before the strip's next group (Voice). */
const SEGMENT_END_PADDING_PX = B.groupBreakPx;
const SPLIT_EDGES_PX = { leading: B.stripGapPx / 2, trailing: SEGMENT_END_PADDING_PX } as const;
/** What no longer fits is cut at the layer's end, never drawn over the strip's trailing controls. Focus can't scroll it. */
const LAYER_END_CLIP = Platform.OS === 'web' ? ({ overflowX: 'clip' } as unknown as ViewStyle) : null;

/**
 * The tabs of the top-row panes, in the window's top strip (workspace lab T/S). Each pane's tabs sit
 * over that pane's own span, so the strip reads as the top of the page beneath it; a hairline tick
 * marks each divider. The strip ends with one split button for the focused pane.
 *
 * It fills its parent, which starts with the strip and ends where the trailing controls begin. The last segment is laid
 * out against that end, so it gives way in the same frame in which those controls grow. It gives way down to its open tab
 * and All tabs: that much room the bar holds open in the strip's own row, and there the controls' words give way instead.
 */
export function WorkspaceTitleBar(props: Readonly<{
    catalog: readonly CompactAppDestination[];
    /** Where the strip's own controls end, in the strip's coordinates. */
    clusterEndPx: number;
    stripHeightPx: number;
    /** The least the strip's trailing controls need, to the window's end. */
    trailingLeastPx?: number;
}>) {
    const workspace = useOptionalWorkspaceNavigation();
    const geometry = React.useContext(WorkspaceBarGeometryContext);
    // A phone presents its tabs in its own rail; a window narrowed from desktop must not keep the wide strip mounted hidden.
    if (!workspace?.active || workspace.phone || !geometry) return null;
    return <WorkspaceTitleBarSegments workspace={workspace} geometry={geometry} {...props} />;
}

function WorkspaceTitleBarSegments(props: Readonly<{
    workspace: WorkspaceNavigationContextValue;
    geometry: WorkspaceBarGeometry;
    catalog: readonly CompactAppDestination[];
    clusterEndPx: number;
    stripHeightPx: number;
    trailingLeastPx?: number;
}>) {
    const styles = stylesheet;
    const { workspace } = props;
    const frames = useWorkspaceBarFrames(props.geometry);
    const layerRef = React.useRef<View | null>(null);
    const [originX, setOriginX] = React.useState(0);
    const [endPx, setEndPx] = React.useState<number | undefined>(undefined);
    const onLayerLayout = React.useCallback((event: LayoutChangeEvent) => {
        const width = Math.round(event.nativeEvent.layout.width);
        // A hidden strip has no width; it keeps its tabs until it is shown again.
        if (width > 0) setEndPx(width);
        layerRef.current?.measureInWindow?.((x) => {
            if (Number.isFinite(x)) setOriginX((current) => (current === x ? current : x));
        });
    }, []);
    const topRow = resolveWorkspaceTopRowGroupIds(workspace.state);
    const top = (props.stripHeightPx - B.tabHeightPx) / 2;
    const segmentAt = (index: number, end?: number) => {
        const frame = frames.get(topRow[index]!);
        return !frame ? null : resolveWorkspaceBarSegmentFrame({
            frame, originX,
            leadingEndPx: index === 0 ? props.clusterEndPx + WORKSPACE_BAR_CONTROL_GAP_PX : 0,
            endPx: end,
        });
    };
    const reservedEndPx = resolveWorkspaceBarReservedEndPx({
        segment: segmentAt(topRow.length - 1),
        rowLeastPx: WORKSPACE_BAR_ROW_LEAST_WIDTH_PX + SEGMENT_END_PADDING_PX,
        trailingLeastPx: props.trailingLeastPx ?? 0,
    });
    const segments = topRow.flatMap((groupId, index) => {
        const group = workspace.state.groups[groupId];
        const segment = segmentAt(index, endPx);
        if (!group || !segment) return [];
        return [{ group, ...segment, last: index === topRow.length - 1 }];
    });
    return (<>
        <View pointerEvents="none" style={{ width: reservedEndPx }} />
        <View ref={layerRef} onLayout={onLayerLayout} pointerEvents="box-none" style={[styles.layer, LAYER_END_CLIP]} testID="workspace-title-bar">
            {segments.map((segment, index) => (
                <React.Fragment key={segment.group.id}>
                    {index > 0 ? (
                        <View pointerEvents="none" style={[styles.tick, { left: segment.paneLeft - SPLIT_CANVAS_DIVIDER_SIZE_PX.row / 2, top: top + 8 }]} />
                    ) : null}
                    <View
                        testID={`workspace-bar-segment-${segment.group.id}`}
                        style={[styles.segment, { left: segment.left, maxWidth: segment.width, top, height: B.tabHeightPx }]}
                    >
                        <WorkspaceGroupTabs
                            workspace={workspace}
                            group={segment.group}
                            catalog={props.catalog}
                            focused={workspace.state.focusedGroupId === segment.group.id}
                            placement="bar"
                            initialWidthPx={endPx === undefined ? undefined
                                : Math.min(segment.width, endPx - segment.left) - SEGMENT_END_PADDING_PX}
                            trailing={segment.last ? <WorkspaceSplitButton workspace={workspace} geometry={props.geometry} /> : undefined}
                        />
                    </View>
                </React.Fragment>
            ))}
        </View>
    </>);
}

/** Split right for the focused pane, admitted by its measured width like every other split. */
function WorkspaceSplitButton(props: Readonly<{ workspace: WorkspaceNavigationContextValue; geometry: WorkspaceBarGeometry }>) {
    const { state, desktopPresentation, navigationForTab } = props.workspace;
    const presentation = useWorkspacePresentationVisibility(desktopPresentation);
    const groupId = state.focusedGroupId;
    const group = state.groups[groupId];
    const tabId = group ? selectWorkspaceVisibleGroup(state, group, presentation).activeTabId : '';
    const { subscribe, getFocusedSplitRight } = props.geometry;
    const measured = React.useSyncExternalStore(subscribe, getFocusedSplitRight, getFocusedSplitRight);
    if (!tabId) return null;
    const available = measured.groupId === groupId ? measured.available : null;
    const split = () => {
        fireAndForget(executeWorkspaceUiAction({ actionId: 'workspace.split', input: { groupId, tabId, direction: 'right' } }, href => {
            const navigation = navigationForTab(tabId);
            (navigation.pushRetainingCurrent ?? navigation.push)(href);
        }), { tag: 'Workspace.split' });
    };
    return (
        <IconButton
            testID="workspace-split-right"
            variant="plain"
            size={28}
            // The strip's glyph ink, as the tabs' + and caret beside it.
            icon={<ChromeGlyph name="square-split-horizontal" size={M.actionGlyphPx} />}
            // Half the strip's gap to All tabs before it; the segment's end padding after it.
            interactiveTargetEdgesPx={SPLIT_EDGES_PX}
            accessibilityLabel={t('workspaceBar.splitRight')}
            tooltip={t('workspaceBar.splitRight')}
            shortcutCommandId="workspace.splitRight"
            tooltipPlacement="bottom"
            disabled={available !== true}
            disabledReason={available === false ? t('entityDragDrop.pane.tooNarrow') : undefined}
            onPress={split}
        />
    );
}

const stylesheet = StyleSheet.create((theme) => ({
    layer: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
    segment: {
        position: 'absolute',
        right: 0,
        flexDirection: 'row',
        alignItems: 'center',
        paddingRight: SEGMENT_END_PADDING_PX,
        minWidth: 0,
    },
    tick: {
        position: 'absolute',
        width: StyleSheet.hairlineWidth,
        height: 14,
        backgroundColor: theme.colors.border.strong,
    },
}));
