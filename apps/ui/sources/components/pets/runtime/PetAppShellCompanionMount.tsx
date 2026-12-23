import { petActivityPose } from '@/components/pets/activity/petActivityPose';
import * as React from 'react';
import { Platform, View, useWindowDimensions, type ViewStyle } from 'react-native';

import { DEFAULT_BUILT_IN_PET_ID } from '@/components/pets/builtIns/builtInPetRegistry';
import {
    type CompanionPointerDragMove,
    useCompanionPointerDragSession,
} from '@/components/companion/interaction/useCompanionPointerDragSession';
import { PET_POINTER_DRAG_SELECTORS } from '@/components/pets/interaction/petPointerDragBindings';
import { resolvePetDragAnimationState } from '@/components/pets/interaction/resolvePetDragAnimationState';
import type { PetAnimationStateV1 } from '@happier-dev/protocol/pets/constants';
import type { PetCompanionTrayItem } from '@/components/pets/activity';
import {
    usePetCompanionActivityModel,
    usePetCompanionTrayDismissals,
} from '@/components/pets/activity';
import { PetCompanionSurface } from '@/components/pets/render/PetCompanionSurface';
import { useLayoutMaxWidth } from '@/components/ui/layout/layout';
import { useKeyboardHeight } from '@/hooks/ui/useKeyboardHeight';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { useHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';
import {
    resolvePetCompanionOverlayMetrics,
    type PetCompanionOverlayMetrics,
} from '@/components/pets/render/petCompanionDisplayMetrics';
import { usePetSpritesheetSourceResult } from '@/components/pets/render/usePetSpritesheetSource';
import { useSelectedPetPackage } from '@/components/pets/source/useSelectedPetPackage';
import { PetCompanionActivityTray } from '@/components/pets/tray/PetCompanionActivityTray';
import {
    PET_COMPANION_ACTIVITY_TRAY_MAX_HEIGHT,
    PET_COMPANION_ACTIVITY_TRAY_WIDTH,
} from '@/components/pets/tray/petCompanionActivityTrayGeometry';
import { useLocalSetting } from '@/sync/domains/state/storage';
import { createLazyDefaultActionExecutor as createDefaultActionExecutor } from '@/sync/ops/actions/lazyDefaultActionExecutor';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { isMobileLayoutWidth } from '@/components/sessions/layout/isMobileLayoutWidth';
import {
    useReportSessionCockpitPageFloatingCover,
    useReportSessionCockpitPetRect,
    useReportSessionCockpitTranscriptBottomClearance,
    useSessionCockpitBottomChromeHeight,
    useSessionCockpitComposerRects,
} from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { APP_SHELL_PET_MARGIN, resolvePetAppShellRest, type PetDragOffset } from './petAppShellRest';

const PET_TRAY_GAP_ABOVE = 18;
const PET_TRAY_GAP_BESIDE = 8;
const APP_SHELL_DEFAULT_METRICS = resolvePetCompanionOverlayMetrics(1);
const APP_SHELL_PET_WEB_Z_INDEX = 90_000;
const APP_SHELL_PET_WEB_POSITION = ('fixed' as unknown) as ViewStyle['position'];

function readViewportSize(): { width: number; height: number } {
    const win = (globalThis as { window?: { innerWidth?: unknown; innerHeight?: unknown } }).window;
    return {
        width: typeof win?.innerWidth === 'number' && Number.isFinite(win.innerWidth) ? win.innerWidth : 0,
        height: typeof win?.innerHeight === 'number' && Number.isFinite(win.innerHeight) ? win.innerHeight : 0,
    };
}

function clampDragOffset(offset: PetDragOffset, metrics: PetCompanionOverlayMetrics): PetDragOffset {
    const viewport = readViewportSize();
    const minX = -Math.max(0, viewport.width - (APP_SHELL_PET_MARGIN * 2) - metrics.spriteWidth);
    const minY = -Math.max(0, viewport.height - (APP_SHELL_PET_MARGIN * 2) - metrics.spriteHeight);
    return {
        x: Math.min(0, Math.max(minX, offset.x)),
        y: Math.min(0, Math.max(minY, offset.y)),
    };
}

function useAppShellPetDrag(trayHeight: number | null): {
    /** Where the pet is drawn: under the pointer while dragged, otherwise its rest. */
    offset: PetDragOffset;
    /** Where the pet rests, clear of the composers on screen. */
    rest: ReturnType<typeof resolvePetAppShellRest>;
    /** The person has not moved the pet from its corner. */
    inCorner: boolean;
    viewport: Readonly<{ width: number; height: number }>;
    phone: boolean;
    /** On a phone the tray stands beside the pet in its corner, in the band the pet already keeps free of text. */
    trayBesideWidth: number | null;
    /** How far up the drawn pet and its tray reach from where the pet stands. */
    reachPx: number;
    width: number;
    height: number;
    metrics: PetCompanionOverlayMetrics;
    dragState: PetAnimationStateV1 | null;
    dragTargetRef: ReturnType<typeof useCompanionPointerDragSession<PetAnimationStateV1>>['dragTargetRef'];
    pointerHandlers: ReturnType<typeof useCompanionPointerDragSession<PetAnimationStateV1>>['pointerHandlers'];
    shouldSuppressPress: ReturnType<typeof useCompanionPointerDragSession<PetAnimationStateV1>>['shouldSuppressPress'];
} {
    const petsCompanionSizeScale = useLocalSetting('petsCompanionSizeScale');
    const metrics = React.useMemo(
        () => resolvePetCompanionOverlayMetrics(petsCompanionSizeScale),
        [petsCompanionSizeScale],
    );
    const [offset, setOffset] = React.useState<PetDragOffset>({ x: 0, y: 0 });
    const [settledOffset, setSettledOffset] = React.useState<PetDragOffset>(offset);
    const offsetRef = React.useRef(offset);
    const dimensions = useWindowDimensions();
    // The shared pointer owner already uses client coordinates from this viewport.
    const viewport = React.useMemo(readViewportSize, [dimensions.width, dimensions.height]);
    const phone = isMobileLayoutWidth(viewport.width);
    const inCorner = settledOffset.x === 0 && settledOffset.y === 0;
    const hasTrayItems = trayHeight !== null;
    const trayBesideWidth = hasTrayItems && phone && inCorner ? Math.min(PET_COMPANION_ACTIVITY_TRAY_WIDTH,
        viewport.width - APP_SHELL_PET_MARGIN * 2 - metrics.spriteWidth - PET_TRAY_GAP_BESIDE) : null;
    const above = hasTrayItems && trayBesideWidth === null;
    const width = trayBesideWidth !== null ? metrics.spriteWidth + PET_TRAY_GAP_BESIDE + trayBesideWidth
        : above ? Math.max(PET_COMPANION_ACTIVITY_TRAY_WIDTH, metrics.spriteWidth) : metrics.spriteWidth;
    const height = above ? PET_COMPANION_ACTIVITY_TRAY_MAX_HEIGHT + metrics.spriteHeight + PET_TRAY_GAP_ABOVE : metrics.spriteHeight;
    const reachPx = above ? metrics.spriteHeight + PET_TRAY_GAP_ABOVE + trayHeight : Math.max(metrics.spriteHeight, trayHeight ?? 0);
    const composerRects = useSessionCockpitComposerRects();
    const bottomBarHeight = useSessionCockpitBottomChromeHeight();
    const composerMaxWidth = useLayoutMaxWidth('conversation');
    const keyboardHeight = useKeyboardHeight();
    const rest = React.useMemo(() => resolvePetAppShellRest({
        viewport, offset: settledOffset, composerRects, bottomBarHeight, composerMaxWidth, keyboardHeight, companionReachPx: reachPx,
        sprite: { width: metrics.spriteWidth, height: metrics.spriteHeight }, companion: { width, height },
    }), [bottomBarHeight, composerMaxWidth, composerRects, height, keyboardHeight, metrics, reachPx, settledOffset, viewport, width]);
    // A drag starts from where the pet is seen, which a composer may have moved off the place it was left in.
    const startRef = React.useRef({ settledOffset, shown: rest.offset });
    startRef.current = { settledOffset, shown: rest.offset };
    const handleMove = React.useCallback((move: CompanionPointerDragMove) => {
        if (move.coordinateSpace !== 'client') return;
        const from = offsetRef.current === startRef.current.settledOffset ? startRef.current.shown : offsetRef.current;
        const next = clampDragOffset({ x: from.x + move.deltaX, y: from.y + move.deltaY }, metrics);
        offsetRef.current = next;
        setOffset(next);
    }, [metrics]);
    const handleEnd = React.useCallback(() => { setSettledOffset(offsetRef.current); }, []);
    const drag = useCompanionPointerDragSession<PetAnimationStateV1>({
        coordinateSpace: 'client',
        selectors: PET_POINTER_DRAG_SELECTORS,
        resolveDragState: resolvePetDragAnimationState,
        onDragMove: handleMove,
        onDragEnd: handleEnd,
    });
    return {
        offset: offset === settledOffset ? rest.offset : offset,
        rest,
        inCorner,
        viewport,
        phone,
        trayBesideWidth,
        reachPx,
        width,
        height,
        metrics,
        dragState: drag.dragState,
        dragTargetRef: drag.dragTargetRef,
        pointerHandlers: drag.pointerHandlers,
        shouldSuppressPress: drag.shouldSuppressPress,
    };
}

export function PetAppShellCompanionMount(): React.ReactElement | null {
    const selectedPetPackage = useSelectedPetPackage();
    if (Platform.OS !== 'web' || isDesktopHost() || !selectedPetPackage.enabled || !selectedPetPackage.source) {
        return null;
    }

    return <PetAppShellCompanionRuntime selectedPetPackage={selectedPetPackage} />;
}

function PetAppShellCompanionRuntime({
    selectedPetPackage,
}: Readonly<{
    selectedPetPackage: ReturnType<typeof useSelectedPetPackage>;
}>): React.ReactElement {
    const { dismissedTrayItemKeys, dismissTrayItem } = usePetCompanionTrayDismissals();
    const activity = usePetCompanionActivityModel({ dismissedTrayItemKeys, insideApp: true });
    const spritesheet = usePetSpritesheetSourceResult(selectedPetPackage.source, DEFAULT_BUILT_IN_PET_ID);
    const hasTrayItems = activity.trayItems.length > 0;
    const [trayHeight, setTrayHeight] = React.useState(0);
    const drag = useAppShellPetDrag(hasTrayItems ? trayHeight : null);
    // The companion's ambient motion exists only for a user who is looking at it. The native mount
    // already resolved both facts; without them here the web/desktop pet ran its frame ticker and
    // its ambient action chain through an OS reduced-motion preference and behind a hidden tab.
    const reducedMotion = useReducedMotionPreference();
    const hostActivelyViewed = useHostActivelyViewed();
    const actionExecutor = React.useMemo(() => createDefaultActionExecutor(), []);
    const { viewport, phone, trayBesideWidth, reachPx, width, height, rest } = drag;
    const reportPetRect = useReportSessionCockpitPetRect(true);
    const [measuredSize, setMeasuredSize] = React.useState<Readonly<{ width: number; height: number }> | null>(null);
    const measuredWidth = measuredSize?.width ?? width;
    const measuredHeight = measuredSize?.height ?? height;
    React.useEffect(() => {
        reportPetRect(viewport.width > 0 && viewport.height > 0 ? {
            x: viewport.width - APP_SHELL_PET_MARGIN - measuredWidth + rest.offset.x,
            y: viewport.height - APP_SHELL_PET_MARGIN - measuredHeight + rest.offset.y,
            width: measuredWidth, height: measuredHeight,
        } : null);
    }, [rest, measuredHeight, measuredWidth, reportPetRect, viewport.height, viewport.width]);
    // On a phone-width page the pet resting in its corner covers the end of the page beneath it, so the page keeps room
    // up to the pet's top, as it does for the docked New session card; a pet the person moved reserves nothing.
    const reportPageCover = useReportSessionCockpitPageFloatingCover(phone);
    React.useEffect(() => {
        reportPageCover(drag.inCorner ? APP_SHELL_PET_MARGIN + reachPx - rest.offset.y : 0);
    }, [drag.inCorner, reachPx, reportPageCover, rest]);
    // Standing on a composer instead, it covers the transcript's last row: the transcript keeps that much room after
    // it, which moves no row. A phone's composer always reaches the pet, so there the room is the pet's own height from
    // the start and stays: a Session that opens rests its last row clear of the pet, before the composer is measured,
    // and moving the pet away shifts nothing under the reader.
    const reportTranscriptClearance = useReportSessionCockpitTranscriptBottomClearance(true);
    React.useEffect(() => {
        reportTranscriptClearance(phone ? (drag.inCorner ? reachPx : drag.metrics.spriteHeight) : drag.inCorner ? rest.aboveComposerPx : 0);
    }, [drag.inCorner, drag.metrics.spriteHeight, phone, reachPx, reportTranscriptClearance, rest]);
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
        if (!trimmedMessage) {
            return;
        }
        await actionExecutor.execute(
            'session.message.send',
            { sessionId: item.address.sessionId, message: trimmedMessage },
            {
                defaultSessionId: item.address.sessionId,
                serverId: item.address.serverId,
            },
        );
    }, [actionExecutor]);
    return (
        <View
            pointerEvents="box-none"
            onLayout={(event) => {
                const { width, height } = event.nativeEvent.layout;
                setMeasuredSize((current) => current?.width === width && current.height === height ? current : { width, height });
            }}
            style={[
                styles.root,
                {
                    width,
                    height,
                },
                {
                    transform: [
                        { translateX: drag.offset.x },
                        { translateY: drag.offset.y },
                    ],
                },
            ]}
            testID="pet-app-shell-companion-root"
        >
            <PetCompanionSurface
                reducedMotion={reducedMotion}
                active={hostActivelyViewed}
                state={drag.dragState ?? petActivityPose[activity.state]}
                stateStyle={[
                    styles.pet,
                    {
                        width: drag.metrics.spriteWidth,
                        height: drag.metrics.spriteHeight,
                    },
                ]}
                hitboxTestID="pet-app-shell-companion-hitbox"
                spriteTestID="pet-app-shell-companion-sprite"
                spritesheetSource={spritesheet.source}
                spriteVersionNumber={spritesheet.spriteVersionNumber}
                scale={drag.metrics.scale}
                dragTargetRef={drag.dragTargetRef}
                pointerHandlers={drag.pointerHandlers}
                shouldSuppressPress={drag.shouldSuppressPress}
            />
            {hasTrayItems ? (
                <View
                    pointerEvents="box-none"
                    onLayout={(event) => { setTrayHeight(event.nativeEvent.layout.height); }}
                    style={[styles.tray, trayBesideWidth === null
                        ? { bottom: drag.metrics.spriteHeight + PET_TRAY_GAP_ABOVE }
                        : { bottom: 0, right: drag.metrics.spriteWidth + PET_TRAY_GAP_BESIDE }]}
                >
                    <PetCompanionActivityTray
                        insideApp
                        items={activity.trayItems}
                        open
                        onOpenItem={handleOpenTrayItem}
                        onDismissItem={dismissTrayItem}
                        onQuickReply={handleQuickReply}
                        style={trayBesideWidth === null ? undefined : { width: trayBesideWidth }}
                    />
                </View>
            ) : null}
        </View>
    );
}

const styles = {
    root: {
        position: APP_SHELL_PET_WEB_POSITION,
        right: APP_SHELL_PET_MARGIN,
        bottom: APP_SHELL_PET_MARGIN,
        width: APP_SHELL_DEFAULT_METRICS.spriteWidth,
        height: APP_SHELL_DEFAULT_METRICS.spriteHeight,
        backgroundColor: 'transparent',
        zIndex: APP_SHELL_PET_WEB_Z_INDEX,
    } satisfies ViewStyle,
    pet: {
        position: 'absolute',
        right: 0,
        bottom: 0,
    } satisfies ViewStyle,
    tray: {
        position: 'absolute',
        right: 0,
    } satisfies ViewStyle,
} satisfies Record<string, ViewStyle>;
