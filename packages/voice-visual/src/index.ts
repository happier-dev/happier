import type {
    VoiceVisualAccess,
    VoiceVisualBrowserActionDispatch,
    VoiceVisualBrowserPickerInput,
    VoiceVisualComputerBinding,
    VoiceVisualFeatureHost,
    VoiceVisualFeatureModule,
    VoiceVisualRefusal,
    VoiceVisualSelection,
} from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

import { readBrowserVoiceActionBindingV1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { COMPUTER_CAPTURE_ACTION_ID, COMPUTER_INPUT_ACTION_ID, COMPUTER_QUERY_ACTION_ID, COMPUTER_RECORDING_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { BrowserAutomationActionResultV1Schema, isBrowserAutomationPageObservationV1 } from '@happier-dev/protocol/browser/automation/v1';
import { ComputerActionResultV1Schema } from '@happier-dev/protocol/computer/v1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';

import { mountVoiceBrowserPicker } from './browserPicker.js';
import { createBrowserPictures } from './browserPictures.js';
import { computerCaptureReceipt, createComputerShareDisclosure, createVoicePictureMarks, executeComputerAnnotation, presentComputerCapture, readComputerPictureConcealment, shouldReuseComputerPicture } from './computerSharing.js';
import { showDesktopGuidance } from './desktopGuidance.js';
import { prepareMountedVoiceVisualTurn } from './multimodalClient.js';
import { createBrowserWatchSource, createComputerRegionWatchSource, createRunWatchSource, createVoiceWatch } from './watch.js';

export type { VoiceVisualFeatureModule } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';
export { connectDesktopGuidancePresenter, presentDesktopGuidance } from './desktopGuidancePresentation.js';
export { readComputerPictureConcealment, recordComputerPicturePoint, shouldReuseComputerPicture } from './computerSharing.js';

const PAGE_DATA = ['page_text', 'page_structure', 'screenshots'] as const;

function refuse(code: VoiceVisualRefusal['errorCode']): VoiceVisualRefusal {
    return { ok: false, errorCode: code, error: code };
}

function requireUse(access: VoiceVisualAccess): VoiceVisualRefusal | undefined {
    if (access === 'see') return refuse('share_use_required');
}

export function createVoiceVisualFeature(host: VoiceVisualFeatureHost): VoiceVisualFeatureModule {
    type ReviewUse = NonNullable<ReturnType<VoiceVisualFeatureModule['reviewUseOfShare']>>;
    type ComputerBinding = VoiceVisualComputerBinding & { marks: ReturnType<typeof createVoicePictureMarks> };
    type Selection = Readonly<
        | { kind: 'browser'; binding: VoiceVisualSelection; picture: ReturnType<typeof createBrowserPictures>; platform: NonNullable<ReturnType<VoiceVisualBrowserPickerInput['readView']>>['platform']; reviewUse?(): ReviewUse | null; release(): void }
        | { kind: 'computer'; binding: ComputerBinding; reviewUse?(): ReviewUse | null; release(): void }
    > | null;
    let selected: Selection = null;
    let awaitingLook: VoiceVisualSelection | VoiceVisualComputerBinding | null = null;
    /** The Machine refused input against this picture, so only a new one helps, whatever is marked on it. */
    let outdatedPictureId: string | null = null;
    const shareListeners = new Set<() => void>();
    const readComputerShare = () => selected?.kind === 'computer' ? selected.binding : null;
    function setSelected(next: Selection): void {
        if (selected === next) return;
        awaitingLook = null;
        selected = next;
        for (const listener of shareListeners) listener();
    }

    function clearVoiceVisualTarget(selection: VoiceVisualSelection): void {
        if (selected?.binding === selection) selected.release();
    }

    host.signal.addEventListener('abort', () => selected?.release(), { once: true });

    function canShare(input: Pick<VoiceVisualBrowserPickerInput, 'accountLifetime'>): boolean {
        return !host.signal.aborted && input.accountLifetime.isCurrent()
            && host.accountScopesEqual(host.readAccountScope(), input.accountLifetime.scope);
    }

    function selectVoiceVisualTarget(
        input: VoiceVisualBrowserPickerInput,
        target: VoiceVisualSelection['target'],
        access: VoiceVisualSelection['access'],
        platform: NonNullable<ReturnType<VoiceVisualBrowserPickerInput['readView']>>['platform'],
        reviewUse?: (binding: VoiceVisualSelection) => ReviewUse | null,
    ): VoiceVisualSelection | null {
        const previous = selected;
        const controller = new AbortController();
        const binding: VoiceVisualSelection = {
            attemptId: host.attemptId, accountScope: input.accountLifetime.scope,
            ...(input.imageDestination ? { imageDestination: input.imageDestination } : {}),
            target: { ...target }, machineId: input.machineId, access, signal: controller.signal,
        };
        let retirement: ReturnType<typeof input.accountLifetime.onRetire> | undefined;
        setSelected({
            kind: 'browser',
            binding,
            picture: createBrowserPictures(binding, host.browserPictures),
            platform,
            ...(reviewUse ? { reviewUse: () => reviewUse(binding) } : {}),
            release: () => {
                if (selected?.binding === binding) setSelected(null);
                retirement?.dispose();
                controller.abort();
            },
        });
        retirement = input.accountLifetime.onRetire(() => clearVoiceVisualTarget(binding));
        if (controller.signal.aborted) retirement.dispose();
        previous?.release();
        return controller.signal.aborted ? null : binding;
    }

    const feature: VoiceVisualFeatureModule = {
        available: true,
        mountVoiceBrowserPicker: (input, signal) => mountVoiceBrowserPicker(feature, input, signal),
        createComputerShareDisclosure(proposal, selectionSignal, admit) {
            return createComputerShareDisclosure(proposal, selectionSignal, async (share, signal) => {
                const lifetime = host.mergeSignals([host.signal, signal]);
                try {
                    if (lifetime.signal.aborted) return refuse('tool_cancelled');
                    return await admit(share, lifetime.signal);
                } finally {
                    lifetime.dispose();
                }
            });
        },
        createVoicePictureMarks(selectionSignal) {
            return createVoicePictureMarks(host.mergeSignals([host.signal, selectionSignal]).signal);
        },
        reviewComputerShare(proposal, input) {
            return createComputerShareDisclosure(proposal, input.signal, async share => {
                if (!canShare(input) || !input.sourceId.trim()) return refuse('target_unavailable');
                const controller = new AbortController();
                const previous = selected;
                let retirement: ReturnType<typeof input.accountLifetime.onRetire> | undefined;
                const binding: ComputerBinding = {
                    ...share, sourceId: input.sourceId, accountScope: input.accountLifetime.scope, signal: controller.signal,
                    marks: createVoicePictureMarks(controller.signal),
                    release() {
                        if (selected?.binding === binding) setSelected(null);
                        retirement?.dispose();
                        controller.abort();
                    },
                };
                const canUpgrade = () => {
                    if (selected?.binding !== binding || binding.signal.aborted || !canShare(input)) return false;
                    const held = binding.marks.read();
                    return !held || !readComputerPictureConcealment(held.person);
                };
                const reviewUse = share.access === 'see' && input.allowUse ? () => canUpgrade() ? {
                    ...(share.title ? { title: share.title } : {}),
                    destination: share.processingDestination,
                    async share() {
                        if (!canUpgrade()) return null;
                        const next = await feature.reviewComputerShare({ ...proposal, access: 'use' },
                            { ...input, signal: binding.signal }).share();
                        if (!('marks' in next) || next.signal.aborted) return null;
                        awaitingLook = next;
                        return next;
                    },
                } : null : undefined;
                setSelected({ kind: 'computer', binding, release: binding.release, ...(reviewUse ? { reviewUse } : {}) });
                retirement = input.accountLifetime.onRetire(binding.release);
                if (controller.signal.aborted) retirement.dispose();
                previous?.release();
                if (!controller.signal.aborted) input.onShared?.(binding);
                return controller.signal.aborted ? refuse('tool_cancelled') : binding;
            });
        },
        reviewUseOfShare(selection) {
            return selected?.binding === selection ? selected.reviewUse?.() ?? null : null;
        },
        readComputerShare,
        subscribeShare(listener) {
            shareListeners.add(listener);
            return () => { shareListeners.delete(listener); };
        },
        async executeComputerAction(actionId, operands, scope, dispatch, signal, share = readComputerShare(), refreshPicture = false) {
            if (!share || !host.accountScopesEqual(share.accountScope, scope)) return refuse('target_unavailable');
            if (actionId === COMPUTER_INPUT_ACTION_ID) {
                const refusal = requireUse(share.access);
                if (refusal) return refusal;
                if (awaitingLook === share) return refuse('observation_required');
            }
            const lifetime = host.mergeSignals([share.signal, signal]);
            try {
                if (lifetime.signal.aborted) return refuse('tool_cancelled');
                const readHeldResult = (): ActionExecuteResult | undefined => {
                    const held = share.marks.read();
                    if (!held) return;
                    if (actionId === COMPUTER_QUERY_ACTION_ID && readComputerPictureConcealment(held.person)) return refuse('access_denied');
                    if (actionId !== COMPUTER_CAPTURE_ACTION_ID) return;
                    const needsNewPicture = refreshPicture === true || held.picture.id === outdatedPictureId;
                    if (!shouldReuseComputerPicture(held.person, !needsNewPicture && refreshPicture === 'automatic' && !share.marks.isDrawingAnswered())) return;
                    if (needsNewPicture) return refuse('access_denied');
                    if (!held.picture.geometry) return refuse('target_unavailable');
                    if (refreshPicture === false) share.marks.present({ ...held.picture, chosen: true });
                    if (awaitingLook === share) awaitingLook = null;
                    return { ok: true, result: computerCaptureReceipt(held.picture.id, held.picture.geometry) };
                };
                const heldResult = readHeldResult();
                if (heldResult) return heldResult;
                const request = actionId === COMPUTER_RECORDING_ACTION_IDS_V1.start
                    ? { durationMs: operands?.durationMs, destination: { kind: 'capture' } }
                    : operands;
                const result = await dispatch({ ...request, ...share.source, sourceId: share.sourceId }, {
                    account: share.accountScope, machineId: share.source.machineId, signal: lifetime.signal,
                });
                if (actionId === COMPUTER_INPUT_ACTION_ID) {
                    const action = result.ok ? ComputerActionResultV1Schema.safeParse(result.result).data : null;
                    const code = !result.ok ? result.errorCode : action?.status === 'failed' ? action.code : null;
                    if (code === 'observation_required' || code === 'stale_capture') outdatedPictureId = share.marks.read()?.picture.id ?? null;
                    return result;
                }
                if (lifetime.signal.aborted) return refuse('tool_cancelled');
                if (awaitingLook === share && result.ok) {
                    const status = readRecord(result.result).status;
                    if ((actionId === COMPUTER_CAPTURE_ACTION_ID && status === 'captured')
                        || (actionId === COMPUTER_QUERY_ACTION_ID && status === 'queried')) awaitingLook = null;
                }
                return readHeldResult() ?? (actionId === COMPUTER_CAPTURE_ACTION_ID ? presentComputerCapture(share, result, refreshPicture === false) : result);
            } catch (error) {
                if (lifetime.signal.aborted) return refuse('tool_cancelled');
                throw error;
            } finally {
                lifetime.dispose();
            }
        },
        executeComputerAnnotation(request) {
            const current = selected;
            const { target } = request.input;
            const marks = target.kind === 'capture' && current && host.accountScopesEqual(current.binding.accountScope, request.input.scope)
                ? (current.kind === 'computer' ? current.binding.marks : current.picture.readAnnotationTarget(target.captureRef)) : undefined;
            if (marks === 'person_marks') return { status: 'unavailable', reason: 'annotation.personMarks' };
            return executeComputerAnnotation(marks, request);
        },
        readBrowserPictures(scope, target) {
            if (selected?.kind !== 'browser') return null;
            const binding = selected.binding;
            return host.accountScopesEqual(binding.accountScope, scope) && binding.target.browserSessionId === target.browserSessionId
                && binding.target.viewId === target.viewId ? selected.picture.viewer : null;
        },
        presentComputerCapture,
        prepareMountedTurn: (input, ports) => prepareMountedVoiceVisualTurn(host, input, ports),
        createVoiceWatch: createVoiceWatch(host.signal),
        createRunWatchSource,
        createComputerRegionWatchSource,
        createBrowserWatchSource,
        async showDesktopGuidance(invoke, source, presentation) {
            const lifetime = host.mergeSignals([host.signal, source.signal]);
            const result = await showDesktopGuidance(invoke, { ...source, signal: lifetime.signal }, presentation)
                .catch(error => {
                    lifetime.dispose();
                    throw error;
                });
            if (result.ok) {
                void result.done.then(lifetime.dispose, lifetime.dispose);
            } else {
                lifetime.dispose();
            }
            return result;
        },
        readVoiceBrowserPicker(input) {
            if (!canShare(input) || !input.processingDestination.trim()) return null;

            // Keep the presented row and navigation together. Share only resolves that exact view.
            const views = new Map(input.listViews().map(view => [view.key, {
                row: { key: view.key, title: view.title, url: view.url },
                target: { browserSessionId: view.browserSessionId, viewId: view.viewId,
                    navigationGeneration: view.navigationGeneration },
            }]));
            return {
                rows: Array.from(views.values(), view => view.row),
                disclose({ key, access }) {
                    const view = views.get(key);
                    if (!view) return null;
                    let shared = false;
                    const { target } = view;
                    const readSameTab = () => {
                        const current = input.readView(key);
                        return current && current.browserSessionId === target.browserSessionId && current.viewId === target.viewId
                            ? current : null;
                    };
                    const reviewUse = access === 'see' && input.allowUse !== false ? (binding: VoiceVisualSelection) => {
                        const readReviewableTab = () => selected?.binding === binding && canShare(input)
                            && !host.hasConcealedBrowserDraft?.(binding) ? readSameTab() : null;
                        const observed = readReviewableTab();
                        if (!observed) return null;
                        const reviewed = { ...binding.target, navigationGeneration: observed.navigationGeneration };
                        return {
                            ...(observed.title ? { title: observed.title } : {}),
                            destination: input.processingDestination,
                            async share() {
                                const current = readReviewableTab();
                                if (!current || current.navigationGeneration !== reviewed.navigationGeneration) return null;
                                const next = selectVoiceVisualTarget(input, reviewed, 'use', current.platform);
                                if (next) awaitingLook = next;
                                return next;
                            },
                        };
                    } : undefined;
                    return {
                        disclosure: { source: view.row, processingDestination: input.processingDestination, data: PAGE_DATA, access },
                        share() {
                            if (shared || !canShare(input)) return false;

                            const current = readSameTab();
                            if (!current || current.navigationGeneration !== target.navigationGeneration) return false;

                            shared = true;
                            return selectVoiceVisualTarget(input, target, access, current.platform, reviewUse) !== null;
                        },
                    };
                },
            };
        },
        readVoiceVisualSelection(attemptId) {
            return attemptId === host.attemptId && selected?.kind === 'browser' ? selected.binding : null;
        },
        clearVoiceVisualTarget,
        async executeBrowserAction(call, execute) {
            const { selection, actionId, actionRequestId, operands } = call;
            if (!selection) return refuse('target_unavailable');
            if (selected?.kind !== 'browser' || selection !== selected.binding || call.signal?.aborted) return refuse('tool_cancelled');

            const action = readBrowserVoiceActionBindingV1(actionId);
            if (!action) return refuse('target_unavailable');
            const { kind, access } = action;
            if (access === 'use' && kind !== 'cancelActive') {
                const refusal = requireUse(selection.access);
                if (refusal) return refusal;
                if (awaitingLook === selection) return refuse('observation_required');
            }
            if (kind === 'click' && !('reviewedClick' in operands)) return refuse('invalid_tool_call');
            const readIsConcealed = () => access === 'see' && host.hasConcealedBrowserDraft?.(selection);
            if (readIsConcealed()) return refuse('access_denied');

            if (!actionRequestId.trim() || 'browserSessionId' in operands || 'viewId' in operands || 'navigationGeneration' in operands) {
                return refuse('invalid_tool_call');
            }

            const { timeoutMs, ...payload } = operands;
            const { browserSessionId, viewId } = selection.target;
            let request: Parameters<VoiceVisualBrowserActionDispatch<unknown>>[1];
            switch (kind) {
                case 'listViews':
                    request = { browserSessionId };
                    break;
                case 'focusView':
                    request = { kind, commandId: actionRequestId, browserSessionId, viewId };
                    break;
                case 'openView': {
                    if (typeof payload.url !== 'string') return refuse('invalid_tool_call');
                    if (!selected.platform) return refuse('target_unavailable');
                    const newViewId = host.createBrowserViewId();
                    request = {
                        kind, commandId: actionRequestId, browserSessionId, viewId: newViewId, openerViewId: viewId,
                        target: { kind: 'externalUrl', targetId: newViewId, url: payload.url },
                        platform: selected.platform, engineOverride: 'managed', focus: true,
                    };
                    break;
                }
                case 'cancelActive':
                    request = { browserSessionId, viewId };
                    break;
                default:
                    request = {
                        v: 1, ...selection.target,
                        navigationGeneration: call.observedNavigationGeneration ?? selection.target.navigationGeneration,
                        actionKind: kind, payload, timeoutMs,
                        automationRequestId: actionRequestId, requestedBy: 'agent',
                        requesterRef: { kind: 'account', id: selection.accountScope.accountId },
                    };
            }
            const merged = host.mergeSignals([selection.signal, call.signal]);
            try {
                const dispatch = (sent: typeof request, requestId: string) =>
                    execute(action.id as Parameters<VoiceVisualBrowserActionDispatch<unknown>>[0], sent, {
                        surface: 'voice', authority: 'account_automation', voiceActionTransport: 'mounted_client',
                        ...(selection.access === 'use' ? { shareConsentGranted: true as const } : {}),
                        serverId: selection.accountScope.serverId, expectedAccountId: selection.accountScope.accountId,
                        externalActionTarget: { kind: 'machine', machineId: selection.machineId },
                        defaultSessionId: null, actionRequestId: requestId, signal: merged.signal,
                    });
                // The person shares the tab, so its next page is shared too, however late it opened. The target names the page
                // Voice last saw: a look moves on to the page shown now, a step on the page is refused until Voice looked.
                const readPage = (settled: unknown) => {
                    const { result: answer, details } = readRecord(settled);
                    const parsed = BrowserAutomationActionResultV1Schema.safeParse(answer ?? details);
                    return parsed.success ? parsed.data : null;
                };
                if (access === 'use' && 'automationRequestId' in request) selected.picture.leaveForLivePage();
                let result = await dispatch(request, actionRequestId);
                const page = readPage(result);
                let observedNavigationGeneration: number | undefined;
                if (call.observedNavigationGeneration === undefined && access === 'see' && 'automationRequestId' in request && page?.errorCode === 'stale_navigation'
                    && page.navigationGenerationBefore === page.navigationGenerationAfter && !merged.signal.aborted) {
                    const { navigationGenerationAfter: navigationGeneration } = page;
                    const requestId = `${actionRequestId}:${navigationGeneration}`;
                    result = await dispatch({ ...request, navigationGeneration, automationRequestId: requestId }, requestId);
                    if (result.ok && isBrowserAutomationPageObservationV1(request)) observedNavigationGeneration = navigationGeneration;
                }
                if (merged.signal.aborted && access === 'see' && result.ok) return refuse('tool_cancelled');
                if (readIsConcealed()) return refuse('access_denied');
                if (awaitingLook === selection && result.ok && 'automationRequestId' in request && isBrowserAutomationPageObservationV1(request)) {
                    awaitingLook = null;
                }
                if (observedNavigationGeneration !== undefined) {
                    Object.assign(selection.target, { navigationGeneration: observedNavigationGeneration });
                    call.onPageChanged?.();
                }
                return result;
            } finally {
                merged.dispose();
            }
        },
    };
    return feature;
}
