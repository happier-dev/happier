import * as React from 'react';
import { followSignal, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { captureActiveServerAccountScopeCurrentness } from '@/sync/domains/scope/activeServerAccountScope';

import type {
    ExternalSessionOperationProgressV1,
    ExternalSessionOperationSharedPresentationV1,
} from '@happier-dev/protocol/sessions/external/operationV1';

import { machineExternalSessionOperationStatus } from '@/sync/ops/machineExternalSessions';
import {
    createExternalSessionOperationPresentationIdentity,
    matchesExternalSessionOperationPresentation,
} from '@/sync/runtime/external/externalSessionOperationPresentationIdentity';
import { fireAndForget } from '@/utils/system/fireAndForget';

/**
 * The exact owner's status display for one operation identity.
 *
 * `unavailable` is a first-class outcome, not the absence of a read: a transient status
 * read failure must stay distinguishable from "this reader is not the owner" and from
 * "the machine is offline", because only the failure is recoverable by asking again.
 *
 * A revalidation keeps the matching row's last good progress until a newer good read lands.
 * A failed first read keeps its recovery action visible and updates its busy state while rechecking.
 */
type OwnerHydrationRead =
    | Readonly<{
        key: string;
        outcome: 'ready';
        progress: ExternalSessionOperationProgressV1 | null;
    }>
    | Readonly<{ key: string; outcome: 'unavailable'; checkingAgain: boolean }>;

type OwnerHydrationReadOutcome = OwnerHydrationRead['outcome'] | 'superseded';

type OwnerHydrationReadTarget = Readonly<{
    key: string;
    machineId: string;
    presentation: ExternalSessionOperationSharedPresentationV1;
    serverId: string;
}>;

export type ExternalSessionOperationOwnerHydrationStatus =
    | 'not_owner'
    | 'offline'
    | 'loading'
    | 'ready'
    | 'unavailable';

function createOperationKey(params: Readonly<{
    machineId: string;
    ownerScopeKey: string;
    serverId: string;
    sessionId: string;
    presentation: ExternalSessionOperationSharedPresentationV1;
}>): string {
    return JSON.stringify([
        params.serverId,
        params.ownerScopeKey,
        params.machineId,
        params.sessionId,
        createExternalSessionOperationPresentationIdentity(params.presentation),
    ]);
}

export function useExternalSessionOperationOwnerHydration(params: Readonly<{
    isExactOwner: boolean;
    machineId: string | null;
    machineOnline: boolean;
    ownerScopeKey: string | null;
    presentation: ExternalSessionOperationSharedPresentationV1 | null;
    serverId: string | null;
    sessionId: string;
}>) {
    // Presentation starts and stops the status read by subscription: a retained transcript hidden and
    // shown again does not render for it, and keeps the status it last showed.
    const layoutPresentation = useLayoutPresentationSignal();
    const {
        isExactOwner,
        machineId,
        machineOnline,
        ownerScopeKey,
        presentation,
        serverId,
        sessionId,
    } = params;
    const authorized = isExactOwner
        && machineId !== null
        && ownerScopeKey !== null
        && serverId !== null;
    // Completed presentation survives compaction of private recovery state.
    const completed = presentation?.status === 'completed';
    const readEligible = authorized && machineOnline && !completed;
    const currentKey = authorized && presentation
        ? createOperationKey({
            machineId,
            ownerScopeKey,
            presentation,
            serverId,
            sessionId,
        })
        : null;
    const currentRef = React.useRef<Readonly<{
        authorized: boolean;
        key: string | null;
        machineId: string | null;
        presentation: ExternalSessionOperationSharedPresentationV1 | null;
        readEligible: boolean;
        serverId: string | null;
    }>>({
        authorized,
        key: currentKey,
        machineId,
        presentation,
        readEligible,
        serverId,
    });
    currentRef.current = {
        authorized,
        key: currentKey,
        machineId,
        presentation,
        readEligible,
        serverId,
    };
    const readEpisodeRef = React.useRef<Readonly<{
        key: string | null;
        readEligible: boolean;
    }>>({
        key: null,
        readEligible: false,
    });
    const pendingReadRef = React.useRef<Readonly<{
        key: string;
        controller: AbortController;
        outcome: Promise<OwnerHydrationReadOutcome>;
    }> | null>(null);
    const mountedRef = React.useRef(true);
    const [hydrated, setHydrated] = React.useState<OwnerHydrationRead | null>(null);
    const hydratedRef = React.useRef<OwnerHydrationRead | null>(hydrated);
    // One writer for the read outcome so the imperative mirror can never drift from state:
    // `checkAgain` reads the mirror synchronously, before React has re-rendered.
    const commitRead = React.useCallback((next: OwnerHydrationRead | null) => {
        hydratedRef.current = next;
        setHydrated(next);
    }, []);

    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            pendingReadRef.current?.controller.abort();
        };
    }, []);
    React.useEffect(() => {
        const abortRead = () => { pendingReadRef.current?.controller.abort(); };
        const unfollow = followSignal(layoutPresentation, (presented) => presented ? undefined : abortRead());
        return () => { unfollow(); abortRead(); };
    }, [currentKey, layoutPresentation, readEligible]);

    const readCurrent = React.useCallback(async (
        target: OwnerHydrationReadTarget,
        controller: AbortController,
    ): Promise<OwnerHydrationReadOutcome> => {
        try {
            const result = await machineExternalSessionOperationStatus({
                machineId: target.machineId,
                sessionId,
                operationId: target.presentation.operationId,
                revision: target.presentation.revision,
            }, { serverId: target.serverId, signal: controller.signal });
            const current = currentRef.current;
            if (!mountedRef.current || controller.signal.aborted || pendingReadRef.current?.controller !== controller) {
                return 'superseded';
            }
            if (
                !current.authorized
                || current.key !== target.key
                || !result.ok
                || !current.presentation
                || !('presentation' in result
                    ? result.operation.sessionId === sessionId
                        && createExternalSessionOperationPresentationIdentity(result.presentation)
                            === createExternalSessionOperationPresentationIdentity(current.presentation)
                    : matchesExternalSessionOperationPresentation(result.progress, current.presentation))
            ) {
                if (current.key === target.key) {
                    const settled = hydratedRef.current;
                    if (settled?.key !== target.key || settled.outcome !== 'ready') {
                        commitRead({ key: target.key, outcome: 'unavailable', checkingAgain: false });
                        return 'unavailable';
                    }
                }
                return 'superseded';
            }
            const previous = hydratedRef.current;
            if (previous?.key === target.key && previous.outcome === 'unavailable') {
                // A successful recheck has already served the recovery edge it creates.
                readEpisodeRef.current = { key: target.key, readEligible: true };
            }
            commitRead({
                key: target.key,
                outcome: 'ready',
                progress: 'progress' in result ? result.progress : null,
            });
            return 'ready';
        } catch {
            if (
                mountedRef.current
                && !controller.signal.aborted
                && pendingReadRef.current?.controller === controller
                && currentRef.current.key === target.key
            ) {
                const settled = hydratedRef.current;
                if (settled?.key !== target.key || settled.outcome !== 'ready') {
                    commitRead({ key: target.key, outcome: 'unavailable', checkingAgain: false });
                    return 'unavailable';
                }
            }
            return 'superseded';
        }
    }, [commitRead, sessionId]);

    const loadCurrent = React.useCallback((target: OwnerHydrationReadTarget) => {
        pendingReadRef.current?.controller.abort();
        const controller = new AbortController();
        const retirement = captureActiveServerAccountScopeCurrentness().onRetire(() => controller.abort());
        const outcome = readCurrent(target, controller).finally(() => {
            retirement.dispose();
            if (pendingReadRef.current?.controller !== controller) return;
            pendingReadRef.current = null;
            const read = hydratedRef.current;
            if (mountedRef.current && read?.key === target.key && read.outcome === 'unavailable' && read.checkingAgain) {
                commitRead({ ...read, checkingAgain: false });
            }
        });
        pendingReadRef.current = { key: target.key, controller, outcome };
        const read = hydratedRef.current;
        if (read?.outcome === 'unavailable') {
            const checkingAgain = read.key === target.key;
            if (read.checkingAgain !== checkingAgain) {
                commitRead({ ...read, checkingAgain });
            }
        }
        return outcome;
    }, [commitRead, readCurrent]);

    React.useEffect(() => {
        if (!authorized || !currentKey || !machineId || !presentation || !serverId) {
            readEpisodeRef.current = {
                key: null,
                readEligible: false,
            };
            commitRead(null);
            return;
        }
        if (!readEligible) {
            readEpisodeRef.current = {
                key: currentKey,
                readEligible: false,
            };
            return;
        }
        return followSignal(layoutPresentation, (presented) => {
            if (!presented) {
                readEpisodeRef.current = { key: currentKey, readEligible: false };
                return;
            }
            const readEpisode = readEpisodeRef.current;
            if (
                readEpisode.key === currentKey
                && readEpisode.readEligible
            ) return;
            readEpisodeRef.current = {
                key: currentKey,
                readEligible: true,
            };
            fireAndForget(loadCurrent({
                key: currentKey,
                machineId,
                presentation,
                serverId,
            }), { tag: 'externalSessionOperation.ownerHydration' });
        });
    }, [
        authorized,
        commitRead,
        currentKey,
        layoutPresentation,
        loadCurrent,
        machineId,
        presentation,
        readEligible,
        serverId,
    ]);

    const onActionResult = React.useCallback((
        presentation: ExternalSessionOperationSharedPresentationV1,
    ) => {
        const current = currentRef.current;
        if (
            !current.authorized
            || !current.key
            || !current.machineId
            || !current.presentation
            || !current.serverId
        ) {
            commitRead(null);
            return;
        }
        if (!current.readEligible || !layoutPresentation.get()) return;
        if (createExternalSessionOperationPresentationIdentity(presentation) !==
            createExternalSessionOperationPresentationIdentity(current.presentation)) return;
        fireAndForget(loadCurrent({
            key: current.key,
            machineId: current.machineId,
            presentation: current.presentation,
            serverId: current.serverId,
        }), { tag: 'externalSessionOperation.ownerActionRevalidation' });
    }, [commitRead, layoutPresentation, loadCurrent]);

    /**
     * The exact owner's ONE manual recovery for a failed status read. It re-issues the
     * read against the current operation identity, joining a read already in flight.
     * Each caller gets that read's outcome. It is inert unless the current read failed.
     *
     * The boolean settlement tells the row-host focus owner what happened: `true` only
     * when the re-read succeeded (the control will be replaced by its result), `false`
     * when the attempt settled — or was superseded — without replacing the control, so
     * the armed transition must be released instead of firing on a later revision.
     */
    const checkAgain = React.useCallback(async (): Promise<boolean> => {
        const current = currentRef.current;
        if (
            !layoutPresentation.get()
            || !current.authorized
            || !current.key
            || !current.machineId
            || !current.presentation
            || !current.serverId
        ) return false;
        const read = hydratedRef.current;
        if (read?.key !== current.key || read.outcome !== 'unavailable') return false;
        const pending = pendingReadRef.current;
        const outcome = pending?.key === current.key && !pending.controller.signal.aborted
            ? pending.outcome
            : loadCurrent({
                key: current.key,
                machineId: current.machineId,
                presentation: current.presentation,
                serverId: current.serverId,
            });
        return await outcome === 'ready';
    }, [layoutPresentation, loadCurrent]);

    const currentRead = currentKey !== null && hydrated?.key === currentKey
        ? hydrated
        : null;
    const progress = (
        authorized
        && currentRead?.outcome === 'ready'
        && currentRead.progress !== null
        && presentation
        && matchesExternalSessionOperationPresentation(
            currentRead.progress,
            presentation,
        )
    )
        ? currentRead.progress
        : null;
    const status: ExternalSessionOperationOwnerHydrationStatus = !authorized || !presentation
        ? 'not_owner'
        : completed
            ? 'ready'
            : currentRead?.outcome === 'unavailable'
                ? 'unavailable'
                : !readEligible
                    ? 'offline'
                    : currentRead?.outcome === 'ready'
                        ? 'ready'
                        : 'loading';

    const checkingAgain = status === 'unavailable' && currentRead?.outcome === 'unavailable' && currentRead.checkingAgain;

    return React.useMemo(() => ({
        checkAgain,
        checkingAgain,
        onActionResult,
        progress,
        status,
    }), [checkAgain, checkingAgain, onActionResult, progress, status]);
}
