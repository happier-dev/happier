import { logger } from '@/ui/logger';
import { createActionExecuteFailureError, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { settleDeploymentCleanup } from '@/deployments/settleDeploymentCleanup';
import type { EnvironmentServiceRecoveryRow } from '@/plugins/runtime/invocation/services/environmentServiceRecovery';
import { DeploymentEnvironmentGetResultV1Schema, DeploymentEnvironmentListResultV1Schema, DeploymentReceiptGetResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions';
import { getDeploymentTargetLinkCustodyLineageV1, type DeploymentReceiptDetailV1 } from '@happier-dev/deployments/contracts/v1';
import { createDeploymentMemberVersionProjectionV1 } from '@happier-dev/deployments';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { MachineTerminalAccountReadRuntime } from '@/api/machine/rpcHandlers.terminal';
import { createCliDeploymentActionDeps } from '../../createCliDeploymentActionDeps';
import { openDeploymentReceiptForHost, openSettledDeploymentReceiptPageForHost, readDeploymentReceiptForHost,
    readOwnServerDeploymentReceiptHistoryForHost } from '../../readReceiptForHost';
import { restoreOwnServerDeploymentServices, type RestoreOwnServerDeploymentServicesInput } from './restoreOwnServerDeploymentServices';
import { observeInterruptedOwnServerDeployment } from './observeInterruptedOwnServerDeployment';
import { createDaemonDeploymentActionDeps } from '../../createDaemonDeploymentActionDeps';
import { createOwnServerDeploymentRuntimeForHost, type OwnServerDeploymentRuntimeHostInput } from './ownServerDeploymentHostRuntime';
import { restorePrivateServiceReferencesForHost } from './privateServiceReferenceRecovery';
import { tryAcquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import { decodeBase64 } from '@/api/encryption';
import { resolveOwnServerDeploymentIdentityForHost } from './paths';
import { configuration } from '@/configuration';
import type { createManagedServicesOwner } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { attachDeploymentServiceHealthNotices, type DeploymentServiceHealthNoticeInput } from '../../deploymentServiceHealthNotices';

const refuse = (code: string, stage = 'service.restoration'): never => { throw Object.assign(createActionExecuteFailureError({ ok: false, errorCode: code, error: code }), { stage }); };

/** Finite installed-Account inventory on first service use. The managed-services
 * owner owns dedupe and native observation custody, including failed attempts. */
export async function restoreOwnServerServicesForHost(input: Readonly<{
    serverId: string;
    machineId: string;
    environmentId?: string;
    installationId: string;
    owner: RestoreOwnServerDeploymentServicesInput['owner'] & Pick<ReturnType<typeof createManagedServicesOwner>, 'machineServiceRows'>;
    signal: AbortSignal;
    isCurrent(): boolean;
    resolveRuntime(signal: AbortSignal): Promise<MachineTerminalAccountReadRuntime | null>;
    readOperation?(operationId: string, context: ActionExecutorContext): Promise<ActionOperationSnapshotV1 | null>;
    acquireServiceExportForward?: OwnServerDeploymentRuntimeHostInput['acquireServiceExportForward'];
    readTelemetryCollectorEndpoint?: RestoreOwnServerDeploymentServicesInput['readTelemetryCollectorEndpoint'];
    readHealthAlertSource?: DeploymentServiceHealthNoticeInput['readHealthAlertSource'];
    currentDomainEdgeObservation?: NonNullable<DeploymentServiceHealthNoticeInput['nativeWorkload']>['edge'];
}>): Promise<readonly EnvironmentServiceRecoveryRow[]> {
    input.signal.throwIfAborted();
    const runtime = await input.resolveRuntime(input.signal);
    if (!runtime || runtime.machineId !== input.machineId || !input.isCurrent()
        || runtime.isCurrent && !await runtime.isCurrent()) return refuse('admission_unavailable', 'service.account.admission');
    const context: ActionExecutorContext = { signal: input.signal };
    const assertCurrent = async () => {
        input.signal.throwIfAborted();
        if (!input.isCurrent()) refuse('admission_unavailable');
    };
    const headers = async () => ({ ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
        Authorization: `Bearer ${runtime.credentials.token}` });
    const artifacts = createCredentialedAccountArtifactStore(runtime.credentials);
    const { deploymentAction } = createCliDeploymentActionDeps({ serverHttpBaseUrl: runtime.serverHttpBaseUrl,
        admitAccount: async serverId => {
            await assertCurrent();
            return serverId === input.serverId ? null
                : { ok: false as const, errorCode: 'server_scope_mismatch', error: 'server_scope_mismatch' };
        },
        resolveRequestHeaders: headers,
        dispatchReceipt: async () => ({ ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' }),
    });
    const artifactReadOptions = (signal: AbortSignal) => ({ signal, prepareRecipients: false,
        includeSharedAudience: false, authorizationHeaders: headers });
    const open = (artifactId: string, signal = input.signal) => runWithServerHttpBaseUrl(runtime.serverHttpBaseUrl,
        () => artifacts.read(artifactId, artifactReadOptions(signal)));
    const receiptHost = {
        open: (id: string, request: ActionExecutorContext) => open(id, request.signal), assertCurrent,
        async readMetadata(request: Readonly<{ environmentId: string; deploymentId: string; context: ActionExecutorContext }>) {
            const result = DeploymentReceiptGetResultV1Schema.parse(await deploymentAction!('deployments.receipts.get',
                { serverId: input.serverId, environmentId: request.environmentId, deploymentId: request.deploymentId }, request.context));
            return result.ok ? result : refuse(result.error);
        },
    };
    const acquirePluginRuntimeRegistryLease = async () => {
        const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
        return lease ?? refuse('service_unavailable');
    };
    const host = { credentials: runtime.credentials, serverId: input.serverId,
        serverHttpBaseUrl: runtime.serverHttpBaseUrl, machineId: input.machineId,
        readOperation: input.readOperation,
        resolveRequesterIdentity: async () => ({ kind: 'unknown' as const, reason: 'requester_authority_unavailable' as const }),
        acquirePluginRuntimeRegistryLease, acquireServiceExportForward: input.acquireServiceExportForward };
    const dependencies = createDaemonDeploymentActionDeps({ ...host, runtime: createOwnServerDeploymentRuntimeForHost(host) });
    const failures: EnvironmentServiceRecoveryRow[] = [];
    const settlementFailures: unknown[] = [];
    let cursor: string | undefined;
    do {
        const page = DeploymentEnvironmentListResultV1Schema.parse(await deploymentAction!('deployments.environments.list',
            { serverId: input.serverId, machineId: input.machineId,
                ...(input.environmentId === undefined ? {} : { environmentIds: [input.environmentId] }),
                ...(cursor ? { cursor } : {}) }, context));
        if (!page.ok) return refuse(page.error);
        // An older/incomplete inventory cannot establish that there is nothing
        // to restore. Leave the owner's attempt retryable on the next use.
        const { runtimeTargetLinks } = page;
        if (!runtimeTargetLinks || page.coverage === 'partial') return refuse('admission_unavailable', 'service.environment_inventory');
        const restored = await Promise.allSettled(page.items.map(async environment => {
            const selected = runtimeTargetLinks.find(link => link.id === environment.runtimeTargetLinkId
                && link.environmentId === environment.id && link.targetKind === 'ownServer'
                && link.members.some(member => member.machineId === input.machineId
                    && member.installationId === input.installationId && member.state === 'active'));
            if (!selected) return [];
            const detail = DeploymentEnvironmentGetResultV1Schema.parse(await deploymentAction!('deployments.environments.get',
                { serverId: input.serverId, environmentId: environment.id }, context));
            if (!detail.ok) return refuse(detail.error);
            const links = detail.targetLinks;
            const link = links.find(value => value.id === detail.environment.runtimeTargetLinkId);
            if (!link || link.targetKind !== 'ownServer'
                || !link.members.some(member => member.machineId === input.machineId
                    && member.installationId === input.installationId && member.state === 'active')) return [];
            const readReceipt = (deploymentId: string) => readDeploymentReceiptForHost({ environmentId: environment.id,
                deploymentId, context }, receiptHost);
            const projection = createDeploymentMemberVersionProjectionV1(link, links);
            const opened = new Map<string, DeploymentReceiptDetailV1>();
            const receiptHistory = (signal: AbortSignal, settledBatchSize?: number) => readOwnServerDeploymentReceiptHistoryForHost({ environmentId: environment.id,
                lineage: getDeploymentTargetLinkCustodyLineageV1(link, links),
                ...(settledBatchSize !== undefined ? { settledBatchSize } : {}),
                readPage: next => deploymentAction!('deployments.receipts.list', { serverId: input.serverId,
                    environmentId: environment.id, attemptsOnly: true, ...(next ? { cursor: next } : {}) }, { signal }),
                readCurrent: deploymentId => readDeploymentReceiptForHost({ environmentId: environment.id,
                    deploymentId, context: { signal } }, receiptHost),
                open: deployment => openDeploymentReceiptForHost(deployment, { signal }, receiptHost),
                openSettledPage: deployments => openSettledDeploymentReceiptPageForHost(deployments, { signal }, {
                    assertCurrent,
                    openMany: ids => runWithServerHttpBaseUrl(runtime.serverHttpBaseUrl,
                        () => artifacts.readArtifactContents(ids, { signal, authorizationHeaders: headers })),
                }),
            });
            for await (const receipt of receiptHistory(input.signal, 4)) {
                let observed: DeploymentReceiptDetailV1 = receipt;
                if (opened.size === 0 && input.readOperation) {
                    try {
                        await assertCurrent();
                        const settled = await dependencies.settleInterruptedReceiptOnRestore(receipt, {
                            accountId: runtime.accountId, installationId: input.installationId, context,
                            observeNative: (deployment, content, markUnconfirmed) => observeInterruptedOwnServerDeployment({
                                ...input, deployment, content, link, markUnconfirmed,
                            }),
                        });
                        if (settled?.ok) observed = { ...receipt, content: settled.content, deployment: {
                            ...receipt.deployment, state: settled.state, revision: settled.deploymentRevision } };
                        else if (settled) settlementFailures.push(createActionExecuteFailureError(settled));
                    } catch (error) { settlementFailures.push(error); }
                }
                opened.set(receipt.deployment.id, observed);
                const complete = projection.addReceipt(observed);
                if (complete || projection.getVersions()[input.machineId]?.deploymentId != null) break;
            }
            const version = projection.getVersions()[input.machineId];
            if (!version?.deploymentId || version.uncertain) return [];
            const receipt = opened.get(version.deploymentId) ?? await readReceipt(version.deploymentId);
            return await restoreOwnServerDeploymentServices({ ...input, receipt, targetLink: link, targetLinks: links, readReceipt,
                observeServices({ handles, homeServerIdentityId }) {
                    attachDeploymentServiceHealthNotices({ ...host, homeServerIdentityId,
                        environment: detail, handles, recoveryReceipt: receipt, serviceRows: input.owner.machineServiceRows,
                        readHealthAlertSource: input.readHealthAlertSource,
                        readEnvironment: signal => dependencies.readDeploymentEnvironment({ environmentId: environment.id, context: { signal } }),
                        nativeWorkload: { installationId: input.installationId, handles, rows: input.owner.machineServiceRows,
                            ...(input.currentDomainEdgeObservation ? { edge: input.currentDomainEdgeObservation } : {}),
                            receipts: (_environment, signal) => receiptHistory(signal),
                            readReceipt: async (deploymentId, signal) => deploymentId === receipt.deployment.id
                                ? receipt : opened.get(deploymentId) ?? await readDeploymentReceiptForHost({
                                    environmentId: environment.id, deploymentId, context: { signal },
                                }, receiptHost) },
                    });
                    void (async () => {
                        const [{ restoreOwnServerTemporaryDomainsForHost }, { readEnvironmentDomainsForHost }] = await Promise.all([
                            import('./ownServerTemporaryDomainRoutes'), import('./ownServerDomainActions')]);
                        await restoreOwnServerTemporaryDomainsForHost({ acquirePluginRuntimeRegistryLease, signal: input.signal }, {
                            serverId: homeServerIdentityId, environmentId: environment.id, environmentOwner: environment.owner,
                            machineId: input.machineId, installationId: input.installationId,
                            domains: readEnvironmentDomainsForHost(environment.id, context, { serverId: input.serverId, storage: deploymentAction! }), open });
                    })().catch(error => {
                        if (!input.signal.aborted) logger.warnLocalFile('[Deployment] Private addresses are not served again', {
                            failureCause: projectActionFailureCauseV1(error, 'deployment.temporary_domain.restore', { allowUnknownErrorCode: false }) });
                    });
                },
                async restoreServiceReferences({ docker, engine, onFailure }) {
                    const addresses = receipt.content.ownServer?.referenceAddresses ?? [];
                    if (!addresses.some(address => address.route?.kind === 'iroh' || address.route?.kind === 'local')) return;
                    const identity = readInstallationIdentityIfExistsSync();
                    if (!identity || identity.installationId !== input.installationId) return refuse('admission_unavailable');
                    const lease = await acquirePluginRuntimeRegistryLease();
                    try {
                        const { homeServerIdentityId } = await resolveOwnServerDeploymentIdentityForHost({ happierHomeDir: configuration.happyHomeDir,
                            serverId: input.serverId, environmentId: environment.id });
                        const restored = await restorePrivateServiceReferencesForHost({ environmentId: environment.id,
                            referenceAddresses: addresses, host, context, signal: input.signal, owner: lease.registry.projectManagedServices,
                            homeServerIdentityId, installationId: input.installationId, privateKey: decodeBase64(identity.privateKey, 'base64url'),
                            readEnvironment: dependencies.readDeploymentEnvironment, docker, engine, onFailure });
                        return { hasApplied: restored.hasApplied, async close() { try { await restored.close(); } finally { await settleDeploymentCleanup('plugin_runtime_registry_lease', () => lease.release(), 'deployment.service_restoration.cleanup'); } } };
                    } catch (error) { await settleDeploymentCleanup('plugin_runtime_registry_lease', () => lease.release(), 'deployment.service_restoration.cleanup'); throw error; }
                } });
        }));
        for (const result of restored) {
            if (result.status === 'rejected') throw result.reason;
            failures.push(...result.value);
        }
        cursor = page.nextCursor ?? undefined;
    } while (cursor);
    await assertCurrent();
    if (settlementFailures.length > 0) throw settlementFailures[0];
    return failures;
}
