import { isPluginError, isPluginErrorData, PluginError, readUnexpectedActionErrorDiagnosticV1, withActionFailureDiagnostic } from '@happier-dev/plugin-sdk/errors';
import { arePluginMachineMaterializationRefsEqual, computeCanonicalDomainSeparatedDigest, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_ROLLBACK_ACTION_ID_V1, DEPLOYMENT_PROMOTE_ACTION_ID_V1, DEPLOYMENT_RECEIPT_EVENT_REFS_V1, DEPLOYMENT_RECEIPT_CHANGED_EVENT_REF_V1, readDeploymentAccountChangeV1,
    DeploymentReceiptChangedEventV1ProtocolSchema as changedSchema,
    deploymentInProgressStates, DeploymentReceiptEventSourceConfigV1ProtocolSchema as configSchema,
    DeploymentReceiptEventSetupV1ProtocolSchema as setupSchema,
    DeploymentFailedEventV1ProtocolSchema as failedSchema, DeploymentRollbackCompletedEventV1ProtocolSchema as rollbackSchema,
    DeploymentReceiptOutcomeEventV1ProtocolSchema as outcomeSchema,
    createPluginEventAutomationSetupResultV1JsonSchema,
    type DeploymentReceiptEventSourceConfigV1, type HostEventPayloadById, type PluginEventObservationV1 } from '@happier-dev/plugin-sdk/events';
import { runCheckpointedPluginEventObserverV1, type BackgroundServiceContext,
    type PluginCheckpointedEventSourceAdapterV1, type PluginCheckpointedEventSourceDefinitionV1 } from '@happier-dev/plugin-sdk/background-services';
import type { PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { classifyAcceptedDeploymentObservationFailureV1, deploymentSettledReceiptStateV1, isOwnServerPreviewTargetV1, isReadyDeploymentPreviewDomainV1, projectDeploymentPreviewPublicationStatusV1, type AcceptedDeploymentObservationFailureInputV1 } from '@happier-dev/plugin-sdk/protocol';
import { admitNativeActionCompletionObservation } from './eventCompletion.js';

const pluginId = DEPLOYMENT_RECEIPT_EVENT_REFS_V1.failed.pluginId;
export const DEPLOYMENT_FAILED_EVENT = DEPLOYMENT_RECEIPT_EVENT_REFS_V1.failed.localId;
const changedEvent = DEPLOYMENT_RECEIPT_CHANGED_EVENT_REF_V1.localId;
export const ROLLBACK_COMPLETED_EVENT = 'rollback-completed';
type ReceiptRead = Extract<PluginActionResultById['deployments.receipts.get'], { ok: true }>;
type EnvironmentRead = Extract<PluginActionResultById['deployments.environments.get'], { ok: true }>;
type Environment = EnvironmentRead['environment'];
type RuntimeLink = EnvironmentRead['targetLinks'][number];
type Domain = Extract<PluginActionResultById['deployments.domains.list'], { ok: true }>['domains'][number];
/** What the serving preview offers: a ready address, no Domain at all, or a Domain that is not ready yet. */
type PreviewServing = 'ready' | 'domainless' | 'pending';
type Receipt = ReceiptRead['deployment'] & Pick<ReceiptRead, 'failureSummary'> & {
    environment?: Environment;
    /** Null when the preview does not serve this receipt; absent until read. */
    previewServing?: PreviewServing | null;
};
function projectReadReceipt(read: ReceiptRead, header = read.deployment): Receipt {
    return {
        ...header,
        failureSummary: read.failureSummary,
    };
}
/** The outcome a watcher hears. Without a deploying computer, a platform only acknowledged the deploy: nothing
 * confirmed that this version took traffic, so an unverified one is not announced. */
function readReceiptOutcome(receipt: Receipt): Receipt['state'] {
    return receipt.acceptedExecution ? deploymentSettledReceiptStateV1(receipt.state) : receipt.state;
}
function readPreviewStatusTemplateId(environment: Environment): string | null {
    return environment.purpose === 'preview' ? environment.previewTemplateEnvironmentId ?? null : null;
}

/** Home metadata decides the milestone. The publishing Action opens and checks the private content once. */
function readPreviewServing(receipt: Receipt, environment: Environment, link: RuntimeLink | undefined,
    domains: readonly Domain[]): PreviewServing | null {
    if (!link || environment.deletedAtMs !== undefined || link.id !== environment.runtimeTargetLinkId || link.id !== receipt.targetLinkId
        || link.deletedAtMs !== undefined || link.detachedAtMs !== undefined || !isOwnServerPreviewTargetV1(link)
        || link.activeDeploymentId !== receipt.id) return null;
    if (domains.some(domain => isReadyDeploymentPreviewDomainV1(domain, link))) return 'ready';
    return domains.some(domain => domain.environmentId === link.environmentId && domain.targetLinkId === link.id
        && domain.deletedAtMs === undefined && domain.state !== 'failed') ? 'pending' : 'domainless';
}

async function readReceiptEnvironment(
    context: Pick<PluginInvocationContext, 'services' | 'signal'>,
    serverId: string,
    environmentId: string,
): Promise<EnvironmentRead> {
    const read = await context.services.actions.execute('deployments.environments.get', {
        serverId, environmentId,
    }, { signal: context.signal });
    if (!('ok' in read) || !read.ok) throw withActionFailureDiagnostic(new PluginError({
        code: 'ok' in read ? read.error : 'deployment_unavailable',
    }), { phase: 'deployment.events.read', causeKind: 'native_failure', error: read });
    return read;
}
const outcomes = {
    [changedEvent]: { completesActionIds: undefined, state: null, operation: null, schema: changedSchema, key: 'deploymentReceiptChanged',
        setupTitle: 'Watch deployment and domain changes', title: 'Deployment or domain changed', description: 'The deployment or its serving domain changed.' },
    [DEPLOYMENT_FAILED_EVENT]: { completesActionIds: [DEPLOYMENT_DEPLOY_ACTION_ID_V1], state: 'failed', operation: null, schema: failedSchema, key: 'deploymentFailed',
        setupTitle: 'Watch for deployment failures', title: 'Deployment failed', description: 'A deployment stopped before it could finish.' },
    [ROLLBACK_COMPLETED_EVENT]: { completesActionIds: [DEPLOYMENT_ROLLBACK_ACTION_ID_V1], state: 'succeeded', operation: 'rollback', schema: rollbackSchema, key: 'rollbackCompleted',
        setupTitle: 'Watch for completed rollbacks', title: 'Rollback completed', description: 'A previous deployment was restored.' },
    [DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded.localId]: { completesActionIds: [DEPLOYMENT_DEPLOY_ACTION_ID_V1], state: 'succeeded', operation: null, schema: outcomeSchema, key: 'deploymentSucceeded',
        setupTitle: 'Watch for successful deployments', title: 'Deployment succeeded', description: 'A deployment finished successfully.' },
    'promotion-completed': { completesActionIds: [DEPLOYMENT_PROMOTE_ACTION_ID_V1], state: 'succeeded', operation: 'promote', schema: outcomeSchema, key: 'promotionCompleted',
        setupTitle: 'Watch for completed promotions', title: 'Promotion completed', description: 'A deployment reached its promotion target.' },
    'deployment-cancelled': { completesActionIds: [DEPLOYMENT_DEPLOY_ACTION_ID_V1], state: 'cancelled', operation: null, schema: outcomeSchema, key: 'deploymentCancelled',
        setupTitle: 'Watch for deployment cancellations', title: 'Deployment canceled', description: 'A deployment was canceled before it finished.' },
    'deployment-outcome-unknown': { completesActionIds: [DEPLOYMENT_DEPLOY_ACTION_ID_V1], state: 'outcome_unknown', operation: null, schema: outcomeSchema, key: 'deploymentOutcomeUnknown',
        setupTitle: 'Watch for unconfirmed deployments', title: 'Deployment outcome unknown', description: 'Happier could not confirm whether the deployment finished.' },
} as const;
type EventId = keyof typeof outcomes;
const isEventId = (id: string): id is EventId => Object.hasOwn(outcomes, id);
const sourceId = (config: DeploymentReceiptEventSourceConfigV1, event: EventId) =>
    `deployment:${computeCanonicalDomainSeparatedDigest('happier.deployment.event-source.v1', [config.serverId, config.environmentId ?? '', event, String(config.observingSince),
        ...(config.targetLinkId ? [config.targetLinkId] : []), ...(config.previewChildren ? ['previewChildren'] : [])])}`;

const setupAction = (event: EventId) => ({
    title: { key: `machineServices.events.${outcomes[event].key}.setupTitle`, fallback: outcomes[event].setupTitle },
    execution: { target: 'daemon' as const }, scopes: ['global', 'machine'] as const,
    surfaces: ['plugin', 'ui', 'cli', 'agent', 'mcp'] as const, dangerLevel: 'safe' as const, readOnly: true, returnsContent: 'none' as const,
    inputSchema: setupSchema,
    resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(1, configSchema.jsonSchema),
    async run(input: unknown, context: PluginInvocationContext) {
        const scope = setupSchema.parse(input);
        if (scope.previewChildren && event !== changedEvent) throw new PluginError({ code: 'deployment_target_unavailable' });
        let credentialPrincipal: DeploymentReceiptEventSourceConfigV1['credentialPrincipal'];
        if (scope.environmentId !== undefined) {
            const read = await context.services.actions.execute('deployments.environments.get', {
                serverId: scope.serverId, environmentId: scope.environmentId,
            }, { signal: context.signal });
            if (!('ok' in read) || !read.ok || read.environment.id !== scope.environmentId) throw withActionFailureDiagnostic(new PluginError({
                code: 'ok' in read && !read.ok ? read.error : 'deployment_unavailable', message: 'The selected Environment is unavailable.',
            }), { phase: 'deployment.events.read', causeKind: 'native_failure', error: read });
            if (scope.targetLinkId) {
                const targetLink = read.targetLinks.find(link => link.id === scope.targetLinkId);
                if (read.environment.runtimeTargetLinkId !== scope.targetLinkId || !targetLink
                    || targetLink.environmentId !== scope.environmentId || targetLink.role !== 'runtime') {
                    throw new PluginError({ code: 'deployment_target_unavailable' });
                }
                // Native settlement comes from the receipt producer. Only a
                // provider source needs retained observation credentials.
                if (targetLink.targetKind !== 'ownServer') {
                    const observation = await context.services.actions.execute('deployments.observation.get', {
                        serverId: scope.serverId, environmentId: scope.environmentId, targetLinkId: scope.targetLinkId,
                    }, { signal: context.signal });
                    if (!('ok' in observation) || !observation.ok) throw withActionFailureDiagnostic(new PluginError({
                        code: 'ok' in observation ? observation.error : 'deployment_unavailable',
                    }), { phase: 'deployment.events.read', causeKind: 'native_failure', error: observation });
                    credentialPrincipal = observation.credentialPrincipal;
                }
            }
        }
        const config = configSchema.parse({ ...scope, observingSince: context.invokedAtMs,
            ...(credentialPrincipal ? { credentialPrincipal } : {}) });
        return { v: 1 as const, sourceInstanceId: sourceId(config, event), sourceContractVersion: 1,
            sourceConfig: config, displayLabel: config.environmentId === undefined ? 'Deployments' : 'Selected Environment' };
    },
});
export const deploymentEventActions = Object.fromEntries((Object.keys(outcomes) as EventId[])
    .map(id => [`${id}/setup`, setupAction(id)]));
const event = (id: EventId) => {
    const { title, schema: payloadSchema, key, description, completesActionIds } = outcomes[id];
    return { declaration: {
    kind: 'event' as const, title: { key: `machineServices.events.${key}.title`, fallback: title }, payloadSchema: payloadSchema.jsonSchema,
    description: { key: `machineServices.events.${key}.description`, fallback: description },
    automation: { v: 1 as const, eligible: true as const,
        subjectKinds: ['environment' as const, 'app' as const, 'machine' as const],
        ...(completesActionIds ? { completesActionIds: [...completesActionIds], completionOutcome: outcomes[id].state! } : {}), source: { sourceContractVersion: 1,
        supportedObservationTransports: ['checkpointedPull' as const], sourceConfigSchema: configSchema.jsonSchema,
        setupActionRef: { pluginId, localId: `${id}/setup` } } },
} };
};
export const deploymentEvents = Object.fromEntries((Object.keys(outcomes) as EventId[]).map(id => [id, event(id)]));

type ReceiptCompletion = NonNullable<HostEventPayloadById['@happier/deployment/receipt-invalidated']['completion']>;
type PendingReceipt = { receipt?: Receipt | null; completion?: ReceiptCompletion | null; environmentId?: string; latest?: true;
    templateEnvironmentId?: string | null; domains?: string };
type ReceiptObservationFailure = { revision: number; code: string; retryOnWake: boolean };
type State = { config: DeploymentReceiptEventSourceConfigV1; event: EventId; fullRead: boolean;
    pending: Map<string, PendingReceipt>; observing: Map<string, Readonly<{ observedAt: number; receipt: Receipt }>>; failures: Map<string, ReceiptObservationFailure>;
    observations: PluginEventObservationV1[] | null };
const inProgressStates = new Set(deploymentInProgressStates());

function classifyReceiptObservationFailure(input: Readonly<{
    revision: number; code: string; details?: unknown; retryable?: boolean | undefined; httpStatus?: number | null | undefined;
}>): ReceiptObservationFailure {
    const { revision, code, details, retryable, httpStatus } = input;
    // Home can refuse a stale transition even when the receipt revision has not changed.
    return { revision, code, retryOnWake: code === 'deployment_conflict' || canRetryDeploymentReceiptObservationOnWake({
        code, details, retryable, httpStatus,
    }) };
}

function readReceiptObservationFailure(error: unknown, revision: number): ReceiptObservationFailure {
    const failure = isPluginError(error) ? error : undefined;
    const diagnostic = failure ? undefined : readUnexpectedActionErrorDiagnosticV1(error);
    const code = failure?.code ?? diagnostic?.errorCode ?? diagnostic?.errorClass.replace(/^\$/u, '') ?? 'Error';
    const authored = isPluginErrorData(failure?.details) ? failure.details : undefined;
    return classifyReceiptObservationFailure({
        revision, code,
        details: authored && 'details' in authored ? authored.details : failure?.details,
        retryable: failure?.retryable || authored?.retryable,
        httpStatus: failure?.data.failureCause?.httpStatus,
    });
}

function readReceiptObservationResultFailure(result: unknown, revision: number): ReceiptObservationFailure {
    const record = result !== null && typeof result === 'object' ? result as Readonly<Record<string, unknown>> : undefined;
    const code = record && 'ok' in record && record.ok === false
        ? (typeof record.errorCode === 'string' ? record.errorCode : typeof record.error === 'string' ? record.error : 'deployment_unavailable')
        : 'deployment_unavailable';
    const rawDetails = record?.details;
    const authored = isPluginErrorData(rawDetails) ? rawDetails : undefined;
    const failureCause = record?.failureCause !== null && typeof record?.failureCause === 'object'
        ? record.failureCause as Readonly<Record<string, unknown>> : undefined;
    const authoredFailureCause = authored && 'failureCause' in authored && authored.failureCause !== null && typeof authored.failureCause === 'object'
        ? authored.failureCause as Readonly<Record<string, unknown>> : undefined;
    return classifyReceiptObservationFailure({
        revision, code,
        details: authored && 'details' in authored ? authored.details : rawDetails,
        retryable: typeof record?.retryable === 'boolean' ? record.retryable : authored?.retryable,
        httpStatus: typeof failureCause?.httpStatus === 'number'
            ? failureCause.httpStatus
            : typeof authoredFailureCause?.httpStatus === 'number' ? authoredFailureCause.httpStatus : undefined,
    });
}

/** Whether reading or delivering a deployment can succeed later without anyone changing anything. */
export function isTemporaryDeploymentEventFailure(error: unknown): boolean {
    return readReceiptObservationFailure(error, 0).retryOnWake;
}

/** The authorized native reader and the scheduled observer share one failure disposition. */
export function canRetryDeploymentReceiptObservationOnWake(
    failure: AcceptedDeploymentObservationFailureInputV1,
): boolean {
    return classifyAcceptedDeploymentObservationFailureV1(failure).kind === 'retry';
}

/** Both saved Event sources and native Action completion consume this receipt projection. */
function projectReceiptObservation(input: Readonly<{
    receipt: Receipt; environment: Environment; event: EventId; serverId: string; sourceInstanceId: string;
    observationReceivedAt: number; domainFingerprint?: string; completion?: ReceiptCompletion;
    previewStatus?: NonNullable<ReturnType<typeof projectDeploymentPreviewPublicationStatusV1>>;
    domainless?: true;
}>): PluginEventObservationV1 {
    const { receipt, event } = input;
    const { projectSourceId } = input.environment;
    const observedAt = input.completion?.occurredAt ?? receipt.settledAtMs ?? receipt.startedAtMs ?? receipt.requestedAtMs;
    const identity = { environmentId: receipt.environmentId, deploymentId: receipt.id, targetLinkId: receipt.targetLinkId,
        receiptRevision: input.completion?.revision ?? receipt.revision, observedAt };
    const payload = event === DEPLOYMENT_FAILED_EVENT
        ? failedSchema.parse({ ...identity, operation: receipt.operation, state: 'failed',
            phase: receipt.failureSummary?.phase ?? null, failureCode: receipt.failureSummary?.code ?? null })
        : outcomes[event].schema.parse({ ...identity, operation: receipt.operation, state: input.completion?.state ?? (event === changedEvent ? receipt.state : readReceiptOutcome(receipt)) });
    return { eventRef: { pluginId, localId: event }, sourceInstanceId: input.sourceInstanceId, sourceContractVersion: 1,
        occurrenceId: computeCanonicalDomainSeparatedDigest('happier.deployment.receipt-event.v1',
            [input.serverId, receipt.environmentId, receipt.id, event, ...(input.previewStatus
                ? ['preview-status', input.previewStatus, ...(input.domainless ? ['domainless'] : [])]
                : [String(observedAt), ...(event === changedEvent ? [String(receipt.revision), input.domainFingerprint ?? ''] : [])])]),
        occurredAt: observedAt, observationReceivedAt: input.observationReceivedAt, observedDelta: 1,
        ...(receipt.originRunId ? { originRunId: receipt.originRunId } : {}),
        subjectContexts: [
            { role: 'operand', subject: { kind: 'environment', serverId: input.serverId, environmentId: receipt.environmentId } },
            { role: 'context', subject: { kind: 'app', serverId: input.serverId, projectSourceId } },
            ...(receipt.acceptedExecution ? [{ role: 'context' as const, subject: { kind: 'machine' as const, serverId: input.serverId, machineId: receipt.acceptedExecution.controller.machineId } }] : []),
            ...(receipt.approvalProfileId ? [{ role: 'context' as const, subject: { kind: 'approvalProfile' as const, serverId: input.serverId, profileId: receipt.approvalProfileId } }] : []),
        ], payload };
}
function nextObservationAt(observedAt: number, periodMs: number): number {
    return Math.min(Number.MAX_SAFE_INTEGER, observedAt + periodMs);
}

function pendingEligibility(state: State): number | null {
    const periodMs = state.config.periodMs;
    if (periodMs === undefined || state.observing.size === 0) return null;
    let earliest = Number.MAX_SAFE_INTEGER;
    for (const { observedAt } of state.observing.values()) earliest = Math.min(earliest, nextObservationAt(observedAt, periodMs));
    return earliest;
}
/** Receipts own durable facts; this adapter holds only the current finite attempt.
 * Adoption/reconnect replays retained receipts through the existing occurrence dedupe. */
export function createDeploymentReceiptEventSourceAdapter(host: BackgroundServiceContext['services']['events']['host'],
    now: () => number = Date.now, completionContext?: PluginInvocationContext): PluginCheckpointedEventSourceAdapterV1<DeploymentReceiptEventSourceConfigV1, State> & Readonly<{
        /** Reads this deployment, or the newest one, again in the next pass. */
        receiptChanged(change: Readonly<{ environmentId: string; deploymentId?: string }>): void;
        /** Reads the deployments again that this source could not deliver, together with later changes. */
        repeatUndelivered(sourceInstanceId: string): void;
    }> {
    const states = new Map<string, State>();
    let accountChanges: { dispose(): void } | undefined;
    let reconnect: { dispose(): void } | undefined;
    let wakeSources: Parameters<NonNullable<PluginCheckpointedEventSourceAdapterV1<DeploymentReceiptEventSourceConfigV1, State>['subscribeWake']>>[0] | undefined;
    const updateSourceSubscriptions = () => {
        if (states.size === 0 || !wakeSources) { reconnect?.dispose(); reconnect = undefined; }
        else if (!reconnect) reconnect = host.subscribe({
            eventId: '@happier/automation/event-sources-invalidated', scope: { kind: 'account' },
        }, async event => {
            if (event.payload.reason !== 'reconnect') return;
            for (const state of states.values()) {
                state.failures.clear();
                state.fullRead = true;
            }
            await wakeSources?.();
        });
        const needed = [...states.values()].some(state => state.event === changedEvent);
        if (!needed || !wakeSources) { accountChanges?.dispose(); accountChanges = undefined; }
        else if (!accountChanges) accountChanges = host.subscribe({
            eventId: '@happier/account/entities-invalidated', scope: { kind: 'account' },
        }, async event => {
            const toWake = new Set<string>();
            for (const entityId of event.payload.entityIds) {
                const change = readDeploymentAccountChangeV1({ kind: 'account', entityId });
                if (!change || change.activityChanged) continue;
                const entries = new Map<string, PendingReceipt>();
                for (const [id, state] of states) {
                    if (state.event !== changedEvent || change.deploymentId !== undefined && !state.config.previewChildren
                        || state.config.environmentId !== undefined && !state.config.previewChildren && state.config.environmentId !== change.environmentId) continue;
                    const entry: PendingReceipt = entries.get(state.config.serverId) ?? {
                        environmentId: change.environmentId,
                        ...(change.deploymentId === undefined ? { latest: true as const } : {}),
                    };
                    entries.set(state.config.serverId, entry);
                    state.pending.set(change.deploymentId ?? `environment:${change.environmentId}`, entry);
                    toWake.add(id);
                }
            }
            if (toWake.size > 0 && wakeSources) {
                await Promise.all([...toWake].map(id => wakeSources!(id)));
            }
        });
    };
    const decode = (definition: PluginCheckpointedEventSourceDefinitionV1) => {
        if (definition.eventRef.pluginId !== pluginId || definition.sourceContractVersion !== 1 || !isEventId(definition.eventRef.localId)) return null;
        const parsed = configSchema.safeParse(definition.sourceConfig);
        return parsed.success && (!parsed.data.previewChildren || definition.eventRef.localId === changedEvent) ? parsed.data : null;
    };
    const adopt = (definition: PluginCheckpointedEventSourceDefinitionV1, source: DeploymentReceiptEventSourceConfigV1) => {
        const event = definition.eventRef.localId as EventId;
        let state = states.get(definition.sourceInstanceId);
        if (!state || sourceId(state.config, state.event) !== sourceId(source, event)) {
            state = { config: source, event, fullRead: true, pending: new Map(), observing: new Map(), failures: new Map(), observations: null };
            states.set(definition.sourceInstanceId, state);
        }
        state.config = source;
        updateSourceSubscriptions();
        return state;
    };
async function mapWithConcurrency<TInput, TOutput>(
    entries: readonly TInput[],
    concurrency: number,
    mapper: (entry: TInput, index: number) => Promise<TOutput>,
): Promise<TOutput[]> {
    const limit = Math.max(1, Math.floor(concurrency));
    const output = new Array<TOutput>(entries.length);
    let cursor = 0;
    async function worker(): Promise<void> {
        while (true) {
            const index = cursor;
            cursor += 1;
            if (index >= entries.length) return;
            output[index] = await mapper(entries[index] as TInput, index);
        }
    }
    await Promise.all(Array.from({ length: Math.min(limit, entries.length) }, () => worker()));
    return output;
}

    return {
        decode,
        // Home keeps the first Run for a milestone. Changed evidence for that same
        // milestone can settle the checkpoint so later milestones keep flowing.
        checkpointOnOccurrenceConflict: source => source.previewChildren ? true : undefined,
        async observe({ context, definition, source }) {
            const event = definition.eventRef.localId as EventId;
            const state = adopt(definition, source);
            if (state.observations === null) {
              const fullRead = state.fullRead;
              const pending = new Map<string, PendingReceipt>();
              try {
                const receipts: Receipt[] = [];
                const environments = new Map<string, Environment>();
                const runtimeLinks = new Map<string, RuntimeLink>();
                const environmentReads = new Map<string, Promise<Environment>>();
                const readMemoizedEnvironment = (environmentId: string) => {
                    const cached = environments.get(environmentId);
                    if (cached) return Promise.resolve(cached);
                    let inflight = environmentReads.get(environmentId);
                    if (!inflight) {
                        inflight = readReceiptEnvironment(context, source.serverId, environmentId).then(({ environment, targetLinks }) => {
                            environments.set(environment.id, environment);
                            const link = targetLinks.find(value => value.id === environment.runtimeTargetLinkId);
                            if (link) runtimeLinks.set(environment.id, link);
                            return environment;
                        });
                        environmentReads.set(environmentId, inflight);
                    }
                    return inflight;
                };
                const domainReads = new Map<string, Promise<readonly Domain[]>>();
                const readMemoizedDomains = (environmentId: string) => {
                    let inflight = domainReads.get(environmentId);
                    if (!inflight) {
                        inflight = (async () => {
                            const domains: Domain[] = [];
                            let cursor: string | undefined;
                            do {
                                const page = await context.services.actions.execute('deployments.domains.list', {
                                    serverId: source.serverId, environmentId, ...(cursor ? { cursor } : {}),
                                }, { signal: context.signal });
                                if (!('ok' in page) || !page.ok) throw withActionFailureDiagnostic(new PluginError({ code: 'ok' in page ? page.error : 'deployment_unavailable' }), { phase: 'deployment.events.read', causeKind: 'native_failure', error: page });
                                domains.push(...page.domains);
                                cursor = page.nextCursor ?? undefined;
                            } while (cursor);
                            return domains;
                        })();
                        domainReads.set(environmentId, inflight);
                    }
                    return inflight;
                };
                if (state.fullRead) {
                    const retained: Receipt[] = [];
                    const environmentIds: string[] = [];
                    let previewSelector: { projectSourceId: string; previewTemplateEnvironmentId: string; includeDeleted: true } | undefined;
                    if (source.previewChildren && source.environmentId !== undefined) {
                        const template = await context.services.actions.execute('deployments.environments.get', {
                            serverId: source.serverId, environmentId: source.environmentId,
                        }, { signal: context.signal });
                        if (!('ok' in template) || !template.ok) throw withActionFailureDiagnostic(new PluginError({ code: 'ok' in template ? template.error : 'deployment_unavailable' }), { phase: 'deployment.events.read', causeKind: 'native_failure', error: template });
                        environments.set(template.environment.id, template.environment);
                        previewSelector = { projectSourceId: template.environment.projectSourceId,
                            previewTemplateEnvironmentId: source.environmentId, includeDeleted: true };
                    }
                    if (source.environmentId === undefined || previewSelector) {
                        let cursor: string | undefined;
                        do {
                            const page = await context.services.actions.execute('deployments.environments.list', {
                                serverId: source.serverId, ...previewSelector, ...(cursor ? { cursor } : {}),
                            }, { signal: context.signal });
                            if (!('ok' in page) || !page.ok) throw withActionFailureDiagnostic(new PluginError({ code: 'ok' in page ? page.error : 'deployment_unavailable' }), { phase: 'deployment.events.read', causeKind: 'native_failure', error: page });
                            if (page.coverage === 'partial') throw withActionFailureDiagnostic(new PluginError({ code: 'deployment_unavailable' }), { phase: 'deployment.events.environments.list', causeKind: 'incomplete' });
                            for (const environment of page.items) {
                                if (previewSelector && readPreviewStatusTemplateId(environment) !== previewSelector.previewTemplateEnvironmentId) continue;
                                environments.set(environment.id, environment);
                                if (!previewSelector) { environmentIds.push(environment.id); continue; }
                                // This page already carries each child's latest receipt, serving link and live Domains.
                                const receipt = page.currentDeployments?.find(value => value.environmentId === environment.id);
                                if (receipt) retained.push({ ...receipt, previewServing: readPreviewServing(receipt, environment,
                                    page.runtimeTargetLinks?.find(value => value.id === environment.runtimeTargetLinkId),
                                    page.liveAddressDomains ?? []) });
                            }
                            cursor = page.nextCursor ?? undefined;
                        } while (cursor);
                    } else environmentIds.push(source.environmentId);
                    const receiptPages = await mapWithConcurrency(environmentIds, 6, async environmentId => {
                        const items: typeof retained = [];
                        let cursor: string | undefined;
                        do {
                            const page = await context.services.actions.execute('deployments.receipts.list', {
                                serverId: source.serverId, environmentId, ...(event === changedEvent ? { limit: 1 } : {}),
                                ...(cursor ? { cursor } : {}),
                            }, { signal: context.signal });
                            if (!('ok' in page) || !page.ok) throw withActionFailureDiagnostic(new PluginError({ code: 'ok' in page ? page.error : 'deployment_unavailable', message: 'Deployment receipts are unavailable.' }), { phase: 'deployment.events.read', causeKind: 'native_failure', error: page });
                            items.push(...page.items); cursor = event === changedEvent ? undefined : page.nextCursor ?? undefined;
                        } while (cursor);
                        return items;
                    });
                    for (const items of receiptPages) retained.push(...items);
                    // The adapter belongs to one authenticated Account. Share the
                    // receipt owner's facts only within the same Home/Environment;
                    // each source keeps its own projection and checkpoint.
                    const entries = retained.map(receipt => {
                        const environment = environments.get(receipt.environmentId);
                        return [receipt.id, {
                            receipt: { ...receipt, ...(environment ? { environment } : {}) },
                            environmentId: receipt.environmentId,
                            ...(source.previewChildren ? { templateEnvironmentId: source.environmentId } : {}),
                        }] as const;
                    });
                    for (const sibling of states.values()) {
                        if (!sibling.fullRead || sibling.config.serverId !== source.serverId
                            || sibling.config.environmentId !== source.environmentId
                            || sibling.config.previewChildren !== source.previewChildren
                            || (sibling.event === changedEvent) !== (event === changedEvent)) continue;
                        for (const [id, entry] of entries) if (!sibling.pending.has(id)) sibling.pending.set(id, entry);
                        sibling.fullRead = false;
                    }
                }
                for (const [id, { receipt }] of state.observing) {
                    if (!state.pending.has(id)) {
                        // The timer only schedules the next Action. That Action opens the current receipt at admission.
                        state.pending.set(id, { environmentId: receipt.environmentId, ...(!fullRead ? { receipt } : {}) });
                    }
                }
                for (const [id, entry] of state.pending) pending.set(id, entry);
                for (const id of pending.keys()) state.pending.delete(id);
                const domainFacts = new Map<string, string>();
                const resolvedPending = await mapWithConcurrency([...pending.entries()], 6, async ([pendingId, entry]) => {
                    const environmentId = entry.environmentId ?? source.environmentId;
                    if (environmentId === undefined) throw new PluginError({ code: 'deployment_unavailable', message: 'Receipt Environment is unavailable.' });
                    if (source.previewChildren && entry.templateEnvironmentId === undefined) {
                        const child = await readMemoizedEnvironment(environmentId);
                        entry.templateEnvironmentId = readPreviewStatusTemplateId(child);
                    }
                    if (source.previewChildren && entry.templateEnvironmentId !== source.environmentId) return { pendingId, entry, skipped: true as const };
                    if (entry.receipt === undefined) {
                        const read = entry.latest
                            ? await context.services.actions.execute('deployments.receipts.list', {
                                serverId: source.serverId, environmentId, limit: 1,
                            }, { signal: context.signal })
                            : await context.services.actions.execute('deployments.receipts.get', {
                                serverId: source.serverId, environmentId, deploymentId: pendingId,
                            }, { signal: context.signal });
                        if (!('ok' in read) || !read.ok) {
                            if ('ok' in read && !read.ok && read.error === 'deployment_unavailable') {
                                entry.receipt = null;
                            } else throw withActionFailureDiagnostic(new PluginError({ code: 'ok' in read ? read.error : 'deployment_unavailable', message: 'Deployment receipt is unavailable.' }), { phase: 'deployment.events.read', causeKind: 'native_failure', error: read });
                        } else {
                            if ('items' in read) {
                                const latest = read.items[0];
                                entry.receipt = latest ? { ...latest } : null;
                            } else entry.receipt = projectReadReceipt(read);
                        }
                    }
                    if (entry.receipt !== null && event === changedEvent && !source.previewChildren && entry.domains === undefined) {
                        entry.domains = computeCanonicalDomainSeparatedDigest('happier.deployment.domain-revisions.v1',
                            (await readMemoizedDomains(environmentId)).flatMap(domain => [domain.id, String(domain.revision)]));
                    }
                    return { pendingId, entry, skipped: false as const };
                });
                for (const { pendingId, entry, skipped } of resolvedPending) {
                    if (skipped) continue;
                    const resolvedReceipt = entry.receipt;
                    if (!resolvedReceipt) {
                        state.observing.delete(pendingId);
                        state.failures.delete(pendingId);
                    } else {
                        if (event === changedEvent && !source.previewChildren && entry.domains !== undefined) {
                            domainFacts.set(resolvedReceipt.id, entry.domains);
                        }
                        receipts.push(resolvedReceipt);
                    }
                }
                // Only the failed source drives finite platform observation. Its
                // sibling outcome sources consume the receipt owner's invalidation.
                if (source.targetLinkId && source.credentialPrincipal && source.environmentId !== undefined && event === DEPLOYMENT_FAILED_EVENT) {
                    await mapWithConcurrency(receipts.map((receipt, index) => ({ receipt, index })), 4, async ({ receipt, index }) => {
                        if (receipt.environmentId !== source.environmentId || receipt.targetLinkId !== source.targetLinkId
                            || !receipt.acceptedExecution || receipt.operation === 'teardown' || !inProgressStates.has(receipt.state)) {
                            state.observing.delete(receipt.id);
                            state.failures.delete(receipt.id);
                            return;
                        }
                        const previous = state.failures.get(receipt.id);
                        if (previous && !previous.retryOnWake && previous.revision === receipt.revision) return;
                        const time = now();
                        const observedAt = state.observing.get(receipt.id)?.observedAt;
                        if (observedAt !== undefined && source.periodMs !== undefined
                            && time < nextObservationAt(observedAt, source.periodMs)) return;
                        let result;
                        try {
                            result = await context.services.actions.execute('deployments.receipts.observe', {
                                serverId: source.serverId, environmentId: source.environmentId, deploymentId: receipt.id,
                            }, { signal: context.signal });
                        } catch (error) {
                            context.signal.throwIfAborted();
                            state.observing.delete(receipt.id);
                            state.failures.set(receipt.id, readReceiptObservationFailure(error, receipt.revision));
                            return;
                        }
                        if (!('ok' in result) || !result.ok) {
                            context.signal.throwIfAborted();
                            state.observing.delete(receipt.id);
                            state.failures.set(receipt.id, readReceiptObservationResultFailure(result, receipt.revision));
                            return;
                        }
                        state.failures.delete(receipt.id);
                        if ('state' in result && !inProgressStates.has(result.state)) {
                            state.observing.delete(receipt.id);
                            if (result.state === outcomes[event].state) {
                                const read = await context.services.actions.execute('deployments.receipts.get', {
                                    serverId: source.serverId, environmentId: source.environmentId, deploymentId: receipt.id,
                                }, { signal: context.signal });
                                if (!('ok' in read) || !read.ok) throw withActionFailureDiagnostic(new PluginError({ code: 'ok' in read ? read.error : 'deployment_unavailable' }), { phase: 'deployment.events.read', causeKind: 'native_failure', error: read });
                                receipts[index] = projectReadReceipt(read);
                                pending.get(receipt.id)!.receipt = receipts[index];
                            } else {
                                // Clear the shared pre-observe snapshot so sibling outcome sources
                                // read the settled receipt instead of dropping recovery events.
                                const shared = pending.get(receipt.id);
                                if (shared) shared.receipt = undefined;
                                receipts[index] = { ...receipt, revision: result.deploymentRevision, state: result.state };
                            }
                        } else {
                            state.observing.set(receipt.id, { observedAt: time, receipt: 'state' in result
                                ? { ...receipt, revision: result.deploymentRevision, state: result.state }
                                : receipt });
                        }
                    });
                }
                const projected = await mapWithConcurrency(receipts, 6, async receipt => {
                    const outcome = outcomes[event];
                    const completion = outcome.state === 'outcome_unknown' ? pending.get(receipt.id)?.completion : undefined;
                    const observedAt = completion?.occurredAt ?? receipt.settledAtMs;
                    if (!source.previewChildren && source.environmentId !== undefined && receipt.environmentId !== source.environmentId
                        || source.targetLinkId && (receipt.targetLinkId !== source.targetLinkId || receipt.operation === 'teardown')
                        || event === DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded.localId && receipt.operation === 'teardown'
                        || event !== changedEvent && (observedAt === undefined || observedAt < source.observingSince
                            || (completion?.state ?? readReceiptOutcome(receipt)) !== outcome.state || outcome.operation !== null && receipt.operation !== outcome.operation)) return null;
                    let previewStatus: ReturnType<typeof projectDeploymentPreviewPublicationStatusV1> = null;
                    let domainless: true | undefined;
                    if (event === changedEvent && source.previewChildren) {
                        let serving: PreviewServing | null = 'pending';
                        if (receipt.operation !== 'teardown' && deploymentSettledReceiptStateV1(receipt.state) === 'succeeded') {
                            if (receipt.previewServing === undefined) {
                                const child = await readMemoizedEnvironment(receipt.environmentId);
                                receipt.previewServing = readPreviewServing(receipt, child, runtimeLinks.get(child.id),
                                    await readMemoizedDomains(child.id));
                            }
                            serving = receipt.previewServing;
                            if (serving === null) return null;
                            if (serving === 'domainless') domainless = true;
                        }
                        previewStatus = serving === 'ready' ? 'ready'
                            : projectDeploymentPreviewPublicationStatusV1(receipt, null, domainless);
                        if (previewStatus === null) return null;
                    }
                    let observedReceipt = receipt;
                    if (event === DEPLOYMENT_FAILED_EVENT && !Object.hasOwn(receipt, 'failureSummary')) {
                        const result = await context.services.actions.execute('deployments.receipts.get', {
                            serverId: source.serverId, environmentId: receipt.environmentId, deploymentId: receipt.id,
                        }, { signal: context.signal });
                        if (!('ok' in result) || !result.ok) throw withActionFailureDiagnostic(new PluginError({
                            code: 'ok' in result ? result.error : 'deployment_unavailable',
                        }), { phase: 'deployment.events.read', causeKind: 'native_failure', error: result });
                        observedReceipt = projectReadReceipt(result, receipt);
                    }
                    const environment = receipt.environment ?? await readMemoizedEnvironment(receipt.environmentId);
                    // The invalidation also delivers native completion. Reuse this
                    // opened header there instead of reading the same Environment again.
                    receipt.environment = environment;
                    return projectReceiptObservation({ receipt: observedReceipt, environment, event, serverId: source.serverId,
                        sourceInstanceId: definition.sourceInstanceId, observationReceivedAt: now(),
                        domainFingerprint: domainFacts.get(receipt.id), ...(previewStatus ? { previewStatus } : {}),
                        ...(domainless ? { domainless } : {}),
                        ...(completion ? { completion } : {}) });
                });
                const observations = projected.filter((observation): observation is PluginEventObservationV1 => observation !== null);
                state.observations = observations;
              } catch (error) {
                if (fullRead) state.fullRead = true;
                for (const [id, entry] of pending) if (entry.completion?.state === 'outcome_unknown' && outcomes[event].state === 'outcome_unknown'
                    || !fullRead && !state.pending.has(id)) {
                    state.pending.set(id, {
                        environmentId: entry.environmentId, latest: entry.latest, templateEnvironmentId: entry.templateEnvironmentId,
                        completion: entry.completion,
                    });
                }
                throw error;
              }
            }
            const failure = state.failures.values().next().value;
            return { observations: state.observations, checkpoint: state, complete: true,
                nextEligibleAt: state.pending.size || state.fullRead ? now() : pendingEligibility(state),
                ...(failure ? { status: { state: 'attention' as const, code: failure.code } }
                    : state.observing.size > 0 && source.periodMs === undefined
                    ? { status: { state: 'attention' as const, code: 'sourceContractIncompatible' as const } } : {}) };
        },
        async save({ checkpoint }) { checkpoint.observations = null; },
        retryAt({ definition, now: time }) {
            const state = definition && states.get(definition.sourceInstanceId);
            const periodMs = state?.config.periodMs;
            return state && state.observing.size > 0 && periodMs !== undefined ? nextObservationAt(time, periodMs) : null;
        },
        async retire({ context, definitions }) {
            const current = new Set<string>();
            for (const definition of definitions) {
                if (definition.observationTransport.kind !== 'checkpointedPull') continue;
                const assigned = definition.observationTransport.watcherMaterializationRef;
                if (!context.materialization || !arePluginMachineMaterializationRefsEqual(context.materialization, assigned)) continue;
                const source = decode(definition);
                if (source) { adopt(definition, source); current.add(definition.sourceInstanceId); }
            }
            for (const key of states.keys()) if (!current.has(key)) states.delete(key);
            updateSourceSubscriptions();
            return { complete: true };
        },
        receiptChanged({ environmentId, deploymentId }) {
            for (const state of states.values()) if (state.config.environmentId === environmentId) {
                state.pending.set(deploymentId ?? `environment:${environmentId}`,
                    { environmentId, ...(deploymentId === undefined ? { latest: true as const } : {}) });
                state.observations = null;
            }
        },
        repeatUndelivered(sourceInstanceId) {
            const state = states.get(sourceInstanceId);
            for (const { payload } of state?.observations ?? []) {
                const { deploymentId, environmentId } = payload as Readonly<{ deploymentId: string; environmentId: string }>;
                state!.pending.set(deploymentId, { environmentId });
            }
            if (state) state.observations = null;
        },
        subscribeWake(wake) {
            wakeSources = wake;
            updateSourceSubscriptions();
            const receipts = host.subscribe({ eventId: '@happier/deployment/receipt-invalidated', scope: { kind: 'account' } }, async event => {
                const { completion, ...address } = event.payload;
                const entry: PendingReceipt = { environmentId: address.environmentId, completion };
                // Use the committed receipt wake while a deployment is still
                // pending. The Account feed also reconciles receipts and Domains.
                const toWake = new Set<string>();
                for (const [id, state] of states) if (state.config.serverId === address.serverId
                    && (state.config.previewChildren || state.config.environmentId === undefined || state.config.environmentId === address.environmentId)) {
                    const pending = state.pending.get(address.deploymentId);
                    if (outcomes[state.event].state !== 'outcome_unknown' || pending?.completion?.state !== 'outcome_unknown') {
                        state.pending.set(address.deploymentId, entry);
                    }
                    toWake.add(id);
                }
                if (toWake.size > 0) await Promise.all([...toWake].map(id => wake(id)));
                if (!completionContext || completion === null) return;
                // A woken source may already have opened this invalidated receipt for the same Account and Environment.
                let nativeReceipt = entry.receipt;
                if (!nativeReceipt) {
                    const read = await completionContext.services.actions.execute('deployments.receipts.get', address,
                        { signal: completionContext.signal });
                    if (!('ok' in read) || !read.ok) throw withActionFailureDiagnostic(new PluginError({
                        code: 'ok' in read ? read.error : 'deployment_unavailable',
                    }), { phase: 'deployment.events.read', causeKind: 'native_failure', error: read });
                    nativeReceipt = projectReadReceipt(read);
                }
                if (nativeReceipt.operation !== 'deploy' || (completion === undefined && nativeReceipt.settledAtMs === undefined)) return;
                const environment = nativeReceipt.environment
                    ?? (await readReceiptEnvironment(completionContext, event.payload.serverId, nativeReceipt.environmentId)).environment;
                for (const candidate of Object.keys(outcomes) as EventId[]) {
                    if (!outcomes[candidate].completesActionIds || outcomes[candidate].state !== (completion?.state ?? readReceiptOutcome(nativeReceipt))
                        || outcomes[candidate].operation !== null) continue;
                    await admitNativeActionCompletionObservation(completionContext, projectReceiptObservation({
                        receipt: nativeReceipt, environment, event: candidate, serverId: address.serverId, observationReceivedAt: now(), ...(completion ? { completion } : {}),
                        sourceInstanceId: `deployment:${computeCanonicalDomainSeparatedDigest('happier.deployment.completion-source.v1',
                            [event.payload.serverId, nativeReceipt.environmentId, candidate])}`,
                    }));
                }
            });
            return { dispose() { receipts.dispose(); wakeSources = undefined; updateSourceSubscriptions(); } };
        },
    };
}
export async function runDeploymentReceiptEventObserver(context: BackgroundServiceContext): Promise<void> {
    await runCheckpointedPluginEventObserverV1({ context, source: createDeploymentReceiptEventSourceAdapter(context.services.events.host, Date.now, context) });
}
export const deploymentEventBackgroundServices = [{ declaration: { id: 'deployment-receipt-observer',
    title: 'Deployment receipt Events', placement: 'daemon' as const }, runner: runDeploymentReceiptEventObserver }];
