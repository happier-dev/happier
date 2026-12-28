import { petActivityPose } from '@/components/pets/activity/petActivityPose';
import { hapticsLight } from '@/components/ui/theme/haptics';
import * as React from 'react';
import { Pressable, View, useWindowDimensions, type GestureResponderEvent, type ViewStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { GestureDetector } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { type PetAnimationStateV1 } from '@happier-dev/protocol/pets/constants';

import {
    PET_TAP_REACTION_DURATION_MS,
} from '@/components/pets/animation/petAnimationPlaybackConfig';
import {
    usePetCompanionActivityModel,
    usePetCompanionTrayDismissals,
    type PetCompanionTrayItem,
} from '@/components/pets/activity';
import { DEFAULT_BUILT_IN_PET_ID } from '@/components/pets/builtIns/builtInPetRegistry';
import {
    CompanionNativeAnimatedView,
    useCompanionNativePanGesture,
} from '@/components/companion/interaction/useCompanionNativePanGesture';
import {
    CompanionNoDragRegion,
    useCompanionNoDragRegions,
} from '@/components/companion/interaction/CompanionNoDragRegion';
import { PET_COMPANION_RELEASE_MOTION } from '@/components/pets/interaction/petPointerDragBindings';
import { resolvePetNativeDragAnimationState } from '@/components/pets/interaction/resolvePetDragAnimationState';
import { PetCompanionState } from '@/components/pets/render/PetCompanionState';
import { resolvePetCompanionOverlayMetrics } from '@/components/pets/render/petCompanionDisplayMetrics';
import { PetSprite } from '@/components/pets/render/PetSprite.native';
import { usePetAnimatedFrame } from '@/components/pets/render/usePetAnimatedFrame';
import { usePetSpritesheetSourceResult, type PetSpritesheetSourceResult } from '@/components/pets/render/usePetSpritesheetSource';
import { useSelectedPetPackage } from '@/components/pets/source/useSelectedPetPackage';
import { PetCompanionActivityTray } from '@/components/pets/tray/PetCompanionActivityTray';
import {
    PET_COMPANION_ACTIVITY_TRAY_MAX_HEIGHT,
    PET_COMPANION_ACTIVITY_TRAY_WIDTH,
} from '@/components/pets/tray/petCompanionActivityTrayGeometry';
import {
    PET_COMPANION_POSITION_DEFAULT_MARGIN_PT,
    PET_COMPANION_POSITION_DEFAULT,
    createStoredPetCompanionPosition,
    denormalizePetCompanionPosition,
    petCompanionPositionState,
    resolvePetCompanionPositionBounds,
    type PetCompanionPoint,
    type PetCompanionViewportMetrics,
} from '@/sync/domains/pets/companionPosition/companionPosition';
import { useLocalSetting } from '@/sync/domains/state/storage';
import { usePersistentUiStateValue } from '@/sync/domains/state/persistentUiState';
import { useReportSessionCockpitPetRect } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { useKeyboardHeight } from '@/hooks/ui/useKeyboardHeight';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { useHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';

const PET_TAP_REACTION_STATE = 'jumping' satisfies PetAnimationStateV1;
const NATIVE_PET_TRAY_GAP_PX = 18;

function useTapReactionState(): Readonly<{
    reactionState: PetAnimationStateV1 | null;
    triggerTapReaction: (event: GestureResponderEvent | undefined, shouldSuppressPress: () => boolean) => void;
}> {
    const [reactionState, setReactionState] = React.useState<PetAnimationStateV1 | null>(null);
    const reactionTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

    React.useEffect(() => () => {
        if (reactionTimeoutRef.current) {
            clearTimeout(reactionTimeoutRef.current);
        }
    }, []);

    const triggerTapReaction = React.useCallback((event: GestureResponderEvent | undefined, shouldSuppressPress: () => boolean) => {
        if (shouldSuppressPress()) {
            event?.preventDefault?.();
            event?.stopPropagation?.();
            return;
        }
        if (reactionTimeoutRef.current) {
            clearTimeout(reactionTimeoutRef.current);
        }
        setReactionState(PET_TAP_REACTION_STATE);
        reactionTimeoutRef.current = setTimeout(() => {
            reactionTimeoutRef.current = null;
            setReactionState(null);
        }, PET_TAP_REACTION_DURATION_MS);
        void hapticsLight();
    }, []);

    return { reactionState, triggerTapReaction };
}

const NativePetCompanionSprite = React.memo(function NativePetCompanionSprite(props: Readonly<{
    state: PetAnimationStateV1;
    reducedMotion: boolean;
    hostViewed: boolean;
    spritesheetSource: PetSpritesheetSourceResult['source'];
    spriteVersionNumber?: 1 | 2;
    scale: number;
}>): React.ReactElement {
    const frame = usePetAnimatedFrame({
        state: props.state,
        reducedMotion: props.reducedMotion || !props.hostViewed,
    });

    return (
        <PetSprite
            testID="pet-app-shell-companion-sprite"
            frame={frame}
            spritesheetSource={props.spritesheetSource}
            spriteVersionNumber={props.spriteVersionNumber}
            scale={props.scale}
        />
    );
});

function NativePetCompanionLayer({
    selectedPetPackage,
}: Readonly<{
    selectedPetPackage: ReturnType<typeof useSelectedPetPackage>;
}>): React.ReactElement {
    const { dismissedTrayItemKeys, dismissTrayItem } = usePetCompanionTrayDismissals();
    const activity = usePetCompanionActivityModel({ dismissedTrayItemKeys, insideApp: true });
    const petsCompanionPosition = usePersistentUiStateValue(petCompanionPositionState, 'mobile-app-shell');
    const petsCompanionSizeScale = useLocalSetting('petsCompanionSizeScale');
    const dimensions = useWindowDimensions();
    const safeAreaInsets = useSafeAreaInsets();
    const keyboardHeight = useKeyboardHeight();
    const reducedMotion = useReducedMotionPreference();
    // One host watch for the whole app, and it answers the question this actually asks: is anyone
    // looking? A private `AppState.currentState === 'active'` sample said "no" on a host that had
    // not reported yet — Android before its first foreground transition — and froze the companion
    // on frame 0 for the whole of a cold start.
    const hostViewed = useHostActivelyViewed();
    const noDragRegions = useCompanionNoDragRegions();
    const spritesheet = usePetSpritesheetSourceResult(selectedPetPackage.source, DEFAULT_BUILT_IN_PET_ID);
    const { reactionState, triggerTapReaction } = useTapReactionState();
    const metrics = React.useMemo(
        () => resolvePetCompanionOverlayMetrics(petsCompanionSizeScale),
        [petsCompanionSizeScale],
    );
    const trayItemCount = activity.trayItems.length;
    const hasTrayItems = trayItemCount > 0;
    const rootWidth = hasTrayItems ? Math.max(PET_COMPANION_ACTIVITY_TRAY_WIDTH, metrics.spriteWidth) : metrics.spriteWidth;
    const rootHeight = hasTrayItems
        ? PET_COMPANION_ACTIVITY_TRAY_MAX_HEIGHT + metrics.spriteHeight + NATIVE_PET_TRAY_GAP_PX
        : metrics.spriteHeight;
    const actionExecutor = React.useMemo(() => createDefaultActionExecutor(), []);

    const viewport = React.useMemo<PetCompanionViewportMetrics>(() => ({
        width: dimensions.width,
        height: dimensions.height,
        margin: PET_COMPANION_POSITION_DEFAULT_MARGIN_PT,
        keyboardHeight,
        safeAreaInsets,
    }), [dimensions.height, dimensions.width, keyboardHeight, safeAreaInsets]);

    const bounds = React.useMemo(() => resolvePetCompanionPositionBounds({
        viewport,
        petSize: { width: rootWidth, height: rootHeight },
    }), [rootHeight, rootWidth, viewport]);

    const initialPoint = React.useMemo<PetCompanionPoint>(() => denormalizePetCompanionPosition(
        petsCompanionPosition ?? PET_COMPANION_POSITION_DEFAULT,
        bounds,
    ), [bounds, petsCompanionPosition]);

    const reportPetRect = useReportSessionCockpitPetRect(true);
    const [measuredSize, setMeasuredSize] = React.useState<Readonly<{ width: number; height: number }> | null>(null);
    const measuredWidth = measuredSize?.width ?? rootWidth;
    const measuredHeight = measuredSize?.height ?? rootHeight;
    React.useEffect(() => {
        // Restored persisted positions and measurements update the shell fact. Continuous native
        // motion changes pan.point, not initialPoint, so pointer samples stay outside this effect.
        reportPetRect({ ...initialPoint, width: measuredWidth, height: measuredHeight });
    }, [initialPoint, measuredHeight, measuredWidth, reportPetRect]);

    const pan = useCompanionNativePanGesture<PetAnimationStateV1>({
        bounds,
        initialPoint,
        noDragRegions,
        releaseMotion: PET_COMPANION_RELEASE_MOTION,
        onDragRelease: ({ target }) => reportPetRect({ ...target, width: measuredWidth, height: measuredHeight }),
        resolveDragState: resolvePetNativeDragAnimationState,
        onPositionChange: ({ point }) => {
            petCompanionPositionState.set('mobile-app-shell', createStoredPetCompanionPosition({
                surface: 'mobile-app-shell',
                point,
                bounds,
                viewport,
            }));
        },
    });
    const effectiveState = reactionState ?? pan.dragState ?? petActivityPose[activity.state];
    const handleOpenTrayItem = React.useCallback(async (item: PetCompanionTrayItem) => {
        await actionExecutor.execute(
            'session.open',
            { sessionId: item.address.sessionId },
            {
                defaultSessionId: item.address.sessionId,
                serverId: item.address.serverId,
            },
        );
    }, [actionExecutor]);
    const handleQuickReply = React.useCallback(async (item: PetCompanionTrayItem, message: string) => {
        const trimmedMessage = message.trim();
        if (!trimmedMessage) return null;
        return actionExecutor.execute(
            'session.message.send',
            { sessionId: item.address.sessionId, message: trimmedMessage },
            {
                defaultSessionId: item.address.sessionId,
                serverId: item.address.serverId,
            },
        );
    }, [actionExecutor]);
    return (
        <GestureDetector gesture={pan.gesture}>
            <CompanionNativeAnimatedView
                pointerEvents="box-none"
                style={[
                    styles.root,
                    {
                        width: rootWidth,
                        height: rootHeight,
                    },
                    pan.animatedStyle,
                ]}
                testID="pet-app-shell-companion-root"
                onLayout={(event) => {
                    const { width, height } = event.nativeEvent.layout;
                    setMeasuredSize((current) => current?.width === width && current.height === height ? current : { width, height });
                }}
            >
                {hasTrayItems ? (
                    <CompanionNoDragRegion
                        testID="pet-app-shell-companion-tray-no-drag-region"
                        style={[
                            styles.trayNoDragRegion,
                            { bottom: metrics.spriteHeight + NATIVE_PET_TRAY_GAP_PX },
                        ]}
                    >
                        <PetCompanionActivityTray
                            insideApp
                            items={activity.trayItems}
                            open
                            onOpenItem={handleOpenTrayItem}
                            onDismissItem={dismissTrayItem}
                            onQuickReply={handleQuickReply}
                        />
                    </CompanionNoDragRegion>
                ) : null}
                <PetCompanionState
                    state={effectiveState}
                    style={[
                        hasTrayItems ? styles.stateExpanded : styles.stateCompact,
                        {
                            width: metrics.spriteWidth,
                            height: metrics.spriteHeight,
                        },
                    ]}
                >
                    <Pressable
                        testID="pet-app-shell-companion-hitbox"
                        onPress={(event) => triggerTapReaction(event, pan.shouldSuppressPress)}
                        style={[
                            styles.hitbox,
                            {
                                width: metrics.spriteWidth,
                                height: metrics.spriteHeight,
                            },
                        ]}
                    >
                        <NativePetCompanionSprite
                            state={effectiveState}
                            reducedMotion={reducedMotion}
                            hostViewed={hostViewed}
                            spritesheetSource={spritesheet.source}
                            spriteVersionNumber={spritesheet.spriteVersionNumber}
                            scale={metrics.scale}
                        />
                    </Pressable>
                </PetCompanionState>
            </CompanionNativeAnimatedView>
        </GestureDetector>
    );
}

export function PetAppShellCompanionMount(): React.ReactElement | null {
    const selectedPetPackage = useSelectedPetPackage();
    if (!selectedPetPackage.enabled || !selectedPetPackage.source) {
        return null;
    }

    // The no-drag registry is provided once at app-shell level so the pet and the Voice orb read
    // the same regions; a second provider here would give each companion only its own subtree.
    return (
        <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
            <NativePetCompanionLayer selectedPetPackage={selectedPetPackage} />
        </View>
    );
}

const styles = StyleSheet.create({
    root: {
        position: 'absolute',
        left: 0,
        top: 0,
        backgroundColor: 'transparent',
        zIndex: 20,
    } satisfies ViewStyle,
    hitbox: {
        backgroundColor: 'transparent',
    } satisfies ViewStyle,
    stateCompact: {
        position: 'absolute',
        right: 0,
        bottom: 0,
    } satisfies ViewStyle,
    stateExpanded: {
        position: 'absolute',
        right: 0,
        bottom: 0,
        alignItems: 'center',
        justifyContent: 'center',
    } satisfies ViewStyle,
    trayNoDragRegion: {
        position: 'absolute',
        right: 0,
    } satisfies ViewStyle,
});
