import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import * as React from 'react';
import { useDestinationPresentation } from '@/components/appShell/workspace/destinationInstanceContext';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { WidgetAreaReadFailureDetailsV1Schema, projectWidgetAreaReadExceptionV1 } from '@happier-dev/protocol/widgets';
import { buildWidgetAreaActionInputV1, type PluginUiWidgetAreaOperationV1, type PluginUiWidgetAreaResultV1 } from '@happier-dev/protocol/plugins/ui';
import { usePluginHostReadiness } from '@happier-dev/plugin-ui/hostApi';
import { buildWidgetSurfaceArtifactIdV1, getWidgetLayoutItemIdV1, WidgetAreaLayoutV1Schema, WidgetSurfaceReadV1Schema, type WidgetAreaLayoutV1, type WidgetAreaPresetV1, type WidgetPlacementV1, type WidgetSurfaceReadV1, type WidgetSurfaceRefV1 } from '@happier-dev/protocol/widgets';
import { storage, useArtifact, useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { resumeActionExecutionResult } from '@/components/approvals/actionApprovalContinuation';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { captureActiveServerAccountScopeLifetime, getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, readServerAccountScopeOwnerLifetime, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { WidgetEntityMovementPort } from '@/sync/ops/actions/widgetEntityMovement';
import type { WidgetSurfaceContext } from '@/components/widgets/surface/widgetSurfaceSetup';

/**
 * One personal widget area's operations (a plugin page's declared area, a Project aside). The host
 * binds it to the area, its captured Home/Account and the current page context; presentation only
 * names the semantic operation. It is the same port the public plugin-ui `WidgetSurface`, the
 * declarative `widgetArea` node and the hosted bridge reach — no catalog, layout store or input
 * resolver lives behind it here.
 */
export type WidgetAreaPort = Readonly<{
    /** A selected destination replaces the prior document with its loading shell. Same-document refreshes retain it. */
    surface?: WidgetSurfaceRefV1;
    /** A route-qualified area carries the lifetime its host already admitted. */
    accountLifetime?: ServerAccountScopeLifetime;
    /** Core-page defaults participate in the admitted layout even before an Artifact exists. */
    presets?: readonly WidgetAreaPresetV1[];
    /** Writes name the still-displayed admission, not a different selection awaiting its read. */
    execute(operation: PluginUiWidgetAreaOperationV1, signal?: AbortSignal,
        target?: Readonly<{ surface: WidgetSurfaceRefV1; context: WidgetSurfaceContext; callerContext?: ActionExecutorContext }>): Promise<PluginUiWidgetAreaResultV1>;
    /** Only the host that already binds the layout owner may bind its existing movement owner. */
    movement?: WidgetEntityMovementPort;
}>;

/** A write that was refused or failed: the area keeps its last good layout and says so once. */
type WidgetAreaWriteSettlement =
    | Readonly<{ kind: 'applied' }>
    /** `error` is the host's own sentence when it gave one beyond the code, so a refusal can say why. */
    | Readonly<{ kind: 'refused'; errorCode: string; error?: string; details?: unknown }>;
export type WidgetAreaWriteOutcome = WidgetAreaWriteSettlement
    | Readonly<{ kind: 'approvalPending'; artifactId: string; settled: Promise<WidgetAreaWriteSettlement> }>;

type WidgetAreaReadFailure = Readonly<{ reasonCode: string; reason?: string }>;

export type WidgetAreaLayoutState<C> =
    | Readonly<{ status: 'loading' }>
    /** The host refused the area itself (scope retired, context invalid, Project source unavailable). */
    | Readonly<{ status: 'unavailable'; reasonCode: string; /** The host's own words when it gave any beyond the code. */ reason?: string }>
    | Readonly<{
        status: 'ready'; surface: WidgetSurfaceRefV1; items: WidgetAreaLayoutV1['items']; placements: WidgetPlacementV1[]; canEdit: boolean; isShared: boolean;
        /** Someone besides the owner can change this surface; a read that does not say counts as true. */
        othersCanWrite: boolean;
        admittedViewer: ServerAccountScope | null;
        documentState: 'missing' | 'present';
        dashboard?: WidgetSurfaceReadV1['dashboard'];
        preset?: WidgetSurfaceReadV1['preset'];
        /** This read's exact publication and binding still admit mounted effects. */
        isCurrent: () => boolean;
        /** A new observation is pending under the same authority; mounted reads still require isCurrent. */
        isReadPending: () => boolean;
        /** A settled retryable read failed; the admitted layout remains current. */
        readFailure?: WidgetAreaReadFailure;
        /** The page context this read was admitted with; widgets follow only an admitted context. */
        context: C;
    }>;

export type WidgetAreaLayout<C> = Readonly<{
    state: WidgetAreaLayoutState<C>;
    /** Retry the same bound document and return its observation, even when the layout is retained. */
    reload: () => Promise<WidgetAreaLayoutState<C> | void>;
    /** One semantic write through the port, then a fresh read of the acknowledged layout. */
    write: (operation: PluginUiWidgetAreaOperationV1) => Promise<WidgetAreaWriteOutcome>;
}>;

// The acknowledged layout belongs to the Account, not a route mount. Keep only
// admitted facts here; each mounted reader supplies its own currentness/effects.
type AdmittedArea = Readonly<{
    facts: Omit<Extract<WidgetAreaLayoutState<WidgetSurfaceContext>, { status: 'ready' }>, 'isCurrent' | 'isReadPending' | 'readFailure'>;
    publication: ReturnType<typeof storage.getState>['artifacts'][string] | undefined;
    read: WidgetSurfaceReadV1;
    presets: WidgetAreaPort['presets'];
}>;
const RETIRED_WIDGET_AREA = Object.freeze({ status: 'unavailable', reasonCode: 'widget_area_scope_retired' } as const);
const accountAreas = new WeakMap<ServerAccountScopeLifetime, Map<string, AdmittedArea>>();

/** Mounted readers, selection handoff and inventory comparisons share one publication lifetime. */
function readCurrentWidgetAreaAdmission(
    surface: WidgetSurfaceRefV1 | undefined,
    lifetime: ServerAccountScopeLifetime | null,
    presets?: WidgetAreaPort['presets'],
): AdmittedArea | undefined {
    if (!surface || !lifetime?.isCurrent()) return undefined;
    const id = surface.artifactId ?? buildWidgetSurfaceArtifactIdV1(surface);
    const admitted = accountAreas.get(readServerAccountScopeOwnerLifetime(lifetime))?.get(id);
    return admitted && storage.getState().artifacts[id] === admitted.publication
        && sameStrictJsonValue(admitted.facts.surface, surface)
        && sameStrictJsonValue(admitted.presets, presets) ? admitted : undefined;
}

export function readAdmittedWidgetAreaLayout(
    surface: WidgetSurfaceRefV1 | undefined,
    context: WidgetSurfaceContext,
    lifetime: ServerAccountScopeLifetime | null,
    presets?: WidgetAreaPort['presets'],
): AdmittedArea | undefined {
    const admitted = readCurrentWidgetAreaAdmission(surface, lifetime, presets);
    return admitted && sameStrictJsonValue(admitted.facts.context, context) ? admitted : undefined;
}

/** Inventory consumes the owner's full comparison, including the personal name, without another admission. */
export function readAdmittedWidgetAreaPresetEdited(
    surface: WidgetSurfaceRefV1,
    revision: NonNullable<WidgetSurfaceReadV1['revision']>,
    scope: ServerAccountScope,
    presets: WidgetAreaPort['presets'],
): boolean | undefined {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime || !areServerAccountScopesEqual(lifetime.scope, scope)) return undefined;
    const admitted = readCurrentWidgetAreaAdmission(surface, lifetime, presets);
    return admitted?.publication && admitted.read.revision?.headerVersion === revision.headerVersion && admitted.read.revision.bodyVersion === revision.bodyVersion
        ? admitted.facts.preset?.isEdited : undefined;
}

function failureCode(result: PluginUiWidgetAreaResultV1): string | null {
    return result.ok ? null : (result.errorCode ?? 'widget_area_unavailable');
}

/** A refusal's sentence (e.g. which Machine cannot answer), when the host said more than its code. */
function failureReason(result: PluginUiWidgetAreaResultV1, code: string): string | undefined {
    const reason = result.ok ? '' : result.error.trim();
    return reason.length > 0 && reason !== code ? reason : undefined;
}

/** A thrown write carries its owner's typed code through the same projection a thrown read uses. */
function refusalFromException(error: unknown): Extract<WidgetAreaWriteSettlement, { kind: 'refused' }> {
    const failure = projectWidgetAreaReadExceptionV1(error);
    return { kind: 'refused', errorCode: failure.errorCode, ...(failure.error !== failure.errorCode ? { error: failure.error } : {}) };
}

/** Keeps unchanged placements (and an unchanged read) referentially stable, so their cards do not re-render. */
function reconcile<C>(previous: WidgetAreaLayoutState<C>, next: WidgetAreaLayoutState<C>): WidgetAreaLayoutState<C> {
    if (previous.status !== 'ready' || next.status !== 'ready') {
        return previous.status === 'unavailable' && next.status === 'unavailable' && previous.reasonCode === next.reasonCode
            && previous.reason === next.reason ? previous : next;
    }
    const byId = new Map(previous.placements.map(placement => [placement.instance.id, placement]));
    const placements = next.placements.map(placement => {
        const kept = byId.get(placement.instance.id);
        return kept && sameStrictJsonValue(kept, placement) ? kept : placement;
    });
    const samePlacements = placements.length === previous.placements.length && placements.every((placement, index) => placement === previous.placements[index]);
    const itemsById = new Map(previous.items.map(item => [getWidgetLayoutItemIdV1(item), item]));
    const items = next.items.map(item => {
        const kept = itemsById.get(getWidgetLayoutItemIdV1(item));
        return kept && sameStrictJsonValue(kept, item) ? kept : item;
    });
    const sameItems = items.length === previous.items.length && items.every((item, index) => item === previous.items[index]);
    if (samePlacements && previous.isCurrent === next.isCurrent && previous.canEdit === next.canEdit && previous.isShared === next.isShared && previous.othersCanWrite === next.othersCanWrite && sameStrictJsonValue(previous.admittedViewer, next.admittedViewer)
        && sameItems && previous.documentState === next.documentState && sameStrictJsonValue(previous.dashboard ?? null, next.dashboard ?? null)
        && sameStrictJsonValue(previous.preset ?? null, next.preset ?? null)
        && sameStrictJsonValue(previous.readFailure ?? null, next.readFailure ?? null)
        && previous.context === next.context && sameStrictJsonValue(previous.surface, next.surface)) return previous;
    return { ...next, surface: sameStrictJsonValue(previous.surface, next.surface) ? previous.surface : next.surface,
        items: sameItems ? previous.items : items, placements: samePlacements ? previous.placements : placements };
}

/**
 * The area's acknowledged layout, read through its port. It reads when mounted and again whenever
 * the host's binding changes without a current admission, and after each of its own writes.
 * A cold destination shows its loading shell. A failed refresh keeps the same destination's last
 * authorized layout and its admitted context with a retryable notice.
 */
export function useWidgetAreaLayout<C extends WidgetSurfaceContext>(port: WidgetAreaPort, context: C): WidgetAreaLayout<C> {
    const { pending: hostPending, revision: hostRevision } = usePluginHostReadiness();
    const activeLifetime = useActiveServerAccountScopeLifetime(port.accountLifetime === undefined);
    const lifetime = port.accountLifetime ?? activeLifetime;
    const ownerLifetime = lifetime ? readServerAccountScopeOwnerLifetime(lifetime) : null;
    const requestedId = port.surface ? port.surface.artifactId ?? buildWidgetSurfaceArtifactIdV1(port.surface) : null;
    const interest = React.useMemo(() => ({ controller: new AbortController() }), [port, context, lifetime]);
    React.useEffect(() => {
        if (interest.controller.signal.aborted) interest.controller = new AbortController();
        const controller = interest.controller;
        return () => controller.abort();
    }, [interest]);
    const approval = useActionApprovalContinuation({ scopeKey: JSON.stringify(lifetime?.scope ?? null),
        serverId: lifetime?.scope.serverId ?? '', onExecuted: () => {} });
    const mounted = React.useRef(true);
    const initializeObservation = (): Readonly<{ surface: typeof port.surface; ownerLifetime: typeof ownerLifetime; state: WidgetAreaLayoutState<C> }> => {
        const admitted = readAdmittedWidgetAreaLayout(port.surface, context, lifetime, port.presets);
        const isCurrent = () => mounted.current && !!lifetime?.isCurrent()
            && requestedId !== null && storage.getState().artifacts[requestedId] === admitted?.publication;
        const state: WidgetAreaLayoutState<C> = admitted
            ? { ...admitted.facts, context, isCurrent, isReadPending: () => mounted.current && !!lifetime?.isCurrent() && !isCurrent() }
            : { status: 'loading' };
        return { surface: port.surface, ownerLifetime, state };
    };
    const [observation, setObservation] = React.useState(initializeObservation);
    // Retarget before children commit so a warm selection renders its own admitted layout immediately.
    let state = observation.state;
    if (!sameStrictJsonValue(observation.surface, port.surface)) {
        const selected = initializeObservation();
        setObservation(selected);
        state = selected.state;
    } else if (state.status === 'ready' && observation.ownerLifetime !== ownerLifetime) {
        state = RETIRED_WIDGET_AREA;
    }
    const displayed = React.useRef(state);
    displayed.current = state;
    // The last admitted layout, kept while a refresh is transient (connecting, or a read that failed
    // without an answer): a failed read never proves the area gone. An explicit refusal clears it.
    const lastAdmitted = React.useRef<Readonly<{ state: Extract<WidgetAreaLayoutState<C>, { status: 'ready' }>; binding: object }> | null>(null);
    const artifactId = state.status === 'ready' ? state.surface.artifactId ?? buildWidgetSurfaceArtifactIdV1(state.surface) : '';
    const artifact = useArtifact(artifactId);
    const generation = React.useRef(0);
    const binding = React.useRef({ port, context });
    if (binding.current.port !== port || binding.current.context !== context) binding.current = { port, context };
    if (state.status === 'ready') lastAdmitted.current = { state, binding: binding.current };
    React.useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);

    const read = React.useCallback(async (signal?: AbortSignal) => {
        if (binding.current.port !== port || binding.current.context !== context) return;
        const capturedBinding = binding.current;
        const admittedLifetime = port.accountLifetime ?? captureActiveServerAccountScopeLifetime();
        const admittedViewer = port.accountLifetime?.scope ?? getActiveServerAccountScope();
        const current = ++generation.current;
        const hasAuthority = () => mounted.current && (admittedLifetime ? admittedLifetime.isCurrent() : getActiveServerAccountScope() === null);
        const readPendingFor = (surface: WidgetSurfaceRefV1) => {
            const id = surface.artifactId ?? buildWidgetSurfaceArtifactIdV1(surface);
            const publication = storage.getState().artifacts[id];
            return () => hasAuthority() && (current !== generation.current || binding.current !== capturedBinding
                || storage.getState().artifacts[id] !== publication);
        };
        let next: WidgetAreaLayoutState<C>;
        let admittedRead: WidgetSurfaceReadV1 | undefined;
        let failedAcquisition = false;
        try {
            const result = await port.execute({ actionId: 'widgets.item.list' }, signal);
            const refused = failureCode(result);
            const parsed = result.ok ? WidgetSurfaceReadV1Schema.safeParse(result.result) : null;
            admittedRead = parsed?.success ? parsed.data : undefined;
            // The shared DTO also carries Board widths; this host consumes the existing area's native contract.
            const area = parsed?.success ? WidgetAreaLayoutV1Schema.safeParse({ v: 1, surface: parsed.data.surface, items: parsed.data.items }) : null;
            failedAcquisition = result.ok ? !parsed?.success || !area?.success
                : refused === 'cancelled' || WidgetAreaReadFailureDetailsV1Schema.safeParse(result.details).success;
            const admittedArtifactId = parsed?.success ? parsed.data.surface.artifactId ?? buildWidgetSurfaceArtifactIdV1(parsed.data.surface) : '';
            // The read may itself publish this Artifact. Admit the settled publication,
            // then retire it only when a later publication replaces that exact value.
            const admittedPublication = storage.getState().artifacts[admittedArtifactId];
            // A pending observation does not retire admitted facts. Actual scope retirement or
            // a new Artifact publication does; late read results are still rejected below.
            const isCurrent = () => hasAuthority()
                && storage.getState().artifacts[admittedArtifactId] === admittedPublication;
            const refusedReason = refused !== null ? failureReason(result, refused) : undefined;
            next = refused === 'plugin_surface_connection_pending' ? { status: 'loading' }
                : refused !== null ? { status: 'unavailable', reasonCode: refused, ...(refusedReason ? { reason: refusedReason } : {}) }
                : parsed?.success && area?.success ? { status: 'ready', surface: area.data.surface, items: area.data.items,
                    placements: parsed.data.instances, canEdit: parsed.data.canEdit,
                    isShared: parsed.data.isShared === true, othersCanWrite: parsed.data.othersCanWrite !== false, admittedViewer, context, isCurrent, isReadPending: readPendingFor(area.data.surface), documentState: parsed.data.state ?? 'present',
                    ...(parsed.data.dashboard ? { dashboard: parsed.data.dashboard } : {}), ...(parsed.data.preset ? { preset: parsed.data.preset } : {}) }
                : { status: 'unavailable', reasonCode: 'invalid_widget_area_result' };
        } catch (error) {
            const failure = projectWidgetAreaReadExceptionV1(error);
            const reasonCode = failure.errorCode;
            failedAcquisition = reasonCode === 'cancelled' || WidgetAreaReadFailureDetailsV1Schema.safeParse(failure.details).success;
            next = { status: 'unavailable', reasonCode };
        }
        if (!mounted.current || signal?.aborted || current !== generation.current || binding.current !== capturedBinding) return;
        if (admittedLifetime && !admittedLifetime.isCurrent()) {
            next = RETIRED_WIDGET_AREA;
            failedAcquisition = false;
        }
        const admittedOwnerLifetime = admittedLifetime ? readServerAccountScopeOwnerLifetime(admittedLifetime) : null;
        let retained = admittedOwnerLifetime ? accountAreas.get(admittedOwnerLifetime) : undefined;
        // Failed acquisition withdraws no write target; its canonical writer still authorizes
        // the edit. A positive refusal, unlike a failed observation, retires that target.
        if (next.status === 'unavailable' && !failedAcquisition) {
            lastAdmitted.current = null;
            if (requestedId) retained?.delete(requestedId);
        }
        // A retryable refresh says nothing new about this document. Retain only the selected
        // destination's admission; another view's cards cannot represent a failed selection.
        const baseline = displayed.current;
        let settled = next;
        if (baseline.status === 'ready' && (!port.surface || sameStrictJsonValue(baseline.surface, port.surface)) && baseline.isCurrent()) {
            if (next.status === 'loading') settled = baseline;
            else if (next.status === 'unavailable' && failedAcquisition) {
                const { status: _status, ...readFailure } = next;
                settled = { ...baseline, readFailure, isReadPending: readPendingFor(baseline.surface) };
            }
        }
        settled = reconcile(baseline, settled);
        if (next.status === 'ready' && settled.status === 'ready' && admittedRead && requestedId && admittedOwnerLifetime
            && areServerAccountScopesEqual(admittedLifetime?.scope, settled.surface)) {
            if (!retained) {
                retained = new Map();
                accountAreas.set(admittedOwnerLifetime, retained);
            }
            const { isCurrent: _current, isReadPending: _pending, readFailure: _failure, ...facts } = settled;
            retained.set(requestedId, { facts, read: admittedRead, publication: storage.getState().artifacts[requestedId], presets: port.presets });
        }
        setObservation(previous => settled === previous.state && previous.surface === port.surface
            ? previous : { surface: port.surface, ownerLifetime: admittedOwnerLifetime, state: settled });
        return next;
    }, [context, port, requestedId]);

    // The native Host API keeps its identity through Machine readiness changes. Re-observe its
    // area on settlement/re-admission, including a settled outage that does not advance revision.
    const presented = useDestinationPresentation();
    const previousReadiness = React.useRef({ pending: hostPending, revision: hostRevision });
    React.useEffect(() => {
        if (!presented) return;
        const previous = previousReadiness.current;
        previousReadiness.current = { pending: hostPending, revision: hostRevision };
        const shown = displayed.current;
        if (previous.pending === hostPending && previous.revision === hostRevision
            && shown.status === 'ready' && shown.context === context) {
            // The Artifact effect refreshes a stale admission when the pane returns.
            if (!shown.isCurrent()
                || readAdmittedWidgetAreaLayout(port.surface, context, port.accountLifetime ?? captureActiveServerAccountScopeLifetime(), port.presets)) return;
        }
        const controller = new AbortController();
        void read(controller.signal);
        return () => controller.abort();
    }, [context, hostPending, hostRevision, port, presented, read]);

    React.useEffect(() => {
        const serverId = port.surface?.serverId ?? lifetime?.scope.serverId;
        if (!presented || !serverId) return;
        return subscribeHomeAccountChange(event => {
            if (event.source === 'connected' && areServerProfileIdentifiersEquivalent(event.serverId, serverId)) void read();
        }, { serverIds: [serverId], reconnect: 'refresh' });
    }, [lifetime, port.surface?.serverId, presented, read]);

    React.useEffect(() => {
        if (!presented || !artifactId) return;
        const admitted = displayed.current;
        if (admitted.status === 'ready' && admitted.isCurrent()) return;
        const controller = new AbortController();
        // Canonical Artifact publication reaches both ends of an Action-driven transfer.
        void read(controller.signal);
        return () => controller.abort();
    }, [artifactId, artifact, presented, read]);

    const reload = React.useCallback(async () => {
        if (!mounted.current || binding.current.port !== port || binding.current.context !== context) return;
        setObservation(previous => previous.state.status === 'unavailable' ? { ...previous, state: { status: 'loading' } } : previous);
        return read();
    }, [context, port, read]);

    const write = React.useCallback(async (operation: PluginUiWidgetAreaOperationV1): Promise<WidgetAreaWriteOutcome> => {
        if (!mounted.current || binding.current.port !== port || binding.current.context !== context)
            return { kind: 'refused', errorCode: 'widget_area_unavailable' };
        const shown = displayed.current;
        const retained = lastAdmitted.current?.binding === binding.current ? lastAdmitted.current.state : null;
        const admitted = shown.status === 'ready' ? shown : retained;
        // A newer publication suspends mounted reads, but not a person's edit to the displayed
        // area. Its canonical writer re-reads access and the latest revision before CAS/replay.
        // Both facts fail closed on Account retirement; never retarget to a pending selection.
        // A transient refresh leaves the layout the person opened their Add on as the target.
        if (!admitted || (!admitted.isCurrent() && !admitted.isReadPending()))
            return { kind: 'refused', errorCode: 'widget_area_unavailable' };
        let outcome: WidgetAreaWriteOutcome;
        try {
            const result = await port.execute(operation, undefined, { surface: admitted.surface, context: admitted.context });
            const refused = failureCode(result);
            const reason = refused !== null ? failureReason(result, refused) : undefined;
            const receipt = result.ok ? ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result) : null;
            if (receipt?.success && lifetime?.isCurrent()) {
                const capturedBinding = binding.current;
                const settled = resumeActionExecutionResult({ result, actionId: operation.actionId,
                    actionInput: buildWidgetAreaActionInputV1(operation, admitted.surface), scope: lifetime.scope,
                    signal: interest.controller.signal, onApprovalPending: approval.requestApproval,
                }).then((terminal): WidgetAreaWriteSettlement => {
                    if (!mounted.current || binding.current !== capturedBinding || !lifetime.isCurrent())
                        return { kind: 'refused', errorCode: 'widget_area_scope_retired' };
                    void read();
                    return terminal.ok ? { kind: 'applied' } : { kind: 'refused', errorCode: terminal.errorCode ?? 'widget_area_unavailable',
                        ...(terminal.details === undefined ? {} : { details: terminal.details }) };
                }).catch(refusalFromException);
                return { kind: 'approvalPending', artifactId: receipt.data.artifactId, settled };
            }
            outcome = !result.ok ? { kind: 'refused', errorCode: refused ?? 'widget_area_unavailable', ...(reason ? { error: reason } : {}),
                ...(result.details === undefined ? {} : { details: result.details }) }
                : receipt?.success ? { kind: 'refused', errorCode: 'widget_area_scope_retired' }
                : { kind: 'applied' };
        } catch (error) {
            outcome = refusalFromException(error);
        }
        // The Action result is the write acknowledgement. A publication (or this explicit refresh)
        // updates the layout independently; a slow follow-up read must not keep the initiating
        // control busy after the write has already committed.
        if (mounted.current) void read();
        return outcome;
    }, [approval.requestApproval, context, interest, lifetime, port, read]);

    return React.useMemo(() => ({ state, reload, write }), [state, reload, write]);
}
