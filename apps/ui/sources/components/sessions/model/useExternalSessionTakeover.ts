import * as React from 'react';
import { captureExternalSessionTakeoverStartInputV1 } from '@happier-dev/protocol/sessions/external/operationActionSchemasV1';
import type { ExternalSessionOperationSharedPresentationV1 } from '@happier-dev/protocol/sessions/external/operationV1';
import { useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

import {
    showExternalSessionTakeoverDialog,
    type ExternalSessionTakeoverNativeImport,
    type ExternalSessionTakeoverSourceIdentity,
} from '@/components/sessions/external/takeover/showExternalSessionTakeoverDialog';
import { Modal } from '@/modal';
import { externalSessionNeedsNewSession } from '@/components/sessions/model/useExternalSessionContinueInNewSession';
import type { UseExternalSessionRuntimeResult } from '@/components/sessions/model/useExternalSessionRuntime';
import { executeUiExternalSessionOperationControl, startConfirmedUiExternalSessionTakeover } from '@/sync/ops/actions/externalSessionOperationUiAction';
import { randomUUID } from '@/platform/randomUUID';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import { captureActiveServerAccountScopeCurrentness } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { isTerminalAuthError } from '@/sync/runtime/connectivity/authErrors';
import { storage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import {
    createExternalSessionTranscriptLiveSourceKeyFromLink,
} from '@/sync/runtime/external/externalSessionTranscriptAuthority';
import { presentExternalSessionTakeoverActionError, tryAlertExternalSessionOperationActionFailure } from '@/components/sessions/external/progress/externalSessionOperationActionErrorPresentation';
import type { ExternalSessionTakeoverDirectorySuggestion } from '@/components/sessions/external/takeover/suggestExternalSessionTakeoverDirectory';
import { resolveExternalSessionTakeoverTargetDirectory } from '@/components/sessions/external/takeover/resolveExternalSessionTakeoverTargetDirectory';

type DirectTakeoverMode = 'direct' | 'persisted';
type TakeoverIdempotencyEntry = Readonly<{
    targetDirectory: string;
    idempotencyKey: string;
}>;

type UseExternalSessionTakeoverParams = Readonly<{
    sessionId: string;
    accountLifetime?: ServerAccountScopeLifetime | null;
    hasWriteAccess: boolean;
    externalSessionRuntime:
        Pick<UseExternalSessionRuntimeResult, 'externalSessionLink' | 'takeoverRequired' | 'sessionServerId' | 'status' | 'refreshNow'>;
    sourceIdentity?: ExternalSessionTakeoverSourceIdentity;
    directorySuggestion: ExternalSessionTakeoverDirectorySuggestion;
    /** The conversation is a run of ours, not one begun in another program. */
    isOwnRun?: boolean;
    targetMachinePlatform?: string | null;
}>;

type TakeoverPreflightOptions = Readonly<{
    importOnly?: () => unknown;
    initialChoice?: 'import';
    nativeImport?: ExternalSessionTakeoverNativeImport;
}>;

type UseExternalSessionTakeoverResult = Readonly<{
    takeoverInFlight: DirectTakeoverMode | null;
    takeoverPreflightInFlight: boolean;
    /**
     * Opens the takeover sheet. `importOnly` is the session's existing Import into Happier when it offers one: the
     * sheet then lists it as a third choice and runs it when chosen.
     */
    requestTakeoverPreflight: (options?: TakeoverPreflightOptions) => Promise<boolean>;
    ensureReadyForSend: (continuation?: Readonly<{
        signal: AbortSignal;
        readPresentation: () => ExternalSessionOperationSharedPresentationV1 | null;
    }>) => Promise<boolean>;
}>;

export function useExternalSessionTakeover(params: UseExternalSessionTakeoverParams): UseExternalSessionTakeoverResult {
    const presentationActiveSignal = useLayoutPresentationSignal();
    const requestControllerRef = React.useRef<AbortController | null>(null);
    const [takeoverInFlight, setTakeoverInFlight] = React.useState<DirectTakeoverMode | null>(null);
    const [takeoverPreflightInFlight, setTakeoverPreflightInFlight] = React.useState(false);
    const mountedRef = React.useRef(true);
    const preflightGenerationRef = React.useRef(0);
    const preflightPromiseRef = React.useRef<Promise<boolean> | null>(null);
    const takeoverIdempotencyKeysRef = React.useRef<
        Record<DirectTakeoverMode, TakeoverIdempotencyEntry | null>
    >({ direct: null, persisted: null });
    const normalizedSessionId = React.useMemo(() => normalizeSessionId(params.sessionId), [params.sessionId]);
    const takeoverScopeKey = React.useMemo(() => {
        const link = params.externalSessionRuntime.externalSessionLink;
        if (!link) return normalizedSessionId;
        const authorityKey = createExternalSessionTranscriptLiveSourceKeyFromLink(link)
            ?? JSON.stringify(link);
        return `${normalizedSessionId}:${authorityKey}`;
    }, [normalizedSessionId, params.externalSessionRuntime.externalSessionLink]);
    const currentTakeoverScopeKeyRef = React.useRef(takeoverScopeKey);
    currentTakeoverScopeKeyRef.current = takeoverScopeKey;
    const sourceIdentity = params.sourceIdentity;
    const takeoverDialogTarget = React.useMemo(() => {
        const link = params.externalSessionRuntime.externalSessionLink;
        if (!link) return null;
        return {
            machineId: link.machineId,
            machineHomeDir: params.directorySuggestion.machineHomeDir,
            initialDirectory: params.directorySuggestion.directory,
            ...(params.targetMachinePlatform
                ? { machinePlatform: params.targetMachinePlatform }
                : {}),
            ...(params.externalSessionRuntime.sessionServerId
                ? { serverId: params.externalSessionRuntime.sessionServerId }
                : {}),
        };
    }, [
        params.externalSessionRuntime.externalSessionLink,
        params.externalSessionRuntime.sessionServerId,
        params.directorySuggestion.directory,
        params.directorySuggestion.machineHomeDir,
        params.targetMachinePlatform,
    ]);

    React.useEffect(() => {
        // Presentation only starts and stops this work: a subscription, so a show/hide renders nothing here.
        const start = (presentationActive: boolean): (() => void) | void => {
            mountedRef.current = presentationActive;
            const controller = new AbortController();
            requestControllerRef.current = controller;
            const lifetime = params.accountLifetime === undefined
                ? captureActiveServerAccountScopeCurrentness() : params.accountLifetime;
            const retirement = lifetime?.onRetire(() => controller.abort());
            preflightGenerationRef.current += 1;
            preflightPromiseRef.current = null;
            takeoverIdempotencyKeysRef.current = {
                direct: null,
                persisted: null,
            };
            setTakeoverInFlight(null);
            setTakeoverPreflightInFlight(false);
            return () => {
                controller.abort();
                retirement?.dispose();
                mountedRef.current = false;
                preflightGenerationRef.current += 1;
                preflightPromiseRef.current = null;
            };
        };
        let current = presentationActiveSignal.get();
        let stop = start(current);
        const unsubscribe = presentationActiveSignal.subscribe(() => {
            if (presentationActiveSignal.get() === current) return;
            current = presentationActiveSignal.get();
            stop?.();
            stop = start(current);
        });
        return () => { unsubscribe(); stop?.(); };
    }, [takeoverScopeKey, params.accountLifetime, params.externalSessionRuntime.sessionServerId, presentationActiveSignal]);

    const readLatestStatus = React.useCallback(async () => {
        return await params.externalSessionRuntime.refreshNow();
    }, [params.externalSessionRuntime]);

    const requestConfirmedTakeover = React.useCallback(async (
        mode: DirectTakeoverMode,
        targetDirectory: string,
        sendSignal?: AbortSignal,
    ): Promise<ExternalSessionOperationSharedPresentationV1 | null> => {
        const requestGeneration = preflightGenerationRef.current;
        const requestScopeKey = takeoverScopeKey;
        // Takeover is Account-scoped: the durable start runs against the Account
        // that owns this machine and session. If the UI switches Account while a
        // status read, confirmation dialog or projection refresh is in flight,
        // Account A's intent must not emit against Account B.
        const accountCurrentness = params.accountLifetime === undefined
            ? captureActiveServerAccountScopeCurrentness()
            : params.accountLifetime;
        const isRequestCurrent = () => (
            mountedRef.current
            && requestControllerRef.current?.signal.aborted === false
            && preflightGenerationRef.current === requestGeneration
            && currentTakeoverScopeKeyRef.current === requestScopeKey
            && accountCurrentness?.isCurrent() === true
        );
        if (!isRequestCurrent()) {
            return null;
        }
        if (!params.hasWriteAccess) {
            Modal.alert(t('common.error'), t('session.sharing.noEditPermission'));
            return null;
        }

        const normalizedTargetDirectory = resolveExternalSessionTakeoverTargetDirectory(
            targetDirectory,
            params.directorySuggestion.machineHomeDir,
        );
        if (!normalizedTargetDirectory) {
            return null;
        }

        const externalSessionLink = params.externalSessionRuntime.externalSessionLink;
        if (!externalSessionLink) {
            return null;
        }

        setTakeoverInFlight(mode);
        try {
            const serverId = params.externalSessionRuntime.sessionServerId;
            const existingIdempotencyEntry = takeoverIdempotencyKeysRef.current[mode];
            const idempotencyEntry = existingIdempotencyEntry?.targetDirectory === normalizedTargetDirectory
                ? existingIdempotencyEntry
                : {
                    targetDirectory: normalizedTargetDirectory,
                    idempotencyKey: randomUUID(),
                };
            const input = {
                request: {
                    v: 1 as const,
                    idempotencyKey: idempotencyEntry.idempotencyKey,
                    sessionId: normalizedSessionId,
                    plan: 'takeover' as const,
                    targetStorageMode: mode === 'persisted'
                        ? 'persisted' as const
                        : 'external-linked' as const,
                    targetDirectory: normalizedTargetDirectory,
                    targetRuntimeMode: 'terminal' as const,
                },
            };
            const captured = captureExternalSessionTakeoverStartInputV1(input, externalSessionLink);
            if (!captured) {
                Modal.alert(t('common.error'), t('chatFooter.externalSessionStatusUnavailable'));
                return null;
            }
            takeoverIdempotencyKeysRef.current[mode] = idempotencyEntry;
            if (!isRequestCurrent()) {
                return null;
            }
            const result = await startConfirmedUiExternalSessionTakeover(input, {
                source: captured.request.source, accountLifetime: params.accountLifetime ?? undefined,
            }, { serverId, signal: requestControllerRef.current?.signal });
            if (
                takeoverIdempotencyKeysRef.current[mode]?.idempotencyKey
                    === idempotencyEntry.idempotencyKey
                && takeoverIdempotencyKeysRef.current[mode]?.targetDirectory
                    === normalizedTargetDirectory
            ) {
                takeoverIdempotencyKeysRef.current[mode] = null;
            }
            if (!isRequestCurrent() && (!sendSignal || sendSignal.aborted)) {
                return null;
            }
            if (!result.ok) {
                Modal.alert(t('common.error'), presentExternalSessionTakeoverActionError(result.error, 'start'));
                return null;
            }

            // The person confirmed the whole takeover, so it goes on at once.
            // If it can't, it stays in the conversation with its Resume button.
            let presentation = result.presentation;
            if (presentation.status === 'awaiting_user_resume') {
                const signal = requestControllerRef.current?.signal;
                if (!signal || !isRequestCurrent()) return null;
                const continued = await executeUiExternalSessionOperationControl(
                    'sessions.external.operation.resume', result.operation, { serverId, signal },
                );
                if (!isRequestCurrent() && (!sendSignal || sendSignal.aborted)) return null;
                if (!continued.ok) {
                    Modal.alert(t('common.error'), presentExternalSessionTakeoverActionError(continued.error, 'resume'));
                } else {
                    presentation = continued.presentation;
                }
            }

            // A transcript catch-up failure cannot undo the takeover.
            await sync.refreshSessionMessages(normalizedSessionId).catch(() => {});

            return presentation;
        } catch (error) {
            if (isRequestCurrent() && !tryAlertExternalSessionOperationActionFailure(error)) {
                Modal.alert(t('common.error'), error instanceof Error ? error.message : t('errors.failedToSwitchControl'));
            }
            return null;
        } finally {
            if (isRequestCurrent()) {
                setTakeoverInFlight(null);
            }
        }
    }, [normalizedSessionId, params.accountLifetime, params.externalSessionRuntime, params.hasWriteAccess, params.directorySuggestion.machineHomeDir, takeoverScopeKey]);

    const showRunningTakeoverDialog = React.useCallback((trustedPid: number | null | undefined) => (
        showExternalSessionTakeoverDialog({
            canTakeOverDirect: false,
            canTakeOverPersist: false,
            runningProcessPid: trustedPid ?? null,
            sourceIdentity,
        })
    ), [sourceIdentity]);

    const ensureReadyForSend = React.useCallback<UseExternalSessionTakeoverResult['ensureReadyForSend']>(async (continuation) => {
        const requestGeneration = preflightGenerationRef.current;
        const requestScopeKey = takeoverScopeKey;
        // Takeover is Account-scoped: the durable start runs against the Account
        // that owns this machine and session. If the UI switches Account while a
        // status read, confirmation dialog or projection refresh is in flight,
        // Account A's intent must not emit against Account B.
        const accountCurrentness = captureActiveServerAccountScopeCurrentness();
        const isRequestCurrent = () => (
            mountedRef.current
            && preflightGenerationRef.current === requestGeneration
            && currentTakeoverScopeKeyRef.current === requestScopeKey
            && accountCurrentness.isCurrent()
        );
        if (!params.externalSessionRuntime.takeoverRequired) {
            return isRequestCurrent();
        }

        let latestStatus: NonNullable<Awaited<ReturnType<typeof readLatestStatus>>>;
        while (true) {
            let status: Awaited<ReturnType<typeof readLatestStatus>>;
            try {
                status = await readLatestStatus();
            } catch (error) {
                if (!isRequestCurrent()) {
                    return false;
                }
                if (isTerminalAuthError(error)) {
                    throw error;
                }
                status = null;
            }
            if (!isRequestCurrent()) {
                return false;
            }
            if (!status) {
                Modal.alert(t('common.error'), t('chatFooter.externalSessionStatusUnavailable'));
                return false;
            }
            if (!status.machineOnline) {
                Modal.alert(t('common.error'), t('chatFooter.externalSessionMachineOffline'));
                return false;
            }
            if (!status.runnerActive) {
                latestStatus = status;
                break;
            }
            const runningResolution = await showRunningTakeoverDialog(status.trustedPid);
            if (!isRequestCurrent() || runningResolution.action !== 'recheck') {
                return false;
            }
        }

        if (externalSessionNeedsNewSession(latestStatus)) {
            Modal.alert(t('common.error'), t('chatFooter.externalSessionLinkedContinuationUnavailable'));
            return false;
        }
        const resolution = await showExternalSessionTakeoverDialog({
            canTakeOverDirect: latestStatus.canTakeOverDirect,
            canTakeOverPersist: latestStatus.canTakeOverPersist,
            ...(takeoverDialogTarget ? { target: takeoverDialogTarget } : {}),
            sourceIdentity,
        });
        if (!isRequestCurrent()) {
            return false;
        }
        if (!resolution.action) {
            return false;
        }
        if (resolution.action === 'recheck' || resolution.action === 'import') {
            return false;
        }

        if (!resolution.targetDirectory) {
            return false;
        }
        const accepted = await requestConfirmedTakeover(resolution.action, resolution.targetDirectory, continuation?.signal);
        if (!continuation || !accepted || !accountCurrentness.isCurrent() || continuation.signal.aborted) return false;
        if (accepted.status !== 'running') return accepted.status === 'completed';
        return await new Promise<boolean>((resolve) => {
            const finish = (completed: boolean) => {
                unsubscribe();
                continuation.signal.removeEventListener('abort', onAbort);
                resolve(completed);
            };
            const onAbort = () => finish(false);
            const observe = () => {
                const current = continuation.readPresentation();
                if (current?.operationId !== accepted.operationId || current.revision < accepted.revision) return;
                if (current.status !== 'running') finish(current.status === 'completed' && accountCurrentness.isCurrent());
            };
            const unsubscribe = storage.subscribe(observe, { sessions: [normalizedSessionId] });
            continuation.signal.addEventListener('abort', onAbort);
            observe();
        });
    }, [normalizedSessionId, params.externalSessionRuntime, readLatestStatus, requestConfirmedTakeover, showRunningTakeoverDialog, sourceIdentity, takeoverDialogTarget, takeoverScopeKey]);

    const requestTakeoverPreflight = React.useCallback((options?: TakeoverPreflightOptions): Promise<boolean> => {
        if (preflightPromiseRef.current) {
            return preflightPromiseRef.current;
        }

        const requestGeneration = preflightGenerationRef.current;
        const requestScopeKey = takeoverScopeKey;
        // Takeover is Account-scoped: the durable start runs against the Account
        // that owns this machine and session. If the UI switches Account while a
        // status read, confirmation dialog or projection refresh is in flight,
        // Account A's intent must not emit against Account B.
        const accountCurrentness = captureActiveServerAccountScopeCurrentness();
        const isRequestCurrent = () => (
            mountedRef.current
            && preflightGenerationRef.current === requestGeneration
            && currentTakeoverScopeKeyRef.current === requestScopeKey
            && accountCurrentness.isCurrent()
        );
        let preflightPromise: Promise<boolean> | null = null;
        preflightPromise = (async (): Promise<boolean> => {
            setTakeoverPreflightInFlight(true);
            const nativeImport = options?.nativeImport;
            const offersNativeImport = Boolean(nativeImport?.targets.length);

            while (true) {
                let latestStatus: Awaited<ReturnType<typeof readLatestStatus>> = null;
                try {
                    latestStatus = await readLatestStatus();
                } catch (error) {
                    if (!isRequestCurrent()) {
                        return false;
                    }
                    if (isTerminalAuthError(error)) {
                        throw error;
                    }
                }

                if (!isRequestCurrent()) {
                    return false;
                }
                const statusUnavailableReason = !latestStatus ? t('chatFooter.externalSessionStatusUnavailable')
                    : !latestStatus.machineOnline ? t('chatFooter.externalSessionMachineOffline')
                        : null;
                if (statusUnavailableReason && !offersNativeImport) {
                    Modal.alert(t('common.error'), statusUnavailableReason);
                    return false;
                }
                if (latestStatus?.runnerActive && !offersNativeImport) {
                    const runningResolution = await showRunningTakeoverDialog(latestStatus.trustedPid);
                    if (
                        !isRequestCurrent()
                        || runningResolution.action !== 'recheck'
                    ) {
                        return false;
                    }
                    continue;
                }
                const canTakeOver = statusUnavailableReason === null && latestStatus?.runnerActive === false;
                const canTakeOverDirect = canTakeOver && latestStatus?.canTakeOverDirect === true;
                const canTakeOverPersist = canTakeOver && latestStatus?.canTakeOverPersist === true;
                if (!canTakeOverDirect && !canTakeOverPersist && !offersNativeImport) {
                    Modal.alert(t('common.error'), t('chatFooter.externalSessionTakeoverBlocked'));
                    return false;
                }
                // One way to go on with a run of ours in its own folder leaves nothing to ask.
                if (canTakeOverDirect !== canTakeOverPersist && !options?.importOnly && !offersNativeImport
                    && params.isOwnRun && params.directorySuggestion.isConversationDirectory) {
                    return Boolean(await requestConfirmedTakeover(canTakeOverDirect ? 'direct' : 'persisted', params.directorySuggestion.directory));
                }
                const directUnavailableReason = canTakeOverDirect || !offersNativeImport ? undefined
                    : statusUnavailableReason ?? (latestStatus?.runnerActive
                        ? t('chatFooter.externalSessionProcessRunning')
                        : t('chatFooter.externalSessionLinkedContinuationUnavailable'));

                const resolution = await showExternalSessionTakeoverDialog({
                    canTakeOverDirect,
                    canTakeOverPersist,
                    ...(directUnavailableReason ? { directUnavailableReason } : {}),
                    ...(options?.importOnly ? { canImportOnly: true } : {}),
                    ...(options?.initialChoice ? { initialChoice: options.initialChoice } : {}),
                    ...(nativeImport && offersNativeImport ? {
                        nativeImport: {
                            targets: nativeImport.targets,
                            execute: target => isRequestCurrent() ? nativeImport.execute(target) : Promise.resolve(null),
                        },
                    } : {}),
                    ...(takeoverDialogTarget ? { target: takeoverDialogTarget } : {}),
                    sourceIdentity,
                });
                if (
                    !isRequestCurrent()
                    || resolution.action === 'recheck'
                    || !resolution.action
                ) {
                    return false;
                }
                if (resolution.action === 'import') {
                    await options?.importOnly?.();
                    return false;
                }

                if (!resolution.targetDirectory) {
                    return false;
                }
                return Boolean(await requestConfirmedTakeover(resolution.action, resolution.targetDirectory));
            }
        })().finally(() => {
            if (preflightPromiseRef.current !== preflightPromise) return;
            preflightPromiseRef.current = null;
            if (isRequestCurrent()) {
                setTakeoverPreflightInFlight(false);
            }
        });

        preflightPromiseRef.current = preflightPromise;
        return preflightPromise;
    }, [params.isOwnRun, params.directorySuggestion, readLatestStatus, requestConfirmedTakeover, showRunningTakeoverDialog, sourceIdentity, takeoverDialogTarget, takeoverScopeKey]);

    return React.useMemo(() => ({
        takeoverInFlight,
        takeoverPreflightInFlight,
        requestTakeoverPreflight,
        ensureReadyForSend,
    }), [
        ensureReadyForSend,
        requestTakeoverPreflight,
        takeoverInFlight,
        takeoverPreflightInFlight,
    ]);
}
