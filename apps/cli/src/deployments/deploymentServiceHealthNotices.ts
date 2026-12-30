import { createActionExecuteFailureError, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DeploymentEnvironmentDetailV1, DeploymentReceiptDetailV1 } from '@happier-dev/deployments/contracts/v1';
import { isDeploymentRunningWithoutCheckV1, isDeploymentServiceRunningWithoutCheckV1, type DeploymentHealthAggregateLeaseV1 } from '@happier-dev/deployments';
import type { DeploymentDatabasesServiceV1 } from '@happier-dev/plugin-sdk';
import type { StoredCredentials } from '@/persistence';
import type { ProjectManagedServiceHandle, EnvironmentProjectManagedServiceHandle } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { MachineDeploymentServiceIdentityV1Schema } from '@happier-dev/protocol/local/services/serviceIdentityV1';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { logger } from '@/ui/logger';
import { deploymentNoticeRollbackChoice, readDeploymentNoticeHistory } from './deploymentNoticeRecovery';
import { readDeploymentNoticeMachineLabels, readDeploymentNoticeSubject } from './deploymentNoticeLabels';
import { readEnvironmentAlertDeliveryForHost } from './deploymentSettlementNotices';
import type { AccountNoticeRecoveryChoiceV1 } from '@happier-dev/protocol/activity/accountNoticeRecoveryV1';
import { createCommittedServiceHealthDelivery } from '@/notifications/activity/committedServiceHealthDelivery';
import { observeNativeWorkload } from './healthChecks/readNativeWorkload';
import { projectSavedHealthAlertSelection, type SavedHealthCheckSourceRead } from './healthChecks/readSavedHealthCheckSource';
import type { createMachineServiceRowProjection } from '@/daemon/local/services/launch/machineServiceRowProjection';
import type { CurrentDomainEdgeObservation } from './healthChecks/currentDomainEdgeObservation';
import type { CommittedAutomationEventObservationV1 } from '@/plugins/runtime/automations/automationEventActionExecutor';
import type { MachineServiceRowV1 } from '@happier-dev/protocol/actions/specs/machine/services';
import { HealthCheckSourceConfigV1Schema, HealthCheckTransitionV1Schema, createHealthCheckSourceInstanceIdV1,
    healthAlertIdentityTupleV1, ACCOUNT_NOTICE_ARTIFACT_KIND_V1, readAccountNoticeArtifactHeaderV1,
    type ServiceHealthNoticePageV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { formatHealthCheckFailureSentence } from '@happier-dev/protocol/deployments/healthCheckFailureCopy';

type CheckNotice = Readonly<{
    source: Extract<Parameters<ReturnType<typeof createCredentialedAccountArtifactStore>['writeNotice']>[0]['source'], { kind: 'host' }>;
    page: ServiceHealthNoticePageV1;
    title: string;
    body: string;
    recovered: boolean;
    protection: DeploymentEnvironmentDetailV1['environment']['protection'];
    controllerMachineId: string | null | undefined;
    signal: AbortSignal;
}>;

/** Every check's condition is written and sent here. The notice store decides equal updates, a recovery with
 * nothing to recover, and reopening; delivery failure never undoes a written notice. */
function createCheckNoticeWriter(host: Readonly<{ credentials: StoredCredentials; serverId: string; serverHttpBaseUrl: string; machineId: string }>) {
    const store = createCredentialedAccountArtifactStore(host.credentials, { serverIdentityId: host.serverId });
    const deliver = createCommittedServiceHealthDelivery(host);
    return async (notice: CheckNotice, delivery: Awaited<ReturnType<typeof readEnvironmentAlertDeliveryForHost>>) => {
        const { source, page, title, body, recovered, protection, controllerMachineId, signal } = notice;
        const accountId = readAccountIdFromToken(host.credentials.token);
        if (!accountId) throw createActionExecuteFailureError({ ok: false, errorCode: 'notice_account_scope_mismatch', error: 'notice_account_scope_mismatch' });
        const committed = await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => store.writeNotice({
            accountId, source, page, title, type: !recovered && protection === 'production' ? 'blocked' : 'update',
            healthPhase: recovered ? 'recovered' : 'open', resolved: false,
            body: delivery.kind === 'unavailable' ? `${body} Off-app alert settings are unavailable (${delivery.code}).` : body, signal,
        }));
        if (delivery.kind !== 'available') return committed;
        try { await deliver({ receipt: committed, signal, controllerMachineId, alerts: delivery.alerts }); }
        catch (error) {
            if (!signal.aborted) logger.warnLocalFile('[deploymentHealth] Check notice delivery unavailable', {
                failureCause: projectActionFailureCauseV1(error, 'deployment.notice.check_delivery', { allowUnknownErrorCode: false }),
            });
        }
        return committed;
    };
}

/** A check after a deployment is one more health condition of its Environment. */
export async function publishDeploymentComparisonNoticeForHost(
    host: Readonly<{ credentials: StoredCredentials; serverId: string; serverHttpBaseUrl: string; machineId: string }>,
    detail: Pick<DeploymentEnvironmentDetailV1, 'environment'> & Readonly<{ content?: Pick<NonNullable<DeploymentEnvironmentDetailV1['content']>, 'name'> | null }>,
    comparison: Omit<Parameters<NonNullable<DeploymentDatabasesServiceV1['publishDeploymentComparison']>>[0], 'serverId' | 'environmentId'>,
    signal: AbortSignal,
): Promise<void> {
    const { environment } = detail;
    const { deploymentId, checkId, label, outcome, changePercent, percentFromZero } = comparison;
    const recovered = outcome === 'clean';
    const change = percentFromZero !== undefined
        ? percentFromZero === 0 ? ' The measured rate stayed at 0%.' : ` The measured rate went from 0% to ${Number(percentFromZero.toPrecision(2))}%.`
        : changePercent === undefined ? '' : ` The measured change is ${changePercent > 0 ? '+' : ''}${Math.round(changePercent)}%.`;
    await createCheckNoticeWriter(host)({
        source: { kind: 'host', topic: 'service_health', subject: { kind: 'healthCheck',
            subject: { kind: 'environment', environmentId: environment.id }, checkId } },
        page: { kind: 'host', page: 'environment', targetLinkId: environment.runtimeTargetLinkId, deploymentId,
            environment: { serverId: host.serverId, projectSourceId: environment.projectSourceId, environmentId: environment.id } },
        title: `${await readDeploymentNoticeSubject(host, detail, signal)}: ${label} ${recovered ? 'recovered' : 'regressed after a deployment'}`,
        body: `${recovered ? 'The check after the latest deployment found no regression.'
            : 'The check after the latest deployment found a regression.'}${change}`,
        recovered, protection: environment.protection, controllerMachineId: environment.controllerMachineId, signal,
    }, await readEnvironmentAlertDeliveryForHost(host, environment.id, signal));
}

/** A removed Environment, or one removed address of it, has nothing left to recover. The removal stands whether or not this succeeds. */
export async function closeRemovedEnvironmentNoticesForHost(
    host: Readonly<{ credentials: StoredCredentials; serverId: string; serverHttpBaseUrl: string }>,
    environmentId: string, signal?: AbortSignal, removedDomainId?: string,
): Promise<boolean> {
    const accountId = readAccountIdFromToken(host.credentials.token);
    if (!accountId) return false;
    const store = createCredentialedAccountArtifactStore(host.credentials, { serverIdentityId: host.serverId });
    const readOpen = (value: unknown) => {
        const header = readAccountNoticeArtifactHeaderV1(value);
        if (header?.source.kind !== 'host' || header.source.topic !== 'service_health' || header.healthPhase !== 'open') return null;
        const subject = header.source.subject.kind === 'healthCheck' ? header.source.subject.subject : header.source.subject;
        return 'environmentId' in subject && subject.environmentId === environmentId
            && (removedDomainId === undefined || subject.kind === 'domain' && subject.domainId === removedDomainId) ? { ...header, source: header.source } : null;
    };
    return runWithServerHttpBaseUrl(host.serverHttpBaseUrl, async () => {
        let cursor: string | undefined;
        const open: NonNullable<ReturnType<typeof readOpen>>[] = [];
        do {
            const page = await store.list({ kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1, ownerAccountId: accountId,
                headerFilter: header => readOpen(header) !== null, ...(cursor ? { cursor } : {}), ...(signal ? { signal } : {}) });
            open.push(...page.items.flatMap(item => readOpen(item.header) ?? []));
            cursor = page.nextCursor;
        } while (cursor);
        for (const { source, page, title } of open) {
            await store.writeNotice({ accountId, source, ...(page ? { page } : {}), title, type: 'update',
                healthPhase: 'recovered', resolved: true,
                body: removedDomainId === undefined ? 'The Environment was removed.' : 'The address was removed.', ...(signal ? { signal } : {}) });
        }
        return true;
    }).catch(error => {
        logger.warnLocalFile('[deploymentHealth] Alerts of a removed Environment or address stay open', {
            failureCause: projectActionFailureCauseV1(error, 'deployment.notice.environment_removed', { allowUnknownErrorCode: false }),
        });
        return false;
    });
}

type ServiceHealthNoticeSubject = Parameters<typeof healthAlertIdentityTupleV1>[0];
type OpenHealthNotices = NonNullable<Awaited<ReturnType<ReturnType<typeof createCredentialedAccountArtifactStore>['readOpenServiceHealthNotices']>>>;

/** Everything down is a stop, not a failing check: running again is then all there is to wait for. */
const isOnlyStopped = (aggregate: Pick<ReturnType<DeploymentHealthAggregateLeaseV1['snapshot']>, 'degraded' | 'members'>) =>
    aggregate.degraded === 0 && aggregate.members.every(member => member.evidence.every(evidence =>
        evidence.status !== 'down' || evidence.expectedDown === 'stop' || evidence.reason === 'stopped'));

const noMachineName = 'a machine without a name';

/** One sentence a person can act on; the reading's own codes stay with the service page. */
const serviceOutageText = (name: string, machine: string, { health, native }: Pick<MachineServiceRowV1, 'health' | 'native'>) =>
    health?.reason === 'stopped' ? `${name} stopped on ${machine}.`
        : native?.phase === 'running' && native.readiness === 'not_ready' ? `${name} runs on ${machine}, but its health check fails.`
            : `${name} is ${health?.status ?? 'down'} on ${machine}.`;

const serviceHealthSubjectKey = (subject: ServiceHealthNoticeSubject) =>
    JSON.stringify(healthAlertIdentityTupleV1(subject));

export type ConfiguredHealthCheckNoticeHost = Readonly<{
    credentials: StoredCredentials; serverId: string; serverHttpBaseUrl: string; machineId: string;
    readService(subject: Readonly<{ machineId: string; serviceId: string }>, signal: AbortSignal): Promise<MachineServiceRowV1 | null>;
    readEnvironment(environmentId: string, signal: AbortSignal): Promise<Pick<DeploymentEnvironmentDetailV1, 'environment' | 'content'>>;
}>;

/** The observer settled thresholds and E2 stamped this occurrence's admission.
 * C1 alone decides equal updates, private retention and notification opening. */
export function createConfiguredHealthCheckNotices(host: ConfiguredHealthCheckNoticeHost) {
    const writeCheckNotice = createCheckNoticeWriter(host);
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
        let page: ServiceHealthNoticePageV1;
        let protection: DeploymentEnvironmentDetailV1['environment']['protection'] = 'nonProduction';
        let controllerMachineId: string | null | undefined = host.machineId;
        let name: string;
        const subject = source.data.subject;
        if (subject.kind === 'environment') {
            const detail = await host.readEnvironment(subject.environmentId, input.signal);
            if (detail.environment.id !== subject.environmentId || !detail.environment.capabilities.read || !detail.content) return unavailable();
            page = { kind: 'host', page: 'environment', targetLinkId: check.binding.kind === 'domain'
                ? check.binding.targetLinkId : detail.environment.runtimeTargetLinkId,
                environment: { serverId: host.serverId, projectSourceId: detail.environment.projectSourceId,
                    environmentId: subject.environmentId } };
            protection = detail.environment.protection;
            controllerMachineId = detail.environment.controllerMachineId;
            name = await readDeploymentNoticeSubject(host, detail, input.signal);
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
        const degraded = !recovered && transition.failureStatus === 'degraded';
        const reason = recovered ? undefined : formatHealthCheckFailureSentence(transition.failureFact, transition.observedAt);
        const checkLabel = check.name?.trim() || 'check';
        const probeCoverage = transition.vantage === 'sameMachine'
            ? ' Checked from the server itself, not from outside.'
            : transition.vantage === 'outside' ? ' Checked from outside.' : '';
        const committed = await writeCheckNotice({
            source: { kind: 'host', topic: 'service_health', subject: check.binding.kind === 'domain'
                && subject.kind === 'environment'
                ? { kind: 'domain', environmentId: subject.environmentId, targetLinkId: check.binding.targetLinkId,
                    domainId: check.binding.domainId, condition: check.binding.condition }
                : { kind: 'healthCheck', subject, checkId: check.checkId } }, page,
            title: `${name}: ${checkLabel} ${recovered ? 'recovered' : degraded ? 'degraded' : 'needs attention'}`,
            body: `The check ${recovered ? 'recovered' : degraded ? 'degraded' : 'failed'}.${reason ? ` ${reason}` : ''}${probeCoverage}`,
            recovered, protection, controllerMachineId, signal: input.signal,
        }, { kind: 'available', alerts: source.data.alerts });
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
                const open = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => store.readOpenServiceHealthNotices({
                    accountId, subjects: [handle.identity], signal: joined,
                }));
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
        readReceipt(deploymentId: string, signal: AbortSignal): Promise<DeploymentReceiptDetailV1>;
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
    function openReceiptStream(iterator: AsyncIterator<DeploymentReceiptDetailV1>) {
        const done = { done: true as const, value: undefined };
        const seen: DeploymentReceiptDetailV1[] = [];
        let exhausted = false;
        let failed = false;
        const next = async (duringBoot: boolean): Promise<IteratorResult<DeploymentReceiptDetailV1>> => {
            if (exhausted) return done;
            try {
                const step = await iterator.next();
                if (step.done) {
                    exhausted = true;
                    return done;
                }
                seen.push(step.value);
                return step;
            } catch (error) {
                exhausted = true;
                failed = true;
                if (duringBoot && controller.signal.aborted) throw error;
                logger.warnLocalFile('[deploymentHealth] Retained history unavailable', {
                    failureCause: projectActionFailureCauseV1(error, 'deployment.notice.history', { allowUnknownErrorCode: false }),
                });
                return done;
            }
        };
        cleanups.push(() => {
            if (exhausted) return;
            exhausted = true;
            void iterator.return?.().catch(() => {});
        });
        return {
            receipts: {
                [Symbol.asyncIterator]: () => ({ next: () => next(true), return: async () => done }),
            },
            async readHistory() {
                while (!exhausted) await next(false);
                return failed ? [] : [...seen];
            },
        };
    }
    let sharedReceiptStream: ReturnType<typeof openReceiptStream> | undefined;
    const readLazyReceiptHistory = (environment: DeploymentEnvironmentDetailV1) => {
        const native = input.nativeWorkload;
        if (!input.recoveryReceipt || !native || environment.environment.controllerMachineId !== input.machineId) {
            return Promise.resolve<readonly DeploymentReceiptDetailV1[]>([]);
        }
        return receiptHistoryPromise ??= sharedReceiptStream?.readHistory()
            ?? readDeploymentNoticeHistory(native.receipts(environment, controller.signal));
    };
    const serviceRows = input.serviceRows ?? input.nativeWorkload?.rows;
    const readRows = () => (input.nativeWorkload?.handles ?? input.handles).flatMap(handle => {
        const row = serviceRows?.read(handle);
        return row ? [row] : [];
    });
    const recoveryChoices = async (environment: DeploymentEnvironmentDetailV1, rows: readonly MachineServiceRowV1[]) => {
        const history = await readLazyReceiptHistory(environment);
        const rollback = deploymentNoticeRollbackChoice(environment, input.recoveryReceipt, history);
        const choices: AccountNoticeRecoveryChoiceV1[] = [];
        const targetLinkId = environment.environment.runtimeTargetLinkId;
        const offered = new Set<string>();
        for (const { capabilities, deployment, generation } of rows) {
            // A notice holds three choices, and the rollback keeps its place among them.
            if (choices.length === (rollback ? 2 : 3)) break;
            if (!targetLinkId || !capabilities.restart || !deployment || !generation || offered.has(deployment.service.composeService)) continue;
            offered.add(deployment.service.composeService);
            choices.push({ actionId: 'deployments.restart',
                // One press restarts one service: with several down each button names its own.
                label: rows.length > 1 ? `Restart ${deployment.service.composeService}` : 'Restart service',
                input: { serverId: input.serverId, environmentId: deployment.service.environmentId,
                    deploymentId: deployment.deploymentId, targetLinkId, machineId: deployment.service.machineId,
                    installationId: deployment.installationId, service: deployment.service, expectedGeneration: generation } });
        }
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

    const reportAdmissionFailure = (error: unknown) => {
        if (!controller.signal.aborted) logger.warnLocalFile('[deploymentHealth] Notice admission failed', {
            failureCause: projectActionFailureCauseV1(error, 'deployment.notice.admission', { allowUnknownErrorCode: false }),
        });
    };
    const stopWaitingForServing = () => {
        releaseServingSubscription?.();
        releaseServingSubscription = undefined;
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
        let initialOpenNotices: Promise<OpenHealthNotices | null> | undefined;
        const readInitialOpenNotices = () => initialOpenNotices ??= runWithServerHttpBaseUrl(input.serverHttpBaseUrl,
            () => store.readOpenServiceHealthNotices({
                accountId, subjects: initialNoticeSubjects, signal: controller.signal,
            }));
        // One outage is one notice: the Environment's notice names the services it follows, so they write none beside it.
        const attachServices = (covered?: ReadonlySet<(typeof services)[number]['handle']>) => {
            for (const service of services) if (!covered?.has(service.handle)) attachService(service, readInitialAlertDelivery, readInitialOpenNotices);
        };
        if (health) attachHealth(health, accountId, readInitialOpenNotices);
        const native = input.nativeWorkload;
        if (!native || environment.controllerMachineId !== input.machineId) {
            if (!health) attachServices();
            return;
        }
        const stream = openReceiptStream(native.receipts(fresh, controller.signal)[Symbol.asyncIterator]());
        sharedReceiptStream = stream;
        const owned = await observeNativeWorkload({ environment: fresh,
            receipts: stream.receipts, readReceipt: id => native.readReceipt(id, controller.signal),
            signal: controller.signal, observedAtMs: Date.now(),
            ...(native.edge ? { edge: native.edge } : {}),
            local: { machineId: input.machineId, installationId: native.installationId,
                rows: native.rows,
                resolve: identity => native.handles.find(handle => handle.serverId === input.homeServerIdentityId
                    && handle.identity.composeService === identity.composeService && handle.identity.environmentId === identity.environmentId
                    && handle.identity.machineId === identity.machineId) ?? null },
        });
        if (!owned) {
            if (!health && !controller.signal.aborted) attachServices();
            return;
        }
        if (controller.signal.aborted) {
            owned.health.dispose();
            return;
        }
        health = owned.health;
        cleanups.push(() => owned.health.dispose());
        attachHealth(owned.health, accountId, readInitialOpenNotices);
        attachServices(owned.covered);
    }
    function attachHealth(health: DeploymentHealthAggregateLeaseV1, accountId: string,
        readInitialOpenNotices: () => Promise<OpenHealthNotices | null>) {
        if (!currentHealth()) return;
        const signal = AbortSignal.any([controller.signal, health.retirementSignal]);
        let initialObservation = true;
        let mayHaveOpenNotice = false;
        let onlyStopped = false;
        // Without a check nothing can say healthy again, so running ends an outage that was only a stop.
        const isRecovered = (value: ReturnType<typeof health.snapshot>) => value.authoritativeRecovery
            || onlyStopped && isDeploymentRunningWithoutCheckV1(value);
        const onAggregate = (aggregate: ReturnType<typeof health.snapshot>) => {
            const recovered = isRecovered(aggregate);
            if (initialObservation && !recovered && isDeploymentRunningWithoutCheckV1(aggregate)) {
                // It ran again before this observer: the alert left open says whether it was only a stop.
                pending = pending.catch(() => {}).then(async () => {
                    const notice = (await readInitialOpenNotices())?.get(serviceHealthSubjectKey({ kind: 'environment',
                        environmentId: aggregate.environmentId, targetLinkId: aggregate.targetLinkId ?? '', condition: 'health' }));
                    if (!notice?.environmentHealth || !isOnlyStopped(notice.environmentHealth) || !initialObservation || !currentHealth()) return;
                    onlyStopped = true;
                    onAggregate(health.snapshot());
                });
                void pending.catch(reportAdmissionFailure);
                return;
            }
            // Unknown cannot recover an earlier outage. Expected native Stop
            // retains actual down evidence without an actionable outage count.
            if (!currentHealth() || !recovered && aggregate.down === 0 && aggregate.degraded === 0) return;
            // The first known state decides about an alert left open before this observer, not a reading still unknown.
            const isInitial = initialObservation;
            initialObservation = false;
            if (!recovered) {
                mayHaveOpenNotice = true;
                onlyStopped = isOnlyStopped(aggregate);
            } else if (!isInitial && !mayHaveOpenNotice) return;
            pending = pending.catch(() => {}).then(async () => {
                if (!currentHealth()) return;
                const fresh = admittedEnvironment;
                if (!fresh || aggregate.targetLinkId === null || aggregate.environmentId !== fresh.environment.id
                    || aggregate.targetLinkId !== fresh.environment.runtimeTargetLinkId) return;
                const aggregateSubject = { kind: 'environment' as const,
                    environmentId: aggregate.environmentId, targetLinkId: aggregate.targetLinkId, condition: 'health' as const };
                if (recovered && isInitial) {
                    const openKeys = await readInitialOpenNotices();
                    if (!currentHealth()) return;
                    if (openKeys && !openKeys.has(serviceHealthSubjectKey(aggregateSubject))) return;
                }
                const [alertDelivery, labels, subjectName] = await Promise.all([
                    readAlertDelivery(), readMachineLabels(aggregate.members.map(member => member.machineId), signal),
                    readDeploymentNoticeSubject(input, fresh, signal),
                ]);
                const rows = readRows();
                const affectedRows = rows.filter(row => row.health?.expectedDown !== 'stop' && (row.health?.status === 'down' || row.health?.status === 'degraded'));
                const recovery = !recovered ? await recoveryChoices(fresh, affectedRows) : {};
                if (!currentHealth()) return;
                const serviceNames = [...new Set(affectedRows.map(row => row.deployment?.service.composeService ?? row.name))];
                const outage = aggregate.n > 1 && aggregate.down > 0 ? `${aggregate.down} of ${aggregate.n} servers down`
                    : !serviceNames.length ? 'needs attention'
                        : `${serviceNames.join(', ')} ${affectedRows.every(row => row.health?.reason === 'stopped') ? 'stopped' : 'needs attention'}`;
                let title = `${subjectName}: ${recovered ? 'services recovered' : outage}`;
                if (aggregate.edgeUnreachable) {
                    const edge = aggregate.members.find(member => member.roles.includes('edge'));
                    const edgeLabel = edge && labels.get(edge.machineId);
                    title += edgeLabel ? ` — Edge ${edgeLabel} down: app unreachable` : ' — Edge down: app unreachable';
                }
                const committed = await runWithServerHttpBaseUrl(input.serverHttpBaseUrl, () => store.writeNotice({
                    accountId, source: { kind: 'host', topic: 'service_health', subject: aggregateSubject },
                    page: { kind: 'host', page: 'environment', targetLinkId: aggregateSubject.targetLinkId,
                        environment: { serverId: input.serverId, projectSourceId: fresh.environment.projectSourceId,
                            environmentId: aggregate.environmentId } },
                    title,
                    type: !recovered && aggregate.protection === 'production' ? 'blocked' : 'update',
                    healthPhase: recovered ? 'recovered' : 'open', resolved: false,
                    environmentHealth: recovered ? { ...aggregate, authoritativeRecovery: true } : aggregate,
                    ...recovery,
                    // Without a check the evidence stays "unknown" although it runs again: a recovery says that, not the reading.
                    body: [...recovered ? [`Running again on ${[...new Set(aggregate.members.filter(member => member.roles.includes('runtime'))
                        .map(member => labels.get(member.machineId) ?? noMachineName))].join(', ')}.`]
                        : aggregate.members.flatMap(member => member.evidence.filter(evidence => evidence.status !== 'up' && evidence.expectedDown !== 'stop')
                        .flatMap(evidence => {
                            const machine = labels.get(member.machineId) ?? noMachineName;
                            if (evidence.status === 'unknown') return [`The state on ${machine} can't be read right now.`];
                            if (evidence.role === 'edge') return [`The edge ${machine} is ${evidence.status}.`];
                            const affected = affectedRows.filter(row => row.deployment?.service.machineId === member.machineId);
                            return affected.length ? affected.map(row => serviceOutageText(row.deployment?.service.composeService ?? row.name, machine, row))
                                : [evidence.reason === 'stopped' ? `A service stopped on ${machine}.` : `A service is ${evidence.status} on ${machine}.`];
                        })),
                        ...(alertDelivery?.kind === 'unavailable' ? [`Off-app alert settings are unavailable (${alertDelivery.code}).`] : []),
                    ].join(' '),
                    signal,
                }));
                if (recovered && currentHealth() && isRecovered(health.snapshot())) mayHaveOpenNotice = false;
                if (!committed.changed || !committed.healthOpening || !currentHealth()) return;
                const current = health.snapshot();
                if (recovered ? !isRecovered(current) : current.down === 0 && current.degraded === 0) return;
                if (alertDelivery?.kind === 'available') await deliver({ receipt: committed, signal,
                    controllerMachineId: fresh.environment.controllerMachineId, alerts: alertDelivery.alerts });
            });
            void pending.catch(error => {
                if (!signal.aborted) logger.warnLocalFile('[deploymentHealth] Aggregate notice write failed', {
                    failureCause: projectActionFailureCauseV1(error, 'deployment.notice.aggregate_write', { allowUnknownErrorCode: false }),
                });
            });
        };
        const observation = health.observe(onAggregate);
        const retire = () => observation.dispose();
        health.retirementSignal.addEventListener('abort', retire, { once: true });
        cleanups.push(() => { observation.dispose(); health.retirementSignal.removeEventListener('abort', retire); });
    }
    function attachService({ handle, subject }: (typeof services)[number],
        readInitialAlertDelivery: typeof readAlertDelivery,
        readInitialOpenNotices: () => Promise<OpenHealthNotices | null>) {
        const signal = AbortSignal.any([controller.signal, handle.retirementSignal]);
        const isCurrent = () => !signal.aborted && handle.isCurrent();
        if (!serviceRows) return;
        let initialObservation = true;
        let mayHaveOpenNotice = false;
        let stopped = false;
        const observe = (row: MachineServiceRowV1, readDelivery = readAlertDelivery) => {
            const { health } = row;
            // As above: a service without a check recovers from a stop by running again.
            const runsAgain = stopped && isDeploymentServiceRunningWithoutCheckV1(health?.status, health?.reason);
            if (!isCurrent() || !health || health.status === 'unknown' && !runsAgain || health.expectedDown === 'stop') return;
            // As above: a service that starts unread still closes the alert it left open.
            const isInitial = initialObservation;
            initialObservation = false;
            const recovered = runsAgain || health.status === 'up';
            stopped = !recovered && health.reason === 'stopped';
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
                const [alertDelivery, labels, recovery, subjectName] = await Promise.all([
                    readDelivery(),
                    readMachineLabels([subject.machineId], signal),
                    !recovered ? recoveryChoices(fresh, [row]) : Promise.resolve({}),
                    readDeploymentNoticeSubject(input, fresh, signal),
                ]);
                if (!isObservationCurrent()) return;
                const committed = await runWithServerHttpBaseUrl(input.serverHttpBaseUrl, () => store.writeNotice({
                    accountId, source: { kind: 'host', topic: 'service_health', subject },
                    page: { kind: 'host', page: 'machine_service', service: subject,
                        machine: { serverId: input.serverId, machineId: subject.machineId },
                        environment: { serverId: input.serverId, projectSourceId: fresh.environment.projectSourceId,
                            environmentId: subject.environmentId } },
                    title: `${subjectName}: ${subject.composeService} ${recovered ? 'recovered' : health.reason === 'stopped' ? 'stopped' : 'needs attention'}`,
                    type: !recovered && fresh.environment.protection === 'production' ? 'blocked' : 'update',
                    healthPhase: recovered ? 'recovered' : 'open', resolved: false,
                    ...recovery,
                    body: [recovered ? `${subject.composeService} runs again on ${labels.get(subject.machineId) ?? noMachineName}.`
                        : serviceOutageText(subject.composeService, labels.get(subject.machineId) ?? noMachineName, row),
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
        observe(serviceRows.read(handle), readInitialAlertDelivery);
        const retire = () => observation.dispose();
        handle.retirementSignal.addEventListener('abort', retire, { once: true });
        cleanups.push(() => { observation.dispose(); handle.retirementSignal.removeEventListener('abort', retire); });
    }
    if (services.length > 0 || currentHealth() || input.nativeWorkload) {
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
