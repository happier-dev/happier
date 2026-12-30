import { useWindowWidth } from '@/utils/platform/useWindowWidth';
import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { FloatingOverlayEdgeFades } from '@/components/ui/overlays/FloatingOverlay';
import type { HoverPreviewHandlers } from '@/components/ui/popover/useHoverPreviewPopover';
import type { ScrollEdgeVisibility } from '@/components/ui/scroll/useScrollEdgeFades';
import { AgentInputSelectionPopover } from '@/components/sessions/agentInput/selection/AgentInputSelectionPopover';
import { isMobileLayoutWidth } from '@/components/sessions/layout/isMobileLayoutWidth';
import type { IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

import { AgentInputPopoverSurface } from './AgentInputPopoverSurface';
import { AGENT_INPUT_POPOVER_WIDTH_PX, AgentInputDocumentPanelContext, AgentInputPopoverColumnContext } from '@/components/sessions/agentInput/selection/useAgentInputPopoverLayout';
import { useContainingGlassSurfaceGroup } from '@/components/ui/glass/GlassSurface';

const MOBILE_WEB_AGENT_INPUT_POPOVER_VIEWPORT_MARGIN = 12;

export type AgentInputContentPopoverRenderArgs = Readonly<{
    requestClose: () => void;
    maxHeight: number;
    /** `sheet`: pushed inside a phone sheet (no hover). */
    presentation?: 'popover' | 'sheet';
    /**
     * The content is laid out in a page section (the New Session wizard's expanded sections) instead
     * of this popover: it draws page rows and leaves focus alone.
     */
    inline?: boolean;
    /** Submenus opened inside this popover push in place (a phone): the content has no hover intent. */
    pushesSubmenus?: boolean;
}>;

export type AgentInputPopoverContent =
    | React.ReactNode
    | ((args: AgentInputContentPopoverRenderArgs) => React.ReactNode);

/** A popover that names itself: its title and one sentence of purpose, above the content. */
export type AgentInputContentPopoverHeader = Readonly<{
    title: string;
    description?: string;
    /** `label`: the title only names the popover (its accessible name, a pushed view's Back); the content leads with its own first control. */
    placement?: 'label';
}>;

/** A choice that has its own mark draws it at the size its place gives (a Crew's). */
export type AgentInputChoiceMark = (size: number) => React.ReactElement;

export type AgentInputContentPopoverConfig = Readonly<{
    renderContent: AgentInputPopoverContent;
    selectionIcon?: IconName | AgentInputChoiceMark;
    /** What the started Agent is to this choice, said before the Agent chip's own name (a Crew's lead). */
    selectionAgentRole?: string;
    /** The current choice can't be used: its icon takes the warning colour. */
    selectionUnavailable?: boolean;
    /** Names the field and its choice when the visible label alone doesn't. */
    selectionAccessibilityLabel?: string;
    header?: AgentInputContentPopoverHeader;
    /** See `AgentInputContentPopover`'s `phonePresentation`. */
    phonePresentation?: 'panel' | 'sheet';
    /** See `AgentInputContentPopover`'s `phoneSheetHeightFraction`. */
    phoneSheetHeightFraction?: number;
    onRequestOpen?: () => void;
    /** Invoked before the shared overlay closes so content-owned async work can be invalidated. */
    onRequestClose?: () => void;
    boundaryRef?: React.RefObject<any> | null;
    maxHeightCap?: number;
    maxWidthCap?: number;
    scrollEnabled?: boolean;
    keyboardShouldPersistTaps?: boolean | 'always' | 'never' | 'handled';
    edgeFades?: FloatingOverlayEdgeFades;
    edgeIndicators?: boolean | Readonly<{ size?: number; opacity?: number }>;
    initialVisibility?: Partial<ScrollEdgeVisibility>;
}>;

export type AgentInputContentPopoverProps = Readonly<{
    open: boolean;
    /** False for a hover preview, which must not take focus from where the pointer came. */
    autoFocusOnOpen?: boolean;
    /** A hover preview's panel handlers (`useHoverPreviewPopover`), spread on the whole surface. */
    hoverProps?: HoverPreviewHandlers | null;
    /** The hover preview's stacking (`useHoverPreviewPopover`'s `popoverLayer`). */
    layer?: 'hoverCard';
    anchorRef: React.RefObject<any>;
    /**
     * `field`: the picker of a form field, hanging below it; `row`: a surface rising from the composer's status
     * row at its width (pass the row as `anchorRef`); default: a composer chip's, above it.
     */
    anchor?: 'field' | 'row';
    /**
     * `sheet`: on a phone, the shared bottom sheet undimmed at half the screen (a reading surface about the
     * screen, which stays in view above it) instead of the composer's phone panel.
     */
    phonePresentation?: 'panel' | 'sheet';
    /**
     * A phone sheet that is chosen from rather than read beside the screen (Start as): it dims the screen and
     * holds this fraction of it, whatever the desktop popover's height cap.
     */
    phoneSheetHeightFraction?: number;
    onSheetHeightChange?: (height: number) => void;
    boundaryRef?: React.RefObject<any> | null;
    content: AgentInputPopoverContent;
    header?: AgentInputContentPopoverHeader;
    onRequestClose: () => void;
    /** An editor decides when to dismiss, including when it is a submenu. */
    onRequestDismiss?: () => void;
    /** `null`: no cap, the shared Popover sizes it from the room beside its anchor (the + menu). */
    maxHeightCap?: number | null;
    /** `shift` (a menu, with no cap): keeps its whole content height, sliding over its trigger when no side holds it (`Popover`'s `fit`). */
    fit?: 'shift';
    maxWidthCap?: number;
    testID?: string;
    scrollEnabled?: boolean;
    keyboardShouldPersistTaps?: boolean | 'always' | 'never' | 'handled';
    edgeFades?: FloatingOverlayEdgeFades;
    edgeIndicators?: boolean | Readonly<{ size?: number; opacity?: number }>;
    initialVisibility?: Partial<ScrollEdgeVisibility>;
}>;

function renderPopoverContent(
    content: AgentInputPopoverContent,
    args: AgentInputContentPopoverRenderArgs,
): React.ReactNode {
    return typeof content === 'function' ? content(args) : content;
}

function OpenAgentInputContentPopover(props: AgentInputContentPopoverProps) {
    const windowWidth = useWindowWidth();
    const phone = isMobileLayoutWidth(windowWidth);
    const usesMobileWebBoundaryLayout = Platform.OS === 'web' && phone;
    const columnRef = React.useContext(AgentInputPopoverColumnContext);
    const inDocumentPanel = React.useContext(AgentInputDocumentPanelContext);
    const containingSurfaceGroup = useContainingGlassSurfaceGroup();
    const spansFloatingFormColumn = inDocumentPanel && containingSurfaceGroup === 'floating';
    // The full-width chip picker clears the request and Start on desktop; the phone panel keeps its chip anchor.
    const clearanceRef = spansFloatingFormColumn && !phone && props.anchor === undefined ? columnRef : undefined;
    const maxWidthCap = React.useMemo(() => {
        // A field-anchored picker takes its field's width (the layout matches the anchor), so no chip cap applies.
        const baseMaxWidthCap = spansFloatingFormColumn ? Number.MAX_SAFE_INTEGER
            : props.maxWidthCap ?? (props.anchor === 'field' || props.anchor === 'row' ? Number.MAX_SAFE_INTEGER : AGENT_INPUT_POPOVER_WIDTH_PX);
        if (!usesMobileWebBoundaryLayout) {
            return baseMaxWidthCap;
        }

        return Math.max(
            baseMaxWidthCap,
            Math.max(0, Math.floor(windowWidth - MOBILE_WEB_AGENT_INPUT_POPOVER_VIEWPORT_MARGIN * 2)),
        );
    }, [props.anchor, props.maxWidthCap, spansFloatingFormColumn, usesMobileWebBoundaryLayout, windowWidth]);
    const pickerSheetFraction = phone && props.phonePresentation === 'sheet' ? props.phoneSheetHeightFraction : undefined;
    // The header sits outside the content's own height budget, so the content keeps what is left.
    const [headerHeight, setHeaderHeight] = React.useState(0);

    return (
        <AgentInputSelectionPopover
            open={props.open}
            autoFocusOnOpen={props.autoFocusOnOpen}
            layer={props.layer}
            anchorRef={props.anchorRef}
            {...(props.anchor === undefined ? {} : { anchor: props.anchor })}
            boundaryRef={props.boundaryRef}
            clearanceRef={clearanceRef}
            maxHeightCap={props.maxHeightCap === null || pickerSheetFraction !== undefined ? undefined : props.maxHeightCap ?? 420}
            {...(props.fit ? { fit: props.fit } : {})}
            maxWidthCap={maxWidthCap}
            portalTopBottomLayout={usesMobileWebBoundaryLayout || spansFloatingFormColumn ? 'boundary' : undefined}
            {...(props.phonePresentation === 'sheet' ? {
                phonePresentation: 'sheet' as const,
                ...(pickerSheetFraction === undefined ? { sheetBackdrop: 'none' as const } : { sheetHeightFraction: pickerSheetFraction }),
            } : {})}
            // A titled popover names itself beside a pushed view's Back; an untitled one (the machine list, led by
            // its own search) shows the Back alone. A sheet whose content leads with its own title keeps only its grabber.
            sheetHeader={props.header && !(props.phonePresentation === 'sheet' && props.header.placement === 'label') ? 'band' : 'none'}
            accessibilityLabel={props.header?.title}
            sheetSubtitle={props.header?.description}
            onSheetHeightChange={props.onSheetHeightChange}
            onRequestClose={props.onRequestClose}
            onRequestDismiss={props.onRequestDismiss}
        >
            {({ maxHeight, presentation, pushesSubmenus }) => {
                // A phone sheet's band already shows the title and purpose.
                const header = presentation === 'sheet' || props.header?.placement === 'label' ? undefined : props.header;
                const contentMaxHeight = header ? Math.max(0, maxHeight - headerHeight) : maxHeight;
                return (
                <AgentInputPopoverSurface
                    testID={props.testID ?? 'agent-input-content-popover'}
                    maxHeight={maxHeight}
                    scrollEnabled={props.scrollEnabled ?? true}
                    keyboardShouldPersistTaps={props.keyboardShouldPersistTaps}
                    edgeFades={props.edgeFades}
                    edgeIndicators={props.edgeIndicators}
                    initialVisibility={props.initialVisibility}
                    hoverProps={props.hoverProps}
                >
                    {header ? (
                        <View
                            testID="agent-input-content-popover.header"
                            style={styles.header}
                            onLayout={(event) => {
                                const height = Math.round(event.nativeEvent.layout.height);
                                setHeaderHeight((current) => current === height ? current : height);
                            }}
                        >
                            <Text accessibilityRole="header" style={styles.title}>{header.title}</Text>
                            {header.description ? <Text style={styles.description}>{header.description}</Text> : null}
                        </View>
                    ) : null}
                    {renderPopoverContent(props.content, {
                        requestClose: props.onRequestClose,
                        maxHeight: contentMaxHeight,
                        presentation,
                        ...(pushesSubmenus ? { pushesSubmenus: true } : {}),
                    })}
                </AgentInputPopoverSurface>
                );
            }}
        </AgentInputSelectionPopover>
    );
}

export function AgentInputContentPopover(props: AgentInputContentPopoverProps) {
    if (!props.open) return null;
    return <OpenAgentInputContentPopover {...props} />;
}

const styles = StyleSheet.create((theme) => ({
    header: {
        gap: theme.space.s2,
        paddingHorizontal: theme.space.s12,
        paddingTop: theme.space.s12,
        paddingBottom: theme.space.s4,
    },
    title: {
        ...Typography.variant('label', 'semiBold'),
        color: theme.colors.text.primary,
    },
    description: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
}));
