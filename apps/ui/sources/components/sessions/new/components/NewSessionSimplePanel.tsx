import * as React from 'react';
import type { ApprovalInvolvementControl } from '@/components/sessions/agentInput/components/ApprovalInvolvementSection';
import type { NewSessionLaunchApprovalNoticeState } from '@/components/sessions/new/components/NewSessionLaunchApprovalNotice';
import type { ViewStyle } from 'react-native';
import { Platform, Pressable, StyleSheet as RNStyleSheet, View } from 'react-native';
import { dismissKeyboard } from '@/components/ui/keyboardAvoidance/dismissKeyboard';
import { useNavigation, useRouter } from 'expo-router';
import Animated, { type SharedValue } from 'react-native-reanimated';
import { OVERLAY_SCRIM_BOTTOM_EXTENSION } from '@/components/ui/overlays/OverlayScrim';
import { ScrimBand } from '@/components/ui/overlays/ScrimBand';
import {
    createFloatingBackdropPictureWebStyle,
    createModalScrimWebStyle,
} from '@/components/ui/overlays/createBackdropLayerStyle';
import { useAtmosphereBandBoundary } from '@/components/atmosphere/atmosphereBandBoundary';
import { useFloatingBackdropPicture } from '@/components/atmosphere/atmosphereBackdrop';
import { useGlassBlurSetting } from '@/components/ui/glass/useGlassBlurSetting';
import { useSetting } from '@/sync/domains/state/storage';
import { ESCAPE_LAYER_PRIORITIES, EscapeLayerProvider, useEscapeLayer } from '@/keyboard/escape';
import { useUnistyles } from 'react-native-unistyles';
import { useSessionCockpitBottomChromeHeight } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { useFloatingComposerEntrance } from './useFloatingComposerEntrance';
import { useNewSessionFloatingComposer } from '@/components/sessions/new/navigation/useNewSessionFloatingComposer';
import { NewSessionComposerCloseButton } from '@/components/sessions/new/components/NewSessionComposerCloseButton';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';
import { AgentInput } from '@/components/sessions/agentInput';
import type { OrganizationPolicyLock } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import type { AgentInputExtraActionPresentation } from '@/components/sessions/agentInput/agentInputContracts';
import { PopoverBoundaryProvider } from '@/components/ui/popover';
import type { AcpConfigOptionOverridesV1} from '@happier-dev/protocol/sessions/metadata/overrides';
import type { ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import type { HandleCreateSessionOptions } from '../hooks/useCreateNewSession';
import type { NewSessionAutomationSubmit } from '../hooks/screenModel/useNewSessionAutomationCreation';
import type { NewSessionAutomationStatusLineProps } from './NewSessionAutomationStatusLine';
import { useIsMobileLayoutWidth } from '@/components/sessions/layout/isMobileLayoutWidth';
import { layout } from '@/components/ui/layout/layout';
import { ComposerKeyboardScaffold } from '@/components/sessions/keyboardAvoidance';
import {
    NewSessionLaunchPendingPreview,
} from '@/components/sessions/new/components/NewSessionLaunchPendingPreview';
import type { NewSessionLaunchAttempt } from '@/components/sessions/new/modules/newSessionLaunchAttempt';
import type { NewSessionPromptStore } from '@/components/sessions/new/hooks/screenModel/newSessionPromptStore';
import { NewSessionComposerCard } from '@/components/sessions/new/components/NewSessionComposerCard';
import type { NewSessionComposerDocument } from '@/components/sessions/new/hooks/screenModel/useNewSessionComposerDocument';
import type { AgentInputChosenForStart } from '@/components/sessions/agentInput/definitions/agentInputChipInk';
import type { SessionModelPicker } from '@/components/sessions/modelPicker/SessionModelPicker';
import type { NewSessionManagedMachineDraftModel } from '../hooks/newSessionScreenModelTypes';
import { DOCKED_BAND_RAMP_HEIGHT } from './dockedBandGeometry';

const SIMPLE_NEW_SESSION_MIN_TOP_GAP = 8;


export type NewSessionSimplePanelProps = Readonly<{
    popoverBoundaryRef: React.RefObject<View | null>;
    headerHeight: number;
    safeAreaTop: number;
    safeAreaBottom: number;
    newSessionTopPadding: number;
    newSessionSidePadding: number;
    newSessionBottomPadding: number;
    shouldBottomAnchor?: boolean;
    containerStyle: ViewStyle;
    promptStore: NewSessionPromptStore;
    composerDocument?: NewSessionComposerDocument;
    composerReferenceHost?: React.ComponentProps<typeof AgentInput>['composerReferenceHost'];
    composerFileScope?: React.ComponentProps<typeof AgentInput>['composerFileScope'];
    setSessionPrompt: (v: string) => void;
    handleCreateSession: (opts?: HandleCreateSessionOptions) => void;
    requestMachineForSend?: () => void;
    automationSubmit?: NewSessionAutomationSubmit;
    automationStatus?: Omit<NewSessionAutomationStatusLineProps, 'onRetry'>;
    newSessionAfterSendMode?: React.ComponentProps<typeof AgentInput>['newSessionAfterSendMode'];
    /**
     * Registers this panel's Send as the one submission owner a Temporary
     * computer replacement uses. Returns its own unregistration.
     */
    registerTemporaryComputerReplacementLaunch?: (send: () => void) => () => void;
    canCreate: boolean;
    isCreating: boolean;
    pendingLaunchAttempt?: NewSessionLaunchAttempt | null;
    /**
     * What the compact pending card says while it is the active launch
     * presentation (null otherwise), resolved once by `resolveNewSessionLaunchPresentation`. This layout places
     * the card; it never re-decides, which is how a Temporary-computer request
     * used to end up with a pending card behind its own blocking surface.
     */
    launchPendingPreviewText?: string | null;
    providerLaunchError?: ProviderErrorV1 | null;
    retryProviderLaunch?: () => void;
    launchApproval?: NewSessionLaunchApprovalNoticeState | null;
    /** Canonical selected Team/account disclosure for the existing Send/Run inline review. */
    creationReviewSummary?: string | null;
    /** The requester's own folders on someone else's machine (MEMBER-WORKSPACE): read state and its hint. */
    requesterIsolation?: ReturnType<typeof import('@/hooks/machine/useMachineOwnIsolationStatus').useMachineOwnIsolationStatus>;
    sessionIsolation?: import('../hooks/newSessionScreenModelTypes').NewSessionScreenModel['sessionIsolation'];
    emptyAutocompleteKinds: React.ComponentProps<typeof AgentInput>['autocompleteKinds'];
    emptyAutocompleteSuggestions: React.ComponentProps<typeof AgentInput>['autocompleteSuggestions'];
    sessionPromptInputMaxHeight?: number;
    submitAccessibilityLabel?: React.ComponentProps<typeof AgentInput>['submitAccessibilityLabel'];
    agentInputExtraActionChips?: React.ComponentProps<typeof AgentInput>['extraActionChips'];
    /** Removable "continue from this Session" chip and its attachment row. */
    sourceContextPresentation?: AgentInputExtraActionPresentation | null;
    agentType: React.ComponentProps<typeof AgentInput>['agentType'];
    agentLabel?: React.ComponentProps<typeof AgentInput>['agentLabel'];
    /** Nobody chose an Agent and the default one is still being read: the chip waits instead of naming one. */
    agentPending?: boolean;
    handleAgentClick: React.ComponentProps<typeof AgentInput>['onAgentClick'];
    agentPickerTitle?: React.ComponentProps<typeof AgentInput>['agentPickerTitle'];
    agentPickerOptions?: React.ComponentProps<typeof AgentInput>['agentPickerOptions'];
    agentPickerSelectedOptionId?: React.ComponentProps<typeof AgentInput>['agentPickerSelectedOptionId'];
    onAgentPickerSelect?: React.ComponentProps<typeof AgentInput>['onAgentPickerSelect'];
    agentPickerApplyLabel?: React.ComponentProps<typeof AgentInput>['agentPickerApplyLabel'];
    agentPickerProbe?: React.ComponentProps<typeof AgentInput>['agentPickerProbe'];
    onAgentPickerVisibilityChange?: React.ComponentProps<typeof AgentInput>['onAgentPickerVisibilityChange'];
    permissionMode: React.ComponentProps<typeof AgentInput>['permissionMode'];
    nativeSandbox?: React.ComponentProps<typeof AgentInput>['nativeSandbox'];
    permissionModeLock?: OrganizationPolicyLock | null;
    /** The source word for an inherited permission mode, shown on the picker's selected row only. */
    permissionModeAttribution?: string | null;
    approvalInvolvement?: ApprovalInvolvementControl;
    chosenForStart?: AgentInputChosenForStart;
    allowedPermissionModes?: React.ComponentProps<typeof AgentInput>['allowedPermissionModes'];
    handlePermissionModeChange: React.ComponentProps<typeof AgentInput>['onPermissionModeChange'];
    modelMode: React.ComponentProps<typeof AgentInput>['modelMode'];
    setModelMode: React.ComponentProps<typeof AgentInput>['onModelModeChange'];
    modelOptions: ReadonlyArray<{ value: string; label: string; description: string }>;
    modelOptionsProbe?: React.ComponentProps<typeof AgentInput>['modelOptionsOverrideProbe'];
    /** Full-ref inputs for the canonical model picker in a host-bound creation surface. */
    modelPickerProps?: React.ComponentProps<typeof SessionModelPicker>;
    modelPickerPresentation?: React.ComponentProps<typeof AgentInput>['modelPickerPresentation'];
    modelContentOverride?: React.ComponentProps<typeof AgentInput>['modelContentOverride'];
    acpSessionModeOptions?: ReadonlyArray<Readonly<{ id: string; name: string; description?: string }>>;
    acpSessionModeProbe?: React.ComponentProps<typeof AgentInput>['acpSessionModeOptionsOverrideProbe'];
    acpSessionModeId?: string | null;
    setAcpSessionModeId?: (modeId: string | null) => void;
    acpConfigOptions?: React.ComponentProps<typeof AgentInput>['acpConfigOptionsOverride'];
    acpModelConfigOptionId?: React.ComponentProps<typeof AgentInput>['acpModelConfigOptionIdOverride'];
    acpConfigOptionsProbe?: React.ComponentProps<typeof AgentInput>['acpConfigOptionsOverrideProbe'];
    acpConfigOptionOverrides?: AcpConfigOptionOverridesV1 | null;
    setAcpConfigOptionOverride?: (configId: string, value: string) => void;
    connectionStatus: React.ComponentProps<typeof AgentInput>['connectionStatus'];
    statusBadges?: React.ComponentProps<typeof AgentInput>['statusBadges'];
    composerTopContent?: React.ReactNode;
    /**
     * A draft's own header above the card (a Bot draft's name line). It is handed the card's trailing actions and
     * draws them on its title line, so the status row keeps only real status (`NewSessionComposerCard` decides).
     */
    renderComposerHeader?: (trailingActions: React.ReactNode) => React.ReactNode;
    composerPickerRequest?: Readonly<{ kind: 'model' | 'folder' | 'machine'; key: string }>
        | (Readonly<{ kind: 'chip' }> & NonNullable<React.ComponentProps<typeof AgentInput>['openActionChipRequest']>);
    /** A seeded draft's first screen (its intro), above the composer: in the composer column when centred, in the page when bottom-anchored. */
    intro?: React.ReactNode;
    /** What the empty composer asks for; defaults to the ordinary session prompt. */
    inputPlaceholder?: string;
    /** What this draft still needs, along the top of its card (a Bot made from a template). */
    composerCardNotice?: React.ReactNode;
    /** The Session starts first and the message follows it, so a failed delivery keeps the words and files here. */
    firstMessageRequiresSession?: boolean;
    /** Below the composer card (a seeded draft's provenance footnote). */
    composerBottomContent?: React.ReactNode;
    statusTrailingActions?: React.ComponentProps<typeof AgentInput>['statusTrailingActions'];
    trailingActionMenuActions?: React.ComponentProps<typeof AgentInput>['trailingActionMenuActions'];
    /** `null`: the Home has no machine yet, and the chip asks where to run ("Run on…"). */
    machineName: string | null | undefined;
    machinePopover?: React.ComponentProps<typeof AgentInput>['machinePopover'];
    onChooseWorkflowMachine?: (machineId: string) => void;
    selectedPath: string;
    onChangeDirectory?: (directory: string) => void | Promise<boolean>;
    pathPopover?: React.ComponentProps<typeof AgentInput>['pathPopover'];
    /** The one folder chip's state (folder, no folder, loading, machine unavailable). */
    folderChipState?: React.ComponentProps<typeof AgentInput>['folderChipState'];
    onRemoveFolder?: () => void;
    showResumePicker: boolean;
    resumeSessionId: string | null;
    resumePopover?: React.ComponentProps<typeof AgentInput>['resumePopover'];
    isResumeSupportChecking: boolean;
    selectedProfileId: string | null;
    selectedMachineId?: string | null;
    /** New's Workflow continuation consumes the same reviewed managed creation draft. */
    managedMachineDraft?: NewSessionManagedMachineDraftModel;
    /** The one-off machine this draft is creating, drawn directly above the composer. */
    managedRun?: import('@/components/sessions/pending/ManagedRunTranscriptSurface').ManagedRunPresentation | null;
    isTemporaryComputer?: boolean;
    selectedMachineHomeDir?: string | null;
    startAsLabel?: string;
    profilePopover?: React.ComponentProps<typeof AgentInput>['profilePopover'];
    targetServerId?: string | null;
    attachmentFlowId?: string | null;
}>;

/**
 * The floating composer's ground on web: the shared modal scrim over the whole window, at the
 * floating glass frost, so the composer, its status line and its actions sit directly on the
 * frosted page with no card around them. Phone layouts use the shared short band instead. Pressing outside closes.
 *
 * Where New session shows the background, the frost also carries it softly (owner, 2026-10-29): the
 * picture its atmosphere frame already holds (its thumbnail when it has one), or a planet-colour glow when
 * the planet is the source. Solid glass and Reduce Transparency keep the plain scrim.
 */
function NewSessionWebFloatingBackdrop(props: Readonly<{ onPress: (() => void) | undefined }>): React.ReactElement {
    const { theme } = useUnistyles();
    const { blurEnabled } = useGlassBlurSetting();
    const strength = useSetting('newSessionBackdropStrengthV1');
    const backdrop = useAtmosphereBandBoundary()?.backdrop ?? null;
    const scrimStyle = createModalScrimWebStyle({
        overlay: theme.colors.overlay as unknown as { scrim: string; scrimWizard?: string; scrimStrong?: string },
        enableBlur: blurEnabled,
        frost: 'floating',
        strength,
    }) as unknown as ViewStyle;
    const picture = useFloatingBackdropPicture(backdrop);
    return (
        <Pressable
            testID="new-session-scrim"
            accessible={false}
            onPress={props.onPress}
            style={[RNStyleSheet.absoluteFill, scrimStyle]}
        >
            {picture ? (
                <View
                    testID="new-session-scrim-picture"
                    pointerEvents="none"
                    style={createFloatingBackdropPictureWebStyle(picture, strength) as unknown as ViewStyle}
                />
            ) : null}
        </Pressable>
    );
}

/** The frame already owns the picture; phone Modal and Docked consume one band on every platform. */
function NewSessionFloatingBand(props: Readonly<{ progress: SharedValue<number>; sidePadding: number; bottomReach: number }>) {
    const strength = useSetting('newSessionBackdropStrengthV1');
    const picture = useFloatingBackdropPicture(useAtmosphereBandBoundary()?.backdrop ?? null);
    return <ScrimBand shown progress={props.progress} strength={strength} picture={picture}
        rampHeight={DOCKED_BAND_RAMP_HEIGHT}
        reach={{ right: props.sidePadding, bottom: props.bottomReach }} testID="new-session-scrim" />;
}

export function NewSessionSimplePanel(props: NewSessionSimplePanelProps): React.ReactElement {
    const isMobileLayout = useIsMobileLayoutWidth();
    const shouldBottomAnchor =
        props.shouldBottomAnchor ?? (Platform.OS !== 'web' || isMobileLayout);
    const minimumTopGap = shouldBottomAnchor ? Math.min(props.newSessionTopPadding, SIMPLE_NEW_SESSION_MIN_TOP_GAP) : 0;

    // This screen is presented as a transparent modal, so it owns its own ground, its own entrance
    // and its own dismissal (web included, owner 2026-10-18).
    const prefersFloatingComposer = useNewSessionFloatingComposer();
    const [workflowSelected, setWorkflowSelected] = React.useState(false);
    const isFloatingComposer = prefersFloatingComposer && !workflowSelected;
    const router = useRouter();
    const navigation = useNavigation();
    const entrance = useFloatingComposerEntrance(isFloatingComposer);
    // Guards against a second dismiss landing while the first is still running.
    const isDismissingRef = React.useRef(false);
    const [isDismissing, setIsDismissing] = React.useState(false);

    // A tap on the empty region above a non-floating composer lowers the keyboard alone.

    // Dismissal is deliberately NOT `dismissKeyboard()` + a fade. Dismissing the keyboard here
    // retracts it over its own ~250ms, and the keyboard seat drags the whole composer — including
    // the scrim — down with it. Translating three stacked masked blur layers forces an offscreen
    // re-composite every frame, and that is what tore the frost into horizontal bands on the way
    // out. The keyboard goes down anyway when the input unmounts.
    const handleDismissScreen = React.useCallback(() => {
        if (isDismissingRef.current) return;
        isDismissingRef.current = true;
        setIsDismissing(true);

        const leave = () => {
            // `navigation` matters: without it `safeRouterBack` cannot use `navigation.goBack()` and
            // falls through to `router.back()`, which does not reliably settle a modal-stack
            // dismissal. The header close button this replaced always passed it, and dropping it is
            // what left `/new` lingering in the navigation state — so the next `push('/new')` was
            // deduped against a route that had not finished leaving, and the press did nothing.
            safeRouterBack({ router, navigation, fallbackHref: '/' });
            // AFTER the pop, never before: retracting the keyboard while this screen is still
            // mounted drags the composer — and the scrim's blur layers — down its curve.
            dismissKeyboard();
        };
        entrance.leave(leave);
    }, [entrance.leave, navigation, router]);

    const isWebFloatingComposer = isFloatingComposer && Platform.OS === 'web';
    // Where the floating card rests above the window's foot. On web its frost covers the window, so its
    // own side margin. A native modal is presented over the app's bar and home indicator, which stay
    // visible through the band: the card clears them by the gap the Docked card keeps.
    const { theme } = useUnistyles();
    const bottomChrome = useSessionCockpitBottomChromeHeight();
    const floatingRestingGap = Platform.OS === 'web' ? props.newSessionSidePadding
        : Math.max(props.newSessionSidePadding, bottomChrome + theme.space.s8, props.safeAreaBottom + theme.space.s8);
    const floatingRestingOffset = Math.max(0, floatingRestingGap - props.newSessionBottomPadding);
    // The modal contract on a keyboard: Escape closes the floating composer (the draft is kept).
    // It is a modal layer like `BaseModal`'s; the composer's popovers and suggestions are scoped
    // under it (`EscapeLayerProvider` below), so they consume Escape first.
    const escapeLayer = useEscapeLayer({
        enabled: isFloatingComposer && !props.isCreating,
        priority: ESCAPE_LAYER_PRIORITIES.modal,
        allowEditableTarget: true,
        onEscape: () => {
            handleDismissScreen();
            return true;
        },
    });

    const composerReservedHeight = props.newSessionBottomPadding
        + (shouldBottomAnchor
            // The floating composer is bottom-anchored but still runs under the status bar: without
            // reserving it a long draft grows up through it. Its status row (leave, keyboard) is the
            // composer's own, measured and kept inside this room by `AgentInput`.
            ? (isFloatingComposer ? props.safeAreaTop : 0)
            : props.safeAreaTop + props.newSessionTopPadding);
    // A centred desktop composer closes from its frosted ground and Escape; its way out belongs to the
    // bottom-anchored (touch) composition, as the quiet icons of the status row the card already draws.
    const cardPanelProps = isFloatingComposer && shouldBottomAnchor
        ? {
            ...props,
            statusTrailingActions: (
                <>
                    {props.statusTrailingActions}
                    <NewSessionComposerCloseButton onPress={handleDismissScreen} />
                </>
            ),
        }
        : props;
    // A bottom-anchored composer leaves the screen above it to the card; a centred desktop composer
    // has no such region (its content area is zero-height), so there the card sits in the composer
    // column, directly above the composer, and can never cover it.
    const pendingLaunchPreview = props.launchPendingPreviewText != null && props.pendingLaunchAttempt != null ? (
        <View
            style={{
                width: '100%',
                alignSelf: 'stretch',
                paddingHorizontal: props.newSessionSidePadding,
                paddingBottom: 8,
            }}
        >
            <View style={{ maxWidth: layout.maxWidth, width: '100%', alignSelf: 'center' }}>
                <NewSessionLaunchPendingPreview launchAttempt={props.pendingLaunchAttempt} statusText={props.launchPendingPreviewText} />
            </View>
        </View>
    ) : null;
    const shellStyle = [
        props.containerStyle,
        ...(shouldBottomAnchor
            ? [
                {
                    justifyContent: 'flex-end' as const,
                    paddingTop: 0,
                },
            ]
            : [
                {
                    // A desktop floating composer sits in the middle of the frosted window, where
                    // the route card used to.
                    justifyContent: isWebFloatingComposer ? 'center' as const : 'flex-start' as const,
                    paddingTop: 0,
                },
            ]),
        // The WHOLE modal stops hit-testing the instant dismissal starts, not just the backdrop.
        // This screen is a presented view controller whose root covers the display, so every view
        // inside it claims a touch while it is still mounted, and the exit animation keeps it
        // mounted after the card has visually gone. Disarming only the backdrop left the rest of
        // that surface swallowing the first press on the tab bar underneath.
        isFloatingComposer && isDismissing ? { pointerEvents: 'none' as const } : null,
        // On web the scaffold spans the window above the frosted backdrop: only its content takes
        // presses, so a press beside the composer reaches the backdrop and closes.
        isWebFloatingComposer && !isDismissing ? { pointerEvents: 'box-none' as const } : null,
    ];
    return (
        <EscapeLayerProvider layer={escapeLayer}>
        {isWebFloatingComposer ? shouldBottomAnchor ? (
            <Pressable testID="new-session-backdrop-dismiss" accessible={false}
                onPress={props.isCreating ? undefined : handleDismissScreen} style={RNStyleSheet.absoluteFill} />
        ) : (
            <NewSessionWebFloatingBackdrop onPress={props.isCreating ? undefined : handleDismissScreen} />
        ) : null}
        <ComposerKeyboardScaffold
            testID="new-session-keyboard-host"
            mode="newSession"
            contentTestID="new-session-keyboard-content"
            composerTestID="new-session-composer-keyboard-host"
            // `useHeaderHeight()` is a platform constant, not a measurement, so it still reports a
            // header the floating presentation does not draw. Left as-is it subtracts ~44pt of
            // phantom chrome from the keyboard layout's bootstrap viewport.
            headerHeight={isFloatingComposer ? 0 : props.headerHeight}
            // The scaffold resolves the composer's resting offset as max(keyboardHeight,
            // safeAreaBottom). A floating card rests at its own gap (above). The composer wrapper
            // already pads `newSessionBottomPadding` below the card, so only the remainder belongs
            // here. With the keyboard up the card rides it at that padding, so no bar is cleared twice.
            safeAreaBottom={isFloatingComposer
                ? floatingRestingOffset
                : props.safeAreaBottom}
            style={shellStyle}
            contentStyle={
                shouldBottomAnchor
                    ? undefined
                    : {
                        flexBasis: 0,
                        flexGrow: 0,
                    }
            }
            surface={isFloatingComposer ? 'transparent' : undefined}
            composer={(
                <PopoverBoundaryProvider boundaryRef={props.popoverBoundaryRef}>
                    <Animated.View
                        onLayout={entrance.onComposerLayout}
                        style={[
                            {
                                width: '100%',
                                alignSelf: 'center',
                            },
                            // The entrance lives on this view, NOT on the scaffold's composer
                            // wrapper: that wrapper carries the keyboard seat (translateY =
                            // -bottomInset, written by the keyboard worklets), and the two
                            // transforms must compose rather than compete for one style.
                            isFloatingComposer ? entrance.style : null,
                        ]}
                    >
                        {/*
                          * The scrim shares the card's padded wrapper.
                          * Its reach starts at that wrapper's foot, not the card's visible edge.
                          */}
                        <View>
                        {shouldBottomAnchor ? null : props.intro}
                        {shouldBottomAnchor ? null : pendingLaunchPreview}
                        {isFloatingComposer && (!isWebFloatingComposer || shouldBottomAnchor) ? (
                            <NewSessionFloatingBand progress={entrance.enterProgress} sidePadding={props.newSessionSidePadding}
                                bottomReach={Platform.OS === 'web' ? OVERLAY_SCRIM_BOTTOM_EXTENSION : floatingRestingOffset - bottomChrome} />
                        ) : null}
                        <NewSessionComposerCard
                            panelProps={cardPanelProps}
                            layout="screen"
                            reservedHeight={composerReservedHeight}
                            onWorkflowSelectionChange={setWorkflowSelected}
                        />
                        </View>
                    </Animated.View>
                </PopoverBoundaryProvider>
            )}
        >
            <View
                ref={props.popoverBoundaryRef}
                style={{
                    flex: 1,
                    width: '100%',
                    justifyContent: shouldBottomAnchor ? 'flex-end' : 'flex-start',
                }}
            >
                {shouldBottomAnchor ? (
                    // In the floating presentation this region IS the visible backdrop, so tapping
                    // it closes the composer — the modal contract, and the only dismiss target on
                    // Android, where a transparent presentation catches nothing by default. The
                    // draft survives: losing focus flushes any pending persist. While a launch is
                    // in flight this region hosts the pending preview instead, and a stray tap must
                    // not throw away the feedback the user is waiting on.
                    <Pressable
                        accessible={false}
                        style={{ flex: 1, width: '100%', minHeight: minimumTopGap }}
                        onPress={isFloatingComposer && !props.isCreating ? handleDismissScreen : dismissKeyboard}
                    />
                ) : null}
                {shouldBottomAnchor ? props.intro : null}
                {shouldBottomAnchor ? pendingLaunchPreview : null}
            </View>
        </ComposerKeyboardScaffold>
        </EscapeLayerProvider>
    );
}
