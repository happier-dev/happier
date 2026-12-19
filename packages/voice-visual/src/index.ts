import type {
    VoiceVisualBrowserPickerInput,
    VoiceVisualFeatureHost,
    VoiceVisualFeatureModule,
    VoiceVisualRefusal,
    VoiceVisualSelection,
} from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

import { bindVoiceBrowserActions, mountVoiceBrowserPicker } from './browserPicker.js';
import { createComputerShareDisclosure, createVoicePictureMarks } from './computerSharing.js';
import { acknowledgeDesktopGuidancePaint, showDesktopGuidance } from './desktopGuidance.js';
import { createGlanceController } from './glanceController.js';
import { createVisualHandoff } from './handoff.js';
import { createMultimodalClient } from './multimodalClient.js';
import { executeOrderedWorkflow, executeVoiceCodeModeOperation, prepareReviewedSubmit } from './orderedWorkflow.js';
import { createBrowserWatchSource, createRegionWatchSource, createRunWatchSource, createVoiceWatch } from './watch.js';

export type { VoiceVisualFeatureModule } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

const PAGE_DATA = ['page_text', 'page_structure'] as const;

function refuse(code: VoiceVisualRefusal['errorCode']): VoiceVisualRefusal {
    return { ok: false, errorCode: code, error: code };
}

export function createVoiceVisualFeature(host: VoiceVisualFeatureHost): VoiceVisualFeatureModule {
    let selected: Readonly<{ binding: VoiceVisualSelection; release(): void }> | null = null;

    function clearVoiceVisualTarget(selection: VoiceVisualSelection): void {
        if (selected?.binding === selection) selected.release();
    }

    host.signal.addEventListener('abort', () => selected?.release(), { once: true });

    function canShare(input: VoiceVisualBrowserPickerInput): boolean {
        return !host.signal.aborted && input.accountLifetime.isCurrent()
            && host.accountScopesEqual(host.readAccountScope(), input.accountLifetime.scope);
    }

    function selectVoiceVisualTarget(
        input: VoiceVisualBrowserPickerInput,
        target: VoiceVisualSelection['target'],
        access: VoiceVisualSelection['access'],
    ): boolean {
        const previous = selected;
        const controller = new AbortController();
        const binding: VoiceVisualSelection = {
            attemptId: host.attemptId, accountScope: input.accountLifetime.scope,
            target, machineId: input.machineId, access, signal: controller.signal,
        };
        let retirement: ReturnType<typeof input.accountLifetime.onRetire> | undefined;
        selected = {
            binding,
            release: () => {
                if (selected?.binding === binding) selected = null;
                retirement?.dispose();
                controller.abort();
            },
        };
        retirement = input.accountLifetime.onRetire(() => clearVoiceVisualTarget(binding));
        if (controller.signal.aborted) retirement.dispose();
        previous?.release();
        return !controller.signal.aborted;
    }

    const feature: VoiceVisualFeatureModule = {
        available: true,
        mountVoiceBrowserPicker: (input, signal) => mountVoiceBrowserPicker(feature, input, signal),
        bindVoiceBrowserActions: execute => bindVoiceBrowserActions(feature, host.attemptId, execute),
        createGlanceController(ports, surfaceSignal) {
            return createGlanceController(ports, host.mergeSignals([host.signal, surfaceSignal]).signal);
        },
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
        createVisualHandoff: ports => createVisualHandoff(host.signal, ports),
        createMultimodalClient(ports) {
            const scope = host.readAccountScope();
            if (!scope || host.signal.aborted) return null;
            return createMultimodalClient({ signal: host.signal, mergeSignals: host.mergeSignals, send: ports.send }, scope, ports.readRoute);
        },
        executeOrderedWorkflow,
        prepareReviewedSubmit,
        executeVoiceCodeModeOperation,
        createVoiceWatch: (publish, reportCleanupError) => createVoiceWatch(host.signal, publish, reportCleanupError),
        createRunWatchSource,
        createRegionWatchSource,
        createBrowserWatchSource,
        acknowledgeDesktopGuidancePaint,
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
                    return {
                        disclosure: { source: view.row, processingDestination: input.processingDestination, data: PAGE_DATA, access },
                        share() {
                            if (shared || !canShare(input)) return false;

                            const current = input.readView(key);
                            const target = view.target;
                            if (!current || current.browserSessionId !== target.browserSessionId
                                || current.viewId !== target.viewId || current.navigationGeneration !== target.navigationGeneration) return false;

                            shared = true;
                            return selectVoiceVisualTarget(input, target, access);
                        },
                    };
                },
            };
        },
        readVoiceVisualSelection(attemptId) {
            return attemptId === host.attemptId ? selected?.binding ?? null : null;
        },
        clearVoiceVisualTarget,
        async executeBrowserAction(call, execute) {
            const { selection, actionId, actionRequestId, operands } = call;
            if (!selection) return refuse('target_unavailable');
            if (selection !== selected?.binding || call.signal?.aborted) return refuse('tool_cancelled');

            // U1 shares structured page state and permits editing a field under Use.
            const action = host.readBrowserAction(actionId);
            if (!action) return refuse('target_unavailable');
            const { kind } = action;
            const writes = kind === 'setValue';
            if (!writes && kind !== 'snapshot' && kind !== 'semanticSnapshot' && kind !== 'queryElements') {
                return refuse('target_unavailable');
            }
            if (writes && selection.access !== 'use') return refuse('access_denied');

            if (!actionRequestId.trim() || 'browserSessionId' in operands || 'viewId' in operands || 'navigationGeneration' in operands) {
                return refuse('invalid_tool_call');
            }

            const { timeoutMs, ...payload } = operands;
            const merged = host.mergeSignals([selection.signal, call.signal]);
            try {
                const result = await execute(action.id, {
                    v: 1, ...selection.target, actionKind: kind, payload, timeoutMs,
                    automationRequestId: actionRequestId, requestedBy: 'agent',
                    requesterRef: { kind: 'account', id: selection.accountScope.accountId },
                }, {
                    surface: 'voice', authority: 'account_automation', voiceActionTransport: 'mounted_client',
                    serverId: selection.accountScope.serverId, expectedAccountId: selection.accountScope.accountId,
                    externalActionTarget: { kind: 'machine', machineId: selection.machineId },
                    defaultSessionId: null, actionRequestId, signal: merged.signal,
                });
                return merged.signal.aborted && !writes && result.ok ? refuse('tool_cancelled') : result;
            } finally {
                merged.dispose();
            }
        },
    };
    return feature;
}
