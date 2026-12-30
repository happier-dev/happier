import * as React from 'react';
import { z } from 'zod';
import type { PluginUiHostReadReferenceV1 } from '@happier-dev/protocol/plugins/ui/client';
import { useLogViewerV1, type LogViewerControlsV1 } from '@happier-dev/forge-ci/ui';
import { isPluginUiResourceReadAuthorityLost } from '@happier-dev/plugin-ui/advanced';
import type { LogIndexV1 } from '@happier-dev/forge-ci/runtime';
import { useMachineServiceLogsResource } from '@/components/machines/resources/useMachineServiceLogsResource';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { buildMachineServiceLogIndex, type MachineServiceLogProjection } from './machineServiceLogIndex';
import { exportMachineServiceLogIndex } from './exportMachineServiceLogIndex';
import { useMachineServiceFirstLogRead, type MachineServiceFirstLogRead } from './useMachineServiceFirstLogRead';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { t } from '@/text';
import { alertActionExecutionFailure } from '@/sync/ops/actions/alertActionExecutionFailure';

type LogsReference = Extract<PluginUiHostReadReferenceV1, { hostRead: 'machines.services.logs' | 'deployments.logs' }>;
const RESOURCE_AUTHORITY_WITHDRAWN = Object.freeze({ kind: 'unavailable' as const, reason: 'admission_unavailable' as const });
const logContextInput = z.object({ before: z.number().int().nonnegative(), after: z.number().int().nonnegative() }).strict();

/** Workspace and Machine occurrences share the original logs Action, Resource and viewer owner. */
export function useServiceOccurrenceLogViewer(input: LogViewerControlsV1 & Readonly<{
    serverId: string; machineId: string; serviceId: string;
    expectedGeneration: string; name: string; active: boolean;
}>) {
    const first = useMachineServiceFirstLogRead({ serverId: input.serverId, machineId: input.machineId,
        serviceId: input.serviceId, active: input.active,
        expectedGeneration: input.expectedGeneration });
    const page = first.state.kind === 'read' && first.state.value.kind === 'page' ? first.state.value.page : null;
    const reference = React.useMemo<LogsReference | null>(() => page ? {
        hostRead: 'machines.services.logs', input: { serverId: input.serverId, machineId: input.machineId,
            serviceId: input.serviceId, ...(page.nextCursor ? { cursor: page.nextCursor } : {}) },
        expectedGeneration: input.expectedGeneration, sourceRevision: page.sourceRevision,
    } : null, [page, input.serverId, input.machineId, input.serviceId, input.expectedGeneration]);
    const sourceKey = JSON.stringify([input.serverId, first.accountLifetime?.scope.accountId ?? null,
        input.machineId, input.serviceId, input.expectedGeneration]);
    return useNativeLogViewer({ ...input, first: first.state, read: first.read, accountLifetime: first.accountLifetime,
        reference, sourceKey, fileName: `${input.name}.log` });
}

/**
 * One native log after its first page: the Account Resource follows it, the Forge model indexes and finds in it,
 * and last-known lines stay through a stale follow or a source change. A Machine service and a deployment step's
 * masked stage log both read through here; each supplies its own first read and follow reference.
 */
export function useNativeLogViewer(input: LogViewerControlsV1 & Readonly<{
    first: MachineServiceFirstLogRead; read: () => Promise<void>;
    accountLifetime: ServerAccountScopeLifetime | null; reference: LogsReference | null;
    sourceKey: string; active: boolean; fileName: string;
    /** The Environment's controller, which answers a platform log whose reference names no Machine. */
    controllerMachineId?: string;
    /** False when the source supplies a finite page without Follow. */
    followable?: boolean;
    firstReadLifetime?: ServerAccountScopeLifetime | null;
}>) {
    const followable = input.followable !== false;
    const [follow, setFollow] = React.useState(true);
    const { accountLifetime, reference, sourceKey } = input;
    const firstState = input.first;
    const resourceFirst = reference?.hostRead === 'deployments.logs' && reference.input.kind === 'runtime';
    // The Resource hook must accept absent admission without creating a store or acquiring transport demand.
    const initialBuildPage = input.firstReadLifetime === accountLifetime && accountLifetime?.isCurrent()
        && firstState.kind === 'read' && firstState.value.kind === 'page' ? firstState.value : undefined;
    const followed = useMachineServiceLogsResource({ accountLifetime, reference, initialBuildPage,
        targetMachineId: input.controllerMachineId,
        active: input.active && (resourceFirst || followable), follow: follow && followable });
    const baseline = React.useRef<Readonly<{
        lifetime: NonNullable<typeof accountLifetime>; index: LogIndexV1; truncated: boolean; secretMasking: boolean;
        stale: boolean; refreshError: NonNullable<typeof followed>['error']; readAt: number | null;
    }> | null>(null);
    const readBaseline = React.useCallback(() => {
        const cached = baseline.current;
        return cached && cached.lifetime === accountLifetime && accountLifetime?.isCurrent()
            && cached.index.sourceKey === sourceKey ? cached : null;
    }, [accountLifetime, sourceKey]);
    // The Resource owner already distinguishes withdrawn read authority from
    // offline/transport failures. Reuse that decision for the separate first page.
    const resourceAuthorityLost = followed !== null && isPluginUiResourceReadAuthorityLost({ ...followed, value: undefined });
    const authorityWithdrawal = resourceAuthorityLost ? RESOURCE_AUTHORITY_WITHDRAWN : null;
    const continues = reference?.input.cursor !== undefined;
    const projection = React.useMemo((): MachineServiceLogProjection | null => {
        const continuation = followed?.value;
        if (authorityWithdrawal) {
            // Existing typed authority withdrawal also withdraws already-loaded bytes.
            return { kind: 'unavailable', reason: authorityWithdrawal.reason };
        }
        const previous = readBaseline();
        if (resourceFirst) {
            const first = continuation?.kind === 'source-changed' ? continuation
                : followed?.lastGoodPage ?? continuation;
            return first ? buildMachineServiceLogIndex({ sourceKey, first, baseline: previous?.index }) : null;
        }
        if (firstState.kind === 'reading' && previous)
            return { kind: 'index', index: previous.index, truncated: previous.truncated, secretMasking: previous.secretMasking };
        return firstState.kind === 'read' ? buildMachineServiceLogIndex({
            sourceKey, first: firstState.value,
            followed: continuation?.kind === 'unavailable' ? followed?.lastGoodPage : continuation,
            baseline: previous?.index,
            // A follow reference with a cursor continues the first page; a tail reference replaces it.
            continues,
        }) : null;
    }, [sourceKey, readBaseline, firstState, followed?.value, followed?.lastGoodPage, authorityWithdrawal, continues, resourceFirst]);
    const index = projection?.kind === 'index' || projection?.kind === 'sourceChanged' ? projection.index : null;
    const followUnavailable = followed?.value?.kind === 'unavailable' ? followed.value.reason : null;
    // A refresh may mark the admitted bytes stale before it has an outcome. Keep a settled
    // failure visible during its retry, and let the next admitted answer clear it.
    const checking = firstState.kind === 'reading' || (followed != null && followed.pending !== 'idle');
    const watchEnded = input.active && (resourceFirst || follow && followable)
        && followed?.subscription === 'ended' && followed.freshness === 'fresh';
    const previous = readBaseline();
    const refreshError = followed?.error ?? (checking ? previous?.refreshError : undefined);
    const stale = refreshError !== undefined || (followUnavailable !== null && followUnavailable !== 'cancelled')
        || projection?.kind === 'sourceChanged' || watchEnded || (checking && previous?.stale === true);
    const readAt = firstState.kind === 'read' ? firstState.readAt : previous?.readAt ?? null;
    React.useEffect(() => {
        if (authorityWithdrawal || baseline.current?.lifetime !== accountLifetime || !accountLifetime?.isCurrent())
            baseline.current = null;
        if (index && accountLifetime?.isCurrent()) baseline.current = { lifetime: accountLifetime, index,
            truncated: projection?.kind === 'index' ? projection.truncated : baseline.current?.truncated ?? false,
            secretMasking: projection?.kind === 'index' ? projection.secretMasking : baseline.current?.secretMasking ?? false,
            stale, refreshError, readAt };
    }, [index, projection, accountLifetime, authorityWithdrawal, stale, refreshError, readAt]);
    const viewer = useLogViewerV1({ ...input, index, active: input.active,
        partialErrors: stale || projection?.kind === 'index' && projection.truncated });
    const clipboard = useClipboardWrite(accountLifetime?.scope,
        { enabled: input.active && index !== null });
    // Viewport pause is independent of acquisition pause: keep receiving pushed lines above the tail.
    const [viewport, setViewport] = React.useState(() => ({ sourceKey, accountLifetime,
        logId: index?.logId, atLatest: true, seenThrough: index?.lines.at(-1)?.number ?? 0 }));
    const sameSource = viewport.sourceKey === sourceKey && viewport.accountLifetime === accountLifetime
        && viewport.logId === index?.logId;
    const atLatest = !sameSource || viewport.atLatest;
    const latest = React.useRef({ sourceKey, index, accountLifetime, viewer, view: input.view, sameSource,
        active: input.active, fileName: input.fileName });
    latest.current = { sourceKey, index, accountLifetime, viewer, view: input.view, sameSource,
        active: input.active, fileName: input.fileName };
    const setAtLatest = React.useCallback((next: boolean) => {
        const current = latest.current;
        setViewport(previous => {
            if (previous.sourceKey === current.sourceKey && previous.accountLifetime === current.accountLifetime
                && previous.logId === current.index?.logId && previous.atLatest === next) return previous;
            return { sourceKey: current.sourceKey, accountLifetime: current.accountLifetime,
                logId: current.index?.logId, atLatest: next, seenThrough: current.index?.lines.at(-1)?.number ?? 0 };
        });
    }, []);
    const clearContext = React.useCallback(() => {
        const { view } = latest.current;
        if (view.getSnapshot()?.selection.kind === 'excerpt')
            view.invoke({ kind: 'setSelection', selection: { kind: 'all' } });
    }, []);
    React.useEffect(() => {
        if (sameSource) return;
        setAtLatest(true);
        // Excerpts belong to the admitted source, just like the unseen-line baseline.
        clearContext();
    }, [sameSource, setAtLatest, clearContext]);
    const jumpToLatest = React.useCallback(() => {
        const current = latest.current;
        const tail = current.index?.lines.at(-1);
        if (!current.active || !tail || !current.viewer) return;
        if (current.view.getSnapshot()?.selection.kind !== 'all')
            current.view.invoke({ kind: 'setSelection', selection: { kind: 'all' } });
        setFollow(true);
        setAtLatest(true);
        current.viewer.revealLine(tail.number);
    }, [setAtLatest]);
    const showContext = React.useCallback((operand: unknown) => {
        const current = latest.current;
        const snapshot = current.viewer?.find.getSnapshot();
        const viewState = current.view.getSnapshot();
        const match = currentFindHit(snapshot);
        // The context command closes Find. Its revealed line is still the anchor while resizing the excerpt.
        const anchor = match?.number ?? (
            !snapshot?.isOpen && current.sameSource && viewState?.selection.kind === 'excerpt'
                ? viewState.revealedLine : null);
        const firstLine = current.index?.lines[0];
        const lastLine = current.index?.lines.at(-1);
        const parsed = logContextInput.safeParse(operand);
        if (!parsed.success) return { ok: false as const, code: 'invalid_request' as const };
        if (!current.active || anchor === null || !firstLine || !lastLine || !current.viewer) return false;
        const { before, after } = parsed.data;
        current.view.invoke({ kind: 'setSelection', selection: { kind: 'excerpt',
            startLine: Math.max(firstLine.number, anchor - before),
            endLine: Math.min(lastLine.number, anchor + after) } });
        setAtLatest(false);
        if (match) current.viewer.find.close();
        current.viewer.revealLine(anchor);
        return true;
    }, [setAtLatest]);
    const contextTarget = currentFindHit(viewer?.findSnapshot);
    const selection = viewer?.viewState?.selection;
    const contextWindow = sameSource && selection?.kind === 'excerpt'
        ? { startLine: selection.startLine, endLine: selection.endLine } : null;
    const findOpen = viewer?.findSnapshot.isOpen === true;
    const canApplyContext = findOpen ? contextTarget !== null : contextWindow !== null;
    const context = input.active && viewer?.available && (canApplyContext || contextWindow) ? {
        apply: canApplyContext ? showContext : null,
        clear: contextWindow ? clearContext : null,
    } : null;
    const navigation = { atLatest, following: atLatest && follow && followable,
        newLineCount: atLatest ? 0 : Math.max(0, (index?.lines.at(-1)?.number ?? 0) - viewport.seenThrough),
        jumpTarget: index?.lines.at(-1) ?? null, contextTarget, contextWindow,
        setAtLatest, jumpToLatest, showContext };
    useCurrentUiContextLocalCommands(input.active && viewer?.available ? [
        ...(followable ? [{ key: 'follow', title: t(follow ? 'machineServices.logs.stopFollowing' : 'machineServices.logs.follow'),
            invoke: () => setFollow(value => !value) }] : []),
        { key: 'latest', title: t('settingsSession.transcript.jumpToBottomButtonLabel'), invoke: jumpToLatest },
        ...(contextTarget ? [{ key: 'context', title: t('common.details'), description: 'Input: {"before":1,"after":1}; nonnegative integer line counts around the selected Find result.',
            invoke: showContext }] : []),
    ] : [], { contextKey: input.surfaceId });
    const copyLoaded = React.useCallback(() => {
        const current = latest.current;
        if (!current.active || !current.index || !current.accountLifetime?.isCurrent()) return Promise.resolve(false);
        return clipboard(current.index.plainText);
    }, [clipboard]);
    const exportLoaded = React.useCallback(async (): Promise<'saved' | 'canceled' | 'failed'> => {
        const current = latest.current;
        const admitted = current.index;
        const lifetime = current.accountLifetime;
        if (!current.active || !admitted || !lifetime?.isCurrent()) return 'canceled';
        const isCurrent = () => {
            const present = latest.current;
            return lifetime.isCurrent() && present.accountLifetime === lifetime && present.active
                && present.sourceKey === current.sourceKey && present.index?.logId === admitted.logId;
        };
        const result = await exportMachineServiceLogIndex({ index: admitted, fileName: current.fileName, scope: lifetime.scope, isCurrent });
        if (result.status === 'failed' && isCurrent()) {
            alertActionExecutionFailure(result);
        }
        return result.status;
    }, []);
    const read = input.read;
    React.useEffect(() => {
        if (input.active && !resourceFirst && firstState.kind === 'idle') void read();
    }, [input.active, firstState.kind, read, resourceFirst]);
    const refresh = followed?.refresh;
    const readAgain = React.useCallback(async () => {
        if (!resourceFirst) return read();
        if (followable) setFollow(true);
        await refresh?.();
    }, [resourceFirst, read, refresh, followable]);
    const firstRead = authorityWithdrawal && firstState.kind === 'read'
        ? { ...firstState, value: authorityWithdrawal } : firstState;
    const followedRead = authorityWithdrawal && followed ? { ...followed, lastGoodPage: undefined } : followed;
    return { first: firstRead, readAgain, readAt, refreshError, follow, setFollow,
        followed: followedRead, followUnavailable, stale,
        projection, index, viewer, navigation, context, copyLoaded, exportLoaded };
}

function currentFindHit(snapshot: NonNullable<ReturnType<typeof useLogViewerV1>>['findSnapshot'] | undefined) {
    return snapshot?.status.kind === 'results' && snapshot.status.current !== null
        ? snapshot.matches[snapshot.status.current - 1]?.line ?? null : null;
}
