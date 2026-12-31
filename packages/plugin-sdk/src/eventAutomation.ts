import { AutomationEventAdmitResultV1Schema, AutomationEventSourcesListResultV1Schema, isAutomationEventSourcesListPageProgressingV1, normalizeAutomationEventSourcesListSourceInstanceIdsV1 } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionErrorClassV1';
import { ActionApprovalRequestCreatedResultSchema, readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isPluginError } from '@happier-dev/protocol/plugins/errors';
import type { PluginActionInputById, PluginActionResultById } from './actions/actionTypeMap.generated.js';
import type { AutomationSubjectContextV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import type { JsonValue, PluginContributionRef } from './identity.js';
import type { PluginInvocationContext } from './invocation.js';
import { projectProtocolValue } from './protocol/projectProtocolValue.js';

/**
 * Protocol's one source-catalog page-progress decision, re-exported beside the
 * admission bridge that consumes it so every provider-side scanner — a
 * checkpointed-pull observer, a durable-push webhook ingress, or a
 * history-gap reset — rejects a malformed pagination shape through the same
 * canonical owner instead of restating the check locally.
 */
export { isAutomationEventSourcesListPageProgressingV1 };

/** Keep only producer codes or the canonical content-free exception class. */
export function readPluginEventFailureV1(error: unknown): NonNullable<PluginEventDispositionV1['failure']> {
    return { code: readActionErrorCodeV1(error)
        ?? readUnexpectedActionErrorDiagnosticV1(error).errorClass.replace(/^\$/u, ''),
        ...(isPluginError(error) ? { retryable: error.retryable } : {}) };
}

type SourcesListResult = PluginActionResultById['automation.event.sources.list'];
type SourceDefinition = Extract<SourcesListResult, Readonly<{ kind: 'page' }>>['definitions'][number];
type AdmitItemResult = PluginActionResultById['automation.event.admit']['results'][number];
type SourceStatusInput = Extract<
    PluginActionInputById['automation.event.source.status.report'],
    Readonly<{ kind: 'source' }>
>;

/**
 * The one observation-transport scope a provider-side admission bridge runs
 * under. It selects the source-catalog listing transport and the durable
 * catalog-status scope; occurrence admission itself is transport-independent.
 */
export type PluginEventObservationScopeV1 = Readonly<{
    kind: 'checkpointedPull';
} | {
    kind: 'socket';
}>;

/** Internal admission scope; public socket/pull observation contracts stay unchanged. */
export type PluginEventAdmissionScope = Extract<
    PluginActionInputById['automation.event.source.status.report'], { kind: 'catalogReconciliation' }
>['scope'];

export type PluginEventObservationV1 = Readonly<{
    eventRef: PluginContributionRef;
    sourceInstanceId: string;
    sourceContractVersion: number;
    occurrenceId: string;
    occurredAt: number;
    observationReceivedAt: number;
    /** One only for the first durable observation attempt; retries report zero. */
    observedDelta: 0 | 1;
    payload: JsonValue;
    /** Already-admitted factual identities projected once by the native source owner. */
    subjectContexts?: readonly AutomationSubjectContextV1[];
    /** The accepted native operation's retained Workflow cause, never inferred from a person actor. */
    originRunId?: string;
}>;

/**
 * Occurrence evidence produced only after an exact source query finds at least
 * one matching trigger definition.
 */
export type PluginEventObservationEvidenceV1 = Omit<
    PluginEventObservationV1,
    'eventRef' | 'sourceInstanceId' | 'sourceContractVersion'
>;

/**
 * Multi-source observation input that queries all addressed exact sources in
 * one revision-stable catalog read and skips building/parsing the event payload
 * when no triggers match.
 */
export type PluginEventMultiSourceObservationV1 = Readonly<{
    eventRef: PluginContributionRef;
    sourceInstanceIds: readonly string[];
    sourceContractVersion: number;
    /** Provider selection uses the current definition's own source configuration. */
    selectDefinition?: (definition: SourceDefinition) => boolean;
    buildObservation: (definitions: readonly SourceDefinition[]) => PluginEventObservationEvidenceV1 | Promise<PluginEventObservationEvidenceV1>;
}>;

type UnparsedPluginEventEvidence = Omit<PluginEventObservationEvidenceV1, 'payload'> & Readonly<{
    payload: unknown;
}>;

type UnparsedPluginEventObservation = Omit<PluginEventMultiSourceObservationV1, 'buildObservation'> & Readonly<{
    buildObservation: (definitions: readonly SourceDefinition[]) => UnparsedPluginEventEvidence | Promise<UnparsedPluginEventEvidence>;
}>;

type UnparsedAutomationEventAdmission = Omit<PluginActionInputById['automation.event.admit'], 'payload'> & Readonly<{
    payload: unknown;
}>;

type ExecuteAutomationEventAdmission = (
    actionId: 'automation.event.admit',
    input: UnparsedAutomationEventAdmission,
    options: Readonly<{ signal: AbortSignal }>,
) => Promise<unknown>;

export type PluginEventDispositionV1 = Readonly<{
    kind: 'checkpointSafe' | 'unsettled';
    /** Content-free failure to read the definitions or admit; absent retryability means it was not classified. */
    failure?: Readonly<{ code: string; retryable?: boolean }>;
    /**
     * Exact server outcomes, not an inference from checkpoint safety. A skipped
     * occurrence may be safe to checkpoint without admitting any execution.
     * Absent metadata from an older caller never proves admission.
     */
    admissions?: readonly Readonly<{
        observation: Pick<PluginEventObservationV1, 'eventRef' | 'sourceInstanceId' | 'sourceContractVersion' | 'occurrenceId'>;
        scope: Extract<PluginActionInputById['automation.event.source.status.report'], { kind: 'catalogReconciliation' }>['scope'];
        definition: PluginActionInputById['automation.event.admit']['definitions'][number];
        result: PluginActionResultById['automation.event.admit']['results'][number];
    }>[];
}>;

/**
 * The connection-owned transport truth a provider may project onto its
 * current Automation sources. Channels and other transport owners decide
 * this fact; Automations remains the sole status-row persistence owner.
 */
export type PluginEventSourceConnectionStatusV1 = 'ready' | 'reconnecting' | 'historyGap';

export type PluginEventSourceConnectionStatusProjectionV1 = Readonly<{
    eventRef: PluginContributionRef;
    sourceContractVersion: number;
    /**
     * One provider-connection source-identity root, including its terminal
     * delimiter. The provider owns this opaque identity grammar; the shared
     * helper only scans current definitions and exact-prefix selects it.
     */
    sourceInstanceIdPrefix: string;
    scope: PluginEventObservationScopeV1;
    status: PluginEventSourceConnectionStatusV1;
}>;

export type CurrentSourceCatalog = Readonly<{
    revision: string;
    definitions: readonly SourceDefinition[];
}>;

/** Why the current definitions could not be read; absent when the read only has to be repeated. */
type UnreadSourceCatalog = Readonly<{ failure?: PluginEventDispositionV1['failure'] }>;

async function readCurrentSourceDefinitionsInternal(
    context: PluginInvocationContext,
    scope: Readonly<{
        kind: 'checkpointedPull' | 'socket' | 'durablePush';
        source?: PluginActionInputById['automation.event.sources.list']['source'];
    }>,
    knownCatalog: CurrentSourceCatalog | undefined,
    onObservedRevision: ((revision: string, definitions: readonly SourceDefinition[]) => Promise<void>) | undefined,
    catalogRefresh: PluginActionInputById['automation.event.sources.list']['catalogRefresh'] | undefined,
    preservePluginErrors?: 'all' | 'nonRetryable',
): Promise<CurrentSourceCatalog | UnreadSourceCatalog> {
    const definitions: SourceDefinition[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    let revision: string | null = null;
    for (;;) {
        context.signal.throwIfAborted();
        const request: PluginActionInputById['automation.event.sources.list'] = {
            transport: { kind: scope.kind },
            ...(scope.source === undefined ? {} : { source: scope.source }),
            ...(cursor === undefined && catalogRefresh !== undefined ? { catalogRefresh } : {}),
            ...(cursor === undefined ? knownCatalog === undefined ? {} : { knownRevision: knownCatalog.revision } : { cursor }),
        };
        let result: unknown;
        try {
            result = await context.services.actions.execute(
                'automation.event.sources.list',
                request,
                { signal: context.signal },
            );
        } catch (error) {
            if (context.signal.aborted || (isPluginError(error)
                && (preservePluginErrors === 'all' || preservePluginErrors === 'nonRetryable' && error.data.retryable === false))) throw error;
            return { failure: readPluginEventFailureV1(error) };
        }
        context.signal.throwIfAborted();
        const canonicalResult = AutomationEventSourcesListResultV1Schema.safeParse(result);
        if (canonicalResult.success) {
            const page = canonicalResult.data;
            await onObservedRevision?.(page.kind === 'cursorStale' ? page.currentRevision : page.revision,
                page.kind === 'page' ? page.definitions : knownCatalog?.definitions ?? []);
        }
        if (canonicalResult.success && canonicalResult.data.kind === 'unchanged') {
            return knownCatalog?.revision === canonicalResult.data.revision ? knownCatalog : {};
        }
        if (
            !canonicalResult.success
            || canonicalResult.data.kind !== 'page'
            || (revision !== null && canonicalResult.data.revision !== revision)
            || !isAutomationEventSourcesListPageProgressingV1(canonicalResult.data)
        ) {
            return {};
        }
        const page = projectProtocolValue<Extract<SourcesListResult, { kind: 'page' }>>(canonicalResult.data);
        revision ??= page.revision;
        definitions.push(...page.definitions);
        if (page.nextCursor === null) {
            return { revision: page.revision, definitions };
        }
        if (seenCursors.has(page.nextCursor)) return {};
        seenCursors.add(page.nextCursor);
        cursor = page.nextCursor;
    }
}

export async function readCurrentSourceDefinitions(
    context: PluginInvocationContext,
    scope: Readonly<{
        kind: 'checkpointedPull' | 'socket' | 'durablePush';
        source?: PluginActionInputById['automation.event.sources.list']['source'];
    }>,
    knownCatalog?: CurrentSourceCatalog,
    onObservedRevision?: (revision: string, definitions: readonly SourceDefinition[]) => Promise<void>,
    catalogRefresh?: PluginActionInputById['automation.event.sources.list']['catalogRefresh'],
    options?: Readonly<{ preservePluginErrors?: boolean }>,
): Promise<CurrentSourceCatalog | null> {
    const read = await readCurrentSourceDefinitionsInternal(context, scope, knownCatalog, onObservedRevision, catalogRefresh,
        options?.preservePluginErrors ? 'all' : undefined);
    return 'definitions' in read ? read : null;
}

/** Internal observer reader: preserves explicit non-retryable host PluginErrors so the observer parks instead of retrying. */
export async function readCurrentSourceDefinitionsForObserver(
    context: PluginInvocationContext,
    scope: Readonly<{
        kind: 'checkpointedPull' | 'socket' | 'durablePush';
        source?: PluginActionInputById['automation.event.sources.list']['source'];
    }>,
    knownCatalog?: CurrentSourceCatalog,
    onObservedRevision?: (revision: string, definitions: readonly SourceDefinition[]) => Promise<void>,
    catalogRefresh?: PluginActionInputById['automation.event.sources.list']['catalogRefresh'],
): Promise<CurrentSourceCatalog | null> {
    const read = await readCurrentSourceDefinitionsInternal(context, scope, knownCatalog, onObservedRevision, catalogRefresh, 'nonRetryable');
    return 'definitions' in read ? read : null;
}

export async function reportPluginEventSourceStatus(
    context: PluginInvocationContext,
    input: PluginActionInputById['automation.event.source.status.report'],
): Promise<boolean> {
    try {
        await context.services.actions.execute('automation.event.source.status.report', input, { signal: context.signal });
        context.signal.throwIfAborted();
        return true;
    } catch (error) {
        if (context.signal.aborted) throw error;
        return false;
    }
}

export async function reportPluginEventSourceCatalogStatus(
    context: PluginInvocationContext,
    input: Extract<PluginActionInputById['automation.event.source.status.report'], { kind: 'catalogReconciliation' }>,
): Promise<boolean> {
    return reportPluginEventSourceStatus(context, input);
}

async function reportCurrentSourceCatalog(
    context: PluginInvocationContext,
    revision: string,
    scope: PluginEventAdmissionScope,
): Promise<void> {
    await reportPluginEventSourceCatalogStatus(context, {
        kind: 'catalogReconciliation',
        scope,
        observedRevision: revision,
        adoptedRevision: revision,
        state: 'current',
        scanStartedAt: null,
        nextRetryAt: null,
    });
}

/** Retains the exact selector identities supplied by the admitted definition. */
export function projectPluginEventAdmissionSourceStatusV1<TriggerId extends string, SourceSelectorId extends string>(input: Readonly<{
    definition: Extract<
        PluginActionResultById['automation.event.sources.list'],
        Readonly<{ kind: 'page' }>
    >['definitions'][number] & Readonly<{ triggerId: TriggerId; sourceSelectorId: SourceSelectorId }>;
    result: PluginActionResultById['automation.event.admit']['results'][number] | undefined;
    observationReceivedAt: number;
    /** If omitted, count an observation only when this admission settles. */
    observedDelta?: 0 | 1;
    repeatedDelivery?: boolean;
    failure?: PluginEventDispositionV1['failure'];
}>): Extract<
    PluginActionInputById['automation.event.source.status.report'],
    Readonly<{ kind: 'source' }>
> & Readonly<{ triggerId: TriggerId; sourceSelectorId: SourceSelectorId }> {
    const durablePush = input.definition.observationTransport.kind === 'durablePush';
    // An event missed while the Workflow has no computer is settled for durable delivery.
    const missed = durablePush && input.result?.kind === 'blocked' && input.result.reason === 'noEnabledAssignment';
    const settled = missed || input.result?.checkpointSafe === true;
    // Home returns occurrenceRejected when a durable delivery repeats a recorded miss.
    const repeatedRejection = durablePush && (input.repeatedDelivery === true || input.observedDelta === 0)
        && input.result?.kind === 'skipped' && input.result.reason === 'occurrenceRejected';
    const rejoinedSkip = input.result?.kind === 'skipped'
        && 'rejoined' in input.result && input.result.rejoined === true;
    const observedDelta = rejoinedSkip ? 0 : input.observedDelta ?? (settled && !repeatedRejection ? 1 : 0);
    const status = settled
        ? { state: 'observing' as const, code: 'none' as const }
        : input.result?.kind === 'refreshDefinition'
            ? { state: 'attention' as const, code: 'definitionStale' as const }
            : input.result?.kind === 'blocked' && input.result.reason === 'capacity'
                ? { state: 'backingOff' as const, code: 'capacityBlocked' as const }
                : { state: 'attention' as const, code: input.failure?.code ?? 'admissionUnavailable' };
    return {
        kind: 'source',
        automationId: input.definition.automationId,
        triggerId: input.definition.triggerId,
        triggerRevision: input.definition.triggerRevision,
        eventRef: input.definition.eventRef,
        sourceSelectorId: input.definition.sourceSelectorId,
        state: status.state,
        code: status.code,
        lastObservedAt: input.observationReceivedAt,
        lastDispositionAt: settled ? input.observationReceivedAt : null,
        nextRetryAt: null,
        observedDelta,
        admittedDelta: input.result?.kind === 'admitted' ? 1 : 0,
        skippedDelta: missed || (input.result?.kind === 'skipped' && !repeatedRejection && !rejoinedSkip) ? 1 : 0,
    };
}

const MAX_CONCURRENT_SOURCE_STATUS_REPORTS = 8;

async function reportStatusesConcurrently<T>(
    items: readonly T[],
    signal: AbortSignal,
    report: (item: T, index: number) => Promise<void>,
): Promise<void> {
    if (items.length === 0) return;
    if (items.length === 1) {
        await report(items[0]!, 0);
        return;
    }
    let nextIndex = 0;
    const workerCount = Math.min(MAX_CONCURRENT_SOURCE_STATUS_REPORTS, items.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
        while (nextIndex < items.length) {
            if (signal.aborted) return;
            const index = nextIndex;
            nextIndex += 1;
            await report(items[index]!, index);
        }
    }));
}

async function reportAdmissionStatuses(input: Readonly<{
    context: PluginInvocationContext;
    definitions: readonly SourceDefinition[];
    results: readonly AdmitItemResult[];
    observationReceivedAt: number;
    observedDelta: 0 | 1;
    failure?: PluginEventDispositionV1['failure'];
}>): Promise<readonly SourceStatusInput[]> {
    const reports = input.definitions.map((definition, index) => projectPluginEventAdmissionSourceStatusV1({
        definition,
        result: input.results[index],
        observationReceivedAt: input.observationReceivedAt,
        observedDelta: input.observedDelta,
        ...(input.failure === undefined ? {} : { failure: input.failure }),
    }));
    await reportStatusesConcurrently(reports, input.context.signal, async (report) => {
        await reportPluginEventSourceStatus(input.context, report);
    });
    return reports;
}

function sourceStatusForConnection(input: Readonly<{
    definition: SourceDefinition;
    status: PluginEventSourceConnectionStatusV1;
}>): SourceStatusInput {
    const state = input.status === 'ready'
        ? { state: 'observing' as const, code: 'none' as const }
        : input.status === 'historyGap'
            ? { state: 'attention' as const, code: 'historyGap' as const }
            : { state: 'backingOff' as const, code: 'admissionUnavailable' as const };
    return {
        kind: 'source',
        automationId: input.definition.automationId,
        triggerId: input.definition.triggerId,
        triggerRevision: input.definition.triggerRevision,
        eventRef: input.definition.eventRef,
        sourceSelectorId: input.definition.sourceSelectorId,
        state: state.state,
        code: state.code,
        nextRetryAt: null,
        observedDelta: 0,
        admittedDelta: 0,
        skippedDelta: 0,
    };
}

async function reportConnectionStatuses(input: Readonly<{
    context: PluginInvocationContext;
    definitions: readonly SourceDefinition[];
    status: PluginEventSourceConnectionStatusV1;
}>): Promise<void> {
    await reportStatusesConcurrently(input.definitions, input.context.signal, async (definition) => {
        await reportPluginEventSourceStatus(input.context, sourceStatusForConnection({ definition, status: input.status }));
    });
}

/**
 * Reuses the admission bridge's complete revision-stable source scan for an
 * idle connection. It reports catalog currentness and only the current
 * trigger definitions belonging to the provider-owned connection source root;
 * it neither observes occurrences nor owns connection health or status rows.
 */
export async function projectPluginEventSourceConnectionStatusV1(
    input: PluginEventSourceConnectionStatusProjectionV1,
    context: PluginInvocationContext,
): Promise<void> {
    if (input.sourceInstanceIdPrefix.length === 0) {
        throw new Error('A connection source-status projection requires a non-empty source identity prefix.');
    }
    const catalog = await readCurrentSourceDefinitions(context, input.scope);
    if (catalog === null) return;
    await reportCurrentSourceCatalog(context, catalog.revision, input.scope);
    await reportConnectionStatuses({
        context,
        definitions: catalog.definitions.filter((definition) => (
            definition.eventRef.pluginId === input.eventRef.pluginId
            && definition.eventRef.localId === input.eventRef.localId
            && definition.sourceContractVersion === input.sourceContractVersion
            && definition.sourceInstanceId.startsWith(input.sourceInstanceIdPrefix)
        )),
        status: input.status,
    });
}

/** Admit one host-verified durable delivery through the same source/admission owner. */
export function admitDurablePushPluginEventObservationV1(
    observation: PluginEventObservationV1,
    context: PluginInvocationContext,
    webhookEndpointId: Extract<PluginEventAdmissionScope, { kind: 'durablePush' }>['webhookEndpointId'],
): Promise<PluginEventDispositionV1> {
    return admitPluginEventObservationUnderScopeV1(observation, context, { kind: 'durablePush', webhookEndpointId });
}

/**
 * Resolves one durable delivery through the source and admission owner. When
 * the verified endpoint identifies the source before its event ref is known,
 * select the observation from that endpoint's current definitions. The selected
 * payload stays opaque until the host's Action input parser admits it.
 */
export function admitDurablePushPluginEventObservationForSourcesV1(
    selectObservation: (definitions: readonly SourceDefinition[]) => UnparsedPluginEventObservation | null,
    context: PluginInvocationContext,
    webhookEndpointId: Extract<PluginEventAdmissionScope, { kind: 'durablePush' }>['webhookEndpointId'],
): Promise<PluginEventDispositionV1>;
export function admitDurablePushPluginEventObservationForSourcesV1(
    observation: PluginEventMultiSourceObservationV1,
    context: PluginInvocationContext,
    webhookEndpointId: Extract<PluginEventAdmissionScope, { kind: 'durablePush' }>['webhookEndpointId'],
): Promise<PluginEventDispositionV1>;
export async function admitDurablePushPluginEventObservationForSourcesV1(
    observation: PluginEventMultiSourceObservationV1
        | ((definitions: readonly SourceDefinition[]) => UnparsedPluginEventObservation | null),
    context: PluginInvocationContext,
    webhookEndpointId: Extract<PluginEventAdmissionScope, { kind: 'durablePush' }>['webhookEndpointId'],
): Promise<PluginEventDispositionV1> {
    const scope = { kind: 'durablePush', webhookEndpointId } as const;
    if (typeof observation !== 'function') {
        return admitPluginEventObservationForSourcesUnderScopeV1(observation, context, scope);
    }
    const catalog = await readCurrentSourceDefinitionsInternal(context, scope, undefined, undefined, undefined);
    if (!('definitions' in catalog)) return { kind: 'unsettled', ...catalog };
    const definitions = catalog.definitions.filter(({ observationTransport: transport }) => (
        transport.kind === 'durablePush' && transport.webhookEndpointId === webhookEndpointId
    ));
    const selected = observation(definitions);
    await reportCurrentSourceCatalog(context, catalog.revision, scope);
    if (selected === null) return { kind: 'checkpointSafe' };
    return admitPluginEventObservationForSourcesUnderScopeV1(selected, context, scope, definitions);
}

async function admitPluginEventObservationForSourcesUnderScopeV1(
    input: UnparsedPluginEventObservation,
    context: PluginInvocationContext,
    scope: PluginEventAdmissionScope,
    selectedDefinitions?: readonly SourceDefinition[],
    options: Readonly<{ reportCatalogCurrent?: boolean; checkpointOnOccurrenceConflict?: true }> = {},
): Promise<PluginEventDispositionV1> {
    const sourceInstanceIds = normalizeAutomationEventSourcesListSourceInstanceIdsV1({
        sourceInstanceIds: input.sourceInstanceIds,
    });
    if (sourceInstanceIds.length === 0) return { kind: 'checkpointSafe' };

    let definitions = selectedDefinitions;
    if (definitions === undefined) {
        const source: NonNullable<PluginActionInputById['automation.event.sources.list']['source']> =
            sourceInstanceIds.length === 1
                ? {
                    eventRef: input.eventRef,
                    sourceInstanceId: sourceInstanceIds[0]!,
                    sourceContractVersion: input.sourceContractVersion,
                }
                : {
                    eventRef: input.eventRef,
                    sourceInstanceIds: [...sourceInstanceIds],
                    sourceContractVersion: input.sourceContractVersion,
                };
        const catalog = await readCurrentSourceDefinitionsInternal(context, {
            kind: scope.kind,
            source,
        }, undefined, undefined, undefined);
        if (!('definitions' in catalog)) return { kind: 'unsettled', ...catalog };
        // A one-shot pull only observes its exact source(s). A retained watcher
        // publishes its own catalog reconciliation across the whole scope.
        if (options.reportCatalogCurrent !== false && (scope.kind !== 'checkpointedPull' || catalog.definitions.length > 0)) {
            await reportCurrentSourceCatalog(context, catalog.revision, scope);
        }
        definitions = catalog.definitions;
    }
    const sourceInstanceIdSet = new Set(sourceInstanceIds);
    // A supplied discovery snapshot needs selection; the source query already selected at its owner.
    const scopedDefinitions = selectedDefinitions === undefined ? definitions : definitions.filter((definition) => (
        definition.eventRef.pluginId === input.eventRef.pluginId
        && definition.eventRef.localId === input.eventRef.localId
        && sourceInstanceIdSet.has(definition.sourceInstanceId)
        && definition.sourceContractVersion === input.sourceContractVersion
        && definition.observationTransport.kind === scope.kind
        && (scope.kind !== 'durablePush' || (definition.observationTransport.kind === 'durablePush'
            && definition.observationTransport.webhookEndpointId === scope.webhookEndpointId))
    ));
    const matchingDefinitions = input.selectDefinition
        ? scopedDefinitions.filter(input.selectDefinition) : scopedDefinitions;
    if (matchingDefinitions.length === 0) return { kind: 'checkpointSafe' };

    const evidence = await input.buildObservation(matchingDefinitions);
    context.signal.throwIfAborted();

    const admission: UnparsedAutomationEventAdmission = {
        eventRef: input.eventRef,
        occurrenceId: evidence.occurrenceId,
        occurredAt: evidence.occurredAt,
        observationReceivedAt: evidence.observationReceivedAt,
        payload: evidence.payload,
        ...(evidence.subjectContexts === undefined ? {} : { subjectContexts: [...evidence.subjectContexts] }),
        ...(evidence.originRunId === undefined ? {} : { originRunId: evidence.originRunId }),
        definitions: matchingDefinitions.map((definition) => ({
            automationId: definition.automationId,
            triggerId: definition.triggerId,
            triggerRevision: definition.triggerRevision,
            sourceSelectorId: definition.sourceSelectorId,
        })),
    };
    let admitted: PluginActionResultById['automation.event.admit'] | null = null;
    let failure: PluginEventDispositionV1['failure'];
    try {
        // The host Actions bridge accepts unparsed input and resolves the caller
        // before running this Action's input schema. Typed public calls still
        // require JSON; only this pre-admission payload uses the raw boundary.
        const { actions } = context.services;
        const result = await (actions.execute as typeof actions.execute & ExecuteAutomationEventAdmission)(
            'automation.event.admit',
            admission,
            { signal: context.signal },
        );
        context.signal.throwIfAborted();
        const parsed = AutomationEventAdmitResultV1Schema.safeParse(result);
        if (parsed.success) admitted = projectProtocolValue<PluginActionResultById['automation.event.admit']>(parsed.data);
        else if (!ActionApprovalRequestCreatedResultSchema.safeParse(result).success) {
            failure = readPluginEventFailureV1(parsed.error);
        }
    } catch (error) {
        if (context.signal.aborted) throw error;
        failure = readPluginEventFailureV1(error);
    }
    if (admitted === null) {
        failure ??= { code: 'admissionUnavailable' };
        await reportAdmissionStatuses({
            context,
            definitions: matchingDefinitions,
            results: [],
            observationReceivedAt: evidence.observationReceivedAt,
            observedDelta: evidence.observedDelta,
            failure,
        });
        return { kind: 'unsettled', failure };
    }
    const reports = await reportAdmissionStatuses({
        context,
        definitions: matchingDefinitions,
        results: admitted.results,
        observationReceivedAt: evidence.observationReceivedAt,
        observedDelta: evidence.observedDelta,
    });
    const admissions = admission.definitions.flatMap((definition, index) => {
        const result = admitted.results[index];
        return result === undefined ? [] : [{
            observation: {
                eventRef: input.eventRef,
                sourceInstanceId: matchingDefinitions[index]!.sourceInstanceId,
                sourceContractVersion: input.sourceContractVersion,
                occurrenceId: evidence.occurrenceId,
            },
            scope,
            definition,
            result,
        }];
    });
    const retryCode = admitted.results.some(result => result.kind === 'blocked' && result.reason === 'temporarilyUnavailable')
        ? 'temporarilyUnavailable'
        : scope.kind === 'checkpointedPull' && admitted.results.some(result => result.kind === 'blocked' && result.reason === 'capacity')
            ? 'capacityBlocked' : undefined;
    return {
        kind: admitted.results.length === matchingDefinitions.length && reports.every((report, index) => {
            const result = admitted.results[index];
            return report.lastDispositionAt !== null || (
                options.checkpointOnOccurrenceConflict && result?.kind === 'blocked' && result.reason === 'occurrenceConflict'
            );
        })
            ? 'checkpointSafe' : 'unsettled',
        admissions,
        ...(retryCode === undefined ? {} : { failure: { code: retryCode, retryable: true } }),
    };
}

/**
 * Shared admission core: resolves one observation against a complete,
 * revision-stable exact-source query under one observation-transport scope and
 * invokes canonical host admission. Status reporting is observational:
 * failures never change the disposition, while cancellation always propagates.
 * The caller owns the transport truthfulness of its declared source.
 */
export async function admitPluginEventObservationUnderScopeV1(
    observation: PluginEventObservationV1,
    context: PluginInvocationContext,
    scope: PluginEventAdmissionScope,
    selectedDefinitions?: readonly SourceDefinition[],
    options: Readonly<{ reportCatalogCurrent?: boolean; checkpointOnOccurrenceConflict?: true }> = {},
): Promise<PluginEventDispositionV1> {
    return admitPluginEventObservationForSourcesUnderScopeV1(
        {
            eventRef: observation.eventRef,
            sourceInstanceIds: [observation.sourceInstanceId],
            sourceContractVersion: observation.sourceContractVersion,
            buildObservation: () => observation,
        },
        context,
        scope,
        selectedDefinitions,
        options,
    );
}

/**
 * Admits one observation of a `checkpointedPull` Event source: the provider
 * owns an ordered provider cursor and advances its durable provider checkpoint
 * only after every admission here returns checkpoint-safe.
 */
export async function admitCheckpointedPluginEventObservationV1(
    observation: PluginEventObservationV1,
    context: PluginInvocationContext,
): Promise<PluginEventDispositionV1> {
    return admitPluginEventObservationUnderScopeV1(observation, context, { kind: 'checkpointedPull' });
}

/**
 * Admits one `checkpointedPull` observation addressing one or more exact
 * source instance IDs in a single revision-stable catalog query. When no
 * triggers match any of the addressed sources, `buildObservation` is not
 * invoked so payload construction and schema parsing are skipped completely.
 * A grouped source may checkpoint an occurrence conflict when all observations
 * with the same occurrence identity represent the same source outcome.
 */
export async function admitCheckpointedPluginEventObservationForSourcesV1(
    input: PluginEventMultiSourceObservationV1,
    context: PluginInvocationContext,
    options?: Readonly<{ checkpointOnOccurrenceConflict?: true }>,
): Promise<PluginEventDispositionV1> {
    const events = context.services.events;
    if (events && 'readCheckpointedSourceAutomation' in events
        && events.readCheckpointedSourceAutomation?.({
            eventRef: input.eventRef,
            sourceInstanceIds: input.sourceInstanceIds,
            sourceContractVersion: input.sourceContractVersion,
        }) === false) {
        context.signal.throwIfAborted();
        return { kind: 'checkpointSafe' };
    }
    return admitPluginEventObservationForSourcesUnderScopeV1(input, context, { kind: 'checkpointedPull' }, undefined, options);
}

/**
 * Admits one observation of a session-`socket` Event source: the provider
 * observes through its own long-lived session-bound connection and owns no
 * ordered provider pull checkpoint. Admission still dedupes by occurrence
 * identity; an unsettled result leaves retry/custody with the caller's
 * existing observation owner. The socket itself promises no replay, and
 * history gaps are reported through that transport-fact owner rather than
 * through a checkpoint.
 */
export async function admitSessionSocketPluginEventObservationV1(
    observation: PluginEventObservationV1,
    context: PluginInvocationContext,
): Promise<PluginEventDispositionV1> {
    return admitPluginEventObservationUnderScopeV1(observation, context, { kind: 'socket' });
}
