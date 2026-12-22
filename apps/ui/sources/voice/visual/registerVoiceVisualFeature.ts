import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { readVoiceVisualPreferences } from './readVoiceVisualPreferences';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { VoiceBrowserAutomationOperandsV1 } from '@happier-dev/protocol/browser/automation/v1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { randomUUID } from '@/platform/randomUUID';
import type { ComputerNativeGeometryV1 } from '@happier-dev/protocol/computer/v1';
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
    VoiceVisualComputerBinding,
    VoiceVisualBrowserActionDispatch,
    VoiceVisualFormStep,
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
    VoiceVisualComputerFrame,
    VoiceVisualRunWatchResult,
    VoiceVisualWatchState,
    VoiceVisualWorkflowHost,
} from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

import { executeVoiceToolSequence } from '../tools/executeVoiceToolSequence';

export type {
    VoiceVisualAccess,
    VoiceVisualBrowserCall,
    VoiceVisualBrowserPickerInput,
    VoiceVisualComputerBinding,
    VoiceVisualFeatureModule,
    VoiceVisualSelection,
} from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

const executeSharedComputerAction = createFrontDoorActionExecute();

type MountedWorkflowPorts<Call, Result> = Omit<VoiceVisualWorkflowHost<Call, Result>, 'executeSequence' | 'confirmReviewedSubmit'>;
type MountedOrderedWorkflow<Call> = Readonly<{
    pending(): readonly VoiceVisualFormStep<Call>[];
    run<Result>(signal: AbortSignal, ports: MountedWorkflowPorts<Call, Result>, revised?: readonly VoiceVisualFormStep<Call>[]):
        Promise<Result[]>;
}>;

type RegisteredVoiceVisualFeature = Omit<VoiceVisualFeatureModule,
    'createOrderedWorkflow' | 'showDesktopGuidance'
> & Readonly<{
    createOrderedWorkflow<Call>(steps: readonly VoiceVisualFormStep<Call>[]): MountedOrderedWorkflow<Call>;
    executeOrderedWorkflow<Call, Result>(
        steps: readonly VoiceVisualFormStep<Call>[], signal: AbortSignal, ports: MountedWorkflowPorts<Call, Result>,
    ): Promise<Result[]>;
    bindMountedBrowserTools(selection: VoiceVisualSelection | null, execute: VoiceVisualBrowserActionDispatch<ActionExecuteResult>):
        (id: string, input: unknown, requestId: string, signal?: AbortSignal) => Promise<ActionExecuteResult>;
    browserWatch: Readonly<{
        read(selection: VoiceVisualSelection): VoiceVisualWatchState | null;
        subscribe(listener: () => void): () => void;
        start(selection: VoiceVisualSelection, input: VoiceBrowserAutomationOperandsV1, requestId: string,
            execute: VoiceVisualBrowserActionDispatch<ActionExecuteResult>): void;
        stop(selection: VoiceVisualSelection): void;
    }>;
    runWatch: Readonly<{
        read(runKey?: string): VoiceVisualWatchState | null;
        subscribe(listener: () => void): () => void;
        start(runKey: string, wait: (signal: AbortSignal) => Promise<VoiceVisualRunWatchResult>): void;
        stop(runKey: string): void;
    }>;
    /**
     * Watch the region a person marked on the held Computer picture. Live Watch keeps watching after each change until Stop;
     * the other observation modes end the watch on its first change.
     */
    regionWatch: Readonly<{
        read(binding: VoiceVisualComputerBinding): RegionWatchState | null;
        subscribe(listener: () => void): () => void;
        start(binding: VoiceVisualComputerBinding,
            frames: (receive: (frame: VoiceVisualComputerFrame) => void, signal: AbortSignal) => () => void): void;
        stop(binding: VoiceVisualComputerBinding): void;
    }>;
    readSharedContext(): string | null;
    subscribeSharedContext(listener: () => void): () => void;
    readSharedObservation(label: string, turnKind?: 'spoken'): VoiceVisualMediaSource | null;
    prepareSharedSpokenTurn(turnId: string, destination: string, signal: AbortSignal):
        Promise<Readonly<{ images: readonly VoiceMediaImagePart[]; sourceSignal: AbortSignal }> | null>;
    readHeldComputerObservation(
        label: string,
        capture?: (selection: VoiceVisualComputerBinding, signal: AbortSignal) => Promise<boolean>,
        requireMarks?: boolean,
    ): VoiceVisualMediaSource | null;
    showDesktopGuidance(source: VoiceVisualGuidancePresentationSource, presentation: VoiceVisualOverlayPresentation):
        Promise<VoiceVisualGuidancePresentationResult>;
    showComputerDesktopGuidance(binding: VoiceVisualComputerBinding, picture: ComputerGuidancePicturePort, signal: AbortSignal):
        Promise<VoiceVisualGuidancePresentationResult>;
}>;

function readSharedBrowserObservation(selection: VoiceVisualSelection, label: string): VoiceVisualMediaSource {
    const { accountScope, machineId, target, signal: shareSignal } = selection;
    return {
        label,
        signal: shareSignal,
        async readImage(signal) {
            const [{ readRegisteredBrowserRuntimeControlAdapter }, { createManagedChromiumBrowserAnnotationCaptureProvider }, { storage }] =
                await Promise.all([
                    import('@/sync/domains/browser/actions/runtimeControlRegistry'),
                    import('@/sync/domains/browser/context/managedChromiumAnnotationProvider'),
                    import('@/sync/domains/state/storage'),
                ]);
            const readView = () => readRegisteredBrowserRuntimeControlAdapter(target.browserSessionId, target.viewId, accountScope)
                ?.readState()?.viewsById[target.viewId];
            const view = readView();
            if (signal.aborted || shareSignal.aborted || view?.navigationGeneration !== target.navigationGeneration) return null;
            const { serverId } = accountScope;
            const state = storage.getState();
            const machine = state.machineRecordsByServerId?.[serverId]?.[machineId]
                ?? state.machineListByServerId?.[serverId]?.find(candidate => candidate.id === machineId);
            const provider = createManagedChromiumBrowserAnnotationCaptureProvider({
                machineId, serverId, machineHappyHomeDir: machine?.metadata?.happyHomeDir, signal,
            });
            const outcome = await provider.captureViewport({ ...target, capturedAtMs: Date.now(),
                adapterKind: view.adapterKind, browserTarget: view.target });
            if (signal.aborted || shareSignal.aborted || readView()?.navigationGeneration !== target.navigationGeneration
                || outcome.status !== 'captured') return null;
            const prefix = 'data:image/png;base64,';
            const { uri } = outcome.source;
            if (!uri.startsWith(prefix)) return null;
            return { kind: 'image', mimeType: 'image/png', bytes: decodeBase64(uri.slice(prefix.length)) };
        },
    };
}

/** A region watch's state; a continuing Live Watch counts the changes it has reported. */
export type RegionWatchState = VoiceVisualWatchState | Readonly<{ kind: 'region'; status: 'watching'; changes: number }>;

type ComputerGuidancePicturePort = Readonly<{
    primaryDisplayHeight: number;
    read(): Readonly<{ up: boolean; nativeGeometry?: ComputerNativeGeometryV1 }> | null;
    subscribe(listener: () => void): () => void;
}>;

export type { MountedVoiceVisualTurn };

export async function prepareMountedVoiceVisualTurn<Result>(
    feature: VoiceVisualFeatureRegistration | null,
    input: MountedVoiceVisualTurn,
    ports: MountedVoiceVisualTurnPorts<Result>,
): Promise<VoiceVisualMediaResult<Result>> {
    if (!feature) return { status: 'refused', code: 'tool_cancelled' };
    if (!feature.available) return { status: 'sent', result: ports.prepare() };
    return await feature.prepareMountedTurn(input, ports);
}

export type VoiceVisualFeatureRegistration =
    | RegisteredVoiceVisualFeature
    | Readonly<{
        available: false;
        reason: 'voice_visual_not_available';
        message: 'Voice visual assistance is not available in this build.';
    }>;

type VoiceVisualAttemptHost = Pick<VoiceVisualFeatureHost, 'attemptId' | 'signal' | 'readAccountScope'>;

type OptionalVoiceVisualModule = Readonly<{
    createVoiceVisualFeature(host: VoiceVisualFeatureHost): VoiceVisualFeatureModule;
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
    const feature = await loadVoiceVisualFeature();
    if (!feature) {
        return {
            available: false,
            reason: 'voice_visual_not_available',
            message: 'Voice visual assistance is not available in this build.',
        };
    }

    const [{ isBrowserVoiceViewActionIdV1, readBrowserVoiceActionBindingV1 }, { findVoiceExecutionActionSpec }, { DaemonBrowserViewListResponseV1Schema }, {
        BrowserAutomationActionResultV1Schema, BrowserAutomationInterruptedResultV1Schema,
        BrowserReviewedClickPayloadV1Schema, VoiceBrowserAutomationOperandsV1Schema,
    }] = await Promise.all([
        import('@happier-dev/protocol/actions/actionIdsBrowser'),
        import('@happier-dev/protocol/actions/actionSpecs'),
        import('@happier-dev/protocol/browser/control/v1'),
        import('@happier-dev/protocol/browser/automation/v1'),
    ]);
    const registered = feature.createVoiceVisualFeature({
        ...attempt,
        accountScopesEqual: areServerAccountScopesEqual,
        createBrowserViewId: randomUUID,
        mergeSignals: mergeAbortSignals,
    });
    const createOrderedWorkflow: RegisteredVoiceVisualFeature['createOrderedWorkflow'] = steps => {
        const workflow = registered.createOrderedWorkflow(steps);
        return {
            pending: workflow.pending,
            async run(signal, ports, revised) {
                const lifetime = mergeAbortSignals([attempt.signal, signal]);
                try {
                    return await workflow.run(lifetime.signal, {
                        ...ports,
                        executeSequence: executeVoiceToolSequence,
                        async confirmReviewedSubmit(proposal, signal) {
                            const [{ Modal }, { t }] = await Promise.all([import('@/modal'), import('@/text')]);
                            return Modal.confirm(t('voicePresence.reviewedSubmit.title'), t('voicePresence.reviewedSubmit.message'), {
                                confirmText: t('voicePresence.reviewedSubmit.submit'), signal,
                                facts: [
                                    { label: t('voicePresence.reviewedSubmit.control'), value: proposal.locator },
                                    { label: t('voicePresence.reviewedSubmit.field'), value: proposal.field.locator },
                                    { label: t('voicePresence.reviewedSubmit.value'), value: proposal.field.value },
                                ],
                            });
                        },
                    }, revised);
                } finally {
                    lifetime.dispose();
                }
            },
        };
    };
    const executeOrderedWorkflow: RegisteredVoiceVisualFeature['executeOrderedWorkflow'] =
        (steps, signal, ports) => createOrderedWorkflow(steps).run(signal, ports);
    const cancelled = { ok: false, errorCode: 'tool_cancelled', error: 'tool_cancelled' } as const;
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
    const bindMountedBrowserTools: RegisteredVoiceVisualFeature['bindMountedBrowserTools'] =
        (selection, execute) => async (actionId, input, actionRequestId, signal) => {
            if (isBrowserVoiceViewActionIdV1(actionId)) {
                const parsed = findVoiceExecutionActionSpec(actionId, 'mounted_client')?.surfaceBindings?.voice?.inputSchema?.safeParse(input ?? {});
                if (!parsed?.success) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
                return registered.executeBrowserAction({ actionId, actionRequestId, operands: parsed.data as Record<string, unknown>, selection, signal },
                    async (id, request, context) => {
                        const result = await execute(id, request, context);
                        if (!result.ok || readBrowserVoiceActionBindingV1(id)?.kind !== 'listViews' || !selection) return result;
                        const listed = DaemonBrowserViewListResponseV1Schema.safeParse(result.result);
                        if (!listed.success) return { ok: false, errorCode: 'invalid_rpc_response', error: 'invalid_rpc_response' };
                        const { browserSessionId, viewId } = selection.target;
                        const views = listed.data.views.some(view => view.browserSessionId === browserSessionId && view.viewId === viewId)
                            ? [{ viewId, title: selection.source?.title ?? null, url: selection.source?.url ?? null }]
                            : [];
                        return { ...result, result: { views } };
                    });
            }
            const parsed = VoiceBrowserAutomationOperandsV1Schema.safeParse(input);
            if (!parsed.success) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
            const { payload, timeoutMs } = parsed.data;
            return registered.executeBrowserAction({ actionId, actionRequestId, operands: { ...payload, timeoutMs }, selection, signal },
                async (id, request, context) => {
                    if (request.actionKind !== 'click') return settleBrowserResult(await execute(id, request, context));
                    const checked = BrowserReviewedClickPayloadV1Schema.safeParse(request.payload);
                    if (!checked.success) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
                    const [result] = await executeOrderedWorkflow<never, ActionExecuteResult>(
                        [{ kind: 'submit', proposal: checked.data.reviewedClick }], context.signal, {
                            prepareAction: () => ({ refusal: cancelled }),
                            cancelUnstarted: () => cancelled,
                            async executeReviewedClick({ payload }, signal) {
                                const result = settleBrowserResult(await execute(id, { ...request, payload }, { ...context, signal }));
                                return { result, permitsNextEffect: result.ok };
                            },
                        });
                    return result ?? cancelled;
                });
        };
    const runWatchListeners = new Set<() => void>();
    let watchedRun: string | null = null;
    let runWatchState: VoiceVisualWatchState | null = null;
    const runWatch = registered.createVoiceWatch(state => {
        runWatchState = state;
        for (const listener of runWatchListeners) listener();
    }, error => fireAndForget(Promise.reject(error), { tag: 'VoiceRunWatch.cleanup' }));
    const browserWatchListeners = new Set<() => void>();
    let watchedBrowser: VoiceVisualSelection | null = null;
    let browserWatchState: VoiceVisualWatchState | null = null;
    const browserWatch = registered.createVoiceWatch(state => {
        browserWatchState = state;
        for (const listener of browserWatchListeners) listener();
    }, error => fireAndForget(Promise.reject(error), { tag: 'VoiceBrowser.watch.cleanup' }));
    const regionWatchListeners = new Set<() => void>();
    let watchedRegion: Readonly<{
        binding: VoiceVisualComputerBinding;
        frames: Parameters<RegisteredVoiceVisualFeature['regionWatch']['start']>[1];
        continuing: boolean;
        changes: number;
    }> | null = null;
    let regionWatchState: RegionWatchState | null = null;
    const publishRegion = (state: RegionWatchState) => {
        regionWatchState = state;
        for (const listener of regionWatchListeners) listener();
    };
    function startRegion(watched: NonNullable<typeof watchedRegion>): void {
        watchedRegion = watched;
        const source = registered.createComputerRegionWatchSource(watched.binding, watched.frames);
        if (source) regionWatch.start(source);
        else {
            regionWatch.stop();
            publishRegion({ kind: 'region', status: 'unavailable', code: 'target_unavailable' });
        }
    }
    const regionWatch = registered.createVoiceWatch(state => {
        const watched = watchedRegion;
        if (state.status === 'changed' && watched?.continuing && !attempt.signal.aborted && !watched.binding.signal.aborted) {
            // Live Watch reports the change and watches on, comparing the next frames with the changed picture.
            startRegion({ ...watched, changes: watched.changes + 1 });
            return;
        }
        publishRegion(state.status === 'watching' && watched?.changes ? { ...state, status: 'watching', changes: watched.changes } : state);
    }, error => fireAndForget(Promise.reject(error), { tag: 'VoiceComputer.regionWatch.cleanup' }));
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
    const mounted: RegisteredVoiceVisualFeature = {
        ...registered,
        readSharedContext() {
            const computer = registered.readComputerShare();
            if (!computer) return null;
            const source = computer.source.target.kind === 'window' ? 'Computer window' : 'Computer display';
            const observe = 'Call action_execute with computer.capture for an image or computer.query for accessibility.';
            const input = computer.access === 'use'
                ? ' Use computer.input through action_execute for requested input against the current capture.'
                : '';
            return `A ${source} is shared in ${computer.access} mode. ${observe}${input} Handle requests about this source here without delegating to a coding session.`;
        },
        subscribeSharedContext: registered.subscribeComputerShare,
        readSharedObservation(label, turnKind) {
            const computer = registered.readComputerShare();
            const browser = registered.readVoiceVisualSelection(attempt.attemptId);
            const scope = computer?.accountScope ?? browser?.accountScope;
            if (!scope) return null;
            const { observationMode } = readVoiceVisualPreferences(scope);
            const snapshot = observationMode === 'turn_snapshot' || observationMode === 'auto';
            if (!computer) return browser && snapshot ? readSharedBrowserObservation(browser, label) : null;
            return mounted.readHeldComputerObservation(label, snapshot ? async (selection, signal) => {
                const result = await registered.executeComputerAction('computer.capture', {}, scope,
                    (input, { account, machineId, signal: captureSignal }) => executeSharedComputerAction('computer.capture', input, {
                        surface: 'ui', authority: 'present_user', defaultSessionId: null,
                        runtimeAccountId: account.accountId, expectedAccountId: account.accountId, serverId: account.serverId,
                        externalActionTarget: { kind: 'machine', machineId }, signal: captureSignal,
                    }), signal, selection);
                return result.ok && !selection.signal.aborted;
            } : undefined, turnKind === 'spoken' && !snapshot);
        },
        async prepareSharedSpokenTurn(turnId, destination, signal) {
            const accountScope = attempt.readAccountScope();
            const source = accountScope && mounted.readSharedObservation('Shared visual source', 'spoken');
            if (!accountScope || !source || signal.aborted) return null;
            const lifetime = mergeAbortSignals([source.signal, signal]);
            try {
                // Starting the share disclosed sending pictures to this attempt's provider.
                const observation = await registered.prepareMountedTurn({
                    turnId, text: '', accountScope, source: { ...source, signal: lifetime.signal }, confirm: async () => true,
                }, { native: destination, prepare: media => media?.parts.filter(part => part.kind === 'image') ?? [] });
                return observation.status === 'sent' && observation.result.length
                    ? { images: observation.result, sourceSignal: source.signal } : null;
            } finally {
                lifetime.dispose();
            }
        },
        createOrderedWorkflow,
        executeOrderedWorkflow,
        bindMountedBrowserTools,
        readHeldComputerObservation(label, capture, requireMarks = false) {
            const selection = registered.readComputerShare();
            if (!selection || selection.signal.aborted) return null;
            const initial = selection.marks.read();
            const annotated = !!(initial?.person.marks.length || initial?.person.crop || initial?.voice.marks.length);
            if ((!capture && !initial?.picture.uri) || (requireMarks && !annotated)) return null;
            return {
                label,
                signal: selection.signal,
                async readImage(signal) {
                    if (signal.aborted || selection.signal.aborted) return null;
                    let held = initial;
                    if (capture && !annotated) {
                        if (!await capture(selection, signal)) return null;
                        held = selection.marks.read();
                    }
                    const uri = held?.picture.uri;
                    if (!held || !uri) return null;
                    const isCurrent = () => !signal.aborted && !selection.signal.aborted
                        && selection.marks.read()?.person === held.person;
                    if (!isCurrent()) return null;
                    if (held.person.crop) {
                        const { flattenAnnotatedImage } = await import('@/components/ui/media/annotation/flattenImage');
                        if (!isCurrent()) return null;
                        const image = await flattenAnnotatedImage({ uri, ...held.picture.image }, held.person);
                        return image.ok && isCurrent() ? { kind: 'image', mimeType: 'image/png', bytes: image.png } : null;
                    }
                    const data = /^data:image\/(png|jpeg|webp);base64,/.exec(uri);
                    if (!data) return null;
                    const bytes = decodeBase64(uri.slice(data[0].length));
                    return bytes.length ? { kind: 'image', mimeType: `image/${data[1]}`, bytes,
                        ...(held.person.marks.length ? { marks: held.person } : {}) } : null;
                },
            };
        },
        runWatch: {
            read: key => key === undefined || key === watchedRun ? runWatchState : null,
            subscribe(listener) {
                runWatchListeners.add(listener);
                return () => { runWatchListeners.delete(listener); };
            },
            start(key, wait) {
                if (attempt.signal.aborted) return;
                watchedRun = key;
                runWatch.start(registered.createRunWatchSource(attempt.signal, wait));
            },
            stop(key) { if (key === watchedRun) runWatch.stop(); },
        },
        browserWatch: {
            read: selection => selection === watchedBrowser ? browserWatchState : null,
            subscribe(listener) {
                browserWatchListeners.add(listener);
                return () => { browserWatchListeners.delete(listener); };
            },
            start(selection, input, requestId, execute) {
                if (attempt.signal.aborted) return;
                watchedBrowser = selection;
                browserWatch.start(registered.createBrowserWatchSource(selection, async (held, signal) => {
                    const result = await bindMountedBrowserTools(held, execute)('browser.automation.waitFor', input, requestId, signal);
                    if (!result.ok) return { status: 'unavailable', code: result.errorCode, cause: result };
                    const wait = BrowserAutomationActionResultV1Schema.safeParse(result.result);
                    if (wait.success && wait.data.status === 'succeeded') return { status: 'matched' };
                    return { status: 'unavailable', code: 'browser_condition_unavailable', cause: result };
                }));
            },
            stop(selection) { if (selection === watchedBrowser) browserWatch.stop(); },
        },
        regionWatch: {
            read: binding => binding === watchedRegion?.binding ? regionWatchState : null,
            subscribe(listener) {
                regionWatchListeners.add(listener);
                return () => { regionWatchListeners.delete(listener); };
            },
            start(binding, frames) {
                if (attempt.signal.aborted) return;
                // The person's observation preference is read once, when they start this watch.
                const continuing = readVoiceVisualPreferences(binding.accountScope).observationMode === 'live_watch';
                startRegion({ binding, frames, continuing, changes: 0 });
            },
            stop(binding) { if (binding === watchedRegion?.binding) regionWatch.stop(); },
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
    return mounted;
}
