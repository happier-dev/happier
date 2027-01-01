import * as React from 'react';
import { themeSurfaceDataSet, usePresentationNoticeRetirement } from '@happier-dev/plugin-ui';
import { Animated, Platform, View, useWindowDimensions, type LayoutChangeEvent, type ViewStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { GlassSurface } from '@/components/ui/glass/GlassSurface';
import { GlassLivePictureBackdropContext } from '@/components/ui/glass/livePictureBackdrop';

import { Text } from '@/components/ui/text/Text';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { HAPPIER_NOTICE_SHAPE, HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { t } from '@/text';
import { Typography } from '@/constants/Typography';
import {
    resolveOverlayMotionPreset,
    useOverlayMotionAnimation,
    useOverlayPresence,
} from '@/components/ui/overlays/motion/overlayMotion';
import { resolveThemeSurfaceBorderStyle } from '@/components/ui/surfaces/resolveThemeHairlineBorderStyle';
import { resolveThemeRaisedEdge } from '@/components/ui/surfaces/themeRaisedEdge';
import { SurfaceRim } from '@/components/ui/surfaces/SurfaceRim';
import { surfaceUsesRim } from '@/components/ui/surfaces/surfaceEdgeTreatment';
import { resolveOverlayPointerEvents } from '@/components/ui/overlays/resolveOverlayPointerEvents';
import { useAppShellContentPane } from '@/components/navigation/shell/appShellContentPane';
import { useAppShellColumn } from '@/components/navigation/shell/appRail/appShellColumnContext';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { tryRenderWebPortal } from '@/components/ui/popover/portal';
import { NOTICE_Z_INDEX } from '@/components/ui/overlays/overlayLayers';
import { useOpenMenuRects, type OpenMenuRect } from '@/components/ui/overlays/openMenuRects';
import { useBottomFooterExtent } from '@/modal/components/card/bottomFooterExtent';
import { VisibleModalIdContext } from '@/modal/context/ModalContentIdContext';
import {
    useSessionCockpitBottomChromeHeight,
    useSessionCockpitComposerChromeHeight,
    useSessionCockpitComposerChromeTop,
    useSessionCockpitComposerRects,
    useReportSessionCockpitTranscriptBottomClearance,
} from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { resolveVoicePresenceContentBottom } from '@/components/voice/presence/voicePresenceGeometry';
import { useKeyboardHeight } from '@/hooks/ui/useKeyboardHeight';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { useInPlaceApprovalReview } from '@/components/approvals/ApprovalReviewInPlace';
import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import type { ActionApprovalContinuation } from '@/components/approvals/actionApprovalContinuation';

import {
    publishPresentationNoticeDockExtent,
    readPresentationNotices,
    type PresentationNotice,
    type PresentationNoticeControl,
    retirePresentationNotice,
    shouldSchedulePresentationNoticeRetirement,
    subscribePresentationNotices,
} from './presentationNotices';

// Docked at the bottom, it travels in from the content side, above the edge it stands on.
const NOTICE_MOTION = resolveOverlayMotionPreset({ kind: 'popover', direction: 'bottom' });

/** A notice is a floating surface (toast): the floating hairline and its rim, at the corner a plugin's notice has too. */
const NOTICE_RADIUS_PX = HAPPIER_NOTICE_SHAPE.borderRadius;

const stylesheet = StyleSheet.create((theme) => ({
    stack: {
        position: 'absolute',
        alignItems: 'center',
        gap: theme.space.s8,
        zIndex: NOTICE_Z_INDEX,
    },
    notice: {
        maxWidth: 560,
        ...HAPPIER_NOTICE_SHAPE,
        ...resolveThemeSurfaceBorderStyle({
            borderColor: theme.colors.border.modal,
            edge: resolveThemeRaisedEdge(theme, 'modal'),
            rim: surfaceUsesRim('floating', theme.dark),
        }),
        paddingHorizontal: 14,
        paddingVertical: theme.space.s10,
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s12,
    },
    noticeText: {
        // The row title's size and rhythm, in the body's regular weight: the message is read, not scanned.
        ...Typography.variant('label', 'semiBold'),
        ...Typography.default('regular'),
        color: theme.colors.text.primary,
        flexShrink: 1,
    },
    noticeEmphasis: {
        ...Typography.default('semiBold'),
    },
    // The mark is decoration beside words that already name the subject.
    noticeLeading: {
        flexShrink: 0,
    },
    // The one interactive element in an otherwise passive notice: drawn as a label, reached by its hit area.
    undoControl: {
        justifyContent: 'center',
        paddingHorizontal: theme.space.s8,
        paddingVertical: theme.space.s4,
        borderRadius: 8,
    },
    undoControlActive: {
        backgroundColor: theme.colors.surface.pressed,
    },
    // An ink, weighted label: colour means state, and the notice's action is not a state.
    undoLabel: {
        ...Typography.variant('label', 'semiBold'),
        color: theme.colors.text.primary,
    },
    // A sticky notice stays until it is dismissed (RU-22): the × sits after Undo, quieter than it.
    dismissControl: {
        marginLeft: -theme.space.s8,
    },
}));

/** The message with its subject in the stronger weight, wherever the language puts the name. */
function renderNoticeMessage(message: string, emphasis: string | undefined, emphasisStyle: object): React.ReactNode {
    const at = emphasis ? message.indexOf(emphasis) : -1;
    if (!emphasis || at < 0) return message;
    return (
        <>
            {message.slice(0, at)}
            <Text style={emphasisStyle}>{emphasis}</Text>
            {message.slice(at + emphasis.length)}
        </>
    );
}

function NoticeApproval({ registration }: Readonly<{ registration: ActionApprovalContinuation }>) {
    const approval = useActionApprovalContinuation({ scopeKey: registration.artifactId,
        serverId: registration.scope?.serverId ?? '', onExecuted: () => {} });
    React.useEffect(() => { approval.requestApproval(registration); }, [approval.requestApproval, registration]);
    const review = useInPlaceApprovalReview({ ...approval, serverId: registration.scope?.serverId ?? null });
    return <ActionApprovalPendingNotice message={t('approvals.waitingForYou')} presentation="inline" summary={approval.approvalSummary}
        onOpenApproval={review.reopen} testID="presentation-notice-approval" />;
}

/** Nothing to take back, open or repair: it can be read after the dialog in front as well. */
function onlyInforms(notice: PresentationNotice): boolean {
    return Boolean(notice.sticky && notice.severity === 'info' && !notice.undo && !notice.action && !notice.approval);
}

function useNoticePresence(visible: boolean) {
    const reducedMotion = useReducedMotionPreference();
    return useOverlayPresence(visible, reducedMotion ? NOTICE_MOTION.reducedMotionFadeMs : NOTICE_MOTION.exitMs);
}

type SheetBounds = Readonly<{ top: number; left: number; width: number }>;

export const PresentationNoticeHost = React.memo(function PresentationNoticeHost() {
    const notices = React.useSyncExternalStore(
        subscribePresentationNotices,
        readPresentationNotices,
        readPresentationNotices,
    );
    const visible = notices.length > 0;
    const lastShown = React.useRef(notices);
    if (visible) lastShown.current = notices;

    const { present } = useNoticePresence(visible);
    return present ? <PositionedNoticeStack notices={lastShown.current} visible={visible} /> : null;
});

type StackProps = Readonly<{ notices: readonly PresentationNotice[]; visible: boolean }>;

function PositionedNoticeStack(props: StackProps) {
    const { theme } = useUnistyles();
    const column = useAppShellColumn();
    const pane = useAppShellContentPane();
    const safeArea = useChromeSafeAreaInsets();
    const web = Platform.OS === 'web';
    const desktopPane = web && column.present ? pane : null;
    // A notice docks at the bottom of the window in every case, so it never covers a page's identity, and it floats above
    // every dialog so an Undo or an error stays reachable. It stands above whatever already owns that edge and carries
    // actions: a phone sheet's or fullscreen page's footer, the session composer, the tab bar. Behind a dialog or a
    // sheet nobody can use the page's composer or tab bar, so those don't lift the notice over what is being read.
    const dialogInFront = React.useContext(VisibleModalIdContext) !== null;
    const footerExtent = useBottomFooterExtent();
    const bottomChromeHeight = useSessionCockpitBottomChromeHeight();
    const composerChromeHeight = useSessionCockpitComposerChromeHeight();
    const composerTopFromBottom = useSessionCockpitComposerChromeTop();
    const composerRects = useSessionCockpitComposerRects();
    const menuRects = useOpenMenuRects();
    const { width: windowWidth, height: windowHeight } = useWindowDimensions();
    const keyboardHeight = useKeyboardHeight();
    const [sheetBounds, setSheetBounds] = React.useState<SheetBounds | null>(null);
    const [stackHeight, setStackHeight] = React.useState(0);
    const onStackLayout = React.useCallback((event: LayoutChangeEvent) => {
        const { height } = event.nativeEvent.layout;
        setStackHeight((previous) => previous === height ? previous : height);
    }, []);

    React.useLayoutEffect(() => {
        if (!desktopPane) {
            setSheetBounds(null);
            return;
        }
        const measure = () => {
            const element = desktopPane.ref.current;
            if (!(element instanceof HTMLElement)) return;
            const { top, left, width } = element.getBoundingClientRect();
            if (width <= 0) return;
            setSheetBounds((previous) => previous?.top === top && previous.left === left && previous.width === width
                ? previous : { top, left, width });
        };
        measure();
        return desktopPane.subscribeLayout(measure);
    }, [desktopPane]);

    if (desktopPane && !sheetBounds) return null;
    const horizontalGutter = theme.space.s16;
    // The shell's one answer for where content above the bottom chrome ends (tab bar or keyboard, composer band).
    const chromeBottom = resolveVoicePresenceContentBottom({ safeAreaBottom: safeArea.bottom, bottomChromeHeight,
        composerChromeHeight, composerTopFromBottom, keyboardHeight, petOffset: 0 });
    // Off the bare window edge it keeps the toast's own margin; above chrome that carries actions, the gap a footer keeps.
    const chromeDockBottom = Math.max(safeArea.bottom + theme.space.s24,
        Math.max(footerExtent, dialogInFront ? keyboardHeight : chromeBottom) + theme.space.s12);
    const pageRects = dialogInFront ? [] : composerRects;
    const stackLeft = (sheetBounds && desktopPane ? sheetBounds.left : safeArea.left) + horizontalGutter;
    const stackRight = sheetBounds && desktopPane ? sheetBounds.left + sheetBounds.width - horizontalGutter
        : windowWidth - safeArea.right - horizontalGutter;
    // A docked New session card and an open menu report where they stand, not a band: from the bottom up, the stack
    // moves above each one that reaches into its place.
    const clear = (rects: readonly OpenMenuRect[]) => [...rects].sort((a, b) => (b.y + b.height) - (a.y + a.height))
        .reduce((bottom, rect) => windowHeight - rect.y - rect.height < bottom + stackHeight && windowHeight - rect.y + theme.space.s12 > bottom
            ? windowHeight - rect.y + theme.space.s12 : bottom, chromeDockBottom);
    const menusHere = menuRects.filter((rect) => rect.x < stackRight && rect.x + rect.width > stackLeft);
    // A dialog that leaves no room for the notice beside it keeps its actions clear.
    const actionsHere = menusHere.flatMap((rect) => rect.dialogActions === undefined ? [rect] : rect.dialogActions ?? []);
    const fits = (bottom: number) => bottom + stackHeight + safeArea.top <= windowHeight;
    // On a phone a card's menu can reach the top of the window: the notice then stands under the menu, over the card
    // nobody can use while the menu is open. A menu as tall as the window leaves no room at all, and is covered.
    const dockBottom = [clear([...pageRects, ...menusHere]), clear(menusHere), clear(actionsHere)].find(fits) ?? clear(pageRects);
    // A notice that only informs waits while a dialog leaves it no room, and comes back to be read.
    const dialogsHere = menusHere.filter((rect) => rect.dialogActions !== undefined);
    const visible = props.visible && !(dialogsHere.length > 0 && !fits(clear(dialogsHere)) && props.notices.every(onlyInforms));
    const vertical: ViewStyle = { bottom: dockBottom };
    const position: ViewStyle = sheetBounds && desktopPane
        ? {
            ...vertical,
            left: sheetBounds.left + horizontalGutter,
            width: Math.max(0, sheetBounds.width - 2 * horizontalGutter),
        }
        : {
            ...vertical,
            left: safeArea.left + horizontalGutter,
            right: safeArea.right + horizontalGutter,
        };

    // The dock's reach from the window's bottom edge, with the gap a page keeps above it: pages reserve it (pageScroller).
    const dockExtent = visible && stackHeight > 0 ? dockBottom + stackHeight + theme.space.s12 : 0;
    // Over a Session's composer it covers the end of the conversation instead: the transcript keeps that room.
    const transcriptRoom = composerChromeHeight > 0 && !dialogInFront ? Math.max(0, dockExtent - chromeBottom) : 0;
    return <DockedNoticeStack {...props} visible={visible} position={position} web={web} dockExtent={dockExtent} footerExtent={footerExtent}
        transcriptRoom={transcriptRoom} onStackLayout={onStackLayout} />;
}

function DockedNoticeStack(props: StackProps & Readonly<{ position: ViewStyle; web: boolean; dockExtent: number; footerExtent: number; transcriptRoom: number;
    onStackLayout: (event: LayoutChangeEvent) => void }>) {
    const { dockExtent, footerExtent, transcriptRoom } = props;
    const reportTranscriptRoom = useReportSessionCockpitTranscriptBottomClearance(true);
    React.useLayoutEffect(() => { reportTranscriptRoom(transcriptRoom); }, [reportTranscriptRoom, transcriptRoom]);
    // A page's list ends above the page's own bar, so it only keeps what reaches past that bar.
    const pageRoom = Math.max(0, dockExtent - footerExtent);
    React.useLayoutEffect(() => { publishPresentationNoticeDockExtent(pageRoom); }, [pageRoom]);
    React.useLayoutEffect(() => () => publishPresentationNoticeDockExtent(0), []);
    // Once it has left, a waiting notice is not in the page at all; its measured height stays above.
    const { present } = useNoticePresence(props.visible);
    if (!present) return null;
    const content = <NoticeStack notices={props.notices} visible={props.visible} position={props.position} web={props.web}
        onLayout={props.onStackLayout} />;
    // Keep the shell's overlay reachable above dialogs and outside its hidden retained navigator.
    return tryRenderWebPortal({
        shouldPortalWeb: props.web,
        portalTargetOnWeb: 'body',
        modalPortalTarget: null,
        getBoundaryDomElement: () => null,
        content,
    }) ?? content;
}

function NoticeStack({ notices, visible, position, web, onLayout }: StackProps & Readonly<{ position: ViewStyle; web: boolean;
    onLayout: (event: LayoutChangeEvent) => void }>) {
    const frameRef = React.useRef<React.ComponentRef<typeof Animated.View>>(null);
    const motion = useOverlayMotionAnimation({ visible, preset: NOTICE_MOTION, elementRef: frameRef });
    const pointer = resolveOverlayPointerEvents('box-none');
    return (
        <Animated.View
            ref={frameRef}
            style={[
                stylesheet.stack,
                web && { position: 'fixed' as ViewStyle['position'] },
                position,
                motion.style,
                pointer.webStyle,
            ]}
            pointerEvents={pointer.nativePointerEvents}
            onLayout={onLayout}
            testID="presentation-notice-stack"
            {...{ dataSet: { ...themeSurfaceDataSet('toast', 'stack', 'default'), happyNoticeLayer: '' } }}
        >
            {notices.map((notice) => <NoticeCard key={notice.key} notice={notice} leaving={!visible} />)}
        </Animated.View>
    );
}

function NoticeCard({ notice, leaving }: Readonly<{ notice: PresentationNotice; leaving: boolean }>) {
    const styles = stylesheet;
    const { undo, action } = notice;
    const hasControl = undo !== undefined || action !== undefined;
    const { setFocused: setControlFocused, setHovered: setControlHovered } = usePresentationNoticeRetirement(
        notice, leaving || !shouldSchedulePresentationNoticeRetirement(notice) ? null : undo ? 'undo' : 'plain',
        () => retirePresentationNotice(notice.key),
    );
    React.useEffect(() => {
        if (!hasControl) {
            setControlFocused(false);
            setControlHovered(false);
        }
    }, [hasControl, setControlFocused, setControlHovered]);

    const press = (control: PresentationNoticeControl) => {
        if (leaving) return;
        control.run();
        retirePresentationNotice(notice.key);
    };
    // Taking it back stands before the next step, so the step stays at the notice's end.
    const controls = [{ kind: 'undo', control: undo }, { kind: 'action', control: action }] as const;

    const hostPointerEvents = resolveOverlayPointerEvents('box-none');
    const noticePointerEvents = resolveOverlayPointerEvents((hasControl || notice.sticky) && !leaving ? 'auto' : 'none');

    return (
        <View
            style={hostPointerEvents.webStyle}
            pointerEvents={hostPointerEvents.nativePointerEvents}
            testID={leaving ? 'current-session-presentation-notice-leaving' : 'current-session-presentation-notice'}
            aria-hidden={leaving ? true : undefined}
            accessibilityElementsHidden={leaving}
            importantForAccessibility={leaving ? 'no-hide-descendants' : 'auto'}
        >
            <View
                {...{ dataSet: themeSurfaceDataSet('toast', 'root', 'default') }}
                style={[styles.notice, noticePointerEvents.webStyle]}
                pointerEvents={noticePointerEvents.nativePointerEvents}
                accessibilityRole={notice.severity === 'error' ? 'alert' : 'text'}
                accessibilityLiveRegion={leaving ? 'none' : notice.severity === 'error' ? 'assertive' : 'polite'}
            >
                {/* It can stand over a web page or a picture of any brightness, and its words stay readable there. */}
                <GlassLivePictureBackdropContext.Provider value>
                    <GlassSurface surfaceGroup="floating" style={[StyleSheet.absoluteFill, { borderRadius: NOTICE_RADIUS_PX }]}>{null}</GlassSurface>
                </GlassLivePictureBackdropContext.Provider>
                {notice.leading ? <View style={styles.noticeLeading}>{notice.leading}</View> : null}
                {notice.approval && !leaving ? <NoticeApproval key={notice.approval.artifactId} registration={notice.approval} />
                    : <Text style={styles.noticeText}>{renderNoticeMessage(notice.message, notice.emphasis, styles.noticeEmphasis)}</Text>}
                {controls.map(({ kind, control }) => control ? (
                    <HappierPressable
                        key={kind}
                        testID={leaving ? undefined : `current-session-presentation-notice-${kind}`}
                        accessibilityRole="button"
                        accessibilityLabel={control.label}
                        onPress={() => press(control)}
                        onFocusChange={setControlFocused}
                        onHoverChange={setControlHovered}
                        style={({ pressed }) => [styles.undoControl, pressed && styles.undoControlActive]}
                    >
                        <Text style={styles.undoLabel}>{control.label}</Text>
                    </HappierPressable>
                ) : null)}
                {notice.sticky ? (
                    <View style={styles.dismissControl}>
                        <IconButton
                            testID={leaving ? undefined : 'current-session-presentation-notice-dismiss'}
                            iconName="x"
                            iconSize={14}
                            variant="plain"
                            accessibilityLabel={t('common.close')}
                            onPress={() => retirePresentationNotice(notice.key)}
                        />
                    </View>
                ) : null}
                <SurfaceRim role="floating" radius={NOTICE_RADIUS_PX} border="modal" />
            </View>
        </View>
    );
}
