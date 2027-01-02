import { COMPUTER_RECORDING_ACTION_IDS_V1 as recordingIds, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { VoiceWatchSummary } from '@happier-dev/protocol/actions/voiceConversationActionFamily';
import { presentBrowserRecordingActionFailure, presentRecordingStopOutcome } from '@/components/browser/recording/recordingActions';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { createComputerControlClient, getComputerSessionProjection, type ComputerOutcome, type ComputerSourceRetirementReason } from '@/sync/domains/computer/computerControlClient';
import { isRunningComputerRecording, readAnsweredComputerRecording } from '@/sync/domains/computer/computerRecording';
import { projectComputerCopresence } from '@/sync/domains/computer/presence';
import { readPrivateEntryMediaSignal, subscribeToPrivateEntry } from '@/components/ui/forms/privateEntry';
import type { DirectedVoicePlaybackControl } from '@/voice/runtime/input/resolveBackchannelDecision';
import type { VoiceAgentSpokenPicture } from '@/voice/agent/types';
import { prepareVoicePicture } from './prepareVoicePicture';
import { readVoiceVisualPreferences } from './readVoiceVisualPreferences';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { subscribeRegisteredBrowserViews } from '@/sync/domains/browser/actions/runtimeControlRegistry';
import { readOpenBrowserDrawing } from '@/sync/domains/browser/context/runtimeAnnotationRegistry';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { VoiceBrowserAutomationOperandsV1 } from '@happier-dev/protocol/browser/automation/v1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { randomUUID } from '@/platform/randomUUID';
import type { ComputerRecordingSessionV1 } from '@happier-dev/protocol/computer/recording';
import type { ComputerActionResultV1, ComputerControlStatusResponseV1 } from '@happier-dev/protocol/computer/v1';
import type { ImageMarksDocumentV1, ImageMarksImageV1, ImagePointV1 } from '@happier-dev/protocol/sessions/media/imageMarksV1';
import { getVoiceActionToolName, VOICE_ACTION_EXECUTE_TOOL_NAME, VOICE_ACTION_FUNCTION_NAME } from '@happier-dev/protocol/voice/actions';
import {
    connectDesktopNativeOverlayPort,
    createDesktopNativeOverlayPort,
    invokeDesktopNativeOverlay,
} from '@/utils/platform/desktopNativeOverlay';

import type {
    DesktopOverlayInvoke,
    DesktopOverlayOwnerPort,
    DesktopOverlayPort,
    VoiceVisualFeatureHost,
    VoiceVisualFeatureModule,
    VoiceVisualBrowserPictures,
    VoiceVisualComputerBinding,
    VoiceVisualBrowserActionDispatch,
    VoiceVisualBrowserCall,
    VoiceVisualGuidancePresentationResult,
    VoiceVisualGuidancePresentationSource,
    VoiceVisualGuidanceRenderer,
    VoiceVisualGuidanceResult,
    VoiceVisualGuidanceSource,
    VoiceVisualOverlayPresentation,
    VoiceMediaImagePart,
    VoiceVisualMediaResult,
    VoiceVisualMediaSource,
    MountedVoiceVisualTurn,
    MountedVoiceVisualTurnPorts,
    VoiceVisualSelection,
    VoiceVisualBrowserCondition,
    VoiceVisualComputerFrameSubscription,
    VoiceVisualComputerWatchSource,
    VoiceVisualRunWatchResult,
    VoiceVisualWatchState,
} from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

import { presentVoiceCard } from '@/components/voice/presence/voiceCompanionSectionReveal';
import type { ComputerWatchStream } from '@/components/computer/ComputerScreenStreamScope';
import { getStorage } from '@/sync/domains/state/storageStore';
import { readVoicePrivacySettings } from '@/sync/domains/settings/readVoicePrivacySettings';
import { t } from '@/text';
import { selectVoiceCanApproveRequests } from '@/voice/context/voiceContextPrefs';
import { isVoiceShareUseApprovalId, VOICE_SHARE_USE_APPROVAL_PREFIX, type VoiceSpokenDecisionLedger } from '@/sync/ops/actions/voiceActionApprovalAuthority';
import { readVoiceSpokenReplies } from '@/voice/settings/spokenReplies';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { VoiceRunWatchState } from './resolveVoiceRunWatchMessage';
import { createVoiceWaitingRequests, settleAskedAction, type AskVoiceApproval, type VoiceWaitingRequests } from './voiceWaitingRequest';
import { continueVoiceVisualTurnWithShareUse } from './voiceVisualTurn';
import { createVoiceBrowserWork, type VoiceBrowserActionResult, type VoiceBrowserWork, type VoiceBrowserWorkCall } from './voiceBrowserWork';
import { resolveOpenRequestOutcome } from '@/voice/context/spokenActionOutcome';

export type {
    VoiceVisualAccess,
    VoiceVisualBrowserCall,
    VoiceVisualBrowserPickerInput,
    VoiceVisualComputerBinding,
    VoiceVisualFeatureModule,
    VoiceVisualSelection,
} from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

const executeSharedComputerAction = createFrontDoorActionExecute();

function readComputerHolder(status: ComputerControlStatusResponseV1 | null): 'person' | 'stopping' | null {
    switch (projectComputerCopresence({ status, stopRequested: false }).kind) {
        case 'stopping': return 'stopping';
        case 'human':
        case 'unconfirmed': return 'person';
        default: return null;
    }
}

function buildPictureDrawingGuidance(captureRef?: string): string {
    const tool = getVoiceActionToolName(getActionSpec('media.annotation.apply'));
    const target = { kind: 'capture', captureRef: captureRef ?? '<current capture ID>' };
    return [
        `Use ${tool} when asked for a mark or to locate something in the picture. When asked where something is, point to it. For other questions, answer in words and leave the picture unchanged. Use target ${JSON.stringify(target)}.`,
        'Use the current capture ID and estimate the position from the picture. X goes from 0 at the left to 1000 at the right. Y goes from 0 at the top to 1000 at the bottom. Put the arrow tip at the target.',
        'To draw or move, each entry in operations has exactly two keys: kind and mark. Draw with {"kind":"mark.add","mark":{…}} (use ellipse for a circle). Move with {"kind":"mark.update","mark":{"id":"<existing mark ID>",…}} and keep the whole mark and its kind. Remove with {"kind":"mark.remove","id":"…"}. If the person doesn’t say which, remove only the newest.',
    ].join('\n');
}

const nativeSharedActionGuidance = `Use ${VOICE_ACTION_FUNCTION_NAME}, with the listed Action id in t and its input object in args.`;

/** What the Voice schema of one Browser Action admitted. A page Action has a payload and a deadline; a view Action has its own fields. */
type VoiceBrowserOperands = Readonly<Record<string, unknown>> & Partial<VoiceBrowserAutomationOperandsV1>;
type BrowserObservation = Pick<VoiceVisualBrowserCall, 'observedNavigationGeneration' | 'onPageChanged'>;

/** One watched Session or Run, with the Run's Session address when it belongs to one. */
type VoiceWatchSubject =
    | Readonly<{ address: SessionAddress; runId?: undefined; runTitle?: undefined }>
    | Readonly<{ address?: SessionAddress; runId: string; runTitle?: string }>;

type RegisteredVoiceVisualFeature = Omit<VoiceVisualFeatureModule,
    'showDesktopGuidance'
> & Readonly<{
    bindMountedBrowserTools(selection: VoiceVisualSelection | null, execute: VoiceVisualBrowserActionDispatch<ActionExecuteResult>,
        observation?: BrowserObservation):
        (id: string, input: unknown, requestId: string, signal?: AbortSignal, stopSignal?: AbortSignal) => Promise<VoiceBrowserActionResult>;
    /** The requests of this call that wait for the person's own tap. */
    waitingRequests: VoiceWaitingRequests;
    offerShareUse(selection: VoiceVisualSelection | VoiceVisualComputerBinding, request: Readonly<{
        actionId: ActionId;
        input: unknown;
        ledger: VoiceSpokenDecisionLedger;
        signal?: AbortSignal;
        stopSignal?: AbortSignal;
    }>): Promise<VoiceBrowserActionResult> | null;
    /** What Voice is doing in the shared tab: steps, a hold, the reviewed draft and what the page showed after Send. */
    browserWork: VoiceBrowserWork;
    canStopSharedWork(): boolean;
    controlSharedWork(
        control: Exclude<DirectedVoicePlaybackControl, 'hang_up' | 'stop_speaking'>,
        options?: Readonly<{ continueOnlyIfHeld: boolean }>,
    ): Promise<boolean | void>;
    readWatches(): VoiceWatchSummary[];
    stopWatch(id: string): boolean;
    stopWatching(selection?: VoiceVisualComputerBinding | VoiceVisualSelection): void;
    stopSharing(selection?: VoiceVisualComputerBinding | VoiceVisualSelection): void;
    /** What the Machine answered to Voice's own input. */
    publishComputerControlResult(selection: VoiceVisualComputerBinding, outcome: ComputerOutcome<ComputerActionResultV1>): void;
    /** The computer ended this share. A window that closed by itself is said to the person until the next turn or share. */
    retireComputerShare(selection: VoiceVisualComputerBinding, reason?: ComputerSourceRetirementReason): void;
    readComputerWindowClosed(): boolean;
    /** Who works the shared window: the person while the computer says they have it; Voice, after its own step in this turn. */
    readComputerActor(selection: VoiceVisualComputerBinding): 'voice' | 'person' | 'stopping' | null;
    subscribeComputerActor(selection: VoiceVisualComputerBinding, listener: () => void): () => void;
    readComputerControlResult(selection: VoiceVisualComputerBinding): ComputerOutcome<ComputerActionResultV1> | null;
    subscribeComputerControlResult(listener: () => void): () => void;
    /** Follows the recording Voice started: the card and an open viewer show it, and it stops when this share or its requested length ends. */
    followComputerRecording(selection: VoiceVisualComputerBinding, answer: unknown, durationMs?: unknown): void;
    /** What an open viewer's own Record, Stop or Discard answered. */
    publishComputerRecording(recording: ComputerRecordingSessionV1): void;
    readComputerRecording(selection?: VoiceVisualComputerBinding | null): ComputerRecordingSessionV1 | null;
    /** The person's own Stop, also pressed for them once nobody is left who asked for this recording. */
    stopComputerRecording(selection: VoiceVisualComputerBinding, recording: ComputerRecordingSessionV1): Promise<void>;
    joinComputerRecordingStop(selection: VoiceVisualComputerBinding, recording: ComputerRecordingSessionV1,
        dispatch: () => Promise<ActionExecuteResult>): Promise<ActionExecuteResult>;
    browserWatch: Readonly<{
        read(selection: VoiceVisualSelection): VoiceVisualWatchState | null;
        isActive(selection: VoiceVisualSelection): boolean;
        subscribe(listener: () => void): () => void;
        readSpoken(): boolean;
        start(selection: VoiceVisualSelection, input: VoiceBrowserAutomationOperandsV1, requestId: string,
            execute: VoiceVisualBrowserActionDispatch<ActionExecuteResult>): void;
        startShared(locator: string, continuing: boolean): Promise<string | null>;
    }>;
    runWatch: Readonly<{
        read(runKey?: string): VoiceRunWatchState | null;
        subscribe(listener: () => void): () => void;
        /** Voice says the current result aloud, so a screen reader doesn't repeat it. */
        readSpoken(): boolean;
        /** The subject's Session address identifies which general notices this watch replaces. */
        start(runKey: string, wait: (signal: AbortSignal) => Promise<VoiceVisualRunWatchResult>, about?: VoiceWatchSubject): void;
        stop(runKey: string): void;
    }>;
    /** Watch the marked region or the whole picture. The viewer button uses the observation preference. */
    regionWatch: Readonly<{
        read(binding?: VoiceVisualComputerBinding): RegionWatchState | null;
        readStream(binding?: VoiceVisualComputerBinding): ComputerWatchStream | null;
        subscribe(listener: () => void): () => void;
        start(binding: VoiceVisualComputerBinding,
            frames: VoiceVisualComputerFrameSubscription,
            stream?: ComputerWatchStream, continuing?: boolean): Promise<string | null>;
        /** Voice handles the current result, so a screen reader doesn't repeat it. */
        readSpoken(): boolean;
        /** The viewer of this share supplies the frames for both Watch entry points. */
        offer(binding: VoiceVisualComputerBinding, open: () => ComputerRegionWatchFeed | null): void;
        startOffered(binding: VoiceVisualComputerBinding): Promise<string | null>;
        /** Start watching the current share: what the person marked there, else all of it. A code says why it could not. */
        startShared(continuing?: boolean): Promise<string | null>;
    }>;
    /** What Voice may look at now. It says so too when that is nothing, so a missing window, picture or clip is never a guess. */
    readSharedContext(mode?: 'text_only'): string;
    readAccountScope: VoiceVisualFeatureHost['readAccountScope'];
    recordComputerPoint(binding: VoiceVisualComputerBinding, pictureKey: string, point: ImagePointV1): boolean;
    subscribeSharedContext(listener: () => void): () => void;
    /** The picture a turn may carry, typed or spoken: only what is shared now, under the person's Visual observation choice. */
    readSharedObservation(label: string, delivery?: SharedPictureDelivery): SharedVoiceObservation | null;
    readMarkedBrowserObservation(selection: VoiceVisualSelection): SharedVoiceObservation | null;
    prepareSharedSpokenTurn(
        turnId: string, destination: string, signal: AbortSignal, requireDisclosedDestination?: boolean, reason?: 'reconnect',
    ):
        Promise<VoiceVisualMediaResult<VoiceAgentSpokenPicture & Readonly<{ source: SharedVoiceObservation }>> | null>;
    readHeldComputerObservation(
        label: string,
        capture?: (selection: VoiceVisualComputerBinding, signal: AbortSignal) => Promise<boolean>,
        requireMarks?: boolean,
        addressed?: Readonly<{ selection: VoiceVisualComputerBinding; captureId: string }>,
        delivery?: SharedPictureDelivery,
        once?: boolean,
    ): SharedVoiceObservation | null;
    showDesktopGuidance(source: VoiceVisualGuidancePresentationSource, presentation: VoiceVisualOverlayPresentation):
        Promise<VoiceVisualGuidancePresentationResult>;
    showComputerDesktopGuidance(binding: VoiceVisualComputerBinding, picture: ComputerGuidancePicturePort, signal: AbortSignal):
        Promise<VoiceVisualGuidancePresentationResult>;
}>;

type SharedVoiceObservation = VoiceVisualMediaSource & Readonly<{ didSendImage?(): void }>;
type SharedPictureDelivery = 'session_attachment' | 'local_voice' | 'reconnect';

function readSharedBrowserDraft(selection: VoiceVisualSelection) {
    return readOpenBrowserDrawing({ ...selection.target, scope: selection.accountScope });
}

function readSharedBrowserObservation(
    selection: VoiceVisualSelection, label: string, snapshot: boolean,
    readPictureConcealment: OptionalVoiceVisualModule['readComputerPictureConcealment'],
    sentDrawings?: WeakSet<object>,
    delivery?: SharedPictureDelivery,
    held?: VoiceVisualBrowserPictures | null,
): SharedVoiceObservation | null {
    const { accountScope, machineId, signal: shareSignal } = selection;
    const privateEntry = readPrivateEntryMediaSignal();
    const draft = readSharedBrowserDraft(selection);
    const concealment = draft && readPictureConcealment(draft.document);
    const localVoice = delivery === 'local_voice';
    const sessionAttachment = delivery === 'session_attachment';
    const flatten = sessionAttachment || concealment === 'blur' || (localVoice && !!concealment);
    const sentToConnection = delivery === 'reconnect' ? undefined : sentDrawings;
    // A drawing goes once, then the live page. A covered one never gives way to it, so it goes with every question.
    const marked = draft && (draft.document.crop || draft.document.marks.length)
        && ((snapshot && concealment) || !sentToConnection?.has(draft.document)) ? draft : null;
    const heldGuidance = draft && held?.readGuidance(draft);
    const guidance = heldGuidance && (marked || !sentToConnection?.has(heldGuidance)) ? heldGuidance : null;
    if (!marked && !guidance && (!snapshot || concealment)) return null;
    let isCapturedPageCurrent: (() => boolean) | undefined;
    const isCurrent = () => !privateEntry.aborted && !shareSignal.aborted
        && (isCapturedPageCurrent?.() ?? true)
        && (readSharedBrowserDraft(selection)?.document ?? null) === (draft?.document ?? null)
        && (!guidance || (!!draft && held?.readGuidance(draft) === guidance));
    async function preparePicture(
        image: VoiceMediaImagePart, size: ImageMarksImageV1, navigation: number, signal: AbortSignal, sourceUri?: string,
    ) {
        const picture = await prepareVoicePicture(image);
        if (signal.aborted || !isCurrent()) return null;
        // The person sees the page's own pixels. Voice counts in thousandths, so a smaller encoding names the same places.
        const target = guidance?.picture ?? { id: randomUUID(), image: size,
            uri: sourceUri ?? `data:${image.mimeType};base64,${encodeBase64(image.bytes)}` };
        return held?.present(target, navigation) ? { ...picture, captureId: target.id } : picture;
    }
    return {
        label,
        signal: shareSignal,
        isCurrent,
        ...(sentDrawings && (marked || guidance) ? { didSendImage() {
            if (draft) sentDrawings.add(draft.document);
            if (guidance) sentDrawings.add(guidance);
        } } : {}),
        async readImage(signal) {
            const { readSharedBrowserView } = await import('./sharedBrowserView');
            const { browserSessionId, viewId } = selection.target;
            const view = readSharedBrowserView(selection);
            const readNavigation = () => readSharedBrowserView(selection)?.navigationGeneration;
            if (signal.aborted || !isCurrent()) return null;
            // The page this shared tab shows now, and still shows when the picture is ready. Closing the pane doesn't change it:
            // its computer keeps the page open and takes the picture.
            const navigation = view?.navigationGeneration;
            const drawing = marked || (guidance && draft);
            const target = { browserSessionId, viewId,
                navigationGeneration: drawing?.navigationGeneration ?? navigation ?? selection.target.navigationGeneration };
            isCapturedPageCurrent ??= () => (readNavigation() ?? target.navigationGeneration) === target.navigationGeneration;
            const prefix = 'data:image/png;base64,';
            if (drawing) {
                if (!isCurrent()) return null;
                const { source, document } = drawing;
                const { uri, width, height, scale } = source;
                if (localVoice && !concealment && uri.startsWith(prefix)) {
                    return preparePicture({
                        kind: 'image', mimeType: 'image/png', bytes: decodeBase64(uri.slice(prefix.length)), marks: document,
                        ...(guidance ? { voiceMarks: guidance.voice } : {}),
                    }, { width, height, scale }, target.navigationGeneration, signal);
                }
                const [{ flattenAnnotatedImage }, { omitCoveredWords }] = await Promise.all([
                    import('@/components/ui/media/annotation/flattenImage'),
                    import('@/components/ui/media/annotation/imageMarkDisclosure'),
                ]);
                const composite = guidance ? { ...document, marks: [...document.marks, ...guidance.voice.marks] } : document;
                const result = await flattenAnnotatedImage(source, flatten ? omitCoveredWords(composite) : composite, { opaqueRedaction: flatten });
                if (!result.ok || signal.aborted || !isCurrent()) return null;
                const image = { kind: 'image', mimeType: 'image/png', bytes: result.png } as const;
                if (sessionAttachment) return image;
                if (flatten) {
                    const picture = await prepareVoicePicture(image);
                    return signal.aborted || !isCurrent() ? null : picture;
                }
                return preparePicture(image, { width: result.width, height: result.height, scale },
                    target.navigationGeneration, signal, concealment ? undefined : uri);
            }
            if (!sessionAttachment && draft && draft.navigationGeneration === navigation
                && !draft.document.crop && !draft.document.marks.length && draft.source.uri.startsWith(prefix)) {
                const { width, height, scale } = draft.source;
                const image = { kind: 'image', mimeType: 'image/png', bytes: decodeBase64(draft.source.uri.slice(prefix.length)) } as const;
                return preparePicture(image, { width, height, scale }, target.navigationGeneration, signal);
            }
            const [{ createManagedChromiumBrowserAnnotationCaptureProvider }, { storage }] = await Promise.all([
                import('@/sync/domains/browser/context/managedChromiumAnnotationProvider'),
                import('@/sync/domains/state/storage'),
            ]);
            if (signal.aborted || !isCurrent()) return null;
            const { serverId } = accountScope;
            const state = storage.getState();
            const machine = state.machineRecordsByServerId?.[serverId]?.[machineId]
                ?? state.machineListByServerId?.[serverId]?.find(candidate => candidate.id === machineId);
            const provider = createManagedChromiumBrowserAnnotationCaptureProvider({
                machineId, serverId, machineHappyHomeDir: machine?.metadata?.happyHomeDir, signal,
            });
            const outcome = await provider.captureViewport({ ...target, capturedAtMs: Date.now(),
                adapterKind: view?.adapterKind ?? 'chromiumSidecar' });
            if (signal.aborted || !isCurrent()) return null;
            if (outcome.status === 'unavailable') {
                const { lifecycleState } = outcome.reason;
                return lifecycleState === 'sensitiveFieldsPresent'
                    ? { status: 'refused', code: 'observation_unavailable', reason: lifecycleState }
                    : null;
            }
            const { uri, ...size } = outcome.source;
            if (!uri.startsWith(prefix)) return null;
            const image = { kind: 'image', mimeType: 'image/png', bytes: decodeBase64(uri.slice(prefix.length)) } as const;
            if (sessionAttachment) return image.bytes.length ? image : null;
            return image.bytes.length ? preparePicture(image, size, target.navigationGeneration, signal) : null;
        },
    };
}

/** A region watch's state; a continuing Live Watch counts the changes it has reported. */
export type RegionWatchState = (
    VoiceVisualWatchState | Readonly<{ kind: 'region'; status: 'watching'; changes: number }>
) & Readonly<{ area: VoiceVisualComputerWatchSource['area'] }>;

type ComputerRegionWatchFeed = Readonly<{
    frames: VoiceVisualComputerFrameSubscription;
    stream: ComputerWatchStream;
}>;

type ComputerGuidancePicturePort = Parameters<
    typeof import('../../../../../packages/voice-visual/src/desktopGuidancePresentation').createComputerDesktopGuidanceSource
>[1];

export type { MountedVoiceVisualTurn };

export async function prepareMountedVoiceVisualTurn<Result>(
    feature: VoiceVisualFeatureRegistration | null,
    input: MountedVoiceVisualTurn,
    ports: MountedVoiceVisualTurnPorts<Result>,
): Promise<VoiceVisualMediaResult<Result>> {
    const privateEntry = readPrivateEntryMediaSignal();
    if (!feature || privateEntry.aborted) return { status: 'refused', code: 'tool_cancelled' };
    if (!feature.available) return { status: 'sent', result: ports.prepare() };
    const lifetime = mergeAbortSignals([input.source.signal, privateEntry]);
    try {
        return await feature.prepareMountedTurn({ ...input, source: { ...input.source, signal: lifetime.signal } }, ports);
    } finally {
        lifetime.dispose();
    }
}

export type VoiceVisualFeatureRegistration =
    | RegisteredVoiceVisualFeature
    | Readonly<{
        available: false;
        reason: 'voice_visual_not_available';
        message: 'Voice visual assistance is not available in this build.';
        waitingRequests: VoiceWaitingRequests;
        controlSharedWork: RegisteredVoiceVisualFeature['controlSharedWork'];
    }>;

type VoiceVisualAttemptHost = Pick<VoiceVisualFeatureHost, 'attemptId' | 'signal' | 'readAccountScope'> & Readonly<{
    interruptReply?(): void;
}>;

type OptionalVoiceVisualModule = Readonly<{
    createVoiceVisualFeature(host: VoiceVisualFeatureHost): VoiceVisualFeatureModule;
    readComputerPictureConcealment(document: ImageMarksDocumentV1): 'blur' | 'crop' | null;
    recordComputerPicturePoint(binding: VoiceVisualComputerBinding, pictureKey: string, point: ImagePointV1, makeMarkId: () => string): boolean;
    presentDesktopGuidance(
        open: (source: VoiceVisualGuidanceSource, presentation: VoiceVisualOverlayPresentation) => Promise<VoiceVisualGuidanceResult>,
        source: VoiceVisualGuidancePresentationSource,
        options: VoiceVisualOverlayPresentation,
        port: DesktopOverlayOwnerPort,
    ): Promise<VoiceVisualGuidancePresentationResult>;
    connectDesktopGuidancePresenter(
        port: DesktopOverlayPort,
        invoke: DesktopOverlayInvoke,
        receive: (snapshot: VoiceVisualGuidanceRenderer | null) => void,
    ): Promise<() => void>;
}>;

async function loadVoiceVisualFeature(): Promise<OptionalVoiceVisualModule | null> {
    try {
        // TypeScript allows the source to be absent. Metro sees the literal after stripping types
        // and can omit the unresolved dependency because the import is inside a try block.
        return await import('../../../../../packages/voice-visual/src/index.ts' as string);
    } catch {
        return null;
    }
}

// Whether this build carries the module never changes while the app runs, so the first answer is kept.
let settledVoiceVisualAvailability: boolean | undefined;

export async function isVoiceVisualFeatureAvailable(): Promise<boolean> {
    settledVoiceVisualAvailability = (await loadVoiceVisualFeature()) !== null;
    return settledVoiceVisualAvailability;
}

/** The settled answer, so a surface opened after the first check draws in place without a pop-in; `undefined` until then. */
export function readSettledVoiceVisualFeatureAvailability(): boolean | undefined {
    return settledVoiceVisualAvailability;
}

export async function connectRegisteredDesktopGuidancePresenter(
    receive: (snapshot: VoiceVisualGuidanceRenderer | null) => void,
): Promise<(() => void) | null> {
    const port = await connectDesktopNativeOverlayPort();
    if (!port) return null;
    const feature = await loadVoiceVisualFeature();
    return feature?.connectDesktopGuidancePresenter(port, invokeDesktopNativeOverlay, receive) ?? null;
}

export async function registerVoiceVisualFeature(
    attempt: VoiceVisualAttemptHost,
): Promise<VoiceVisualFeatureRegistration> {
    const [feature, { voiceHooks }, { formatVoiceRequestReport }] = await Promise.all([
        loadVoiceVisualFeature(),
        import('@/voice/context/voiceHooks'),
        import('@/voice/context/voiceRequestReport'),
    ]);
    // The call observes approvals whether or not this build can show the Voice card.
    const waitingRequests = createVoiceWaitingRequests({
        signal: attempt.signal,
        present: presentVoiceCard,
        beginSessionReply: voiceHooks.onSessionReplyAwaited,
        tell(end) {
            voiceHooks.onWatchReport(() => {
                const continues = end.continues();
                return { text: formatVoiceRequestReport(end, continues), continuesPersonTurn: continues };
            }, () => !attempt.signal.aborted);
        },
    });
    const withWaitingRequests = (controlVisualWork?: RegisteredVoiceVisualFeature['controlSharedWork']): RegisteredVoiceVisualFeature['controlSharedWork'] =>
        async (control, options) => {
            if (control === 'stop') void waitingRequests.withdraw();
            return controlVisualWork?.(control, options);
        };
    if (!feature) {
        return {
            available: false,
            reason: 'voice_visual_not_available',
            message: 'Voice visual assistance is not available in this build.',
            waitingRequests,
            controlSharedWork: withWaitingRequests(),
        };
    }

    const [{ isBrowserVoiceViewActionIdV1, readBrowserVoiceActionBindingV1 }, { findVoiceExecutionActionSpec }, { DaemonBrowserViewListResponseV1Schema }, {
        BrowserAutomationActionResultV1Schema, BrowserAutomationInterruptedResultV1Schema,
        BrowserReviewedClickPayloadV1Schema,
    }, { actionInputValidationFailure }, { resolveVoiceRunWatchMessage }, { resolveComputerRegionWatchMessage }, { resolveVoiceBrowserWatchMessage },
        { readSharedBrowserView, resolveSharedBrowserViewName }] = await Promise.all([
        import('@happier-dev/protocol/actions/actionIdsBrowser'),
        import('@happier-dev/protocol/actions/actionSpecs'),
        import('@happier-dev/protocol/browser/control/v1'),
        import('@happier-dev/protocol/browser/automation/v1'),
        import('@happier-dev/protocol/actions/executor/actionInputValidation'),
        import('./resolveVoiceRunWatchMessage'),
        import('./resolveComputerRegionWatchMessage'),
        import('./resolveVoiceBrowserWatchMessage'),
        import('./sharedBrowserView'),
    ]);
    // However the watch was started, its result is spoken once in this call. A call that ends reports nothing.
    const report = (message: string | null, isWanted: () => boolean, continuing?: boolean) =>
        !!message && !attempt.signal.aborted && voiceHooks.onWatchReport(message, isWanted, continuing);
    // An unqualified Stop also takes back reports that are still waiting to be said.
    let runReports = {};
    let regionReports = {};
    let browserReports = new AbortController();
    let browserReportSignal: AbortSignal | undefined;
    function retireBrowserReports() {
        browserReports.abort();
        browserReports = new AbortController();
        browserReportSignal = undefined;
    }
    const hasConcealedBrowserDraft = (selection: VoiceVisualSelection) => {
        const draft = readSharedBrowserDraft(selection);
        return !!draft && !!feature.readComputerPictureConcealment(draft.document);
    };
    const registered = feature.createVoiceVisualFeature({
        ...attempt,
        accountScopesEqual: areServerAccountScopesEqual,
        createBrowserViewId: randomUUID,
        hasConcealedBrowserDraft,
        browserPictures: {
            readNavigation: selection => readSharedBrowserView(selection)?.navigationGeneration,
            readDraft: readSharedBrowserDraft,
            subscribe: subscribeRegisteredBrowserViews,
        },
        mergeSignals: mergeAbortSignals,
    });
    function settleBrowserResult(result: ActionExecuteResult): ActionExecuteResult {
        if (!result.ok) return result;
        const engine = BrowserAutomationActionResultV1Schema.safeParse(result.result);
        if (engine.success) {
            if (engine.data.status === 'succeeded') return result;
            const errorCode = engine.data.errorCode ?? engine.data.status;
            return { ok: false, errorCode, error: errorCode, details: engine.data };
        }
        if (BrowserAutomationInterruptedResultV1Schema.safeParse(result.result).success) {
            return { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown', details: result.result };
        }
        return result;
    }
    const runAutomation = (actionId: string, actionRequestId: string, operands: Readonly<Record<string, unknown>>,
        selection: VoiceVisualSelection | null, execute: VoiceVisualBrowserActionDispatch<ActionExecuteResult>, signal?: AbortSignal,
        stayOnObservedPage?: boolean) =>
        registered.executeBrowserAction({ actionId, actionRequestId, operands, selection, signal,
            observedNavigationGeneration: stayOnObservedPage ? selection?.target.navigationGeneration : undefined },
            async (id, request, context) => settleBrowserResult(await execute(id, request, context)));
    const executeBrowserControl = createFrontDoorActionExecute();
    const offerShareUse: RegisteredVoiceVisualFeature['offerShareUse'] = (selection, request) => {
        const privateEntry = readPrivateEntryMediaSignal();
        const review = privateEntry.aborted ? null : registered.reviewUseOfShare(selection);
        if (!review) return null;
        const open = waitingRequests.read().find(item => isVoiceShareUseApprovalId(item.artifactId));
        const asked = open && waitingRequests.readAsked(open.artifactId);
        if (asked) return Promise.resolve(asked);
        const artifactId = `${VOICE_SHARE_USE_APPROVAL_PREFIX}${randomUUID()}`;
        const source = review.title || t('marks' in selection ? 'computerUse.presentation.tabFallback' : 'computerUse.presentation.sourceBrowser');
        const title = `${source}: ${t('computerUse.picker.accessValue')}?`;
        const destination = t(selection.imageDestination ? 'computerUse.picker.voiceShareScreenshots' : 'computerUse.picker.voiceShareTextOnly',
            { agent: review.destination });
        const body = `${destination} ${t('computerUse.picker.voiceShareUse')}`;
        const lifetime = mergeAbortSignals([selection.signal, privateEntry]);
        const { settings } = getStorage().getState();
        const spoken = selectVoiceCanApproveRequests(settings) && readVoiceSpokenReplies(settings.voice) !== 'off';
        return waitingRequests.follow({ ...request, subject: lifetime.signal, cardKey: VOICE_SHARE_USE_APPROVAL_PREFIX,
            run: ({ ask }) => new Promise<ActionExecuteResult>(resolve => {
                ask(artifactId, selection.accountScope, spoken ? { full: `${title} ${body}`, short: title } : undefined, {
                    title, body,
                    async decide(decision) {
                        let result: ActionExecuteResult;
                        if (decision !== 'approve') {
                            result = { ok: false, errorCode: decision === 'cancel' ? 'approval_canceled' : 'approval_rejected',
                                error: decision === 'cancel' ? 'approval_canceled' : 'approval_rejected' };
                        } else {
                            try {
                                const next = lifetime.signal.aborted ? null : await review.share();
                                if (!next) {
                                    result = { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
                                } else {
                                    continueVoiceVisualTurnWithShareUse(request.ledger, selection, next);
                                    result = { ok: true, result: { artifactId, status: 'executed',
                                        nextStep: 'Use was granted for this share. Look at the same source again, then retry only the step that needed Use. Do not replay earlier steps.' } };
                                }
                            } catch {
                                result = { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' };
                            }
                        }
                        lifetime.dispose();
                        resolve(result);
                        return !result.ok && result.errorCode === 'approval_rejected'
                            ? { ok: true, result: { artifactId, status: 'rejected' } } : result;
                    },
                });
            }),
        });
    };
    const controlBrowser: Parameters<typeof createVoiceBrowserWork>[0]['control'] =
        (kind, { target: { browserSessionId, viewId }, accountScope, machineId, signal }) =>
            executeBrowserControl(`browser.control.${kind}`, { kind, commandId: randomUUID(), browserSessionId, viewId }, {
                surface: 'ui', authority: 'present_user', defaultSessionId: null, serverId: accountScope.serverId,
                expectedAccountId: accountScope.accountId, externalActionTarget: { kind: 'machine', machineId }, signal,
            });
    let computerWindowClosed = false;
    // Sharing a tab to be used hands it over: what the person did there before no longer keeps Voice out.
    registered.subscribeShare(() => {
        if (registered.readComputerShare()) computerWindowClosed = false;
        const selection = registered.readVoiceVisualSelection(attempt.attemptId);
        if (selection?.access !== 'use' || readSharedBrowserView(selection)?.automationController?.controller !== 'human') return;
        fireAndForget(controlBrowser('handBack', selection), { tag: 'VoiceBrowser.share.handBack' });
    });
    const browserWork = createVoiceBrowserWork({
        signal: attempt.signal,
        control: controlBrowser,
        interruptReply: attempt.interruptReply,
        readController: selection => readSharedBrowserView(selection)?.automationController,
        subscribeController: subscribeRegisteredBrowserViews,
        readApprovalGuidance: () => selectVoiceCanApproveRequests(getStorage().getState().settings) ? 'spoken_decision' : 'tap_required',
        repliesAreOff: () => readVoiceSpokenReplies(getStorage().getState().settings.voice) === 'off',
        announceReview(question, signal, isWanted, heard, readByModel, shownOnCard) {
            const text = resolveOpenRequestOutcome(question);
            if (text) voiceHooks.onWatchReport(Object.assign(() => ({ text, continuesPersonTurn: false }), {
                exact: { signal, heard, readByModel, shownOnCard },
            }), isWanted);
        },
        reportReview(result) {
            voiceHooks.onWatchReport(() => ({ text: formatVoiceRequestReport({ actionId: 'browser.automation.click',
                input: {}, result, continues: () => false }, false), continuesPersonTurn: false }), () => !attempt.signal.aborted);
        },
        present: presentVoiceCard,
        withdraw: artifactId => { waitingRequests.withdraw(artifactId); },
    });
    /** The person has just answered the review of this exact form, so Send runs as their own confirmed Action and isn't asked twice. */
    const send: VoiceVisualBrowserActionDispatch<ActionExecuteResult> = (id, request, { voiceActionTransport: _transport, ...context }) =>
        executeBrowserControl.confirmed(id, request, { ...context, surface: 'ui', authority: 'present_user' });
    const bindMountedBrowserTools: RegisteredVoiceVisualFeature['bindMountedBrowserTools'] = (selection, execute, observation) => {
        const executeAndSettle: VoiceVisualBrowserActionDispatch<ActionExecuteResult> = async (id, request, context) =>
            settleBrowserResult(await execute(id, request, context));
        return async (actionId, input, actionRequestId, signal, stopSignal) => {
            const binding = readBrowserVoiceActionBindingV1(actionId);
            // One check against the schema Voice was given, before anything asks the person or touches the page.
            const parsed = findVoiceExecutionActionSpec(actionId, 'mounted_client')?.surfaceBindings?.voice?.inputSchema?.safeParse(input ?? {});
            if (!binding || !parsed) return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
            if (!parsed.success) return actionInputValidationFailure(parsed.error);
            const operands = parsed.data as VoiceBrowserOperands;
            // Reads and the emergency stop never wait and are not steps.
            if (!selection || binding.access !== 'use' || binding.kind === 'cancelActive') {
                return bindBrowserActions(selection, executeAndSettle, observation)(actionId, operands, actionRequestId, signal);
            }
            const { timeoutMs } = operands;
            const settle = (result: ActionExecuteResult, id: ActionId, requestId: string, input: VoiceBrowserOperands,
                ask: AskVoiceApproval, onAsked: (artifactId: string) => void, onAnswered: () => void) => {
                const settings = getStorage().getState().settings;
                return settleAskedAction({
                    result, actionId: id, requestId, scope: selection.accountScope, onAnswered,
                    ask(artifactId, scope, question) {
                        const observation = ask(artifactId, scope, question);
                        onAsked(artifactId);
                        return observation;
                    },
                    ...(selectVoiceCanApproveRequests(settings) ? {
                        readSpokenQuestion: async (artifactId, account) => {
                            const { readSpokenApprovalQuestion } = await import('@/voice/context/spokenApprovalQuestion');
                            return readSpokenApprovalQuestion({
                                artifactId, account, input, prefs: readVoicePrivacySettings(settings),
                            });
                        },
                    } : {}),
                });
            };
            const call: VoiceBrowserWorkCall = (id, payload, stayOnObservedPage, formRead) => {
                const requestId = randomUUID();
                const dispatch = (dispatchAction: VoiceVisualBrowserActionDispatch<ActionExecuteResult>, running?: AbortSignal) =>
                    runAutomation(id, requestId, { ...payload, ...(timeoutMs ? { timeoutMs } : {}) },
                        selection, dispatchAction, running, stayOnObservedPage);
                const step = readBrowserVoiceActionBindingV1(id);
                if (!formRead || !step) return dispatch(step?.kind === 'click' ? send : execute);
                return waitingRequests.follow({
                    actionId: step.id, input: { payload }, signal: formRead.signal, stopSignal, subject: selection.signal, once: true,
                    onEnd(end) {
                        if (!end.result.ok || end.continues()) formRead.onEnd(end.result);
                    },
                    async run({ signal: running, ask }) {
                        try {
                            const result = await dispatch(execute, running);
                            return settleBrowserResult(await settle(result, step.id, requestId, { payload }, ask,
                                formRead.onAsked, formRead.onAnswered));
                        } finally {
                            formRead.onAnswered();
                        }
                    },
                });
            };
            // Enter Browser work only after the share owner has admitted the Action.
            return bindBrowserActions(selection, (id, request, context) => {
                if (binding.kind === 'click') {
                    const { reviewedClick } = BrowserReviewedClickPayloadV1Schema.parse(operands.payload);
                    return browserWork.reviewSubmit({ selection, proposal: reviewedClick, call, signal: context.signal });
                }
                return waitingRequests.follow({
                    actionId: binding.id, input: operands, signal, stopSignal, subject: selection.signal,
                    run: ({ signal: running, ask, isWanted }) => browserWork.step({ id: actionRequestId, actionId, input: operands, selection, call, signal: running, isWanted }, async (onAsked, onAnswered) => {
                        const lifetime = mergeAbortSignals([selection.signal, running]);
                        try {
                            if (lifetime.signal.aborted) return { ok: false, errorCode: 'tool_cancelled', error: 'tool_cancelled' };
                            const result = await execute(id, request, { ...context, signal: lifetime.signal });
                            return settleBrowserResult(await settle(result, id, actionRequestId, operands, ask, onAsked, onAnswered));
                        } finally {
                            lifetime.dispose();
                        }
                    }),
                });
            })(actionId, operands, actionRequestId, signal);
        };
    };
    const bindBrowserActions = (selection: VoiceVisualSelection | null, execute: VoiceVisualBrowserActionDispatch<ActionExecuteResult>,
        observation?: BrowserObservation) =>
        async (actionId: string, operands: VoiceBrowserOperands, actionRequestId: string, signal?: AbortSignal): Promise<ActionExecuteResult> => {
            if (isBrowserVoiceViewActionIdV1(actionId)) {
                return registered.executeBrowserAction({ actionId, actionRequestId, operands, selection, signal },
                    async (id, request, context) => {
                        const result = await execute(id, request, context);
                        if (!result.ok || readBrowserVoiceActionBindingV1(id)?.kind !== 'listViews' || !selection) return result;
                        const listed = DaemonBrowserViewListResponseV1Schema.safeParse(result.result);
                        if (!listed.success) return { ok: false, errorCode: 'invalid_rpc_response', error: 'invalid_rpc_response' };
                        const { browserSessionId, viewId } = selection.target;
                        const shown = readSharedBrowserView(selection);
                        const views = listed.data.views.some(view => view.browserSessionId === browserSessionId && view.viewId === viewId)
                            ? [{ viewId, title: shown?.title ?? null, url: shown?.currentUrl ?? null }]
                            : [];
                        return { ...result, result: { views } };
                    });
            }
            const { payload, timeoutMs } = operands;
            return registered.executeBrowserAction({ actionId, actionRequestId, operands: { ...payload, timeoutMs }, selection, signal, ...observation }, execute);
        };
    const runWatchListeners = new Set<() => void>();
    const activeRunWatches = new Map<string, {
        watch: ReturnType<typeof registered.createVoiceWatch>;
        about: VoiceWatchSubject | undefined;
        state: VoiceRunWatchState | null;
    }>();
    let lastRunWatch: Readonly<{ key: string; state: VoiceRunWatchState; spoken: boolean }> | null = null;

    function startRunWatch(key: string, wait: (signal: AbortSignal) => Promise<VoiceVisualRunWatchResult>, about?: VoiceWatchSubject) {
        if (attempt.signal.aborted || activeRunWatches.has(key)) return;
        const watch = registered.createVoiceWatch(state => {
            const name = about?.address && !about.runId ? voiceHooks.readSessionName(about.address, 'requested') : undefined;
            const visibleState = name === undefined ? state : { ...state, sessionName: name };
            entry.state = visibleState;
            if (state.status !== 'watching') activeRunWatches.delete(key);
            if (about?.address) {
                const { address, runId } = about;
                if (state.status === 'watching') voiceHooks.onSessionWatch(address, runId, 'watching');
                else if (state.status === 'stopped' && !runId) voiceHooks.onSessionWatch(address, runId, 'told');
                else if (state.status !== 'finished') voiceHooks.onSessionWatch(address, runId, null);
                // The Session can answer its Run's end with a later message. Its notices own that transition.
                else if (!runId || !voiceHooks.isSessionWorking(address)) voiceHooks.onSessionWatch(address, runId, 'told');
            }
            const reports = runReports;
            const spoken = report(resolveVoiceRunWatchMessage(visibleState), () => runReports === reports);
            lastRunWatch = { key, state: visibleState, spoken };
            for (const listener of runWatchListeners) listener();
        }, error => fireAndForget(Promise.reject(error), { tag: 'VoiceRunWatch.cleanup' }));
        const entry = { watch, about, state: null as VoiceRunWatchState | null };
        activeRunWatches.set(key, entry);
        watch.start(registered.createRunWatchSource(attempt.signal, wait));
    }
    const browserWatchListeners = new Set<() => void>();
    let watchedBrowser: VoiceVisualSelection | null = null;
    let browserWatchState: VoiceVisualWatchState | null = null;
    let browserWatchSpoken = false;
    const browserWatch = registered.createVoiceWatch(state => {
        browserWatchState = state;
        if (state.status === 'stopped') retireBrowserReports();
        const selection = watchedBrowser;
        if (state.status === 'watching' && selection) {
            browserReportSignal = mergeAbortSignals([browserReports.signal, selection.signal]).signal;
        }
        const reports = browserReports.signal;
        const message = resolveVoiceBrowserWatchMessage(state);
        const isWanted = () => !reports.aborted && (state.status === 'unavailable' || selection?.signal.aborted === false);
        browserWatchSpoken = state.kind === 'browser' && state.status === 'changed' && browserReportSignal && message
            ? voiceHooks.onWatchReport(Object.assign(() => ({ text: message, continuesPersonTurn: false }), {
                exact: { signal: browserReportSignal },
            }), isWanted)
            : report(message, isWanted);
        for (const listener of browserWatchListeners) listener();
    }, error => fireAndForget(Promise.reject(error), { tag: 'VoiceBrowser.watch.cleanup' }));
    function startBrowserWatch(selection: VoiceVisualSelection,
        input: Readonly<{ payload: VoiceBrowserAutomationOperandsV1['payload']; timeoutMs?: number }>, requestId: string,
        execute: VoiceVisualBrowserActionDispatch<ActionExecuteResult>,
        textWatch?: Readonly<{ continuing: boolean; armed(code: string | null): void }>) {
        if (attempt.signal.aborted) {
            textWatch?.armed('tool_cancelled');
            return;
        }
        retireBrowserReports();
        browserWatchState = null;
        browserWatchSpoken = false;
        watchedBrowser = selection;
        const dispatch = bindMountedBrowserTools(selection, execute, {
            observedNavigationGeneration: selection.target.navigationGeneration,
        });
        let baseline: { text: string; revision: number } | undefined;
        let nextRequestId: string | undefined = requestId;
        const wait = async (signal: AbortSignal, onBaseline?: () => void): Promise<VoiceVisualBrowserCondition> => {
            while (!signal.aborted) {
                const operands = textWatch ? {
                    ...input,
                    payload: { ...input.payload, condition: { kind: 'text_changed', ...(baseline ? { since: baseline.revision } : {}) } },
                } : input;
                const result = await dispatch('browser.automation.waitFor', operands, nextRequestId ?? randomUUID(), signal);
                nextRequestId = undefined;
                if (!result.ok) {
                    // The Machine's normal Action deadline bounds each wait, while the share bounds the watch.
                    if (baseline && result.errorCode === 'timed_out'
                        && BrowserAutomationActionResultV1Schema.safeParse(result.details).data?.status === 'timed_out') continue;
                    return { status: 'unavailable', code: result.errorCode, cause: result };
                }
                const answer = BrowserAutomationActionResultV1Schema.safeParse(result.result);
                if (!answer.success || answer.data.status !== 'succeeded') {
                    return { status: 'unavailable', code: 'browser_condition_unavailable', cause: result };
                }
                if (!textWatch) return { status: 'matched' };
                const { text, revision } = answer.data.resultSummary;
                // An older host can answer the appearance wait without understanding the text condition.
                if (typeof text !== 'string' || typeof revision !== 'number') {
                    return { status: 'unavailable', code: 'browser_condition_unavailable', cause: result };
                }
                const previous = baseline;
                baseline = { text, revision };
                if (!previous) onBaseline?.();
                else if (previous.text !== text) return { status: 'changed', text, continuing: textWatch.continuing };
            }
            return { status: 'unavailable', code: 'browser_condition_unavailable' };
        };
        browserWatch.start(registered.createBrowserWatchSource(selection,
            (_held, signal, observing) => wait(signal, observing), textWatch?.continuing), textWatch?.armed);
        if (browserWatchState === null) {
            for (const listener of browserWatchListeners) listener();
        }
    }
    const regionWatchListeners = new Set<() => void>();
    let watchedRegion: {
        binding: VoiceVisualComputerBinding;
        area: VoiceVisualComputerWatchSource['area'];
        stream?: ComputerWatchStream;
        continuing: boolean;
        changes: number;
    } | null = null;
    let regionWatchState: RegionWatchState | null = null;
    let regionWatchSpoken = false;
    let offeredRegionWatch: Readonly<{
        binding: VoiceVisualComputerBinding;
        open: () => ComputerRegionWatchFeed | null;
    }> | null = null;
    const publishRegion = (state: RegionWatchState, answeredByTool = false) => {
        regionWatchState = state;
        if (state.status === 'unavailable') regionReports = {};
        const reports = regionReports;
        const binding = watchedRegion?.binding;
        regionWatchSpoken = answeredByTool || report(resolveComputerRegionWatchMessage(state),
            () => regionReports === reports && (state.status === 'unavailable' || binding?.signal.aborted === false),
            state.status === 'watching');
        for (const listener of regionWatchListeners) listener();
    };
    const regionWatch = registered.createVoiceWatch(state => {
        const watched = watchedRegion;
        if (!watched) return;
        if (state.status === 'changed' && watched.continuing) {
            publishRegion({ kind: 'region', status: 'watching', area: watched.area, changes: ++watched.changes });
            return;
        }
        if (state.status !== 'watching') watched.stream = undefined;
        publishRegion({ ...state, area: watched.area });
    }, error => fireAndForget(Promise.reject(error), { tag: 'VoiceComputer.regionWatch.cleanup' }));
    async function startRegionWatch(
        binding: VoiceVisualComputerBinding,
        frames: VoiceVisualComputerFrameSubscription | null,
        stream?: ComputerWatchStream,
        continueOnChange?: boolean,
        answeredByTool = false,
    ): Promise<string | null> {
        if (attempt.signal.aborted || binding !== registered.readComputerShare()) return 'tool_cancelled';
        const continuing = continueOnChange ?? readVoiceVisualPreferences(binding.accountScope).observationMode === 'live_watch';
        const source = frames && registered.createComputerRegionWatchSource(binding, frames, continuing);
        if (!source) {
            regionWatch.stop();
            const area = 'marked_region';
            const code = frames ? 'target_unavailable' : 'voice_watch_unavailable';
            watchedRegion = { binding, area, continuing, changes: 0 };
            publishRegion({ kind: 'region', status: 'unavailable', area, code }, answeredByTool);
            return code;
        }
        watchedRegion = { binding, area: source.area, stream, continuing, changes: 0 };
        regionWatchState = null;
        regionReports = {};
        return new Promise(resolve => {
            regionWatch.start(source, resolve);
            // Mount the call's relay while the first frame is still pending.
            if (regionWatchState === null) for (const listener of regionWatchListeners) listener();
        });
    }
    function startOfferedRegionWatch(binding: VoiceVisualComputerBinding, continuing?: boolean, answeredByTool = false): Promise<string | null> {
        if (offeredRegionWatch?.binding !== binding) return Promise.resolve('voice_watch_unavailable');
        const feed = offeredRegionWatch.open();
        return startRegionWatch(binding, feed?.frames ?? null, feed?.stream, continuing, answeredByTool);
    }
    const showDesktopGuidance: RegisteredVoiceVisualFeature['showDesktopGuidance'] = async (source, presentation) => {
        try {
            const port = await createDesktopNativeOverlayPort(presentation.route);
            return await feature.presentDesktopGuidance(
                (source, options) => registered.showDesktopGuidance(invokeDesktopNativeOverlay, source, options),
                source, presentation, port,
            );
        } catch (error) {
            return { ok: false, error };
        }
    };
    let computerControlResult: Readonly<{
        selection: VoiceVisualComputerBinding; outcome: ComputerOutcome<ComputerActionResultV1>;
    }> | null = null;
    const computerControlListeners = new Set<() => void>();
    let workedByVoice: VoiceVisualComputerBinding | null = null;
    /** What the computer itself says about the shared window, the same answer its page shows. */
    const readComputerProjection = ({ accountScope: { serverId, accountId }, source: { machineId } }: VoiceVisualComputerBinding) =>
        getComputerSessionProjection({ serverId, machineId, source: { kind: 'machine-person', personId: accountId } },
            executeSharedComputerAction);
    const readComputerActor: RegisteredVoiceVisualFeature['readComputerActor'] = selection => {
        const { status } = readComputerProjection(selection).getSnapshot();
        return readComputerHolder(status?.sourceId === selection.sourceId ? status : null)
            ?? (workedByVoice === selection ? 'voice' : null);
    };
    const settleComputerControl = (selection: VoiceVisualComputerBinding, outcome: ComputerOutcome<ComputerActionResultV1>, byVoice: boolean) => {
        if (selection.signal.aborted || registered.readComputerShare() !== selection) return;
        computerControlResult = { selection, outcome };
        workedByVoice = byVoice ? selection : null;
        for (const listener of computerControlListeners) listener();
    };
    const publishComputerControlResult: RegisteredVoiceVisualFeature['publishComputerControlResult'] = (selection, outcome) => {
        const sent = outcome.ok && (outcome.value.status === 'dispatched' || outcome.value.status === 'verified');
        settleComputerControl(selection, outcome, sent);
        // A step that was refused or cut off can mean that the person took the window where no stream runs.
        if (!sent) void readComputerProjection(selection).refresh(true);
    };
    let computerRecording: ComputerRecordingSessionV1 | null = null;
    let followedRecording: Readonly<{ recording: ComputerRecordingSessionV1; release: () => void }> | null = null;
    const sameRecordingSource = (recording: ComputerRecordingSessionV1, machineId: string, sourceId: string) =>
        recording.machineId === machineId && recording.sourceId === sourceId;
    const isSharedRecording = (recording: ComputerRecordingSessionV1, share: VoiceVisualComputerBinding | null) =>
        share !== null && sameRecordingSource(recording, share.source.machineId, share.sourceId);
    const sameRecording = (a: ComputerRecordingSessionV1, b: ComputerRecordingSessionV1) =>
        sameRecordingSource(a, b.machineId, b.sourceId) && a.recordingId === b.recordingId;
    const publishComputerRecording = (next: ComputerRecordingSessionV1) => {
        const running = isRunningComputerRecording(next);
        if (followedRecording) {
            const { recording, release } = followedRecording;
            // A Machine admits only one recording at a time for a source.
            if (sameRecordingSource(recording, next.machineId, next.sourceId)) {
                if (running ? recording.recordingId !== next.recordingId : recording.recordingId === next.recordingId) release();
            }
        }
        // A Stop answer updates only the draft for the clip that stopped.
        if (!running && computerRecording && !sameRecording(computerRecording, next)) return;
        computerRecording = next;
        for (const listener of computerControlListeners) listener();
    };
    const recordingStops = new Map<string, Promise<ActionExecuteResult>>();
    const joinComputerRecordingStop: RegisteredVoiceVisualFeature['joinComputerRecordingStop'] = (selection, recording, dispatch) => {
        const { serverId, accountId } = selection.accountScope;
        const key = JSON.stringify([serverId, accountId, recording.machineId, recording.sourceId, recording.recordingId]);
        const pending = recordingStops.get(key);
        if (pending) return pending;
        const result = Promise.resolve().then(dispatch).finally(() => { recordingStops.delete(key); });
        recordingStops.set(key, result);
        return result;
    };
    const stopComputerRecording: RegisteredVoiceVisualFeature['stopComputerRecording'] = async (selection, targetRecording) => {
        const { serverId, accountId } = selection.accountScope;
        const { machineId, sourceId, recordingId } = targetRecording;
        const result = await joinComputerRecordingStop(selection, targetRecording, () =>
            executeSharedComputerAction(recordingIds.stop, { machineId, sourceId, recordingId }, {
                surface: 'ui', authority: 'present_user', defaultSessionId: null, serverId, runtimeAccountId: accountId, expectedAccountId: accountId,
                externalActionTarget: { kind: 'machine', machineId },
            }));
        if (!result.ok) {
            return presentBrowserRecordingActionFailure('stop', result, () =>
                fireAndForget(stopComputerRecording(selection, targetRecording), { tag: 'VoiceComputer.recording.stop' }));
        }
        const recording = readAnsweredComputerRecording(result.result);
        // No recording in the answer: the person had already discarded it.
        if (!recording) return;
        publishComputerRecording(recording);
        presentRecordingStopOutcome(result.result);
    };
    // The call carries each unchanged drawing with one Voice turn.
    const sentDrawings = new WeakSet<object>();
    const mounted: RegisteredVoiceVisualFeature = {
        ...registered,
        canStopSharedWork() {
            if (waitingRequests.read().length) return true;
            const computer = registered.readComputerShare();
            if (computer) {
                return !computer.signal.aborted && computer.access === 'use';
            }
            return browserWork.work.canStop();
        },
        controlSharedWork: withWaitingRequests(async (control, options) => {
            if (control === 'stop_watching') return mounted.stopWatching();
            if (control === 'stop_sharing') return mounted.stopSharing();
            const computer = registered.readComputerShare();
            if (computer && !computer.signal.aborted) {
                if (computer.access !== 'use') return;
                const { accountScope, source: { machineId, target, provider }, sourceId, signal } = computer;
                const client = createComputerControlClient({
                    serverId: accountScope.serverId, machineId,
                    source: { kind: 'machine-person', personId: accountScope.accountId },
                }, (id, input, context) => executeSharedComputerAction(id, input, {
                    ...context, expectedAccountId: accountScope.accountId,
                    externalActionTarget: { kind: 'machine', machineId }, signal,
                }));
                const identity = { target, provider, sourceId };
                if (control === 'continue' && options?.continueOnlyIfHeld) {
                    // The person can take or return the window on another device, so only its Machine knows who holds it.
                    const status = await client.status(identity);
                    if (!status.ok || readComputerHolder(status.value) !== 'person') return false;
                }
                const outcome = await (control === 'continue' ? client.handBack(identity) : client.interrupt(identity));
                settleComputerControl(computer, outcome, false);
                return control === 'continue' ? true : undefined;
            }
            switch (control) {
                case 'pause': return browserWork.work.pause('voice');
                case 'take_over': return browserWork.work.takeOver('voice');
                case 'continue': return browserWork.work.resume();
                case 'stop': return browserWork.work.cancel();
            }
        }),
        readWatches() {
            const watches: VoiceWatchSummary[] = [];
            for (const [id, { about }] of activeRunWatches) {
                const session = about?.address && about.runId === undefined;
                const label = about?.runTitle ?? (about?.address ? voiceHooks.readSessionName(about.address, 'requested') : undefined);
                watches.push({ id, kind: session ? 'session' : 'run', ...(label ? { label } : {}) });
            }
            if (watchedBrowser && mounted.browserWatch.isActive(watchedBrowser)) {
                const label = resolveSharedBrowserViewName(readSharedBrowserView(watchedBrowser));
                watches.push({ id: 'browser', kind: 'browser', label });
            }
            if (watchedRegion && regionWatch.isActive()) {
                watches.push({ id: 'marked_region', kind: watchedRegion.area });
            }
            return watches;
        },
        stopWatch(id) {
            const run = activeRunWatches.get(id);
            if (run) run.watch.stop();
            else if (id === 'browser' && watchedBrowser && mounted.browserWatch.isActive(watchedBrowser)) mounted.stopWatching(watchedBrowser);
            else if (id === 'marked_region' && watchedRegion && regionWatch.isActive()) mounted.stopWatching(watchedRegion.binding);
            else return false;
            return true;
        },
        stopWatching(selection) {
            if (!selection || selection === watchedBrowser) {
                retireBrowserReports();
                browserWatch.stop();
            }
            if (!selection || selection === watchedRegion?.binding) {
                regionReports = {};
                regionWatch.stop();
            }
            if (!selection) {
                runReports = {};
                for (const { watch } of activeRunWatches.values()) watch.stop();
            }
        },
        stopSharing(selection) {
            const computer = registered.readComputerShare();
            const browser = registered.readVoiceVisualSelection(attempt.attemptId);
            // The person ended what these watches look at, so they end without a result. A Run watch shares nothing and goes on.
            if (computer && (!selection || selection === computer)) {
                mounted.stopWatching(computer);
                computer.release();
            }
            if (browser && (!selection || selection === browser)) {
                mounted.stopWatching(browser);
                registered.clearVoiceVisualTarget(browser);
            }
        },
        publishComputerControlResult,
        retireComputerShare(selection, reason) {
            if (registered.readComputerShare() === selection) computerWindowClosed = reason === 'target_not_found';
            selection.release();
        },
        readComputerWindowClosed: () => computerWindowClosed,
        readComputerActor,
        subscribeComputerActor(selection, listener) {
            computerControlListeners.add(listener);
            const release = readComputerProjection(selection).subscribe(listener);
            return () => { computerControlListeners.delete(listener); release(); };
        },
        readComputerControlResult: selection => computerControlResult?.selection === selection ? computerControlResult.outcome : null,
        subscribeComputerControlResult(listener) {
            computerControlListeners.add(listener);
            return () => { computerControlListeners.delete(listener); };
        },
        followComputerRecording(selection, answer, durationMs) {
            const recording = readAnsweredComputerRecording(answer);
            if (!recording) return;
            if (!isRunningComputerRecording(recording)) return publishComputerRecording(recording);
            const stop = () => fireAndForget(stopComputerRecording(selection, recording), { tag: 'VoiceComputer.recording.stop' });
            const { signal } = selection;
            if (signal.aborted) {
                if (!computerRecording) publishComputerRecording(recording);
                stop();
                return;
            }
            if (followedRecording && sameRecording(followedRecording.recording, recording)) return;
            followedRecording?.release();
            // The Machine ends a timed recording itself; Stop at that moment only joins it and answers with the clip.
            // Past the longest delay a client timer can hold, the person's own Stop answers with the clip.
            const timer = typeof durationMs === 'number' && durationMs <= 2_147_483_647 ? setTimeout(stop, durationMs) : undefined;
            const onAbort = () => {
                release();
                stop();
            };
            const release = () => {
                signal.removeEventListener('abort', onAbort);
                clearTimeout(timer);
                followedRecording = null;
            };
            followedRecording = { recording, release };
            signal.addEventListener('abort', onAbort, { once: true });
            publishComputerRecording(recording);
        },
        publishComputerRecording(recording) {
            if (isRunningComputerRecording(recording)
                ? !isSharedRecording(recording, registered.readComputerShare())
                : !computerRecording) return;
            publishComputerRecording(recording);
        },
        readComputerRecording: selection => computerRecording
            && (selection === undefined || isSharedRecording(computerRecording, selection)) ? computerRecording : null,
        stopComputerRecording,
        joinComputerRecordingStop,
        readSharedContext(mode) {
            const textOnly = mode === 'text_only';
            const draw = textOnly ? '' : ` ${buildPictureDrawingGuidance()}`;
            const actionTool = textOnly ? nativeSharedActionGuidance : `Use ${VOICE_ACTION_EXECUTE_TOOL_NAME} for the Browser and computer controls below.`;
            const seeOnly = ' In See, try the requested step on the current share. If it asks to switch to Use, read the supplied question fully and wait for the person. A share_use_required refusal means sharing did not change. After Use is granted, look again and retry only the step that needed Use.';
            const computer = registered.readComputerShare();
            if (!computer) {
                const browser = registered.readVoiceVisualSelection(attempt.attemptId);
                if (!browser) return 'Nothing is shared with Voice now, so there is no window, display or Browser tab to look at, click, type or send a form in, no marked picture and no recording to send. When asked for one, also as "this page" or "this form", say so and that it can be shared from the Voice card; ask for no Session and start none for it. Never send a message about a picture or recording without it.';
                const input = browser.access === 'see' ? seeOnly
                    : ' To click a link or ordinary button, call browser.automation.tap with input {"payload":{"locator":"<selector>"}}. Prefer the snapshot’s returned selector for the intended control or row. Use a role and name only when the name is unique and the list is complete. Fill independent known fields together in one answer, with one browser.automation.setValue call per field in order. If a change can rebuild the form or change the next field’s options, make that change, then read the updated page before choosing the next field. Read again after navigation or a stale target. On a refusal or takeover, say which fields succeeded, what stopped the work, and which fields were not started. Wait for explicit handback and read again before filling more. To send a form, call browser.automation.click with {"payload":{"reviewedClick":{"locator":"<send button>","field":{"locator":"<filled field>","value":"<its value>"}}}}. The person reviews it before Send. Re-sharing ends the review. Repeat the call to ask again. Example: for a known name and city, one reply holds two calls, {"actionId":"browser.automation.setValue","input":{"payload":{"locator":"#a","value":"…"}}} and {"actionId":"browser.automation.setValue","input":{"payload":{"locator":"#b","value":"…"}}}, both before you wait for a result.';
                const held = draw ? `${draw} The person sees the exact held picture when you draw. If the person asks about a marked picture and it is missing from this question, use browser.automation.snapshot with {} to request the held picture. Answer from the returned image when present. If a mark is refused, ask them to say it again.` : '';
                return `A Browser tab is shared in ${browser.access} mode. ${actionTool} Read field and button names and selectors with browser.automation.semanticSnapshot using {} as input. getActionSpec gives each Action's payload.${input}${held} Use these Actions for this tab without delegating to a coding session.`;
            }
            const source = computer.source.target.kind === 'window' ? 'Computer window' : 'Computer display';
            const observe = textOnly
                ? 'Read accessibility text with computer.query.'
                : 'Use computer.capture for an image or computer.query for accessibility.';
            const input = computer.access === 'use'
                ? ` Use computer.input for requested input${textOnly ? '' : ' against the current capture'}.`
                : seeOnly;
            const record = ' When asked to record, use computer.recording.start, with durationMs only for a requested length, and computer.recording.stop to stop it.';
            const send = ` Only when the person asks to send ${textOnly ? '' : 'a picture they asked you to take or marked, or '}the recording, send a message to the existing Session they name, with heldItem. ${textOnly ? 'No' : 'Words about the picture do not send it, and no'} new Session is needed. Every other message goes without heldItem.`;
            return `A ${source} is shared in ${computer.access} mode. ${actionTool} ${observe}${input}${draw}${record}${send} Handle requests about this source here without delegating to a coding session.`;
        },
        readAccountScope: attempt.readAccountScope,
        recordComputerPoint: (binding, pictureKey, point) => binding === registered.readComputerShare()
            && feature.recordComputerPicturePoint(binding, pictureKey, point, randomUUID),
        subscribeSharedContext: registered.subscribeShare,
        readMarkedBrowserObservation(selection) {
            if (registered.readVoiceVisualSelection(attempt.attemptId) !== selection || readPrivateEntryMediaSignal().aborted) return null;
            return readSharedBrowserObservation(selection, 'Shared Browser', false, feature.readComputerPictureConcealment,
                undefined, undefined, registered.readBrowserPictures(selection.accountScope, selection.target));
        },
        readSharedObservation(label, delivery) {
            const sessionAttachment = delivery === 'session_attachment';
            if (readPrivateEntryMediaSignal().aborted) return null;
            const computer = registered.readComputerShare();
            const browser = registered.readVoiceVisualSelection(attempt.attemptId);
            const scope = computer?.accountScope ?? browser?.accountScope;
            if (!scope) return null;
            const { observationMode } = readVoiceVisualPreferences(scope);
            const snapshot = observationMode === 'auto';
            if (!computer) return browser ? readSharedBrowserObservation(
                browser, label, snapshot, feature.readComputerPictureConcealment, sessionAttachment ? undefined : sentDrawings,
                delivery, sessionAttachment ? null : registered.readBrowserPictures(browser.accountScope, browser.target),
            ) : null;
            return mounted.readHeldComputerObservation(label, snapshot ? async (selection, signal) => {
                const result = await registered.executeComputerAction('computer.capture', {}, scope,
                    (input, { account, machineId, signal: captureSignal }) => executeSharedComputerAction('computer.capture', input, {
                        surface: 'ui', authority: 'present_user', defaultSessionId: null,
                        runtimeAccountId: account.accountId, expectedAccountId: account.accountId, serverId: account.serverId,
                        externalActionTarget: { kind: 'machine', machineId }, signal: captureSignal,
                    }), signal, selection, 'automatic');
                return result.ok && !selection.signal.aborted;
            } : undefined, !snapshot, undefined, delivery, !sessionAttachment);
        },
        async prepareSharedSpokenTurn(turnId, destination, signal, requireDisclosedDestination, reason) {
            if (requireDisclosedDestination) {
                const share = registered.readComputerShare() ?? registered.readVoiceVisualSelection(attempt.attemptId);
                if (share?.imageDestination !== destination) return null;
            }
            const accountScope = attempt.readAccountScope();
            const source = accountScope && mounted.readSharedObservation(
                'Shared visual source', requireDisclosedDestination ? 'local_voice' : reason,
            );
            if (!accountScope || !source || signal.aborted) return null;
            const lifetime = mergeAbortSignals([source.signal, signal, readPrivateEntryMediaSignal()]);
            try {
                const observation = await registered.prepareMountedTurn({
                    turnId, text: '', accountScope, source: { ...source, signal: lifetime.signal },
                }, { native: destination, prepare: media => media?.parts.filter(part => part.kind === 'image') ?? [] });
                if (observation.status === 'refused') return observation;
                const images = await Promise.all(observation.result.map(async image => {
                    const picture = requireDisclosedDestination ? await prepareVoicePicture(image) : image;
                    return picture.captureId ? { ...picture, annotation: {
                        captureId: picture.captureId, guidance: buildPictureDrawingGuidance(picture.captureId),
                        marks: picture.marks, voiceMarks: picture.voiceMarks,
                    } } : picture;
                }));
                return images.length ? { status: 'sent', result: { images, source } }
                    : { status: 'refused', code: 'observation_unavailable' };
            } finally {
                lifetime.dispose();
            }
        },
        bindMountedBrowserTools,
        offerShareUse,
        browserWork: {
            ...browserWork.work,
            startTurn() {
                browserWork.work.startTurn();
                computerWindowClosed = false;
                // What Voice did in an earlier turn is over.
                if (!workedByVoice) return;
                workedByVoice = null;
                for (const listener of computerControlListeners) listener();
            },
        },
        waitingRequests,
        readHeldComputerObservation(label, capture, requireMarks = false, addressed, delivery, once = false) {
            const sessionAttachment = delivery === 'session_attachment';
            const localVoice = delivery === 'local_voice';
            const privateEntry = readPrivateEntryMediaSignal();
            const selection = addressed?.selection ?? registered.readComputerShare();
            if (!selection || selection.signal.aborted || privateEntry.aborted) return null;
            const initial = selection.marks.read();
            // Cropped pixels are useful for a question, but cannot address the whole capture for input.
            if (addressed && (initial?.picture.id !== addressed.captureId || initial.person.crop)) return null;
            const annotated = !!(initial?.person.marks.length || initial?.person.crop || initial?.voice.marks.length);
            if ((!capture && !initial?.picture.uri) || (requireMarks && !annotated)) return null;
            const reuse = !!initial && (!capture
                || selection.marks.shouldReusePicture(delivery === 'reconnect' ? 'reconnect' : 'automatic'));
            // A replacement connection has never received the still-shared drawing.
            const sentToConnection = delivery === 'reconnect' ? undefined : sentDrawings;
            // With a picture for every question, a drawing that stays goes with each: Voice keeps no earlier picture.
            if (once && !capture && initial && sentToConnection?.has(initial)) return null;
            let drawing: typeof initial = null;
            let disclosed: typeof initial = null;
            const isCurrent = () => !privateEntry.aborted && !selection.signal.aborted
                && disclosed !== null && selection.marks.read() === disclosed;
            return {
                label,
                signal: selection.signal,
                isCurrent,
                ...(once ? { didSendImage() {
                    if (!drawing) return;
                    sentDrawings.add(drawing);
                    selection.marks.didSendDrawing(drawing.person);
                } } : {}),
                async readImage(signal) {
                    if (signal.aborted || selection.signal.aborted || privateEntry.aborted) return null;
                    let held = initial;
                    if (capture && !reuse) {
                        if (!await capture(selection, signal)) return null;
                        held = selection.marks.read();
                    }
                    const uri = held?.picture.uri;
                    if (!held || !uri) return null;
                    const hasDrawing = !!(held.person.marks.length || held.person.crop || held.voice.marks.length);
                    if (once && hasDrawing) {
                        if (held !== initial && sentToConnection?.has(held)) return null;
                        drawing = held;
                    }
                    disclosed = held;
                    if (signal.aborted || !isCurrent()) return null;
                    const concealment = feature.readComputerPictureConcealment(held.person);
                    if ((sessionAttachment || (localVoice && concealment)) && hasDrawing) {
                        const { renderHeldComputerAttachment } = await import('./heldItemSend');
                        if (signal.aborted || !isCurrent()) return null;
                        const image = await renderHeldComputerAttachment(held, uri);
                        return image.ok && !signal.aborted && isCurrent()
                            ? { kind: 'image', mimeType: 'image/png', bytes: image.png }
                            : null;
                    }
                    if (concealment) {
                        const [{ flattenAnnotatedImage }, { omitCoveredWords }] = await Promise.all([
                            import('@/components/ui/media/annotation/flattenImage'),
                            import('@/components/ui/media/annotation/imageMarkDisclosure'),
                        ]);
                        if (signal.aborted || !isCurrent()) return null;
                        const image = await flattenAnnotatedImage({ uri, ...held.picture.image }, {
                            ...held.person, marks: held.person.marks.filter(mark => mark.kind === 'blur'),
                        }, { opaqueRedaction: true });
                        if (!image.ok || signal.aborted || !isCurrent()) return null;
                        const marks = omitCoveredWords(held.person).marks.filter(mark => mark.kind !== 'blur');
                        const picture = await prepareVoicePicture({ kind: 'image', mimeType: 'image/png', bytes: image.png,
                            ...(held.person.crop ? {} : { captureId: held.picture.id, ...(marks.length ? { marks: { ...held.person, marks } } : {}) }),
                        });
                        return !signal.aborted && isCurrent() ? picture : null;
                    }
                    const data = /^data:image\/(png|jpeg|webp);base64,/.exec(uri);
                    if (!data) return null;
                    const bytes = decodeBase64(uri.slice(data[0].length));
                    if (!bytes.length) return null;
                    if (sessionAttachment) return { kind: 'image', mimeType: `image/${data[1]}`, bytes };
                    const picture = await prepareVoicePicture({ kind: 'image', mimeType: `image/${data[1]}`, bytes, captureId: held.picture.id,
                        ...(held.person.marks.length ? { marks: held.person } : {}),
                        ...(held.voice.marks.length || (!localVoice && held.person.marks.length) ? { voiceMarks: held.voice } : {}) });
                    return !signal.aborted && isCurrent() ? picture : null;
                },
            };
        },
        runWatch: {
            read: key => key === undefined
                ? lastRunWatch?.state ?? null
                : activeRunWatches.get(key)?.state ?? (key === lastRunWatch?.key ? lastRunWatch.state : null),
            subscribe(listener) {
                runWatchListeners.add(listener);
                return () => { runWatchListeners.delete(listener); };
            },
            readSpoken: () => lastRunWatch?.spoken ?? false,
            start: startRunWatch,
            stop(key) { activeRunWatches.get(key)?.watch.stop(); },
        },
        browserWatch: {
            read: selection => selection === watchedBrowser ? browserWatchState : null,
            isActive: selection => selection === watchedBrowser && browserWatch.isActive(),
            readSpoken: () => browserWatchSpoken,
            subscribe(listener) {
                browserWatchListeners.add(listener);
                return () => { browserWatchListeners.delete(listener); };
            },
            start: startBrowserWatch,
            async startShared(locator, continuing) {
                const selection = registered.readVoiceVisualSelection(attempt.attemptId);
                if (!selection || selection.signal.aborted) return 'voice_watch_share_required';
                return new Promise(resolve => startBrowserWatch(selection, { payload: { locator } }, randomUUID(),
                    executeBrowserControl, { continuing, armed: resolve }));
            },
        },
        regionWatch: {
            read: binding => !binding || binding === watchedRegion?.binding ? regionWatchState : null,
            readStream: binding => regionWatch.isActive() && (!binding || binding === watchedRegion?.binding)
                ? watchedRegion?.stream ?? null : null,
            subscribe(listener) {
                regionWatchListeners.add(listener);
                return () => { regionWatchListeners.delete(listener); };
            },
            readSpoken: () => regionWatchSpoken,
            offer(binding, open) { offeredRegionWatch = { binding, open }; },
            startOffered: binding => startOfferedRegionWatch(binding),
            async startShared(continuing) {
                const share = registered.readComputerShare();
                if (!share || share.signal.aborted) return 'voice_watch_share_required';
                return startOfferedRegionWatch(share, continuing, true);
            },
            start: startRegionWatch,
        },
        showDesktopGuidance,
        async showComputerDesktopGuidance(binding, picture, signal) {
            const lifetime = mergeAbortSignals([binding.signal, signal]);
            let shown: VoiceVisualGuidancePresentationResult | undefined;
            try {
                const { createComputerDesktopGuidanceSource }: {
                    createComputerDesktopGuidanceSource(
                        binding: VoiceVisualComputerBinding, picture: ComputerGuidancePicturePort,
                        signal: AbortSignal, makeMarkId: () => string,
                    ): VoiceVisualGuidancePresentationSource | null;
                } = await import('../../../../../packages/voice-visual/src/desktopGuidancePresentation.ts' as string);
                const source = createComputerDesktopGuidanceSource(binding, picture, lifetime.signal, randomUUID);
                if (!source) return { ok: false, error: { code: 'picture_retired' } };
                shown = await showDesktopGuidance(source, { route: '/desktop/voice-guidance', releaseShortcut: 'Super+Shift+Escape' });
                if (shown.ok) void shown.done.then(lifetime.dispose);
                return shown;
            } catch (error) {
                return { ok: false, error };
            } finally {
                if (!shown?.ok) lifetime.dispose();
            }
        },
    };
    if (!attempt.signal.aborted) {
        const unsubscribePrivateEntry = subscribeToPrivateEntry(() => mounted.stopSharing());
        attempt.signal.addEventListener('abort', unsubscribePrivateEntry, { once: true });
    }
    return mounted;
}
