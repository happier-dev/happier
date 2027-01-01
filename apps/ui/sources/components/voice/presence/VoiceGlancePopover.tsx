import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { GlassLivePictureBackdropContext } from '@/components/ui/glass/livePictureBackdrop';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Popover, type PopoverCloseReason } from '@/components/ui/popover';
import { useVoiceSurfaceModel, type VoiceSurfaceViewModel } from '@/components/voice/surface/useVoiceSurfaceModel';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { t } from '@/text';
import { HAPPIER_WIDGET_FRAME_METRICS } from '@happier-dev/plugin-ui/presentation';
import type { FocusReturnRef } from '@/keyboard/focusReturn';

import { useVoiceReadAloud } from './VoiceReadAloud';

const LazyVoiceGlance = retryableLazy<React.ComponentProps<typeof import('./VoiceGlance')['VoiceGlance']>>(
    () => import('./VoiceGlance').then((module) => ({ default: module.VoiceGlance })),
);
const LazyVoiceGlanceActions = retryableLazy<React.ComponentProps<typeof import('./VoiceGlance')['VoiceGlanceActions']>>(
    () => import('./VoiceGlance').then((module) => ({ default: module.VoiceGlanceActions })),
);

/** The lab popover's width; it narrows to the window on a phone. */
const VOICE_GLANCE_POPOVER_WIDTH = 340;
/** The gutter kept clear of the window's edges; the popover's box carries it, so its cap includes both sides. */
const GLANCE_EDGE = 12;
/** Same cap as the app's large popover. Longer content scrolls above Mute, End and the field, which stay in sight. */
const VOICE_GLANCE_POPOVER_MAX_HEIGHT = 560;

const GLANCE_FADES = Object.freeze({ top: true, bottom: true });
const SURFACE_PROPS = Object.freeze({ variant: 'sidebar' as const });

/**
 * The Voice section, opened from a container (top-bar pill, island, orb) on a view without the
 * Companion beside it. Anchored to its container and non-modal: the work stays visible and live.
 * On a phone it is the lab's sheet instead (`As`): the app's bottom sheet, opaque, its grabber over
 * the glance's own Voice header, closed by the grabber, a drag, the scrim or the header's collapse.
 *
 * The surface model — transcript subscription included — mounts only while the popover is open,
 * so a closed container carries nothing but the attempt projection.
 */
export const VoiceGlancePopover = React.memo(function VoiceGlancePopover(props: Readonly<{
    open: boolean;
    anchorRef: React.RefObject<View | null>;
    focusReturnRef?: FocusReturnRef;
    placement: 'bottom' | 'top';
    /**
     * Distance from the anchor (default 8). A container the glance replaces passes minus its own
     * height, so the glance's edge lands on the container's far edge instead of floating beyond it.
     */
    gap?: number;
    onRequestClose: () => void;
    testID?: string;
}>): React.ReactElement | null {
    if (!props.open) return null;
    return <OpenVoiceGlancePopover {...props} />;
});

type VoiceGlanceOverlayProps = Readonly<{
    anchorRef: React.RefObject<View | null>;
    focusReturnRef?: FocusReturnRef;
    placement: 'bottom' | 'top';
    gap?: number;
    onRequestClose: () => void;
    testID?: string;
}>;

function OpenVoiceGlancePopover(props: VoiceGlanceOverlayProps): React.ReactElement | null {
    const model = useVoiceSurfaceModel(SURFACE_PROPS);
    if (!model) return null;
    return <VoiceGlanceOverlay {...props} model={model} />;
}

/** The overlay that hosts the glance for an open surface model: anchored popover, or phone sheet. */
export function VoiceGlanceOverlay(props: VoiceGlanceOverlayProps & Readonly<{ model: VoiceSurfaceViewModel }>): React.ReactElement {
    const { model } = props;
    const readAloud = useVoiceReadAloud();
    const { theme } = useUnistyles();
    const testID = props.testID ?? 'voice-glance-popover';
    // Out of minutes, the remedies stand in the body and there is nothing to pin.
    const pinned = !model.attemptControl.quotaRecovery;
    return (
        <Popover
            open
            phonePresentation="sheet"
            sheetHeader="none"
            sheetMaterial="solid"
            accessibilityLabel={t('voicePresence.title')}
            autoFocusOnOpen
            anchorRef={props.anchorRef}
            focusReturnRef={props.focusReturnRef?.current ? props.focusReturnRef : props.anchorRef}
            boundaryRef={null}
            placement={props.placement}
            gap={props.gap ?? 8}
            edgePadding={{ horizontal: GLANCE_EDGE, vertical: GLANCE_EDGE }}
            portal={{ web: { target: 'body' }, native: true, matchAnchorWidth: false, anchorAlign: 'end' }}
            maxWidthCap={VOICE_GLANCE_POPOVER_WIDTH + 2 * GLANCE_EDGE}
            maxHeightCap={VOICE_GLANCE_POPOVER_MAX_HEIGHT}
            backdrop={false}
            onRequestClose={props.onRequestClose}
        >
            {({ maxHeight, maxWidth, presentation, requestClose }) => presentation === 'sheet' ? (
                <View style={styles.sheetInset}>
                    <React.Suspense fallback={null}>
                        <LazyVoiceGlance
                            model={model}
                            presentation="sheet"
                            readAloud={readAloud}
                            testID={testID}
                            menu={(
                                <View style={styles.headerControls}>
                                    <VoiceGlanceSettingsButton
                                        testID={testID}
                                        requestClose={requestClose}
                                        interactiveTargetGapPx={theme.space.s8}
                                    />
                                    <IconButton
                                        testID={`${testID}-collapse`}
                                        accessibilityLabel={t('common.collapse')}
                                        iconName="caret-down"
                                        variant="plain"
                                        interactiveTargetGapPx={theme.space.s8}
                                        onPress={() => requestClose('dismiss')}
                                    />
                                </View>
                            )}
                        />
                    </React.Suspense>
                </View>
            ) : (
                // It hangs from the app's bar over whatever the page shows, a shared screen or web page included.
                <GlassLivePictureBackdropContext.Provider value>
                    <FloatingOverlay
                        maxHeight={maxHeight}
                        surfaceChrome="theme"
                        containerStyle={{ width: Math.min(maxWidth, VOICE_GLANCE_POPOVER_WIDTH) }}
                        keyboardShouldPersistTaps="always"
                        edgeFades={GLANCE_FADES}
                        footer={pinned ? <View style={styles.pinned}>
                            <React.Suspense fallback={null}>
                                <LazyVoiceGlanceActions model={model} presentation="popover" readAloud={readAloud} testID={testID} />
                            </React.Suspense>
                        </View> : undefined}
                    >
                        <View style={[styles.inset, pinned && styles.insetAbovePinned]}>
                            <React.Suspense fallback={null}>
                                <LazyVoiceGlance
                                    model={model}
                                    presentation="popover"
                                    actionsPinned
                                    readAloud={readAloud}
                                    testID={testID}
                                    menu={<VoiceGlanceSettingsButton testID={testID} requestClose={requestClose} />}
                                />
                            </React.Suspense>
                        </View>
                    </FloatingOverlay>
                </GlassLivePictureBackdropContext.Provider>
            )}
        </Popover>
    );
}

/** The same destination the Companion's "…" offers; the attempt lives above the route, so it keeps running. */
function VoiceGlanceSettingsButton(props: Readonly<{
    testID: string;
    requestClose: (reason: PopoverCloseReason) => void;
    /** The space to a neighbouring control, so their hit areas meet halfway. */
    interactiveTargetGapPx?: number;
}>): React.ReactElement {
    const router = useRouter();
    return (
        <IconButton
            testID={`${props.testID}-settings`}
            accessibilityLabel={t('voicePresence.settings')}
            iconName="gear"
            variant="plain"
            interactiveTargetGapPx={props.interactiveTargetGapPx}
            onPress={() => {
                // A choice, not a dismissal: focus goes back to the opener before this button unmounts.
                props.requestClose('selection');
                router.push(SETTINGS_ROUTES.voice as never);
            }}
        />
    );
}

const styles = StyleSheet.create((theme) => ({
    headerControls: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    // The plain frame already ends its body on the section's bottom inset; adding the popover's own
    // would leave twice the space under End as beside it.
    inset: { paddingHorizontal: 14, paddingTop: 4 },
    // The section's bottom inset moves under the pinned actions, which stand on the section's own edges.
    insetAbovePinned: { marginBottom: theme.space.s4 - HAPPIER_WIDGET_FRAME_METRICS.plainBodyBottomInsetPx },
    pinned: {
        paddingHorizontal: 14 + HAPPIER_WIDGET_FRAME_METRICS.plainInsetPx,
        paddingBottom: theme.space.s4 + HAPPIER_WIDGET_FRAME_METRICS.plainBodyBottomInsetPx,
    },
    // Lab `.vo-sheet`: the glance sits 18 in from the sheet's edges; the sheet pads the safe area.
    sheetInset: { paddingHorizontal: 18, paddingBottom: 8 },
}));
