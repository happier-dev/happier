import * as React from 'react';
import { Animated, Platform, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { MultiPaneHost, type MultiPaneHostProps } from './MultiPaneHost';
import { PaneHeaderScrollIsolation } from '@/components/appShell/panes/paneHeaderScroll';
import type { ResolvedBottomPanePresentation } from './resolveBottomPaneLayout';
import { ResizableDockedPaneVertical } from './resizable/ResizableDockedPaneVertical';
import { PaneAnimatedScrimPressable } from './motion/PaneAnimatedScrimPressable';
import {
    ModalPaneBoundaryView,
    useModalPaneBoundary,
    useModalPanePresentation,
} from './ModalPaneBoundary';
import type { FocusReturnMutableRef } from '@/keyboard/focusReturn';
import { ESCAPE_LAYER_PRIORITIES } from '@/keyboard/escape';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { t } from '@/text';
import { GlassSurface } from '@/components/ui/glass/GlassSurface';
import { resolvePaneSurfaceMaterial } from './paneSurfaceMaterial';
import { usePaneRegionFocusBoundary } from '@/components/appShell/panes/paneRegion';
import { SessionCockpitBottomChromeHeightContext, useSessionCockpitBottomChromeHeight } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';

export type BottomPanePresentation = ResolvedBottomPanePresentation;

const HIDDEN_BOTTOM_PANE_STYLE = Object.freeze({
    position: 'absolute' as const,
    bottom: 0,
    height: 0,
    opacity: 0,
    zIndex: -1,
    overflow: 'hidden' as const,
});

export type MultiPaneHostWithBottomProps = MultiPaneHostProps & Readonly<{
    bottomPane: React.ReactNode | null;
    bottomPresentation: BottomPanePresentation;
    bottomDockHeightPx: number;
    bottomDockMinHeightPx: number;
    bottomDockMaxHeightPx: number;
    onCloseBottom: () => void;
    onCommitBottomDockHeightPx: (heightPx: number) => void;
    onDragBottomDockHeightPx?: (heightPx: number | null) => void;
    onResetBottomDockHeightPx?: () => void;
    bottomOverlayFocusReturnRef?: FocusReturnMutableRef;
}>;

export const MultiPaneHostWithBottom = React.memo((props: MultiPaneHostWithBottomProps) => {
    const {
        bottomPane,
        bottomPresentation: requestedBottomPresentation,
        bottomDockHeightPx: requestedBottomDockHeightPx,
        bottomDockMinHeightPx,
        bottomDockMaxHeightPx,
        onCloseBottom,
        onCommitBottomDockHeightPx,
        onDragBottomDockHeightPx,
        onResetBottomDockHeightPx,
        bottomOverlayFocusReturnRef,
        ...multiPaneProps
    } = props;

    const { theme } = useUnistyles();
    const overlayZIndexBase = 80;
    const bottomPresence = useModalPanePresentation({
        targetOpen: Boolean(bottomPane),
        node: { content: bottomPane, heightPx: requestedBottomDockHeightPx },
        overlay: requestedBottomPresentation === 'overlay',
        onClose: onCloseBottom,
    });
    const shouldRenderBottomPane = bottomPresence.present;
    const renderedBottomPane = bottomPresence.node?.content;
    const bottomPresentation = bottomPresence.closing ? 'overlay' : requestedBottomPresentation;
    const bottomDockHeightPx = bottomPresence.node?.heightPx ?? requestedBottomDockHeightPx;
    const isBottomOverlayPresented = bottomPresentation === 'overlay' && bottomPresence.present;
    const bottomRegionVisible = bottomPresence.present && bottomPresentation !== 'hidden';
    const overlayTranslateY = React.useMemo(
        () => bottomPresence.progress.interpolate({
            inputRange: [0, 1],
            outputRange: [Math.max(24, bottomDockHeightPx), 0],
        }),
        [bottomDockHeightPx, bottomPresence.progress],
    );
    const dockHeight = React.useMemo(
        () => bottomPresence.progress.interpolate({
            inputRange: [0, 1],
            outputRange: [0, bottomDockHeightPx],
        }),
        [bottomDockHeightPx, bottomPresence.progress],
    );
    const dockTranslateY = React.useMemo(
        () => bottomPresence.progress.interpolate({
            inputRange: [0, 1],
            outputRange: [12, 0],
        }),
        [bottomPresence.progress],
    );
    const bottomContainerStyle = React.useMemo(
        () => (
            bottomPresentation === 'hidden'
                ? HIDDEN_BOTTOM_PANE_STYLE
                : bottomPresentation === 'overlay'
                ? {
                    position: 'absolute' as const,
                    left: 0,
                    right: 0,
                    bottom: 0,
                    zIndex: overlayZIndexBase + 1,
                    backgroundColor: 'transparent',
                    borderTopWidth: 1,
                    borderTopColor: theme.colors.border.default,
                    // The sheet clips the content; on the web the overlay leaves its resize seam open so the
                    // handle's target reaches above the top edge.
                    overflow: (Platform.OS === 'web' ? 'visible' : 'hidden') as 'visible' | 'hidden',
                    transform: [{ translateY: overlayTranslateY }],
                    opacity: bottomPresence.progress,
                }
                : {
                    position: 'relative' as const,
                    alignSelf: 'stretch' as const,
                    width: '100%' as const,
                    height: dockHeight,
                    overflow: 'hidden' as const,
                    opacity: bottomPresence.progress,
                    transform: [{ translateY: dockTranslateY }],
                }
        ),
        [
            bottomPresentation,
            bottomPresence.progress,
            dockHeight,
            dockTranslateY,
            overlayTranslateY,
            overlayZIndexBase,
            theme.colors.border.default,
        ],
    );
    const bottomScrimAnimatedStyle = React.useMemo(
        () => ({
            position: 'absolute' as const,
            top: 0,
            right: 0,
            bottom: 0,
            left: 0,
            zIndex: overlayZIndexBase,
            backgroundColor: theme.dark ? 'rgba(0,0,0,0.35)' : 'rgba(0,0,0,0.18)',
            opacity: bottomPresence.progress,
        }),
        [bottomPresence.progress, overlayZIndexBase, theme.dark],
    );
    const bottomRegionFocus = usePaneRegionFocusBoundary('bottom', bottomRegionVisible);
    // A docked bottom pane takes the page's bottom edge, so the phone's floating tab bar covers it and
    // not the panes above it: those clear no bar, and the docked pane keeps the clearance.
    const bottomChromeHeight = useSessionCockpitBottomChromeHeight();
    const aboveBottomChromeHeight = shouldRenderBottomPane && bottomPresentation === 'docked' ? 0 : bottomChromeHeight;
    const bottomModalLabel = t('ui.modalPane.bottom');
    const bottomModalBoundary = useModalPaneBoundary({
        active: isBottomOverlayPresented,
        label: bottomModalLabel,
        onRequestClose: bottomPresence.requestClose,
        focusReturnRef: bottomOverlayFocusReturnRef,
        discardPendingFocusReturn: bottomPane != null && bottomPresentation !== 'overlay',
        escapeEnabled: shouldRenderBottomPane && bottomPresentation !== 'hidden',
        escapePriority: isBottomOverlayPresented
            ? ESCAPE_LAYER_PRIORITIES.overlay
            : ESCAPE_LAYER_PRIORITIES.pane,
        allowEditableEscape: isBottomOverlayPresented,
    });
    const {
        nativeAccessibilityFocusAnchor: bottomNativeAccessibilityFocusAnchor,
        nativeBackLayer: bottomNativeBackLayer,
        ...bottomModalOverlayProps
    } = bottomModalBoundary.overlayProps;
    const bottomFocusRef = React.useCallback((node: unknown) => {
        bottomRegionFocus.ref(node);
        if (isBottomOverlayPresented) bottomModalBoundary.setOverlayFocusRef(node as HTMLElement | null);
    }, [bottomModalBoundary.setOverlayFocusRef, bottomRegionFocus.ref, isBottomOverlayPresented]);

    return (
        <View style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
            <ModalPaneBoundaryView
                ref={bottomModalBoundary.setUnderlayFocusRef}
                testID={isBottomOverlayPresented ? 'multi-pane-bottom-underlay' : undefined}
                style={{ flex: 1, minHeight: 0, minWidth: 0, position: 'relative' }}
                {...bottomModalBoundary.underlayProps}
            >
                {/* The sheet owns input; the retained panes above it still present live content. */}
                <PluginSurfaceFocusEligibilityProvider active={!isBottomOverlayPresented} presentationActive>
                    <SessionCockpitBottomChromeHeightContext.Provider value={aboveBottomChromeHeight}>
                        <MultiPaneHost {...multiPaneProps} />
                    </SessionCockpitBottomChromeHeightContext.Provider>
                </PluginSurfaceFocusEligibilityProvider>
            </ModalPaneBoundaryView>

            {shouldRenderBottomPane ? (
                <Animated.View
                    ref={bottomFocusRef}
                    onFocus={bottomRegionFocus.onFocus}
                    tabIndex={Platform.OS === 'web' && bottomRegionVisible ? -1 : undefined}
                    focusable={bottomRegionVisible}
                    role={Platform.OS === 'web' ? 'region' : undefined}
                    accessibilityLabel={bottomModalLabel}
                    testID={isBottomOverlayPresented ? 'multi-pane-bottom-overlay' : undefined}
                    {...(isBottomOverlayPresented ? bottomModalOverlayProps : {})}
                    {...(bottomPresentation === 'hidden' ? {
                        testID: 'multi-pane-bottom-parked',
                        pointerEvents: 'none' as const,
                        ...(Platform.OS === 'web'
                            ? { inert: true, 'aria-hidden': true as const }
                            : { accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' as const }),
                    } : {})}
                    style={bottomContainerStyle}
                    >
                        <ResizableDockedPaneVertical
                        testID={bottomPresentation === 'overlay' ? 'multi-pane-bottom-overlay-pane' : 'multi-pane-bottom-dock'}
                        resizeHandleTestID={
                            bottomPresentation === 'overlay'
                                ? 'multi-pane-bottom-overlay-resize-handle'
                                : 'multi-pane-bottom-dock-resize-handle'
                        }
                        heightPx={bottomDockHeightPx}
                        minHeightPx={bottomDockMinHeightPx}
                        maxHeightPx={bottomDockMaxHeightPx}
                        resizeEdge="top"
                        onCommitHeightPx={onCommitBottomDockHeightPx}
                        onDragHeightPx={onDragBottomDockHeightPx}
                        onResetRequest={onResetBottomDockHeightPx}
                        >
                            <ModalPaneBoundaryView
                                suppressDescendantPaneBoundaries={bottomPresentation === 'hidden'}
                                nativeAccessibilityFocusAnchor={bottomNativeAccessibilityFocusAnchor}
                                nativeBackLayer={bottomNativeBackLayer}
                                style={{ flex: 1, minHeight: 0, minWidth: 0 }}
                            >
                                <PluginSurfaceFocusEligibilityProvider
                                    active={bottomPresentation !== 'hidden' && (bottomPresentation !== 'overlay' || !bottomPresence.closing)}
                                >
                                    <GlassSurface {...resolvePaneSurfaceMaterial(bottomPresentation === 'overlay', theme.colors)} finishRole={null}
                                        nested={bottomPresentation !== 'overlay'} style={{ flex: 1, minHeight: 0, minWidth: 0, overflow: 'hidden' }}>
                                        <PaneHeaderScrollIsolation>{renderedBottomPane}</PaneHeaderScrollIsolation>
                                    </GlassSurface>
                                </PluginSurfaceFocusEligibilityProvider>
                            </ModalPaneBoundaryView>
                        </ResizableDockedPaneVertical>
                </Animated.View>
            ) : null}

            {isBottomOverlayPresented ? (
                <>
                    <PaneAnimatedScrimPressable
                        testID="multi-pane-bottom-scrim"
                        accessibilityRole="button"
                        accessibilityLabel={t('ui.modalPane.dismiss', { pane: bottomModalLabel })}
                        onPress={bottomPresence.requestClose}
                        animatedStyle={bottomScrimAnimatedStyle}
                    />

                </>
            ) : null}
        </View>
    );
});
