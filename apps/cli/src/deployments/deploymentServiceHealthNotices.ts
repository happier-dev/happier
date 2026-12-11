import { createHash } from 'node:crypto';
import { createActionExecuteFailureError, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DeploymentEnvironmentDetailV1, DeploymentReceiptDetailV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentHealthAggregateLeaseV1 } from '@happier-dev/deployments';
import type { StoredCredentials } from '@/persistence';
import type { ProjectManagedServiceHandle, EnvironmentProjectManagedServiceHandle } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { MachineDeploymentServiceIdentityV1Schema } from '@happier-dev/protocol';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { logger } from '@/ui/logger';
import { deploymentNoticeRollbackChoice, readDeploymentNoticeHistory } from './deploymentNoticeRecovery';
import { readDeploymentNoticeMachineLabels } from './deploymentNoticeLabels';
import type { AccountNoticeRecoveryChoiceV1 } from '@happier-dev/protocol/activity/accountNoticeRecoveryV1';
import { createCommittedServiceHealthDelivery } from '@/notifications/activity/committedServiceHealthDelivery';
import { observeNativeWorkload } from './healthChecks/readNativeWorkload';
import { projectSavedHealthAlertSelection, type SavedHealthCheckSourceRead } from './healthChecks/readSavedHealthCheckSource';
import type { createMachineServiceRowProjection } from '@/daemon/local/services/launch/machineServiceRowProjection';
import type { CurrentDomainEdgeObservation } from './healthChecks/currentDomainEdgeObservation';
import type { CommittedAutomationEventObservationV1 } from '@/plugins/runtime/automations/automationEventActionExecutor';
import type { MachineServiceRowV1 } from '@happier-dev/protocol/actions/specs/machine/services';
import { HealthCheckSourceConfigV1Schema, HealthCheckTransitionV1Schema, createHealthCheckSourceInstanceIdV1,
    healthAlertIdentityTupleV1,
    type ServiceHealthNoticePageV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

type ServiceHealthNoticeSubject = Parameters<typeof healthAlertIdentityTupleV1>[0];
const serviceHealthSubjectKey = (subject: ServiceHealthNoticeSubject) =>
    JSON.stringify(healthAlertIdentityTupleV1(subject));

type PendingOpenHealthNoticeBatch = {
    subjectsByKey: Map<string, ServiceHealthNoticeSubject>;
    abort: AbortController;
    waiters: number;
    promise: Promise<ReadonlySet<string> | null>;
    resolve: (value: ReadonlySet<string> | null) => void;
    reject: (reason: unknown) => void;
};
const pendingOpenHealthNoticeBatches = new Map<string, PendingOpenHealthNoticeBatch>();
const pendingServingAdmissions = new Map<string, Set<() => void>>();

const servingAdmissionKey = (environmentId: string, deploymentId: string) =>
    JSON.stringify([environmentId, deploymentId]);

/** Wakes any joining deployment health observer on this daemon after rollout settlement confirms serving state. */
export function notifyDeploymentServiceHealthNoticesSettled(scope: Readonly<{
    environmentId: string;
    deploymentId: string;
}>): void {
    const callbacks = pendingServingAdmissions.get(servingAdmissionKey(scope.environmentId, scope.deploymentId));
    if (!callbacks) return;
    for (const recheck of [...callbacks]) recheck();
}

function openHealthNoticeScanKey(input: Readonly<{
    serverHttpBaseUrl: string;
    accountId: string;
    credentials: StoredCredentials;
}>): string {
    const hash = createHash('sha256')
        .update(input.serverHttpBaseUrl).update('\0')
        .update(input.accountId).update('\0')
        .update(input.credentials.token).update('\0');
    const { encryption } = input.credentials;
    if (!encryption) hash.update('plain');
    else if (encryption.type === 'legacy') hash.update('legacy\0').update(encryption.secret);
    else hash.update('dataKey\0').update(encryption.publicKey).update('\0').update(encryption.machineKey);
    return hash.digest('hex');
}

function raceOpenHealthNoticeWaiter<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) return Promise.reject(signal.reason);
    return new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
        promise.then(
            value => { signal.removeEventListener('abort', onAbort); resolve(value); },
            error => { signal.removeEventListener('abort', onAbort); reject(error); },
        );
    });
}

/** Coalesces concurrent initial healthy boot checks within the same tick into one
 * key-based service_health header batch read, dropping immediately on flush (no TTL cache). */
async function readCoalescedOpenServiceHealthNoticeKeys(params: Readonly<{
    store: ReturnType<typeof createCredentialedAccountArtifactStore>;
    accountId: string;
    serverHttpBaseUrl: string;
    credentials: StoredCredentials;
    subjects: readonly ServiceHealthNoticeSubject[];
    signal: AbortSignal;
}>): Promise<ReadonlySet<string> | null> {
    params.signal.throwIfAborted();
    if (params.subjects.length === 0) return new Set();
    const key = openHealthNoticeScanKey(params);
    let batch = pendingOpenHealthNoticeBatches.get(key);
    if (!batch) {
        const abort = new AbortController();
        let resolve!: (value: ReadonlySet<string> | null) => void;
        let reject!: (reason: unknown) => void;
        const promise = new Promise<ReadonlySet<string> | null>((res, rej) => {
            resolve = res;
            reject = rej;
        });
        promise.catch(() => {});
        const created: PendingOpenHealthNoticeBatch = {
            subjectsByKey: new Map(),
            abort,
            waiters: 0,
            promise,
            resolve,
            reject,
        };
        pendingOpenHealthNoticeBatches.set(key, created);
        queueMicrotask(() => {
            if (pendingOpenHealthNoticeBatches.get(key) === created) {
                pendingOpenHealthNoticeBatches.delete(key);
            }
            if (created.abort.signal.aborted) {
                created.reject(created.abort.signal.reason);
                return;
            }
            void runWithServerHttpBaseUrl(params.serverHttpBaseUrl, () => params.store.readOpenServiceHealthNoticeKeys({
                accountId: params.accountId,
                subjects: [...created.subjectsByKey.values()],
                signal: created.abort.signal,
            })).then(created.resolve, created.reject);
        });
        batch = created;
    }
    for (const subject of params.subjects) {
        const subjectKey = serviceHealthSubjectKey(subject);
        if (!batch.subjectsByKey.has(subjectKey)) batch.subjectsByKey.set(subjectKey, subject);
    }
    batch.waiters += 1;
    try {
        return await raceOpenHealthNoticeWaiter(batch.promise, params.signal);
    } finally {
        batch.waiters -= 1;
        if (batch.waiters === 0 && !batch.abort.signal.aborted && params.signal.aborted) {
            batch.abort.abort(params.signal.reason);
        }
    }
}

export type ConfiguredHealthCheckNoticeHost = Readonly<{
    credentials: StoredCredentials; serverId: string; serverHttpBaseUrl: string; machineId: string;
    readService(subject: Readonly<{ machineId: string; serviceId: string }>, signal: AbortSignal): Promise<MachineServiceRowV1 | null>;
    readEnvironment(environmentId: string, signal: AbortSignal): Promise<Pick<DeploymentEnvironmentDetailV1, 'environment' | 'content'>>;
}>;

/** The observer settled thresholds and E2 stamped this occurrence's admission.
 * C1 alone decides equal updates, private retention and notification opening. */
export function createConfiguredHealthCheckNotices(host: ConfiguredHealthCheckNoticeHost) {
    const store = createCredentialedAccountArtifactStore(host.credentials, { serverIdentityId: host.serverId });
    const deliver = createCommittedServiceHealthDelivery(host);
    const unavailable = (): never => { throw createActionExecuteFailureError({ ok: false, errorCode: 'health_check_subject_unavailable', error: 'health_check_subject_unavailable' }); };
    return async (input: CommittedAutomationEventObservationV1) => {
        const source = HealthCheckSourceConfigV1Schema.safeParse(input.definition.sourceConfig);
        if (!source.success) return { kind: 'notApplicable' as const };
        const transition = HealthCheckTransitionV1Schema.parse(input.observation.payload);
        const check = source.data.checks.find(check => check.checkId === transition.checkId);
        if (!check || check.binding.kind === 'environmentHealth') return { kind: 'notApplicable' as const };
        if (input.definition.sourceInstanceId !== transition.sourceInstanceId
            || !sameStrictJsonValue(source.data.subject, transition.subject)) return unavailable();
        input.signal.throwIfAborted();
        const accountId = readAccountIdFromToken(host.credentials.token);
        if (!accountId) throw createActionExecuteFailureError({ ok: false, errorCode: 'notice_account_scope_mismatch', error: 'notice_account_scope_mismatch' });
        let page: ServiceHealthNoticePageV1;
        let protection: DeploymentEnvironmentDetailV1['environment']['protection'] = 'nonProduction';
        let controllerMachineId: string | null | undefined = host.machineId;
        let name: string;
        const subject = source.data.subject;
        if (subject.kind === 'environment') {
            const detail = await host.readEnvironment(subject.environmentId, input.signal);
            if (detail.environment.id !== subject.environmentId || !detail.environment.capabilities.read) return unavailable();
            page = { kind: 'host', page: 'environment', targetLinkId: check.binding.kind === 'domain'
                ? check.binding.targetLinkId : detail.environment.runtimeTargetLinkId,
                environment: { serverId: host.serverId, projectSourceId: detail.environment.projectSourceId,
                    environmentId: subject.environmentId } };
            protection = detail.environment.protection;
            controllerMachineId = detail.environment.controllerMachineId;
            name = detail.content.name;
        } else {
            const service = await host.readService(subject, input.signal);
            if (!service || service.serviceId !== subject.serviceId || service.unavailableReason) return unavailable();
            const identity = service.identity ?? service.deployment?.service ?? (service.authority === 'machine' && service.watchId && service.watchRevision
                ? { kind: 'adopted' as const, machineId: subject.machineId, serviceId: subject.serviceId,
                    watchId: service.watchId, watchRevision: service.watchRevision } : null);
            if (!identity) return unavailable();
            page = { kind: 'host', page: 'machine_service', machine: { serverId: host.serverId, machineId: subject.machineId },
                service: identity };
            name = service.name;
            if (identity.kind === 'deployment') {
                const detail = await host.readEnvironment(identity.environmentId, input.signal);
                page = { ...page, environment: { serverId: host.serverId, projectSourceId: detail.environment.projectSourceId,
                    environmentId: identity.environmentId } };
                protection = detail.environment.protection;
            }
        }
        input.signal.throwIfAborted();
        const recovered = transition.transition === 'recovered';
        const checkLabel = check.name?.trim() || check.checkId;
        const probeCoverage = transition.vantage === 'sameMachine'
            ? ' Checked from the server itself. Outside reachability is unverified.'
            : transition.vantage === 'outside' ? ' Checked from outside.' : '';
        const notice = {
            accountId, source: { kind: 'host', topic: 'service_health', subject: check.binding.kind === 'domain'
                && subject.kind === 'environment'
                ? { kind: 'domain', environmentId: subject.environmentId, targetLinkId: check.binding.targetLinkId,
                    domainId: check.binding.domainId, condition: check.binding.condition }
                : { kind: 'healthCheck', subject, checkId: check.checkId } }, page,
            title: `${name}: ${checkLabel} ${recovered ? 'recovered' : 'needs attention'}`,
            type: !recovered && protection === 'production' ? 'blocked' : 'update',
            healthPhase: recovered ? 'recovered' : 'open', resolved: false,
            body: `Saved health check ${recovered ? 'recovered' : 'failed'}.${probeCoverage}`, signal: input.signal,
        } satisfies Parameters<typeof store.writeNotice>[0];
        const committed = await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => store.writeNotice(notice));
        try { await deliver({ receipt: committed, signal: input.signal, controllerMachineId, alerts: source.data.alerts }); }
        catch (error) {
            if (!input.signal.aborted) logger.warnLocalFile('[deploymentHealth] Check notice delivery unavailable', {
                failureCause: projectActionFailureCauseV1(error, 'deployment.notice.check_delivery', { allowUnknownErrorCode: false }),
            });
        }
        return { kind: 'consumed' as const, changed: committed.changed, artifactId: committed.artifactId };
    };
}

/** Projects the native occurrence's admitted liveness through the same C1
 * condition. Running clears a stopped condition; application readiness stays
 * with the configured check and Domain authorities. */
export function attachInfrastructureServiceHealthNotices(input: Readonly<{
    owner: Pick<ReturnType<typeof import('@/plugins/runtime/invocation/services/managedServicesOwner').createManagedServicesOwner>, 'machineServiceRows' | 'listInfrastructureServices'>;
    target: Readonly<{ serverId: string; machineId: string }>;
    signal: AbortSignal;
    readInstalledRuntime(signal: AbortSignal): Promise<Readonly<{
        accountId: string; credentials: StoredCredentials; serverHttpBaseUrl: string; isCurrent(): Promise<boolean>;
    }> | null>;
}>) {
    const { owner, target, signal } = input;
    const initial = owner.listInfrastructureServices().filter(handle => handle.serverId === target.serverId && handle.machineId === target.machineId);
    function currentPhase(row: MachineServiceRowV1) {
        const phase = row.native?.phase;
        return row.health?.freshness === 'current' && row.health.expectedDown !== 'stop'
            && (phase === 'running' || phase === 'stopped') ? phase : undefined;
    }
    const observedPhases = new WeakMap<(typeof initial)[number], ReturnType<typeof currentPhase>>();
    let pending = Promise.resolve();
    function observe(handle: (typeof initial)[number], row: MachineServiceRowV1) {
        if (handle.serverId !== target.serverId || handle.machineId !== target.machineId) return;
        const phase = currentPhase(row);
        if (observedPhases.get(handle) === phase) return;
        observedPhases.set(handle, phase);
        if (!phase) return;
        const recovered = phase === 'running';
        const joined = AbortSignal.any([signal, handle.retirementSignal]);
        const isCurrent = () => !joined.aborted && handle.isCurrent() && currentPhase(owner.machineServiceRows.read(handle)) === phase;
        pending = pending.catch(() => {}).then(async () => {
            if (!isCurrent()) return;
            const runtime = await input.readInstalledRuntime(joined);
            if (!runtime || !isCurrent() || !await runtime.isCurrent()) return;
            const { accountId, credentials, serverHttpBaseUrl } = runtime;
            const store = createCredentialedAccountArtifactStore(credentials, { serverIdentityId: target.serverId });
            if (recovered) {
                const open = await readCoalescedOpenServiceHealthNoticeKeys({ store, accountId, credentials,
                    serverHttpBaseUrl, subjects: [handle.identity], signal: joined });
                if (!open?.has(serviceHealthSubjectKey(handle.identity))) return;
            }
            if (!isCurrent()) return;
            await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => store.writeNotice({ accountId,
                source: { kind: 'host', topic: 'service_health', subject: handle.identity },
                page: { kind: 'host', page: 'machine_service', machine: target, service: handle.identity },
                title: `${row.name} ${recovered ? 'is running again' : 'is stopped'}`,
                type: 'update', healthPhase: recovered ? 'recovered' : 'open', resolved: false,
                body: `${row.name} on this Machine is ${phase}.`, signal: joined,
            }));
        });
        void pending.catch(error => {
            if (!joined.aborted) logger.warnLocalFile('[deploymentHealth] Infrastructure notice write failed', {
                failureCause: projectActionFailureCauseV1(error, 'deployment.notice.infrastructure_write', { allowUnknownErrorCode: false }),
            });
        });
    }
    const subscription = owner.machineServiceRows.subscribe(target.machineId, initial, change => {
        if (change.handle.kind === 'infrastructure' && change.row) observe(change.handle, change.row);
    });
    for (const handle of initial) observe(handle, owner.machineServiceRows.read(handle));
    return subscription;
}

export type DeploymentServiceHealthNoticeInput = Readonly<{
    credentials: StoredCredentials;
    serverId: string;
    homeServerIdentityId: string;
    serverHttpBaseUrl: string;
    machineId: string;
    environment: Pick<DeploymentEnvironmentDetailV1, 'environment'>;
    recoveryReceipt?: DeploymentReceiptDetailV1;
    serviceRows?: Pick<ReturnType<typeof createMachineServiceRowProjection>, 'read' | 'subscribe'>;
    readEnvironment(signal: AbortSignal): Promise<DeploymentEnvironmentDetailV1>;
    readHealthAlertSource?: (sourceInstanceId: string) => Promise<SavedHealthCheckSourceRead>;
    handles: readonly Extract<ProjectManagedServiceHandle, { kind: 'environment' }>[];
    health?: DeploymentHealthAggregateLeaseV1;
    nativeWorkload?: Readonly<{
        installationId: string;
        handles: readonly EnvironmentProjectManagedServiceHandle[];
        rows: Pick<ReturnType<typeof createMachineServiceRowProjection>, 'read' | 'subscribe'>;
        edge?: CurrentDomainEdgeObservation;
        receipts(environment: DeploymentEnvironmentDetailV1, signal: AbortSignal): AsyncIterable<DeploymentReceiptDetailV1>;
    }>;
}>;

/** Connects the admitted deployment observations to the canonical C1 owner. */
export function attachDeploymentServiceHealthNotices(input: DeploymentServiceHealthNoticeInput): Readonly<{
    dispose(): void;
    settled(): Promise<void>;
}> {
    const resolvedAccountId = readAccountIdFromToken(input.credentials.token);
    if (!resolvedAccountId) throw createActionExecuteFailureError({ ok: false, errorCode: 'notice_account_scope_mismatch', error: 'notice_account_scope_mismatch' });
    const accountId: string = resolvedAccountId;
    const services = input.handles.map(handle => {
        const subject = MachineDeploymentServiceIdentityV1Schema.parse(handle.identity);
        if (subject.machineId !== input.machineId || subject.environmentId !== input.environment.environment.id
            || handle.serverId !== input.homeServerIdentityId) throw createActionExecuteFailureError({ ok: false, errorCode: 'target_mismatch', error: 'target_mismatch' });
        return { handle, subject };
    });
    const controller = new AbortController();
    const store = createCredentialedAccountArtifactStore(input.credentials, { serverIdentityId: input.homeServerIdentityId });
    const deliver = createCommittedServiceHealthDelivery(input);
    const cleanups: Array<() => void> = [];
    let admittedEnvironment: DeploymentEnvironmentDetailV1 | null = null;
    let receiptHistoryPromise: Promise<readonly DeploymentReceiptDetailV1[]> | undefined;
    let sharedReceiptStream: {
        seen: DeploymentReceiptDetailV1[];
        iterator: AsyncIterator<DeploymentReceiptDetailV1>;
        exhausted: boolean;
        failed: boolean;
    } | undefined;
    const readLazyReceiptHistory = (environment: DeploymentEnvironmentDetailV1) => {
        const native = input.nativeWorkload;
        if (!input.recoveryReceipt || !native || environment.environment.controllerMachineId !== input.machineId) {
            return Promise.resolve<readonly DeploymentReceiptDetailV1[]>([]);
        }
        return receiptHistoryPromise ??= (async () => {
            const stream = sharedReceiptStream;
            if (!stream) return readDeploymentNoticeHistory(native.receipts(environment, controller.signal));
            if (stream.failed) return [];
            try {
                while (!stream.exhausted) {
                    const step = await stream.iterator.next();
                    if (step.done) {
                        stream.exhausted = true;
                        break;
                    }
                    stream.seen.push(step.value);
                }
                return [...stream.seen];
            } catch (error) {
                stream.exhausted = true;
                stream.failed = true;
                logger.warnLocalFile('[deploymentHealth] Retained history unavailable', {
                    failureCause: projectActionFailureCauseV1(error, 'deployment.notice.history', { allowUnknownErrorCode: false }),
                });
                return [];
            }
        })();
    };
    const serviceRows = input.serviceRows ?? input.nativeWorkload?.rows;
    const readRows = () => (input.nativeWorkload?.handles ?? input.handles).flatMap(handle => {
        const row = serviceRows?.read(handle);
        return row ? [row] : [];
    });
    const recoveryChoices = async (environment: DeploymentEnvironmentDetailV1, rows: readonly MachineServiceRowV1[]) => {
        const choices: AccountNoticeRecoveryChoiceV1[] = [];
        const row = rows.find(row => row.capabilities.restart && row.deployment && row.generation);
        const deployment = row?.deployment;
        const targetLinkId = environment.environment.runtimeTargetLinkId;
        if (row?.generation && deployment && targetLinkId) choices.push({ actionId: 'deployments.restart', label: 'Restart service',
            input: { serverId: input.serverId, environmentId: deployment.service.environmentId,
                deploymentId: deployment.deploymentId, targetLinkId, machineId: deployment.service.machineId,
                installationId: deployment.installationId, service: deployment.service, expectedGeneration: row.generation } });
        const history = await readLazyReceiptHistory(environment);
        const rollback = deploymentNoticeRollbackChoice(environment, input.recoveryReceipt, history);
        if (rollback) choices.push(rollback);
        return choices.length ? { recoveryChoices: choices } : {};
    };
    const readMachineLabels = (machineIds: readonly string[], signal: AbortSignal) => readDeploymentNoticeMachineLabels({
        credentials: input.credentials, token: input.credentials.token, serverHttpBaseUrl: input.serverHttpBaseUrl, machineIds, signal });
    const readAlertDelivery = async () => {
        const source = await input.readHealthAlertSource?.(createHealthCheckSourceInstanceIdV1({
            kind: 'environment', environmentId: input.environment.environment.id,
        })) ?? { kind: 'unavailable' as const, code: 'health_check_source_unavailable' };
        if (source.kind === 'available') {
            const selection = projectSavedHealthAlertSelection(source);
            return selection.kind === 'active' ? { kind: 'available' as const, alerts: selection.alerts } : selection;
        }
        return source.kind === 'unconfigured' ? { kind: 'available' as const, alerts: undefined } : source;
    };
    let health = input.health;
    const currentHealth = () => !controller.signal.aborted && health?.isCurrent() === true;
    const retainedHandles = input.nativeWorkload?.handles ?? input.handles;
    const installationId = input.nativeWorkload?.installationId ?? retainedHandles[0]?.release.installationId;
    const environmentId = input.environment.environment.id;
    const isRetained = (handle: (typeof retainedHandles)[number]) => !handle.retirementSignal.aborted && handle.isCurrent();
    let pending = Promise.resolve();
    let releaseServingSubscription: (() => void) | undefined;
    const settlementKeys = [...new Set(retainedHandles.map(handle => servingAdmissionKey(environmentId, handle.deploymentId)))];
    let releaseSettlementRegistration: (() => void) | undefined;

    const reportAdmissionFailure = (error: unknown) => {
        if (!controller.signal.aborted) logger.warnLocalFile('[deploymentHealth] Notice admission failed', {
            failureCause: projectActionFailureCauseV1(error, 'deployment.notice.admission', { allowUnknownErrorCode: false }),
        });
    };
    const unregisterSettlementWake = () => {
        releaseSettlementRegistration?.();
        releaseSettlementRegistration = undefined;
    };
    const stopWaitingForServing = () => {
        unregisterSettlementWake();
        releaseServingSubscription?.();
        releaseServingSubscription = undefined;
    };
    const registerSettlementWake = () => {
        if (releaseSettlementRegistration || settlementKeys.length === 0) return;
        const onSettled = () => {
            if (controller.signal.aborted || admittedEnvironment || !retainedHandles.some(isRetained)) {
                stopWaitingForServing();
                return;
            }
            pending = pending.catch(() => {}).then(async () => {
                if (!controller.signal.aborted && !admittedEnvironment && retainedHandles.some(isRetained)) await admit();
            });
            void pending.catch(reportAdmissionFailure);
        };
        for (const key of settlementKeys) {
            let listeners = pendingServingAdmissions.get(key);
            if (!listeners) {
                listeners = new Set();
                pendingServingAdmissions.set(key, listeners);
            }
            listeners.add(onSettled);
        }
        const retire = () => { if (!retainedHandles.some(isRetained)) stopWaitingForServing(); };
        for (const handle of retainedHandles) handle.retirementSignal.addEventListener('abort', retire, { once: true });
        releaseSettlementRegistration = () => {
            for (const key of settlementKeys) {
                const listeners = pendingServingAdmissions.get(key);
                if (!listeners) continue;
                listeners.delete(onSettled);
                if (listeners.size === 0) pendingServingAdmissions.delete(key);
            }
            for (const handle of retainedHandles) handle.retirementSignal.removeEventListener('abort', retire);
        };
    };
    function waitForServing() {
        if (releaseServingSubscription || !retainedHandles.some(isRetained)) return;
        const currentness = acquireRequesterAccountEncryptionCurrentness({
            accountId, token: input.credentials.token, serverBaseUrl: input.serverHttpBaseUrl,
        });
        // Settlement already publishes this Environment after changing its members.
        const unsubscribe = currentness.subscribeEnvironmentAccess(event => {
            if (event.kind !== 'reset' && (event.kind !== 'changes' || !event.environmentIds.includes(environmentId))) return;
            pending = pending.catch(() => {}).then(async () => {
                if (releaseServingSubscription) await admit();
            });
            void pending.catch(reportAdmissionFailure);
        });
        const retire = () => { if (!retainedHandles.some(isRetained)) stopWaitingForServing(); };
        releaseServingSubscription = () => {
            unsubscribe();
            for (const handle of retainedHandles) handle.retirementSignal.removeEventListener('abort', retire);
            void currentness.dispose().catch(reportAdmissionFailure);
        };
        for (const handle of retainedHandles) handle.retirementSignal.addEventListener('abort', retire, { once: true });
    }
    async function admit() {
        if (controller.signal.aborted || admittedEnvironment) return;
        const waitingForServing = releaseServingSubscription !== undefined;
        const fresh = await input.readEnvironment(controller.signal);
        const environment = fresh.environment;
        const matchingServer = environment.serverId === input.serverId || environment.serverId === input.homeServerIdentityId;
        if (controller.signal.aborted || environment.id !== environmentId || !matchingServer
            || environment.projectSourceId !== input.environment.environment.projectSourceId
            || environment.runtimeTargetLinkId !== input.environment.environment.runtimeTargetLinkId || !environment.capabilities.read) {
            stopWaitingForServing();
            return;
        }
        const targetLink = fresh.targetLinks.find(({ targetLink }) => targetLink.id === environment.runtimeTargetLinkId)?.targetLink;
        const member = targetLink?.members.find(member => member.machineId === input.machineId
            && (installationId === undefined || member.installationId === installationId));
        if (member?.state === 'joining') {
            waitForServing();
            return;
        }
        const becameServing = !waitingForServing || retainedHandles.some(handle =>
            isRetained(handle) && handle.deploymentId === targetLink?.activeDeploymentId);
        stopWaitingForServing();
        if (member?.state !== 'active' || !becameServing) return;

        admittedEnvironment = fresh;
        // Attaching replays the retained service owner's last native state.
        // A stop observed while joining is therefore visible once serving.
        let initialAlertDelivery: ReturnType<typeof readAlertDelivery> | undefined;
        const readInitialAlertDelivery = () => initialAlertDelivery ??= readAlertDelivery();
        const initialNoticeSubjects: ServiceHealthNoticeSubject[] = [
            ...services.map(service => service.subject),
            ...(environment.runtimeTargetLinkId && (health || input.nativeWorkload)
                ? [{ kind: 'environment' as const, environmentId: environment.id,
                    targetLinkId: environment.runtimeTargetLinkId, condition: 'health' as const }]
                : []),
        ];
        let initialOpenNotices: Promise<ReadonlySet<string> | null> | undefined;
        const readInitialOpenNotices = () => initialOpenNotices ??= readCoalescedOpenServiceHealthNoticeKeys({
            store, accountId, serverHttpBaseUrl: input.serverHttpBaseUrl, credentials: input.credentials,
            subjects: initialNoticeSubjects, signal: controller.signal,
        });
        for (const service of services) attachService(service, readInitialAlertDelivery, readInitialOpenNotices);
        if (health) attachHealth(health, accountId, readInitialOpenNotices);
        const native = input.nativeWorkload;
        if (!native || environment.controllerMachineId !== input.machineId) return;
        const iterator = native.receipts(fresh, controller.signal)[Symbol.asyncIterator]();
        const stream = { seen: [] as DeploymentReceiptDetailV1[], iterator, exhausted: false, failed: false };
        sharedReceiptStream = stream;
        cleanups.push(() => {
            if (!stream.exhausted) {
                stream.exhausted = true;
                void stream.iterator.return?.().catch(() => {});
            }
        });
        const lazyReceipts: AsyncIterable<DeploymentReceiptDetailV1> = {
            [Symbol.asyncIterator]() {
                return {
                    async next() {
                        if (stream.exhausted) return { done: true as const, value: undefined };
                        try {
                            const step = await stream.iterator.next();
                            if (step.done) {
                                stream.exhausted = true;
                                return { done: true as const, value: undefined };
                            }
                            stream.seen.push(step.value);
                            return { done: false as const, value: step.value };
                        } catch (error) {
                            stream.exhausted = true;
                            stream.failed = true;
                            if (controller.signal.aborted) throw error;
                            logger.warnLocalFile('[deploymentHealth] Retained history unavailable', {
                                failureCause: projectActionFailureCauseV1(error, 'deployment.notice.history', { allowUnknownErrorCode: false }),
                            });
                            return { done: true as const, value: undefined };
                        }
                    },
                    async return() {
                        return { done: true as const, value: undefined };
                    },
                };
            },
        };
        const owned = await observeNativeWorkload({ environment: fresh,
            receipts: lazyReceipts, signal: controller.signal, observedAtMs: Date.now(),
            ...(native.edge ? { edge: native.edge } : {}),
            local: { machineId: input.machineId, installationId: native.installationId,
                rows: native.rows,
                resolve: identity => native.handles.find(handle => handle.serverId === input.homeServerIdentityId
                    && handle.identity.composeService === identity.composeService && handle.identity.environmentId === identity.environmentId
                    && handle.identity.machineId === identity.machineId) ?? null },
        });
        if (!owned) return;
        if (controller.signal.aborted) {
            owned.dispose();
            return;
        }
        health = owned;
        cleanups.push(() => owned.dispose());
        attachHealth(owned, accountId, readInitialOpenNotices);
    }
    function attachHealth(health: DeploymentHealthAggregateLeaseV1, accountId: string,
        readInitialOpenNotices: () => Promise<ReadonlySet<string> | null>) {
        if (!currentHealth()) return;
        const signal = AbortSignal.any([controller.signal, health.retirementSignal]);
        let initialObservation = true;
        let mayHaveOpenNotice = false;
        const observation = health.observe(aggregate => {
            const isInitial = initialObservation;
            initialObservation = false;
            const recovered = aggregate.authoritativeRecovery;
            // Unknown cannot recover an earlier outage. Expected native Stop
            // retains actual down evidence without an actionable outage count.
            if (!currentHealth() || !recovered && aggregate.down === 0 && aggregate.degraded === 0) return;
            if (!recovered) mayHaveOpenNotice = true;
            else if (!isInitial && !mayHaveOpenNotice) return;
            pending = pending.catch(() => {}).then(async () => {
                if (!currentHealth()) return;
                const fresh = admittedEnvironment;
                if (!fresh || aggregate.environmentId !== fresh.environment.id
                    || aggregate.targetLinkId !== fresh.environment.runtimeTargetLinkId) return;
                const aggregateSubject = { kind: 'environment' as const,
                    environmentId: aggregate.environmentId, targetLinkId: aggregate.targetLinkId, condition: 'health' as const };
                if (recovered && isInitial) {
                    const openKeys = await readInitialOpenNotices();
                    if (!currentHealth()) return;
                    if (openKeys && !openKeys.has(serviceHealthSubjectKey(aggregateSubject))) return;
                }
                const [alertDelivery, labels] = await Promise.all([
                    readAlertDelivery(), readMachineLabels(aggregate.members.map(member => member.machineId), signal),
                ]);
                const rows = readRows();
                const affectedRows = rows.filter(row => row.health?.expectedDown !== 'stop' && (row.health?.status === 'down' || row.health?.status === 'degraded'));
                const recovery = !recovered ? await recoveryChoices(fresh, affectedRows) : {};
                if (!currentHealth()) return;
                const committed = await runWithServerHttpBaseUrl(input.serverHttpBaseUrl, () => store.writeNotice({
                    accountId, source: { kind: 'host', topic: 'service_health', subject: aggregateSubject },
                    page: { kind: 'host', page: 'environment', targetLinkId: aggregate.targetLinkId,
                        environment: { serverId: input.serverId, projectSourceId: fresh.environment.projectSourceId,
                            environmentId: aggregate.environmentId } },
                    title: recovered ? 'Environment recovered' : `${aggregate.down} of ${aggregate.n} servers down`,
                    type: !recovered && aggregate.protection === 'production' ? 'blocked' : 'update',
                    healthPhase: recovered ? 'recovered' : 'open', resolved: false,
                    environmentHealth: aggregate,
                    ...recovery,
                    body: [...aggregate.members.flatMap(member => member.evidence.filter(evidence => evidence.status !== 'up' && evidence.expectedDown !== 'stop')
                        .map(evidence => {
                            const names = evidence.role === 'runtime' ? affectedRows.filter(row => row.deployment?.service.machineId === member.machineId)
                                .map(row => row.name) : [];
                            return `${labels.get(member.machineId) ?? 'Machine name unavailable'} ${evidence.role}${names.length ? ` (${names.join(', ')})` : ''}: ${evidence.status}${evidence.reason ? ` (${evidence.reason})` : ''}.`;
                        })),
                        ...(alertDelivery?.kind === 'unavailable' ? [`Off-app alert settings are unavailable (${alertDelivery.code}).`] : []),
                    ].join(' '),
                    signal,
                }));
                if (recovered && currentHealth() && health.snapshot().authoritativeRecovery) mayHaveOpenNotice = false;
                if (!committed.changed || !committed.healthOpening || !currentHealth()) return;
                const current = health.snapshot();
                if (recovered ? !current.authoritativeRecovery : current.down === 0 && current.degraded === 0) return;
                if (alertDelivery?.kind === 'available') await deliver({ receipt: committed, signal,
                    controllerMachineId: fresh.environment.controllerMachineId, alerts: alertDelivery.alerts });
            });
            void pending.catch(error => {
                if (!signal.aborted) logger.warnLocalFile('[deploymentHealth] Aggregate notice write failed', {
                    failureCause: projectActionFailureCauseV1(error, 'deployment.notice.aggregate_write', { allowUnknownErrorCode: false }),
                });
            });
        });
        const retire = () => observation.dispose();
        health.retirementSignal.addEventListener('abort', retire, { once: true });
        cleanups.push(() => { observation.dispose(); health.retirementSignal.removeEventListener('abort', retire); });
    }
    function attachService({ handle, subject }: (typeof services)[number],
        readInitialAlertDelivery: typeof readAlertDelivery,
        readInitialOpenNotices: () => Promise<ReadonlySet<string> | null>) {
        const signal = AbortSignal.any([controller.signal, handle.retirementSignal]);
        const isCurrent = () => !signal.aborted && handle.isCurrent();
        if (!serviceRows) return;
        let mayHaveOpenNotice = false;
        const observe = (row: MachineServiceRowV1, readDelivery = readAlertDelivery, isInitial = false) => {
            const { health, native } = row;
            if (!isCurrent() || !health || health.status === 'unknown' || health.expectedDown === 'stop') return;
            const recovered = health.status === 'up';
            if (!recovered) mayHaveOpenNotice = true;
            else if (!isInitial && !mayHaveOpenNotice) return;
            const isObservationCurrent = () => isCurrent() && serviceRows.read(handle).health === health;
            pending = pending.catch(() => {}).then(async () => {
                if (!isObservationCurrent()) return;
                const fresh = admittedEnvironment;
                if (!fresh) return;
                if (recovered && isInitial) {
                    const openKeys = await readInitialOpenNotices();
                    if (!isObservationCurrent()) return;
                    if (openKeys && !openKeys.has(serviceHealthSubjectKey(subject))) return;
                }
                const [alertDelivery, labels, recovery] = await Promise.all([
                    readDelivery(),
                    readMachineLabels([subject.machineId], signal),
                    !recovered ? recoveryChoices(fresh, [row]) : Promise.resolve({}),
                ]);
                if (!isObservationCurrent()) return;
                const committed = await runWithServerHttpBaseUrl(input.serverHttpBaseUrl, () => store.writeNotice({
                    accountId, source: { kind: 'host', topic: 'service_health', subject },
                    page: { kind: 'host', page: 'machine_service', service: subject,
                        machine: { serverId: input.serverId, machineId: subject.machineId },
                        environment: { serverId: input.serverId, projectSourceId: fresh.environment.projectSourceId,
                            environmentId: subject.environmentId } },
                    title: `${subject.composeService} ${recovered ? 'recovered' : 'needs attention'}`,
                    type: !recovered && fresh.environment.protection === 'production' ? 'blocked' : 'update',
                    healthPhase: recovered ? 'recovered' : 'open', resolved: false,
                    ...recovery,
                    body: [`${labels.get(subject.machineId) ?? 'Machine name unavailable'}: ${row.name}. Service health: ${health.status}.`,
                        ...(native ? [`Readiness: ${native.readiness.replaceAll('_', ' ')}.`] : []),
                        ...(native ? [`Native phase: ${native.phase.replaceAll('_', ' ')}.`] : []),
                        ...(alertDelivery?.kind === 'unavailable' ? [`Off-app alert settings are unavailable (${alertDelivery.code}).`] : []),
                    ].join(' '),
                    signal,
                }));
                if (recovered && isObservationCurrent()) mayHaveOpenNotice = false;
                if (!committed.changed || !committed.healthOpening) return;
                if (!isObservationCurrent()) return;
                if (alertDelivery?.kind === 'available') await deliver({ receipt: committed, signal,
                    controllerMachineId: fresh.environment.controllerMachineId, alerts: alertDelivery.alerts });
            });
            // Keep failures observable without an unhandled background rejection.
            // A later genuine owner transition can progress; there is no retry timer.
            void pending.catch(error => {
                if (!signal.aborted) logger.warnLocalFile('[deploymentHealth] Notice write failed', {
                    failureCause: projectActionFailureCauseV1(error, 'deployment.notice.service_write', { allowUnknownErrorCode: false }),
                });
            });
        };
        const observation = serviceRows.subscribe(subject.machineId, [handle], change => {
            if (change.handle === handle && change.row) observe(change.row);
        });
        observe(serviceRows.read(handle), readInitialAlertDelivery, true);
        const retire = () => observation.dispose();
        handle.retirementSignal.addEventListener('abort', retire, { once: true });
        cleanups.push(() => { observation.dispose(); handle.retirementSignal.removeEventListener('abort', retire); });
    }
    if (services.length > 0 || currentHealth() || input.nativeWorkload) {
        registerSettlementWake();
        pending = admit();
        void pending.catch(reportAdmissionFailure);
    }
    return {
        dispose() {
            controller.abort();
            stopWaitingForServing();
            for (const cleanup of cleanups) cleanup();
        },
        async settled() {
            let tail: Promise<void>;
            do { tail = pending; await tail; } while (tail !== pending);
        },
    };
}
