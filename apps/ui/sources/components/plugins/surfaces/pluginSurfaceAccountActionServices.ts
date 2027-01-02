import { INTERNAL_TASK_EDIT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { PluginError, type JsonValue, type PluginContributionRef } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext, AdmittedTargetedOperationExecutionHandle, AdmittedTargetedOperationExecutionOptions, ActionExecutionOptions } from '@happier-dev/plugin-sdk/actions';
import type { TargetedContributionManifestDeclaration } from '@happier-dev/cli-common/plugins/registration';
import { createTargetedContributionsService, projectAdmittedTargetedContributionSnapshot, requireAdmittedTargetedOperationExecutionBinding, resolveAdmittedTargetedOperationInput, validateTargetedOperationInput, validateTargetedOperationResult } from '@happier-dev/cli-common/plugins/registration';
import { createPluginActionHandlerNotStartedError } from '@happier-dev/cli-common/plugins/registration/actionHandlerInvocation';
import { createHomeMediaService } from '@happier-dev/cli-common/plugins/registration';
import { createPluginSurfaceDesignBuildsService } from './pluginSurfaceDesignBuildsService';
import { readHeldAccountSettings } from '@/sync/domains/settings/actionsSettings';
import { getCachedServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { createPluginUiAccountStorageScope } from '@/sync/api/plugins/data/pluginUiDataClient';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import { createUiAccountActionSettingsService } from '@/sync/domains/plugins/settings/accountActionSettings';
import { resolveCachedPointTargetedContribution } from './accountTargetedContributionSnapshot';
import { createPluginSurfaceTargetedDeclarationSource } from './pluginSurfaceTargetedDeclarations';
import { observePluginSurfaceActionRead } from './pluginSurfaceActionReadObservation';
import type { DispatchPluginSurfaceActionInput } from './pluginSurfaceActionDispatch';
import type { PluginSourceCustodyV1 } from '@happier-dev/protocol/plugins/runtime/sourceCustody';
import type { ReviewedDatabaseLoginShare } from './reviewedDatabaseLoginShare';
import type { ReviewedDatabaseReadOnlyShare } from './reviewedDatabaseReadOnlyShare';
import { createPluginSurfaceAccountNetworkServices } from './pluginSurfaceAccountNetworkServices';
import { createUiConnectedAccountActionServices } from '@/sync/ops/connectedAccounts/connectedAccountActionServices';
import type { ConnectedAccountInvocationPurposeBinding } from '@happier-dev/cli-common/connectedAccounts';
import type { ManagedBootstrapCredentialInvocationBinding } from '@happier-dev/protocol/actions/executor/types';
import { createManagedBootstrapCredentialByteService, createManagedNativeObservationWait } from '@happier-dev/cli-common/machines/managed';
import { createUiCloudSocialScheduleBroker } from '@/sync/ops/actions/socialScheduleBroker';
import { captureActionAccountTransport } from '@/sync/ops/actions/actionAccountContext';
import { observeHostedAnalyticsChanges } from '@/sync/api/deployments/observeHostedAnalyticsChanges';
import { DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { HostedAnalyticsSourceAddressV1Schema } from '@happier-dev/protocol/deployments/hostedAnalyticsQueryV1';
import { growthPlacementAdmissionRefusalSchema, growthPlacementRecordSchema, growthPlacementResultSchema, growthPlacementWriteResultSchema,
    growthSiteEraseResultSchema, growthSiteRowsCountSchema, growthSiteRowsPageSchema, growthSpeedRefusalAnswerSchema, growthSpeedResultAnswerSchema } from '@happier-dev/protocol/growth/growthPlacementV1';

const declarationRowsByKeyCache = new WeakMap<
    readonly TargetedContributionManifestDeclaration[],
    Map<string, TargetedContributionManifestDeclaration>
>();

function readDeclarationRowsByKey(
    declarations: readonly TargetedContributionManifestDeclaration[],
): Map<string, TargetedContributionManifestDeclaration> {
    let rowsByKey = declarationRowsByKeyCache.get(declarations);
    if (!rowsByKey) {
        rowsByKey = new Map();
        for (let i = 0; i < declarations.length; i += 1) {
            const row = declarations[i]!;
            const key = `${row.manifest.id}\u0000${row.occurrenceId}`;
            if (!rowsByKey.has(key)) rowsByKey.set(key, row);
        }
        declarationRowsByKeyCache.set(declarations, rowsByKey);
    }
    return rowsByKey;
}

/** Physical UI services over the existing Account Data, Action and admission owners. */
export function createPluginSurfaceAccountActionServices(input: Readonly<{
    pluginId: string;
    surface: NonNullable<DispatchPluginSurfaceActionInput['invocationSurface']>;
    actionId?: string;
    actionInput?: unknown;
    sessionId?: string;
    reviewedDatabaseLoginShare?: ReviewedDatabaseLoginShare;
    reviewedDatabaseReadOnlyShare?: ReviewedDatabaseReadOnlyShare;
    socialSchedulePress?: true;
    presentDesignPicturePress?: true;
    admittedDesignBuildSaveSessionId?: string;
    connectedAccountPurposeBinding?: ConnectedAccountInvocationPurposeBinding;
    managedBootstrapCredential?: ManagedBootstrapCredentialInvocationBinding;
    occurrenceId: string;
    /** Client contributions may carry a materialization instead of durable source custody. */
    sourceCustody?: PluginSourceCustodyV1;
    accountLifetime: ActiveServerAccountScopeLifetime;
    signal: AbortSignal;
    taskEditSettlementSignal?: AbortSignal;
    retireReadObservation?(): void;
    onReadWatchResult?(failure: string | null): void;
    machine?: Readonly<{ machineId: string; serverId?: string | null }>;
    resolveMachine?(): Promise<Readonly<{ machineId: string; serverId?: string | null }> | undefined>;
    isMachineAvailable?(): boolean;
    isCurrent(): boolean;
    execute(action: string | PluginContributionRef, value: JsonValue, options: Readonly<{
        signal: AbortSignal;
        expectedContributorOccurrenceId?: string;
        requiredReadOnly?: true;
        readObservation?: DispatchPluginSurfaceActionInput['readObservation'];
        sessionAddress?: ActionExecutionOptions['sessionAddress'];
        machineId?: ActionExecutionOptions['machineId'];
        artifactBinaryTransfer?: ActionExecutionOptions['artifactBinaryTransfer'];
        captureSessionAutomaticFixRounds?: ActionExecutionOptions['captureSessionAutomaticFixRounds'];
        cloudSocialPost?: ActionExecutionOptions['cloudSocialPost'];
        machineAvailability?: ActionExecutionOptions['machineAvailability'];
        admittedTaskStart?: ActionExecutionOptions['admittedTaskStart'];
        sessionStartBaseProvenance?: ActionExecutionOptions['sessionStartBaseProvenance'];
        isCurrent(): boolean;
    }>): Promise<JsonValue>;
}>): {
    services: PluginAccountActionContext['services'];
    signal: AbortSignal;
    redactDiagnosticText(value: string): string;
    snapshotRedactor(): (value: string) => string;
    dispose(): Promise<void>;
} {
    const lifecycle = new AbortController();
    const invocation = mergeAbortSignals([input.signal, lifecycle.signal]);
    const availability = readPluginAccountAvailability(input.accountLifetime.scope);
    const isOccurrenceCurrent = () => input.isCurrent() && input.accountLifetime.isCurrent();
    const isCurrent = () => !invocation.signal.aborted && isOccurrenceCurrent();
    const assertCurrent = () => {
        if (!isCurrent()) throw new PluginError({ code: 'plugin_action_generation_retired' });
    };
    const declarationSource = createPluginSurfaceTargetedDeclarationSource({ ...input, signal: invocation.signal, isCurrent });
    const declarations = declarationSource.readDeclarations;
    const readCurrentDeclarations = declarationSource.readCurrentDeclarations;
    const targetedContributions = createTargetedContributionsService({
        subscribeToCatalogChanges: declarationSource.subscribe,
        async readAdmittedSnapshot({ pluginId, point, signal }) {
            const { declarations, unavailablePlugins } = await readCurrentDeclarations(signal);
            const admitted = resolveCachedPointTargetedContribution(declarations, {
                targetPluginId: pluginId,
                pointId: point.id,
                protocol: point.protocol,
            }, unavailablePlugins);
            if (!admitted) {
                throw new PluginError({
                    code: 'plugin_targeted_contributions_unavailable',
                    message: 'Targeted contribution snapshot is unavailable',
                });
            }
            if (admitted.contributions.length === 0) {
                let targetRow: (typeof declarations)[number] | undefined;
                for (let i = 0; i < declarations.length; i += 1) {
                    const row = declarations[i]!;
                    if (row.manifest.id === admitted.target.pluginId && row.occurrenceId === admitted.target.occurrenceId) {
                        targetRow = row;
                        break;
                    }
                }
                return projectAdmittedTargetedContributionSnapshot(
                    point,
                    admitted,
                    (id, occurrenceId) => (id === admitted.target.pluginId && occurrenceId === admitted.target.occurrenceId
                        ? targetRow?.sourceCustody ?? null
                        : null),
                    targetRow?.targetSourceCustody,
                );
            }
            const rowsByKey = readDeclarationRowsByKey(declarations);
            const targetRow = rowsByKey.get(`${admitted.target.pluginId}\u0000${admitted.target.occurrenceId}`);
            return projectAdmittedTargetedContributionSnapshot(
                point,
                admitted,
                (id, occurrenceId) => rowsByKey.get(`${id}\u0000${occurrenceId}`)?.sourceCustody ?? null,
                targetRow?.targetSourceCustody,
            );
        },
    }).bind({ pluginId: input.pluginId, signal: invocation.signal, isCurrent });

    const execute: PluginAccountActionContext['services']['actions']['execute'] = (async (
        action: string | PluginContributionRef, value: JsonValue, options?: ActionExecutionOptions,
    ) => {
        // Copy can settle a known outcome using the live Account scope after Stop.
        const taskCopyEdit = action === INTERNAL_TASK_EDIT_ACTION_ID_V1 && input.signal.aborted
            ? readRecord(readRecord(value).trackerCopy).kind : undefined;
        const settlementSignal = options?.signal === undefined && (taskCopyEdit === 'refused' || taskCopyEdit === 'bind')
            ? input.taskEditSettlementSignal : undefined;
        if (settlementSignal) {
            const isSettlementCurrent = () => !lifecycle.signal.aborted && !settlementSignal.aborted && isOccurrenceCurrent();
            if (!isSettlementCurrent()) throw new PluginError({ code: 'plugin_action_generation_retired' });
            return await input.execute(action, value, { signal: settlementSignal, isCurrent: isSettlementCurrent });
        }
        assertCurrent();
        const sourceCancellation = new AbortController();
        const sourceRetirement = options?.sessionAddress === undefined ? undefined
            : input.accountLifetime.onRetire(() => sourceCancellation.abort());
        const cancellation = mergeAbortSignals([invocation.signal, options?.signal,
            ...(sourceRetirement ? [sourceCancellation.signal] : [])]);
        try { return await input.execute(action, value, { signal: cancellation.signal, isCurrent,
            admittedTaskStart: options?.admittedTaskStart,
            sessionStartBaseProvenance: options?.sessionStartBaseProvenance,
            machineAvailability: options?.machineAvailability,
            ...(options?.machineId === undefined ? {} : { machineId: options.machineId }),
            ...(options?.artifactBinaryTransfer ? { artifactBinaryTransfer: options.artifactBinaryTransfer } : {}),
            ...(options?.captureSessionAutomaticFixRounds
                ? { captureSessionAutomaticFixRounds: options.captureSessionAutomaticFixRounds } : {}),
            ...(options?.cloudSocialPost ? { cloudSocialPost: options.cloudSocialPost } : {}),
            ...(options?.sessionAddress === undefined ? {} : { sessionAddress: options.sessionAddress }) }); }
        finally { sourceRetirement?.dispose(); cancellation.dispose(); }
    }) as PluginAccountActionContext['services']['actions']['execute'];

    const observe: PluginAccountActionContext['services']['actions']['observe'] = async (
        action, value, invalidate, options,
    ) => {
        assertCurrent();
        // Account Actions have no Machine origin, and this in-process dispatcher
        // cannot enforce Machine placement pins. Never erase an author precondition.
        if (options?.expectedExecutionOrigin !== undefined || options?.expectedExecutionRouting !== undefined) {
            throw new PluginError({ code: 'plugin_action_read_observation_unavailable',
                message: 'Pinned Machine Action observation is unavailable in this Account runtime' });
        }
        const cancellation = mergeAbortSignals([invocation.signal, options?.signal]);
        try {
            const subscription = await observePluginSurfaceActionRead({
                signal: cancellation.signal, isCurrent, invalidate,
                ...(input.retireReadObservation ? { retire: input.retireReadObservation } : {}),
                ...(input.onReadWatchResult ? { watchResult: input.onReadWatchResult } : {}),
                async invoke(observation, signal) {
                    if (action === DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1) {
                        const source = HostedAnalyticsSourceAddressV1Schema.parse(value);
                        observation.accept({ dispose: observeHostedAnalyticsChanges({
                            ...source, lifetime: input.accountLifetime, signal,
                        }, observation.invalidate, observation.watchResult) });
                        return null;
                    }
                    return input.execute(action, value, {
                        signal, isCurrent, requiredReadOnly: true, readObservation: observation,
                        machineAvailability: options?.machineAvailability,
                        ...(options?.machineId === undefined ? {} : { machineId: options.machineId }),
                    });
                },
            });
            return Object.freeze({ dispose() {
                try { return subscription.dispose(); } finally { cancellation.dispose(); }
            } });
        } catch (error) { cancellation.dispose(); throw error; }
    };

    const prepareAdmittedTargetedOperation = async <TInput extends JsonValue, TResult extends JsonValue | void>(
        operation: AdmittedTargetedOperationExecutionHandle<TInput, TResult>, value: TInput,
        options: AdmittedTargetedOperationExecutionOptions | undefined, signal: AbortSignal,
    ) => {
        const seed = { plugin: { id: input.pluginId }, occurrenceId: input.occurrenceId, sourceCustody: input.sourceCustody };
        const requireCurrent = (currentDeclarations = declarations()) => {
            assertCurrent();
            if (signal.aborted) throw new PluginError({ code: 'plugin_action_aborted' });
            return requireAdmittedTargetedOperationExecutionBinding(operation, seed, currentDeclarations);
        };
        const { declarations: currentDeclarations } = await readCurrentDeclarations(signal);
        const binding = requireCurrent(currentDeclarations);
        const selected = await resolveAdmittedTargetedOperationInput({ seed, binding, input: value,
            expectedSelectedConnectedAccountRef: options?.expectedSelectedConnectedAccountRef,
            selectedActionInputClaimed: { current: false }, signal, assertCurrent: requireCurrent });
        const parsed = validateTargetedOperationInput(binding.targetProtocol, selected);
        if (!parsed.ok) throw createPluginActionHandlerNotStartedError({ code: parsed.result.errorCode, message: parsed.result.error });
        return { binding, currentDeclarations, value: parsed.value as JsonValue,
            isCurrent() { try { requireCurrent(); return true; } catch { return false; } } };
    };

    const executeAdmittedTargetedOperation = async <TInput extends JsonValue, TResult extends JsonValue | void>(
        operation: AdmittedTargetedOperationExecutionHandle<TInput, TResult>, value: TInput,
        options?: AdmittedTargetedOperationExecutionOptions,
    ): Promise<TResult> => {
        assertCurrent();
        const cancellation = mergeAbortSignals([invocation.signal, options?.signal]);
        try {
            const admitted = await prepareAdmittedTargetedOperation(operation, value, options, cancellation.signal);
            const declaration = admitted.currentDeclarations.find(row => row.manifest.id === admitted.binding.action.pluginId
                && row.occurrenceId === admitted.binding.contributorOccurrenceId)?.manifest.contributes.actions
                .find(action => action.id === admitted.binding.action.localId)?.sessionTarget;
            const result = await input.execute(admitted.binding.action, admitted.value, {
                signal: cancellation.signal, expectedContributorOccurrenceId: admitted.binding.contributorOccurrenceId,
                machineAvailability: options?.machineAvailability,
                isCurrent: admitted.isCurrent,
            });
            const accepted = validateTargetedOperationResult(admitted.binding.targetProtocol, result, {
                declaration, input: admitted.value,
            });
            if (!accepted.ok) throw new PluginError({ code: accepted.result.errorCode, message: accepted.result.error });
            // The handle's result schema describes the authored part of a Session read set.
            return accepted.value as TResult;
        } finally { cancellation.dispose(); }
    };

    const observeAdmittedTargetedOperation: PluginAccountActionContext['services']['actions']['observeAdmittedTargetedOperation'] = async (
        operation, value, invalidate, options,
    ) => {
        assertCurrent();
        const cancellation = mergeAbortSignals([invocation.signal, options?.signal]);
        try {
            const subscription = await observePluginSurfaceActionRead({
                signal: cancellation.signal, isCurrent, invalidate,
                ...(input.retireReadObservation ? { retire: input.retireReadObservation } : {}),
                async invoke(observation, signal) {
                    const admitted = await prepareAdmittedTargetedOperation(operation, value, options, signal);
                    return await input.execute(admitted.binding.action, admitted.value, {
                        signal, expectedContributorOccurrenceId: admitted.binding.contributorOccurrenceId,
                        requiredReadOnly: true, readObservation: observation,
                        machineAvailability: options?.machineAvailability,
                        isCurrent: admitted.isCurrent,
                    });
                },
            });
            return Object.freeze({ dispose() {
                try { return subscription.dispose(); } finally { cancellation.dispose(); }
            } });
        } catch (error) { cancellation.dispose(); throw error; }
    };

    const managedRole = input.connectedAccountPurposeBinding?.managedOperation?.role;
    const network = createPluginSurfaceAccountNetworkServices({ pluginId: input.pluginId, accountLifetime: input.accountLifetime,
        signal: invocation.signal, isCurrent,
        ...(managedRole === 'check' || managedRole === 'options' ? { actionSideEffectClass: 'read' } : {}),
        reviewedDatabaseLoginShare: input.reviewedDatabaseLoginShare,
        reviewedDatabaseReadOnlyShare: input.reviewedDatabaseReadOnlyShare,
        connectedAccounts: () => connectedAccounts });
    let connectedAccounts: PluginAccountActionContext['services']['connectedAccounts'];
    try {
        connectedAccounts = createUiConnectedAccountActionServices({ ...input, signal: invocation.signal, isCurrent,
            registerRawForRedaction: network.registerRawForRedaction });
    } catch (error) {
        network.dispose(); invocation.dispose();
        throw error;
    }
    const credentialCleanups: Readonly<{ dispose(): Promise<void> }>[] = [];
    const unavailableCredential = () => new PluginError({ code: 'plugin_service_unavailable', message: 'The admitted bootstrap credential is unavailable' });
    const byteService = createManagedBootstrapCredentialByteService({ binding: input.managedBootstrapCredential,
        signal: invocation.signal, isCurrent, unavailable: unavailableCredential,
        registerRawForRedaction: network.registerRawForRedaction,
        retainCleanup(cleanup) {
            if (invocation.signal.aborted) throw unavailableCredential();
            credentialCleanups.push(cleanup);
        },
    });
    const waitForNativeObservation = createManagedNativeObservationWait(invocation.signal);
    async function postGrowthSite(siteId: string, path: string, body: unknown, signal: AbortSignal): Promise<unknown> {
        assertCurrent();
        const transport = await captureActionAccountTransport(input.accountLifetime.scope, signal);
        try {
            const response = await transport.request(`/v1/growth/sites/${encodeURIComponent(siteId)}${path}`,
                { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' }, signal }, { includeAuth: true });
            if (response.status === 403 && path === '/placement') {
                const refusal = growthPlacementAdmissionRefusalSchema.safeParse(await response.json());
                assertCurrent();
                if (refusal.success) throw new PluginError({ code: refusal.data.error });
            }
            if (response.status === 404 && path.startsWith('/placement')) throw new PluginError({ code: 'machine_not_found' });
            if (response.status !== 200 && response.status !== 409) throw new PluginError({ code: 'growth_placement_unavailable' });
            const result: unknown = await response.json();
            assertCurrent();
            return result;
        } catch (error) {
            if (error instanceof PluginError) throw error;
            throw new PluginError({ code: 'growth_placement_unavailable' });
        } finally { transport.dispose(); }
    }
    const growthPlacement: NonNullable<PluginAccountActionContext['services']['growthPlacement']> = {
        async read(siteId, options) {
            assertCurrent();
            const transport = await captureActionAccountTransport(input.accountLifetime.scope, options?.signal ?? invocation.signal);
            try {
                const response = await transport.request(`/v1/growth/sites/${encodeURIComponent(siteId)}/placement`,
                    { signal: options?.signal ?? invocation.signal }, { includeAuth: true });
                if (!response.ok) throw new PluginError({ code: 'growth_placement_unavailable' });
                const body: unknown = await response.json();
                if (!body || typeof body !== 'object' || !('placement' in body)) throw new PluginError({ code: 'growth_placement_unavailable' });
                const value: unknown = body.placement;
                if (value === null) return null;
                const parsed = growthPlacementRecordSchema.safeParse(value);
                if (!parsed.success) throw new PluginError({ code: 'growth_placement_unavailable' });
                assertCurrent();
                return parsed.data;
            } catch (error) {
                if (error instanceof PluginError) throw error;
                throw new PluginError({ code: 'growth_placement_unavailable' });
            } finally { transport.dispose(); }
        },
        async eraseSite(siteId: string, options?: { signal?: AbortSignal }) {
            assertCurrent();
            const signal = options?.signal ?? invocation.signal;
            const transport = await captureActionAccountTransport(input.accountLifetime.scope, signal);
            try {
                const response = await transport.request(`/v1/growth/sites/${encodeURIComponent(siteId)}`,
                    { method: 'DELETE', signal }, { includeAuth: true });
                const parsed = growthSiteEraseResultSchema.safeParse(await response.json());
                if (!parsed.success || response.status !== (parsed.data.ok ? 200 : 409)) {
                    throw new PluginError({ code: 'gsc_invalid_response' });
                }
                assertCurrent();
                return parsed.data;
            } catch (error) {
                if (error instanceof PluginError) throw error;
                throw new PluginError({ code: 'growth_placement_unavailable' });
            } finally { transport.dispose(); }
        },
        async create(siteId, destination, options) {
            const parsed = growthPlacementResultSchema.safeParse(await postGrowthSite(siteId, '/placement/create',
                { destination }, options?.signal ?? invocation.signal));
            if (!parsed.success) throw new PluginError({ code: 'gsc_invalid_response' });
            return parsed.data;
        },
        async move(siteId, revision, destination, transfer, options) {
            const parsed = growthPlacementResultSchema.safeParse(await postGrowthSite(siteId, '/placement',
                { revision, destination, transfer, termsAcceptance: options?.termsAcceptance }, options?.signal ?? invocation.signal));
            if (!parsed.success) throw new PluginError({ code: 'gsc_invalid_response' });
            return parsed.data;
        },
        async importCloudPage(siteId, revision, rows, options) {
            const parsed = growthPlacementWriteResultSchema.safeParse(await postGrowthSite(siteId, '/placement/cloud-import-page',
                { revision, rows }, options?.signal ?? invocation.signal));
            if (!parsed.success) throw new PluginError({ code: 'gsc_invalid_response' });
            return parsed.data;
        },
        async finishCloudImport(siteId, revision, options) {
            const parsed = growthPlacementWriteResultSchema.safeParse(await postGrowthSite(siteId, '/placement/cloud-import-finish',
                { revision }, options?.signal ?? invocation.signal));
            if (!parsed.success) throw new PluginError({ code: 'gsc_invalid_response' });
            return parsed.data;
        },
        async measureSpeed(siteId, input, options) {
            const body = await postGrowthSite(siteId, '/speed', input, options?.signal ?? invocation.signal);
            const refused = growthSpeedRefusalAnswerSchema.safeParse(body);
            if (refused.success) throw new PluginError({ code: refused.data.error });
            const parsed = growthSpeedResultAnswerSchema.safeParse(body);
            if (!parsed.success) throw new PluginError({ code: 'growth_placement_unavailable' });
            return parsed.data;
        },
        async listSiteRows(siteId, kind, page, options) {
            assertCurrent();
            const signal = options?.signal ?? invocation.signal;
            const transport = await captureActionAccountTransport(input.accountLifetime.scope, signal);
            try {
                const path = `/v1/growth/sites/${encodeURIComponent(siteId)}/rows`;
                const response = 'ids' in page
                    ? await transport.request(path, {
                        method: 'POST', headers: { 'content-type': 'application/json' },
                        body: JSON.stringify({ kind, ids: page.ids }), signal,
                    }, { includeAuth: true })
                    : await transport.request(`${path}?${new URLSearchParams({ kind, take: String(page.take),
                        ...(page.afterId === undefined ? {} : { afterId: page.afterId }),
                        ...(page.idPrefix === undefined ? {} : { idPrefix: page.idPrefix }),
                    })}`, { signal }, { includeAuth: true });
                if (response.status === 409) throw new PluginError({ code: 'placement_conflict' });
                const parsed = growthSiteRowsPageSchema.safeParse(await response.json());
                if (!response.ok || !parsed.success || parsed.data.rows.some(row => row.kind !== kind)) {
                    throw new PluginError({ code: 'gsc_invalid_response' });
                }
                assertCurrent();
                return parsed.data.rows;
            } catch (error) {
                if (error instanceof PluginError) throw error;
                throw new PluginError({ code: 'growth_placement_unavailable' });
            } finally { transport.dispose(); }
        },
        async countSiteRows(siteId, kind, idPrefix, options) {
            assertCurrent();
            const transport = await captureActionAccountTransport(input.accountLifetime.scope, options?.signal ?? invocation.signal);
            try {
                const query = new URLSearchParams({ kind, idPrefix });
                const response = await transport.request(`/v1/growth/sites/${encodeURIComponent(siteId)}/row-count?${query}`,
                    { signal: options?.signal ?? invocation.signal }, { includeAuth: true });
                if (response.status === 409) throw new PluginError({ code: 'placement_conflict' });
                const parsed = growthSiteRowsCountSchema.safeParse(await response.json());
                if (!response.ok || !parsed.success) throw new PluginError({ code: 'gsc_invalid_response' });
                assertCurrent();
                return parsed.data.count;
            } catch (error) {
                if (error instanceof PluginError) throw error;
                throw new PluginError({ code: 'growth_placement_unavailable' });
            } finally { transport.dispose(); }
        },
    };
    const services: PluginAccountActionContext['services'] = {
        designBuilds: createPluginSurfaceDesignBuildsService(input.accountLifetime.scope, invocation.signal, input.presentDesignPicturePress, input.admittedDesignBuildSaveSessionId),
        homeMedia: createHomeMediaService({
            surface: input.surface,
            readAskBeforeLoadingExternalGifs: () => readHeldAccountSettings(input.accountLifetime.scope)?.askBeforeLoadingExternalGifs,
            isBundled: input.sourceCustody?.kind === 'bundled_first_party',
            readFeatures() {
                const snapshot = getCachedServerFeaturesSnapshot({ serverId: input.accountLifetime.scope.serverId });
                return snapshot?.status === 'ready' ? snapshot.features : undefined;
            },
            async request({ path, method, body }) {
                const transport = await captureActionAccountTransport(input.accountLifetime.scope, invocation.signal);
                try {
                    const response = await transport.request(path, { method, signal: invocation.signal,
                        ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
                    }, { includeAuth: true });
                    const raw: unknown = await response.json();
                    return raw;
                } finally { transport.dispose(); }
            },
            fail(code): never { throw new PluginError({ code }); },
        }),
        http: network.http, secrets: network.secrets,
        growthPlacement,
        connectedAccounts,
        machineProvisioners: {
            establishSshHostTrust: async () => { throw unavailableCredential(); },
            async waitForNativeObservation() { await waitForNativeObservation(); },
            materializeBootstrapCredential(request) {
                if (request.kind !== 'bytes') return Promise.reject(unavailableCredential());
                return byteService.materializeBootstrapCredential();
            },
            materializeGuestHostCredential: byteService.materializeGuestHostCredential,
            materializeNativeCredentialHeaders: async () => ({ ok: false, code: 'native_credential_binding_unavailable' }),
            withBootstrapCredentialFile: async () => { throw unavailableCredential(); },
        },
        settings: createUiAccountActionSettingsService({ pluginId: input.pluginId, accountLifetime: input.accountLifetime,
            signal: invocation.signal, isCurrent }),
        storage: { account: createPluginUiAccountStorageScope({
            pluginId: input.pluginId, accountLifetime: input.accountLifetime, readAvailability: () => availability,
            signal: invocation.signal, isCurrent,
        }) },
        actions: { execute, observe, executeAdmittedTargetedOperation, observeAdmittedTargetedOperation,
            ...(input.socialSchedulePress ? { cloudSocialSchedule: createUiCloudSocialScheduleBroker(input.accountLifetime.scope, invocation.signal) } : {}),
        }, targetedContributions,
    };
    let disposal: Promise<void> | null = null;
    return { services, signal: invocation.signal,
        redactDiagnosticText: network.redactDiagnosticText, snapshotRedactor: network.snapshotRedactor,
        dispose() {
            lifecycle.abort();
            return disposal ??= (async () => {
                try { await Promise.all(credentialCleanups.map(cleanup => cleanup.dispose())); }
                finally { network.dispose(); invocation.dispose(); }
            })();
        },
    };
}
