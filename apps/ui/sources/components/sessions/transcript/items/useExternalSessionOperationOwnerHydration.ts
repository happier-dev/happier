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
 * The SETTLED exact-owner status read for ONE operation identity.
 *
 * `unavailable` is a first-class outcome, not the absence of a read: a transient status
 * read failure must stay distinguishable from "this reader is not the owner" and from
 * "the machine is offline", because only the failure is recoverable by asking again.
 *
 * Only settled outcomes are recorded, and a revalidation cannot blank an already-hydrated
 * matching row: the reader keeps seeing the last good progress until a newer good read lands.
 * An initial read failure remains `unavailable`; a later refresh failure does not erase detail.
 */
type OwnerHydrationRead =
    | Readonly<{
        key: string;
        outcome: 'ready';
        progress: ExternalSessionOperationProgressV1 | null;
    }>
    | Readonly<{ key: string; outcome: 'unavailable' }>;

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
    const requestSequenceRef = React.useRef(0);
    const requestControllerRef = React.useRef<AbortController | null>(null);
    const latestRequestRef = React.useRef<Readonly<{
        key: string;
        sequence: number;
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
            requestControllerRef.current?.abort();
        };
    }, []);
    React.useEffect(() => {
        const abortRead = () => { requestControllerRef.current?.abort(); };
        const unfollow = followSignal(layoutPresentation, (presented) => presented ? undefined : abortRead());
        return () => { unfollow(); abortRead(); };
    }, [currentKey, layoutPresentation, readEligible]);

    const loadCurrent = React.useCallback(async (
        snapshot: Readonly<{
            key: string;
            machineId: string;
            presentation: ExternalSessionOperationSharedPresentationV1;
            serverId: string;
        }>,
    ): Promise<'ready' | 'unavailable' | 'superseded'> => {
        requestControllerRef.current?.abort();
        const controller = new AbortController();
        requestControllerRef.current = controller;
        const retirement = captureActiveServerAccountScopeCurrentness().onRetire(() => controller.abort());
        const sequence = requestSequenceRef.current + 1;
        requestSequenceRef.current = sequence;
        latestRequestRef.current = {
            key: snapshot.key,
            sequence,
        };
        try {
            const result = await machineExternalSessionOperationStatus({
                machineId: snapshot.machineId,
                sessionId,
                operationId: snapshot.presentation.operationId,
                revision: snapshot.presentation.revision,
            }, { serverId: snapshot.serverId, signal: controller.signal });
            const current = currentRef.current;
            if (!mountedRef.current) return 'superseded';
            if (
                latestRequestRef.current?.key !== snapshot.key
                || latestRequestRef.current.sequence !== sequence
            ) return 'superseded';
            if (
                !current.authorized
                || current.key !== snapshot.key
                || !result.ok
                || !current.presentation
                || !('presentation' in result
                    ? result.operation.sessionId === sessionId
                        && createExternalSessionOperationPresentationIdentity(result.presentation)
                            === createExternalSessionOperationPresentationIdentity(current.presentation)
                    : matchesExternalSessionOperationPresentation(result.progress, current.presentation))
            ) {
                if (current.key === snapshot.key) {
                    const settled = hydratedRef.current;
                    if (settled?.key !== snapshot.key || settled.outcome !== 'ready') {
                        commitRead({ key: snapshot.key, outcome: 'unavailable' });
                        return 'unavailable';
                    }
                }
                return 'superseded';
            }
            commitRead({
                key: snapshot.key,
                outcome: 'ready',
                progress: 'progress' in result ? result.progress : null,
            });
            return 'ready';
        } catch {
            if (
                mountedRef.current
                && latestRequestRef.current?.key === snapshot.key
                && latestRequestRef.current.sequence === sequence
                && currentRef.current.key === snapshot.key
            ) {
                const settled = hydratedRef.current;
                if (settled?.key !== snapshot.key || settled.outcome !== 'ready') {
                    commitRead({ key: snapshot.key, outcome: 'unavailable' });
                    return 'unavailable';
                }
            }
            return 'superseded';
        } finally {
            retirement.dispose();
            if (requestControllerRef.current === controller) requestControllerRef.current = null;
        }
    }, [commitRead, sessionId]);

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
     * same read against the CURRENT operation identity — never a captured stale one — and
     * the existing request-sequence fence still discards any superseded response. It is
     * inert unless the current read actually failed, so it cannot become a poll.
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
        const outcome = await loadCurrent({
            key: current.key,
            machineId: current.machineId,
            presentation: current.presentation,
            serverId: current.serverId,
        });
        if (outcome === 'ready') {
            // This explicit read already serves the recovery edge its successful reply creates.
            readEpisodeRef.current = { key: current.key, readEligible: true };
        }
        return outcome === 'ready';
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

    return React.useMemo(() => ({
        checkAgain,
        onActionResult,
        progress,
        status,
    }), [checkAgain, onActionResult, progress, status]);
}
