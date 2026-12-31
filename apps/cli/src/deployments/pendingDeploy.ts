import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { expectedDeploymentContentOwner } from './deploymentContentOwner';
import { createActionExecuteFailureError, type ActionExecuteFailure, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isPluginErrorData } from '@happier-dev/protocol/plugins/errors';
import { classifyAcceptedDeploymentObservationFailureV1 } from '@happier-dev/deployments/platform';
import { readHomeStorageRefusal, refuseDeploymentArtifactRead } from '@/deployments/deploymentFailure';
import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';
import {
    HAPPIER_AUTOMATION_EVENT_SOURCES_INVALIDATED_HOST_EVENT_ID_V1,
    HAPPIER_DEPLOYMENT_RECEIPT_INVALIDATED_HOST_EVENT_ID_V1,
    projectDeploymentReceiptCompletionV1,
    type DeploymentReceiptCompletionV1,
} from '@happier-dev/protocol/plugins/events/hostReferencesV1';
import type { StablePluginEventsBroker } from '@/plugins/runtime/invocation/services/events';
import { deploymentOutputValidationFailure } from './outputValidation';
import { isDeepStrictEqual } from 'node:util';
import axios from '@/api/client/credentialAxios';
import { ActionOperationAddressV1Schema } from '@happier-dev/protocol/actions/specs/actionOperations';
import { ActionOperationCancelV1ResponseSchema } from '@happier-dev/protocol/actions/operations/v1';
import { DeploymentActionFailureV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DEPLOYMENT_PENDING_OPERATION_CANCEL_HTTP_PATH_V1 } from '@happier-dev/protocol/deployments/deploymentPendingAdmissionV1';
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import { isServerProfileHomeIdentity } from '@/server/serverProfiles';
import { DeploymentReceiptListResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { readDeploymentAccountChangeV1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import type { ActionExecutorContext, DeploymentDeployInputV1, DeploymentEnvironmentHeaderV1, DeploymentEnvironmentGetResultV1Schema, DeploymentReceiptHeaderV1, DeploymentReceiptResultV1 } from '@happier-dev/protocol';
import type { z } from 'zod/mini';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import { observeSessionSocketEvents } from '@/session/transport/socket/sessionSocketAgentState';
import type { StoredCredentials } from '@/persistence';
import { DeploymentPendingDeployIntentV1Schema, DeploymentPendingDeployStoredIntentV1Schema, DeploymentPendingDeployV1Schema } from '@happier-dev/protocol/deployments/storedAppInputV1';
import type { DeploymentPendingDeployIntentV1 } from '@happier-dev/protocol';
import { readDeploymentReceiptArtifactV1 } from '@happier-dev/deployment-protocol';
import { readDeploymentEnvironmentContentForHost, requireLiveDeploymentEnvironmentForHost, type LiveDeploymentEnvironmentHeaderV1 } from './readEnvironmentForHost';
import type { AccountArtifact, createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import type { ActionOperationCancellation, ActionOperationCancellationContext } from '@/daemon/actionOperations/actionOperationTypes';
import { DEFAULT_DEPLOYMENT_ON_FAILURE_V1 } from '@happier-dev/protocol/deployments/storedAppInputV1';

const updateReader = answerReader(UpdateContainerSchema);

type Resource = NonNullable<Awaited<ReturnType<ReturnType<typeof createCredentialedAccountArtifactStore>['readForUpdate']>>>;
const refuse = (code: string): never => { throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code }); };
const resourceBinding = (environment: LiveDeploymentEnvironmentHeaderV1) => ({ artifactId: environment.contentArtifactId,
    expectedRevision: { headerVersion: environment.contentHeaderVersion, bodyVersion: environment.contentBodyVersion } });

async function readPendingResource(environment: LiveDeploymentEnvironmentHeaderV1,
    read: (artifactId: string, expectedOwner?: ArtifactOwnerV1) => Promise<Resource | null>, context: ActionExecutorContext) {
    const resource = await read(environment.contentArtifactId, expectedDeploymentContentOwner(context, environment.owner));
    if (!resource) return refuse('deployment_content_unavailable');
    const opened = readDeploymentEnvironmentContentForHost(environment, resource.artifact, context);
    if (!opened.ok) return refuseDeploymentArtifactRead(opened);
    return resource;
}

/** Open the explicit envelope with the exact owning Environment resource key. */
export async function readPendingDeploymentIntentForHost(request: Readonly<{
    environment: DeploymentEnvironmentHeaderV1; pendingDeploy: import('@happier-dev/protocol').DeploymentPendingDeployV1;
    context: ActionExecutorContext;
}>, host: Readonly<{ readResource(artifactId: string, expectedOwner?: ArtifactOwnerV1): Promise<Resource | null> }>): Promise<DeploymentPendingDeployIntentV1> {
    const environment = requireLiveDeploymentEnvironmentForHost(request.environment);
    const resource = await readPendingResource(environment, host.readResource, request.context);
    const intent = DeploymentPendingDeployStoredIntentV1Schema.safeParse(resource.openAssociatedContent({
        ...resourceBinding(environment), content: request.pendingDeploy }));
    return intent.success ? intent.data : refuse('deployment_content_unavailable');
}

/** The accepted host binds private intent before spending the storage/native root.
 * Storage cannot establish these facts from an encrypted envelope. */
export async function preparePendingDeploymentForHost(request: Readonly<{
    input: DeploymentDeployInputV1; context: ActionExecutorContext;
}>, host: Readonly<{
    readEnvironment(): Promise<EnvironmentMetadata>;
    readResource(artifactId: string, expectedOwner?: ArtifactOwnerV1): Promise<Resource | null>;
    open(artifactId: string): Promise<AccountArtifact | null>;
    assertCurrent(): Promise<void>;
}>): Promise<Readonly<{ input: DeploymentDeployInputV1; intent: DeploymentPendingDeployIntentV1 }>> {
    const { input, context } = request;
    const operation = context.operationAcceptance;
    if (!operation || operation.actionId !== 'deployments.deploy') return refuse('operation_unavailable');
    await host.assertCurrent();
    const current = await host.readEnvironment();
    return validatePendingDeploymentInputForHost({ input, current, operationId: operation.operationId, context }, host);
}

/** The active invocation and cold re-admission validate the same opened intent
 * and candidate before either may spend or restore its operation identity. */
export async function validatePendingDeploymentInputForHost(request: Readonly<{
    input: DeploymentDeployInputV1; current: EnvironmentMetadata; operationId: string; context: ActionExecutorContext;
}>, host: Readonly<{
    readResource(artifactId: string, expectedOwner?: ArtifactOwnerV1): Promise<Resource | null>;
    open(artifactId: string): Promise<AccountArtifact | null>;
    assertCurrent(): Promise<void>;
}>): Promise<Readonly<{ input: DeploymentDeployInputV1; intent: DeploymentPendingDeployIntentV1 }>> {
    const { input, current, operationId } = request;
    if (current.environment.id !== input.environmentId || !current.environment.capabilities.deploy) return refuse('deployment_access_denied');
    const environment = requireLiveDeploymentEnvironmentForHost(current.environment);
    const [openedCandidate, loadedResource] = await Promise.allSettled([
        host.open(input.contentArtifactId),
        readPendingResource(environment, host.readResource, request.context),
    ]);
    if (openedCandidate.status === 'rejected') throw openedCandidate.reason;
    const candidate = readDeploymentReceiptArtifactV1(input, openedCandidate.value);
    if (!candidate.ok) return refuseDeploymentArtifactRead(candidate);
    const binding = resourceBinding(environment);
    let intent: DeploymentPendingDeployIntentV1;
    if (input.pendingDeploy) {
        if (loadedResource.status === 'rejected') throw loadedResource.reason;
        const parsedIntent = DeploymentPendingDeployStoredIntentV1Schema.safeParse(loadedResource.value.openAssociatedContent({
            ...binding, content: input.pendingDeploy }));
        intent = parsedIntent.success ? parsedIntent.data : refuse('deployment_content_unavailable');
    } else {
        intent = DeploymentPendingDeployIntentV1Schema.parse({ sourceIntent: candidate.content.sourceIntent,
            ...(candidate.content.sourceMethod ? { sourceMethod: candidate.content.sourceMethod } : {}),
            ...(candidate.content.onFailure ? { onFailure: candidate.content.onFailure } : {}),
            ...(candidate.content.services ? { services: candidate.content.services } : {}),
            requestKey: input.requestKey, targetLinkId: input.targetLinkId, actionOperationId: operationId });
    }
    // Automation owns authenticated occurrence admission. An opened caller
    // reference is not that proof, in either storage mode.
    if (intent.triggerOccurrence) return refuse('unsupported_action');
    if (intent.requestKey !== input.requestKey || intent.targetLinkId !== input.targetLinkId
        || intent.actionOperationId !== operationId
        || !isDeepStrictEqual(intent.sourceIntent, candidate.content.sourceIntent)
        || intent.sourceMethod !== candidate.content.sourceMethod
        || !isDeepStrictEqual(intent.services, candidate.content.services)
        || !isDeepStrictEqual(input.services, candidate.content.services)
        || (intent.onFailure ?? DEFAULT_DEPLOYMENT_ON_FAILURE_V1) !== (candidate.content.onFailure ?? DEFAULT_DEPLOYMENT_ON_FAILURE_V1)
        || input.onFailure !== undefined && input.onFailure !== candidate.content.onFailure) return refuse('deployment_conflict');
    // Never reseal a retained envelope: exact ciphertext is the storage TAKE
    // operand even when normal preparation creates a fresh receipt Artifact.
    let pendingDeploy = input.pendingDeploy;
    if (!pendingDeploy) {
        if (loadedResource.status === 'rejected') throw loadedResource.reason;
        pendingDeploy = DeploymentPendingDeployV1Schema.parse(
            loadedResource.value.sealAssociatedContent({ ...binding, value: intent }));
    }
    await host.assertCurrent();
    return { input: { ...input, pendingDeploy }, intent };
}

type PendingResult = Extract<DeploymentReceiptResultV1, { kind: 'pending' }>;
type EnvironmentMetadata = Extract<z.infer<typeof DeploymentEnvironmentGetResultV1Schema>, { ok: true }>;

/** This wait belongs to the already accepted invocation. Typed Environment
 * changes and reconnects invalidate it; unrelated Account traffic does no reads. */
export async function waitForPendingDeploymentForHost(request: Readonly<{
    input: DeploymentDeployInputV1;
    result: PendingResult; context: ActionExecutorContext;
}>, host: Readonly<{
    credentials: StoredCredentials; serverHttpBaseUrl: string;
    readEnvironment(): Promise<EnvironmentMetadata>;
    readReceipts(): Promise<unknown>;
    resume(): Promise<DeploymentReceiptResultV1 | import('@happier-dev/protocol/actions/actionExecutionResult').ActionExecuteFailure>;
    cancel(context: ActionOperationCancellationContext): Promise<void>;
    assertCurrent(): Promise<void>;
}>) {
    const { context } = request;
    let revision = 0;
    let observed = 0;
    let failure: unknown;
    const listeners = new Set<() => void>();
    const changed = () => { revision += 1; for (const listener of listeners) listener(); };
    const observation = observeSessionSocketEvents({ token: host.credentials.token, serverUrl: host.serverHttpBaseUrl, scope: 'user' }, {
        onConnected: changed,
        onError: error => { failure = error; changed(); },
        onUpdate: raw => {
            const parsed = updateReader.safeParse(raw);
            if (!parsed.success || parsed.data.body.t !== 'account-change') return;
            if (parsed.data.body.entityIds?.some(entityId => readDeploymentAccountChangeV1({ kind: 'account', entityId })
                ?.environmentId === request.input.environmentId)) changed();
        },
    });
    const waitForChange = () => new Promise<void>((resolve, reject) => {
        const finish = () => {
            listeners.delete(finish);
            context.signal?.removeEventListener('abort', finish);
            if (context.signal?.aborted) reject(context.signal.reason);
            else if (failure !== undefined) reject(failure);
            else resolve();
        };
        listeners.add(finish);
        context.signal?.addEventListener('abort', finish, { once: true });
        if (context.signal?.aborted || failure !== undefined || observed !== revision) finish();
    });
    const cancellation: ActionOperationCancellation | undefined = context.operationCancellation;
    const stopCancellation = cancellation?.onRequest(fresh => {
        // Internal retirement has no newly admitted requester and spends no
        // protected transport. Public cancellation awaits this cleanup.
        if (fresh) return host.cancel(fresh);
        return undefined;
    });
    try {
        context.operationOwnerUpdate?.update({ cancellation: 'supported' });
        context.operationAcceptance?.accept(request.result);
        for (;;) {
            await waitForChange();
            observed = revision;
            await host.assertCurrent();
            const current = await host.readEnvironment();
            if (current.environment.id !== request.input.environmentId
                || !isDeepStrictEqual(current.pendingDeploy, request.input.pendingDeploy)) return refuse('cancelled');
            if (!current.pendingDeploy) return refuse('cancelled');
            const receipts = DeploymentReceiptListResultV1Schema.parse(await host.readReceipts());
            if (!receipts.ok) return refuse(receipts.error);
            if (receipts.items.length > 0) continue;
            await host.assertCurrent();
            // Release this observation before the ordinary preparation/executor
            // re-enters. A racing new busy receipt is owned by that same path.
            stopCancellation?.();
            await observation.dispose();
            return await host.resume();
        }
    } finally { stopCancellation?.(); await observation.dispose(); }
}

export type PlatformDeploymentReceiptKey = Readonly<{
    serverId: string;
    environmentId: string;
    deploymentId: string;
}>;

export type PlatformDeploymentObservationResult = ActionExecuteResult & Readonly<{ providerStillRunning?: true }>;

export type RetainedPlatformDeploymentObservation = Readonly<{
    observerPluginId: string;
    context: ActionExecutorContext;
    readReceipt(signal?: AbortSignal): Promise<unknown>;
    observeReceipt(signal?: AbortSignal): Promise<ActionExecuteResult>;
}>;

const retainedPlatformDeploymentObservations = new Map<string, RetainedPlatformDeploymentObservation>();
const inFlightPlatformReceiptObservations = new Map<string, Promise<PlatformDeploymentObservationResult>>();

function platformReceiptObservationKey(key: PlatformDeploymentReceiptKey): string {
    return JSON.stringify([key.serverId, key.environmentId, key.deploymentId]);
}

export function combinePlatformObservationSignals(
    primary?: AbortSignal,
    secondary?: AbortSignal,
): AbortSignal | undefined {
    if (primary && secondary) return AbortSignal.any([primary, secondary]);
    return primary ?? secondary;
}

/** Retain one active admitted deployment context per pending platform receipt. */
export function retainPlatformDeploymentObservationForHost(
    keys: readonly PlatformDeploymentReceiptKey[],
    entry: RetainedPlatformDeploymentObservation,
): () => void {
    const encoded = [...new Set(keys.map(platformReceiptObservationKey))];
    for (const key of encoded) retainedPlatformDeploymentObservations.set(key, entry);
    return () => {
        for (const key of encoded) {
            if (retainedPlatformDeploymentObservations.get(key) === entry) {
                retainedPlatformDeploymentObservations.delete(key);
            }
        }
    };
}

export function readRetainedPlatformDeploymentObservationForHost(
    key: PlatformDeploymentReceiptKey,
    actionCaller: ActionExecutorContext['actionCaller'],
): RetainedPlatformDeploymentObservation | null {
    if (actionCaller?.kind !== 'plugin') return null;
    const entry = retainedPlatformDeploymentObservations.get(platformReceiptObservationKey(key));
    if (!entry || entry.context.signal?.aborted || entry.observerPluginId !== actionCaller.pluginId) return null;
    return entry;
}

export function hasRetainedPlatformDeploymentObservationForInput(
    input: unknown,
    actionCaller: ActionExecutorContext['actionCaller'],
): boolean {
    if (!input || typeof input !== 'object') return false;
    const candidate = input as Record<string, unknown>;
    if (typeof candidate.serverId !== 'string' || typeof candidate.environmentId !== 'string'
        || typeof candidate.deploymentId !== 'string') return false;
    return readRetainedPlatformDeploymentObservationForHost({
        serverId: candidate.serverId,
        environmentId: candidate.environmentId,
        deploymentId: candidate.deploymentId,
    }, actionCaller) !== null;
}

/** Serialize concurrent observations for one receipt before the vendor call. */
export async function observePlatformDeploymentReceiptOnceForHost(
    key: PlatformDeploymentReceiptKey,
    signal: AbortSignal | undefined,
    observe: () => Promise<PlatformDeploymentObservationResult>,
): Promise<PlatformDeploymentObservationResult> {
    const encoded = platformReceiptObservationKey(key);
    let inflight = inFlightPlatformReceiptObservations.get(encoded);
    if (!inflight) {
        inflight = (async () => {
            try {
                return await observe();
            } finally {
                if (inFlightPlatformReceiptObservations.get(encoded) === inflight) {
                    inFlightPlatformReceiptObservations.delete(encoded);
                }
            }
        })();
        inFlightPlatformReceiptObservations.set(encoded, inflight);
    }
    return await raceWithAbort(inflight, signal);
}

function classifyPlatformObservationFailure(result: ActionExecuteFailure) {
    const authored = isPluginErrorData(result.details) ? result.details : undefined;
    return classifyAcceptedDeploymentObservationFailureV1({
        code: result.errorCode,
        details: authored && 'details' in authored && authored.details !== undefined ? authored.details : result.details,
        retryable: authored?.retryable,
        httpStatus: result.failureCause?.httpStatus,
    });
}

function readObservedReceiptState(result: unknown): string | undefined {
    if (!result || typeof result !== 'object') return undefined;
    const state = (result as Record<string, unknown>).state;
    return typeof state === 'string' ? state : undefined;
}

/** Follow the original receipt until its provider settles it or observation ends. */
export async function waitForPlatformDeploymentReceiptForHost(request: Readonly<{
    serverId: string; initial: Extract<DeploymentReceiptResultV1, { ok: true; deploymentId: string }>;
    context: ActionExecutorContext; events: StablePluginEventsBroker;
    statusIntervalMs?: number;
    failureObserver?: Readonly<{ status: 'enrolled' | 'unavailable' }>;
}>, host: Readonly<{
    readReceipt(signal: AbortSignal): Promise<DeploymentReceiptHeaderV1>;
    readEnvironmentRevision(): Promise<number>;
    observeReceipt?(signal: AbortSignal): Promise<PlatformDeploymentObservationResult>;
    now?(): number;
}>) {
    const { context, initial, serverId } = request;
    const { environmentId, deploymentId } = initial;
    const acceptance = context.operationAcceptance;
    if (!acceptance) return refuse('action_operation_unavailable');
    const statusIntervalMs = typeof request.statusIntervalMs === 'number' && request.statusIntervalMs > 0
        ? request.statusIntervalMs : undefined;
    const observeReceipt = host.observeReceipt;
    const now = host.now ?? Date.now;
    let canObserve = request.failureObserver?.status !== 'enrolled'
        && observeReceipt !== undefined && statusIntervalMs !== undefined;

    const createDeferred = <T>() => {
        let resolve!: (value: T | PromiseLike<T>) => void;
        const promise = new Promise<T>(res => { resolve = res; });
        return { promise, resolve };
    };
    const settled = createDeferred<DeploymentReceiptCompletionV1>();
    let invalidated = createDeferred<void>();
    const catchUp = new AbortController();
    const signal = context.signal ? AbortSignal.any([context.signal, catchUp.signal]) : catchUp.signal;
    const isCurrent = () => context.signal?.aborted !== true;
    const receipt = request.events.subscribeHost({
        target: { eventId: HAPPIER_DEPLOYMENT_RECEIPT_INVALIDATED_HOST_EVENT_ID_V1, scope: { kind: 'account' } },
        isCurrent,
        listener: event => {
            if (event.eventId !== HAPPIER_DEPLOYMENT_RECEIPT_INVALIDATED_HOST_EVENT_ID_V1) return;
            const address = event.payload;
            if (address.serverId !== serverId || address.environmentId !== environmentId
                || address.deploymentId !== deploymentId) return;
            // Home can release the effect slot while the admitted provider build is still running.
            if (address.completion && (address.completion.state !== 'outcome_unknown' || !canObserve)) {
                settled.resolve(address.completion);
            } else if (address.completion !== null) invalidated.resolve();
        },
    });
    const reconnect = request.events.subscribeHost({
        target: { eventId: HAPPIER_AUTOMATION_EVENT_SOURCES_INVALIDATED_HOST_EVENT_ID_V1, scope: { kind: 'account' } },
        isCurrent,
        listener: event => {
            if (event.eventId === HAPPIER_AUTOMATION_EVENT_SOURCES_INVALIDATED_HOST_EVENT_ID_V1
                && event.payload.reason === 'reconnect') invalidated.resolve();
        },
    });
    const waitForInvalidationOrTimeout = (delayMs: number | undefined): Promise<'invalidated' | 'timeout'> => {
        if (delayMs === undefined) {
            return raceWithAbort(invalidated.promise, signal).then(() => 'invalidated');
        }
        return new Promise<'invalidated' | 'timeout'>((resolve, reject) => {
            if (signal.aborted) {
                reject(signal.reason);
                return;
            }
            let done = false;
            const finish = (outcome: 'invalidated' | 'timeout' | 'abort') => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                signal.removeEventListener('abort', onAbort);
                if (outcome === 'abort') reject(signal.reason);
                else resolve(outcome);
            };
            const onAbort = () => finish('abort');
            const timer = setTimeout(() => finish('timeout'), Math.max(0, delayMs));
            signal.addEventListener('abort', onAbort, { once: true });
            void invalidated.promise.then(() => finish('invalidated'));
        });
    };
    try {
        acceptance.accept({ ok: true, kind: 'pending', environmentId, revision: initial.revision,
            actionOperationId: acceptance.operationId });
        const reconcile = async () => {
            let nextDelayMs: number | undefined = canObserve ? statusIntervalMs : undefined;
            let shouldReadReceipt = true;
            for (;;) {
                signal.throwIfAborted();
                if (shouldReadReceipt) {
                    const current = await host.readReceipt(signal);
                    const completion = projectDeploymentReceiptCompletionV1(initial.state, {
                        state: current.state,
                        settledAt: current.settledAtMs === undefined ? null : new Date(current.settledAtMs),
                        cancelRequestedAt: current.cancelRequestedAtMs === undefined ? null : new Date(current.cancelRequestedAtMs),
                    }, current.revision, current.startedAtMs ?? current.requestedAtMs);
                    if (completion && (completion.state !== 'outcome_unknown' || !canObserve)) return completion;
                }
                const wake = await waitForInvalidationOrTimeout(canObserve ? nextDelayMs : undefined);
                if (wake === 'invalidated') {
                    invalidated = createDeferred<void>();
                    nextDelayMs = canObserve ? statusIntervalMs : undefined;
                    shouldReadReceipt = true;
                    continue;
                }
                if (!observeReceipt || statusIntervalMs === undefined) {
                    canObserve = false;
                    shouldReadReceipt = true;
                    continue;
                }
                const observed = await observeReceipt(signal);
                signal.throwIfAborted();
                if (observed.ok) {
                    nextDelayMs = statusIntervalMs;
                    const observedState = readObservedReceiptState(observed.result);
                    if (observedState === 'outcome_unknown' && !observed.providerStillRunning) canObserve = false;
                    shouldReadReceipt = !observed.providerStillRunning && observedState !== 'queued' && observedState !== 'running';
                    continue;
                }
                const disposition = classifyPlatformObservationFailure(observed);
                if (disposition.kind === 'retry') {
                    nextDelayMs = disposition.retryAtMs !== undefined
                        ? Math.max(statusIntervalMs, disposition.retryAtMs - now())
                        : statusIntervalMs;
                    shouldReadReceipt = false;
                    continue;
                }
                canObserve = false;
                nextDelayMs = undefined;
                shouldReadReceipt = true;
            }
        };
        // A committed wake can settle the receipt even while a catch-up read is in flight.
        const completion = await raceWithAbort(Promise.race([settled.promise, reconcile()]), context.signal);
        catchUp.abort();
        const terminal = { ...initial, deploymentRevision: completion.revision, state: completion.state };
        // Refresh the Environment revision when available. The Receipt already settled independently.
        try {
            return { ...terminal, revision: await host.readEnvironmentRevision() };
        } catch {
            return terminal;
        }
    } finally {
        catchUp.abort();
        receipt.dispose();
        reconnect.dispose();
    }
}

/** A reload loses runner custody, not the pending owner's admitted intent.
 * Home resolves its captured Address and delegates to the same exact-CAS writer. */
export async function cancelPendingDeploymentForHost(request: Readonly<{
    scope: Readonly<{ accountId: string; machineId: string }>;
    operationId: string;
    custody: Readonly<{ serverId: string; installationId: string }>;
    context: ActionOperationCancellationContext;
}>) {
    const { context, scope } = request;
    const authorization = context.callerInputAuthorization;
    const http = authorization?.requesterHttpProjection;
    if (!authorization || !http) return null;
    const binding = authorization.binding;
    const denied = (): never => { throw new RpcError('action_forbidden', 'action_forbidden'); };
    if (binding.accountId !== scope.accountId || binding.machineId !== scope.machineId
        || binding.installationId !== request.custody.installationId
        || !await isServerProfileHomeIdentity(request.custody.serverId, binding.serverIdentityId)) return denied();
    const body = ActionOperationAddressV1Schema.parse({ serverId: binding.serverIdentityId,
        machineId: scope.machineId, operationId: request.operationId });
    const path = DEPLOYMENT_PENDING_OPERATION_CANCEL_HTTP_PATH_V1;
    const headers = await http.createRequestHeaders({ method: 'POST', path, body,
        effectActionId: 'action.operations.cancel', signal: context.signal });
    if (!headers) return denied();
    const response = await axios.request<unknown>({ method: 'POST', url: `${http.serverHttpBaseUrl}${path}`,
        headers, data: body, signal: context.signal, validateStatus: () => true });
    const storageRefusal = readHomeStorageRefusal(response);
    if (storageRefusal) {
        throw Object.assign(new RpcError(storageRefusal.error, storageRefusal.errorCode, storageRefusal.failureCause), {
            effectAttempted: storageRefusal.effectAttempted,
        });
    }
    const failure = DeploymentActionFailureV1Schema.safeParse(response.data);
    if (failure.success) throw new RpcError(failure.data.error, failure.data.error);
    if (response.status < 200 || response.status >= 300) throw Object.assign(new RpcError('invalid_action_output', 'invalid_action_output'), { cause: deploymentOutputValidationFailure('deployments.pending.cancel', undefined) });
    return ActionOperationCancelV1ResponseSchema.parse(response.data);
}
