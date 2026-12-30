import { DaemonProviderBindingStatusRequestV1Schema, DaemonProviderBindingStatusResponseV1Schema, DaemonProviderConnectionMutationRequestV1Schema, DaemonProviderConnectionMutationResponseV1Schema, DaemonProviderConnectionsDescribeRequestV1Schema, DaemonProviderConnectionsDescribeResponseV1Schema, DaemonProviderModelLoadRequestV1Schema, DaemonProviderModelLoadResponseV1Schema, DaemonProviderModelProjectionRequestV1Schema, DaemonProviderModelProjectionResponseV1Schema, DaemonProviderModelsRequestV1Schema, DaemonProviderModelsResponseV1Schema, DaemonProviderModelSettingsMutationRequestV1Schema, DaemonProviderModelSettingsMutationResponseV1Schema, DaemonProviderProbeRequestV1Schema, DaemonProviderProbeResponseV1Schema, DaemonProviderProfileMigrationConfirmRequestV1Schema, DaemonProviderProfileMigrationConfirmResponseV1Schema, DaemonProviderProfileMigrationConflictConfirmRequestV1Schema, DaemonProviderProfileMigrationConflictConfirmResponseV1Schema, DaemonProviderProfileMigrationPreviewRequestV1Schema, DaemonProviderProfileMigrationPreviewResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import type { DaemonProviderBindingStatusRequestV1, DaemonProviderModelLoadResponseV1, DaemonProviderProbeRequestV1, DaemonProviderUsageRefreshRequestV1, DaemonProviderUsageRefreshResponseV1 } from '@happier-dev/protocol/rpc/providers';
import { DaemonProviderUsageRefreshRequestV1Schema, DaemonProviderUsageRefreshResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { createProviderErrorV1, ProviderErrorV1Schema } from '@happier-dev/protocol/providers/errors';
import type { ProviderErrorV1 } from '@happier-dev/protocol';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { readAccountChangeRefusalV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { readActionAccountReadRefusalV1 } from '@happier-dev/protocol/actions/executor/accountChangeRefusal';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import type { PluginCancellationOptions } from '@happier-dev/plugin-sdk';
import type {
  ProviderBindingStatusRequest,
  ProviderConnectionMutationRequest,
  ProviderConnectionsDescribeRequest,
  ProviderModelLoadRequest,
  ProviderModelProjectionRequest,
  ProviderModelsRequest,
  ProviderModelSettingsMutationRequest,
  ProviderProbeRequest,
  ProviderUsageRefreshRequest,
  ProviderProfileMigrationConfirmRequest,
  ProviderProfileMigrationConflictConfirmRequest,
  ProviderProfileMigrationPreviewRequest,
  ProvidersService,
  ProviderBatchRequest,
} from '@happier-dev/plugin-sdk/providers';

import type { MachineProviderRpcServices } from '@/api/machine/rpcHandlers.providers';
import type { RuntimeProviderModelManagementServices } from '@/providers/modelManagement/runtimeServices';
import type { RuntimeProviderAccountModelProjectionContext } from '@/providers/modelManagement/runtimeServices';
import { PROVIDER_CONNECTION_ACTION_ID_BY_OPERATION_V1, parseProviderActionRequestV1, type ProviderActionRequestV1 } from '@happier-dev/protocol/providers/providerActionsV1';
import { ProviderBatchRequestV1Schema, ProviderBatchResultV1Schema } from '@happier-dev/protocol/providers/contributions';
import { PROVIDER_BATCH_ACTION_ID_BY_OPERATION_V1, PROVIDER_USAGE_REFRESH_ACTION_ID_V1, resolveProviderActionRpcRouteV1 } from '@happier-dev/protocol/providers/providerActionIdsV1';
import type { ProviderDescribeProjectionV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { completeSavedProviderConnectionV1 } from '@happier-dev/protocol/providers/executeProviderActionV1';

export type RuntimeProviderAccountActionRequest = Extract<ProviderActionRequestV1,
  { actionId: import('@happier-dev/protocol/providers/providerActionIdsV1').ProviderBatchActionIdV1
    | import('@happier-dev/protocol/providers/providerActionIdsV1').ProviderModelLoadActionIdV1
    | 'providers.connections.describe' | 'providers.connections.enabled.set' | 'providers.models.list' }>
  | Readonly<{ actionId: 'providers.probe'; input: DaemonProviderProbeRequestV1 }>
  | Readonly<{ actionId: typeof PROVIDER_USAGE_REFRESH_ACTION_ID_V1; input: Extract<DaemonProviderUsageRefreshRequestV1, { connectionId: string }> }>
  | Readonly<{ actionId: 'providers.binding.status'; input: DaemonProviderBindingStatusRequestV1 }>
  | Readonly<{ actionId: 'providers.models.refresh'; input: Extract<
    Extract<ProviderActionRequestV1, { actionId: 'providers.models.refresh' }>['input'], { connectionId: string }> }>;
/** Host-private Provider Actions retain the receiving Action's admitted requester Account. */
export type RuntimeProviderAccountAction = (request: RuntimeProviderAccountActionRequest,
  context: RuntimeProviderAccountModelProjectionContext) => Promise<
    import('@happier-dev/protocol/rpc/providers').DaemonProviderConnectionsDescribeResponseV1
    | import('@happier-dev/protocol/rpc/providers').DaemonProviderConnectionMutationResponseV1
    | import('@happier-dev/protocol/rpc/providers').DaemonProviderProbeResponseV1
    | import('@happier-dev/protocol/rpc/providers').DaemonProviderBindingStatusResponseV1
    | DaemonProviderModelLoadResponseV1
    | DaemonProviderUsageRefreshResponseV1
    | Awaited<ReturnType<RuntimeProviderModelManagementServices['batchForAccount']>>
    | Awaited<ReturnType<RuntimeProviderModelManagementServices['models']>>>;

/** Describe only the saved operand carried by the admitted requester's installation codec. */
export type RuntimeRequesterProviderDescribe = (machineId: string, projection: ProviderDescribeProjectionV1,
  signal?: AbortSignal) => Promise<import('@happier-dev/protocol/rpc/providers').DaemonProviderConnectionsDescribeResponseV1>;

type RuntimeProviderOperationsMachineServices = MachineProviderRpcServices & Pick<
  RuntimeProviderModelManagementServices,
  'resolveTeamCredentialBrokerSourceSelection' | 'projectModelsForAccount' | 'readSourceModelCatalogs' | 'prepareTeamCredentialNativeSource'
  | 'observeConnectedAccountSourceModels'
>;

export type RuntimeProviderOperationsBinding = Readonly<{
  signal: AbortSignal;
  isCurrent(): boolean;
  /** Whose work this is: these operations answer with the executing Account's own connections. */
  approvalContext?: ActionExecutorContext;
}>;

export type RuntimeProviderOperationsProducer = Readonly<{
  machineServices: RuntimeProviderOperationsMachineServices;
  executeForAccount: RuntimeProviderAccountAction;
  describeForRequester?: RuntimeRequesterProviderDescribe;
  bind(binding: RuntimeProviderOperationsBinding): ProvidersService;
}>;

export type RuntimeProviderOperationsSource = Readonly<{
  bind(binding: RuntimeProviderOperationsBinding): ProvidersService;
}>;

export type RuntimeProviderOperationsFeatureGate = Readonly<{
  isEnabled(featureId: 'providers'): boolean;
}>;

function generationStale(): PluginError {
  return new PluginError({
    code: 'plugin_generation_stale',
    message: 'Plugin generation is stale',
  });
}

function operationAborted(): PluginError {
  return new PluginError({
    code: 'plugin_operation_aborted',
    message: 'Provider operation was aborted',
  });
}

function providerOperationsUnavailable(): PluginError {
  return new PluginError({
    code: 'plugin_service_unavailable',
    message: 'Provider operations are unavailable',
  });
}

/**
 * Keeps the invocation's exact lifetime binding while machine bootstrap
 * installs the single canonical Provider producer. Registry publication is a
 * prerequisite of that bootstrap, so resolving the producer when each method
 * is invoked prevents an early service snapshot from staying unavailable.
 */
export function createCurrentRuntimeProviderOperationsSource(
  readProducer: () => RuntimeProviderOperationsProducer | null,
): RuntimeProviderOperationsSource {
  return Object.freeze({
    bind(binding) {
      const readBound = (refusal = readAccountChangeRefusalV1(binding.approvalContext)): ProvidersService => {
        if (refusal) throw new PluginError({ code: refusal.errorCode, message: refusal.error });
        const producer = readProducer();
        if (!producer) throw providerOperationsUnavailable();
        return producer.bind(binding);
      };
      const service: ProvidersService = {
        batch: Object.freeze<ProvidersService['batch']>({ run: (request, options) => readBound().batch.run(request, options) }),
        connections: {
          describe: async (request, options) =>
            await readBound().connections.describe(request, options),
          mutate: async (request, options) =>
            await readBound().connections.mutate(request, options),
          bindingStatus: async (request, options) =>
            await readBound().connections.bindingStatus(request, options),
        },
        catalog: {
          probe: async (request, options) =>
            await readBound().catalog.probe(request, options),
          listModels: async (request, options) =>
            await readBound(readActionAccountReadRefusalV1('providers.models.list', request, binding.approvalContext ?? {}))
              .catalog.listModels(request, options),
          setModelLoad: async (request, options) =>
            await readBound().catalog.setModelLoad(request, options),
          projectModels: async (request, options) =>
            await readBound().catalog.projectModels(request, options),
          mutateModelSettings: async (request, options) =>
            await readBound().catalog.mutateModelSettings(request, options),
        },
        migrations: {
          preview: async (request, options) =>
            await readBound().migrations.preview(request, options),
          confirm: async (request, options) =>
            await readBound().migrations.confirm(request, options),
          confirmConflict: async (request, options) =>
            await readBound().migrations.confirmConflict(request, options),
        },
        usage: {
          refresh: async (request, options) => await readBound().usage.refresh(request, options),
        },
      };
      Object.freeze(service.connections);
      Object.freeze(service.catalog);
      Object.freeze(service.usage);
      Object.freeze(service.migrations);
      return Object.freeze(service);
    },
  });
}

function isBindingCurrent(binding: RuntimeProviderOperationsBinding): boolean {
  if (binding.signal.aborted) return false;
  try {
    return binding.isCurrent() === true;
  } catch {
    return false;
  }
}

function assertPreAdmissionCurrent(
  binding: RuntimeProviderOperationsBinding,
  options?: PluginCancellationOptions,
): void {
  assertInvocationCurrent(binding);
  if (options?.signal?.aborted) throw operationAborted();
}

function assertInvocationCurrent(binding: RuntimeProviderOperationsBinding): void {
  if (!isBindingCurrent(binding)) throw generationStale();
}

function readInterruption(
  binding: RuntimeProviderOperationsBinding,
): PluginError {
  return isBindingCurrent(binding) ? operationAborted() : generationStale();
}

async function waitForReadResult<TResult>(
  result: Promise<TResult>,
  binding: RuntimeProviderOperationsBinding,
  options?: PluginCancellationOptions,
): Promise<TResult> {
  const signals = options?.signal && options.signal !== binding.signal
    ? [binding.signal, options.signal]
    : [binding.signal];
  let onAbort: (() => void) | null = null;
  const interrupted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(readInterruption(binding));
    for (const signal of signals) signal.addEventListener('abort', onAbort, { once: true });
    if (signals.some((signal) => signal.aborted)) onAbort();
  });
  try {
    const value = await Promise.race([result, interrupted]);
    assertPreAdmissionCurrent(binding, options);
    return value;
  } finally {
    if (onAbort) {
      for (const signal of signals) signal.removeEventListener('abort', onAbort);
    }
  }
}

async function executeRead<TRequest, TResult>(input: Readonly<{
  binding: RuntimeProviderOperationsBinding;
  options: PluginCancellationOptions | undefined;
  prepare(): TRequest;
  dispatch(request: TRequest): Promise<unknown>;
  parseResult(value: unknown): TResult;
}>): Promise<TResult> {
  assertPreAdmissionCurrent(input.binding, input.options);
  const request = input.prepare();
  assertPreAdmissionCurrent(input.binding, input.options);
  const result = input.dispatch(request).then(input.parseResult);
  return await waitForReadResult(result, input.binding, input.options);
}

async function executeMutation<TRequest, TResult>(input: Readonly<{
  binding: RuntimeProviderOperationsBinding;
  options: PluginCancellationOptions | undefined;
  prepare(): TRequest;
  dispatch(request: TRequest): Promise<unknown>;
  parseResult(value: unknown): TResult;
  failure(error: ProviderErrorV1): TResult;
  errorContext(request: TRequest): Readonly<{
    connectionId?: string;
    machineId?: string;
    sourceProfileId?: string;
  }>;
}>): Promise<TResult> {
  assertPreAdmissionCurrent(input.binding, input.options);
  const request = input.prepare();
  assertPreAdmissionCurrent(input.binding, input.options);
  try {
    return input.parseResult(await input.dispatch(request));
  } catch (error) {
    const typed = ProviderErrorV1Schema.safeParse(error);
    return input.failure(typed.success
      ? typed.data
      : createProviderErrorV1('provider_rpc_mutation_outcome_unknown', input.errorContext(request)));
  }
}

function composeOperationSignal(
  binding: RuntimeProviderOperationsBinding,
  options?: PluginCancellationOptions,
): AbortSignal {
  return options?.signal && options.signal !== binding.signal
    ? AbortSignal.any([binding.signal, options.signal])
    : binding.signal;
}

function modelLoadCancelled(): DaemonProviderModelLoadResponseV1 {
  return { status: 'cancelled', providerMayContinue: true };
}

async function dispatchWhenProvidersEnabled<TRequest>(input: Readonly<{
  featureGate: RuntimeProviderOperationsFeatureGate;
  request: TRequest & Readonly<{
    machineId: string;
    sourceProfileId?: string;
  }>;
  dispatch(): Promise<unknown>;
}>): Promise<unknown> {
  if (input.featureGate.isEnabled('providers')) return await input.dispatch();
  return {
    status: 'error',
    error: createProviderErrorV1('provider_feature_disabled', {
      machineId: input.request.machineId,
      ...(input.request.sourceProfileId
        ? { sourceProfileId: input.request.sourceProfileId }
        : {}),
    }),
  };
}

/**
 * Internal Provider-domain handoff between the canonical machine operation
 * owners and invocation-service assembly. Public SDK names and DTO aliases are
 * deliberately owned elsewhere; this producer only stamps ambient machine
 * identity and preserves the existing strict Protocol boundaries.
 */
export function createRuntimeProviderOperationsProducer(input: Readonly<{
  machineId: string;
  machineServices: RuntimeProviderOperationsMachineServices;
  featureGate: RuntimeProviderOperationsFeatureGate;
  executeForAccount?: RuntimeProviderAccountAction;
  describeForRequester?: RuntimeRequesterProviderDescribe;
}>): RuntimeProviderOperationsProducer {
  return Object.freeze({
    machineServices: input.machineServices,
    ...(input.describeForRequester ? { describeForRequester: input.describeForRequester } : {}),
    executeForAccount: input.executeForAccount ?? (async () => ({ status: 'error', error: createProviderErrorV1('provider_catalog_unavailable') })),
    bind(binding: RuntimeProviderOperationsBinding): ProvidersService {
      return Object.freeze({
        batch: Object.freeze({
          run: async (request: ProviderBatchRequest, options?: PluginCancellationOptions) => {
            const parsed = ProviderBatchRequestV1Schema.parse({ ...request, machineId: input.machineId });
            const dispatch = (batchRequest: typeof parsed) => input.machineServices.batch
              ? input.machineServices.batch(batchRequest, composeOperationSignal(binding, options))
              : Promise.resolve({ status: 'error', error: createProviderErrorV1('provider_contribution_unavailable', batchRequest) });
            const execution = { binding, options, prepare: () => parsed, dispatch,
              parseResult: ProviderBatchResultV1Schema.parse };
            const route = resolveProviderActionRpcRouteV1(PROVIDER_BATCH_ACTION_ID_BY_OPERATION_V1[parsed.batch.operation]);
            return route.mutation ? executeMutation({ ...execution,
              failure: error => ({ status: 'error', error } satisfies ReturnType<typeof ProviderBatchResultV1Schema.parse>),
              errorContext: ({ machineId, connectionId }) => ({ machineId, connectionId }),
            }) : executeRead(execution);
          },
        }),
        usage: Object.freeze({
          refresh: async (request: ProviderUsageRefreshRequest, options?: PluginCancellationOptions) =>
            await executeRead({
              binding, options,
              prepare: () => {
                const parsed = DaemonProviderUsageRefreshRequestV1Schema.parse({ ...request, machineId: input.machineId });
                if (!('connectionId' in parsed)) throw createProviderErrorV1('provider_authorization_changed');
                return parsed;
              },
              dispatch: async parsed => await input.machineServices.refreshUsage(parsed, {
                signal: composeOperationSignal(binding, options),
                isCurrent: () => isBindingCurrent(binding) && options?.signal?.aborted !== true,
              }),
              parseResult: value => DaemonProviderUsageRefreshResponseV1Schema.parse(value),
            }),
        }),
        connections: Object.freeze({
          describe: async (request: ProviderConnectionsDescribeRequest, options?: PluginCancellationOptions) =>
            await executeRead({
              binding,
              options,
              prepare: () => DaemonProviderConnectionsDescribeRequestV1Schema.parse({
                ...request,
                machineId: input.machineId,
              }),
              dispatch: async (parsed) => await input.machineServices.describeConnections(parsed, composeOperationSignal(binding, options)),
              parseResult: (value) => DaemonProviderConnectionsDescribeResponseV1Schema.parse(value),
            }),
          mutate: async (request: ProviderConnectionMutationRequest, options?: PluginCancellationOptions) =>
            await executeMutation({
              binding,
              options,
              prepare: () => DaemonProviderConnectionMutationRequestV1Schema.parse(
                request.action === 'startLocal'
                  ? {
                      action: request.action,
                      contributionKey: request.contributionKey,
                      machineId: input.machineId,
                    }
                  : {
                      ...request,
                      machineId: input.machineId,
                    },
              ),
              dispatch: async (parsed) => completeSavedProviderConnectionV1(
                parseProviderActionRequestV1(PROVIDER_CONNECTION_ACTION_ID_BY_OPERATION_V1[parsed.action], parsed),
                await input.machineServices.mutateConnection(parsed), {
                  enable: request => input.machineServices.mutateConnection(request),
                  probe: request => input.machineServices.probe(request, {
                    signal: composeOperationSignal(binding, options),
                    isCurrent: () => isBindingCurrent(binding) && options?.signal?.aborted !== true,
                  }),
                  describe: request => input.machineServices.describeConnections(request, composeOperationSignal(binding, options)),
                },
              ),
              parseResult: (value) => DaemonProviderConnectionMutationResponseV1Schema.parse(value),
              failure: (error) => DaemonProviderConnectionMutationResponseV1Schema.parse({
                status: 'error',
                error,
              }),
              errorContext: (parsed) => ({
                machineId: parsed.machineId,
                connectionId: parsed.connectionId,
              }),
            }),
          bindingStatus: async (request: ProviderBindingStatusRequest, options?: PluginCancellationOptions) =>
            await executeRead({
              binding,
              options,
              prepare: () => DaemonProviderBindingStatusRequestV1Schema.parse({
                ...request,
                machineId: input.machineId,
              }),
              dispatch: async (parsed) => await input.machineServices.resolveBindingStatus(parsed, {
                signal: composeOperationSignal(binding, options),
              }),
              parseResult: (value) => DaemonProviderBindingStatusResponseV1Schema.parse(value),
            }),
        }),
        catalog: Object.freeze({
          probe: async (request: ProviderProbeRequest, options?: PluginCancellationOptions) =>
            await executeRead({
              binding,
              options,
              prepare: () => DaemonProviderProbeRequestV1Schema.parse({
                ...request,
                machineId: input.machineId,
              }),
              dispatch: async (parsed) => {
                const waiterLifetime = {
                  signal: composeOperationSignal(binding, options),
                  isCurrent: () => isBindingCurrent(binding) && options?.signal?.aborted !== true,
                };
                return 'kind' in parsed
                  ? await input.machineServices.probeDraft(parsed, waiterLifetime)
                  : await input.machineServices.probe(parsed, waiterLifetime);
              },
              parseResult: (value) => DaemonProviderProbeResponseV1Schema.parse(value),
            }),
          listModels: async (request: ProviderModelsRequest, options?: PluginCancellationOptions) =>
            await executeRead({
              binding,
              options,
              prepare: () => DaemonProviderModelsRequestV1Schema.parse({
                ...request,
                machineId: input.machineId,
              }),
              dispatch: async (parsed) => await input.machineServices.models(parsed, composeOperationSignal(binding, options)),
              parseResult: (value) => DaemonProviderModelsResponseV1Schema.parse(value),
            }),
          setModelLoad: async (request: ProviderModelLoadRequest, options?: PluginCancellationOptions) => {
            assertInvocationCurrent(binding);
            if (options?.signal?.aborted) return modelLoadCancelled();
            const parsed = DaemonProviderModelLoadRequestV1Schema.parse({
              ...request,
              machineId: input.machineId,
            });
            assertInvocationCurrent(binding);
            if (options?.signal?.aborted) return modelLoadCancelled();
            const signal = composeOperationSignal(binding, options);
            if (signal.aborted) return modelLoadCancelled();
            try {
              const result = parsed.action === 'load'
                ? await input.machineServices.loadModel({ ...parsed, signal })
                : parsed.action === 'cancel'
                  ? await input.machineServices.cancelModelLoad({ ...parsed, signal })
                  : await input.machineServices.unloadModel({ ...parsed, signal });
              // The machine owner observed the same composed signal and already
              // decided the outcome. Once it answers, that answer is committed
              // state: overriding it with a local cancellation would hide a
              // completed load and make an identical retry duplicate it.
              return DaemonProviderModelLoadResponseV1Schema.parse(result);
            } catch (error) {
              if (signal.aborted || !isBindingCurrent(binding)) return modelLoadCancelled();
              const typed = ProviderErrorV1Schema.safeParse(error);
              return DaemonProviderModelLoadResponseV1Schema.parse({
                status: 'error',
                error: typed.success
                  ? typed.data
                  : createProviderErrorV1('provider_rpc_mutation_outcome_unknown', {
                    machineId: parsed.machineId,
                    connectionId: parsed.connectionId,
                  }),
              });
            }
          },
          projectModels: async (request: ProviderModelProjectionRequest, options?: PluginCancellationOptions) =>
            await executeRead({
              binding,
              options,
              prepare: () => DaemonProviderModelProjectionRequestV1Schema.parse({
                ...request,
                machineId: input.machineId,
              }),
              dispatch: async (parsed) => await input.machineServices.projectModels(parsed, composeOperationSignal(binding, options)),
              parseResult: (value) => DaemonProviderModelProjectionResponseV1Schema.parse(value),
            }),
          mutateModelSettings: async (request: ProviderModelSettingsMutationRequest, options?: PluginCancellationOptions) =>
            await executeMutation({
              binding,
              options,
              prepare: () => DaemonProviderModelSettingsMutationRequestV1Schema.parse({
                ...request,
                machineId: input.machineId,
              }),
              dispatch: async (parsed) => await input.machineServices.mutateModelSettings(parsed, composeOperationSignal(binding, options)),
              parseResult: (value) => DaemonProviderModelSettingsMutationResponseV1Schema.parse(value),
              failure: (error) => DaemonProviderModelSettingsMutationResponseV1Schema.parse({
                status: 'error',
                error,
              }),
              errorContext: (parsed) => ({ machineId: parsed.machineId }),
            }),
        }),
        migrations: Object.freeze({
          preview: async (request: ProviderProfileMigrationPreviewRequest, options?: PluginCancellationOptions) =>
            await executeRead({
              binding,
              options,
              prepare: () => DaemonProviderProfileMigrationPreviewRequestV1Schema.parse({
                ...request,
                machineId: input.machineId,
              }),
              dispatch: async (parsed) => await dispatchWhenProvidersEnabled({
                featureGate: input.featureGate,
                request: parsed,
                dispatch: async () => await input.machineServices.previewProfileMigration(parsed, composeOperationSignal(binding, options)),
              }),
              parseResult: (value) => DaemonProviderProfileMigrationPreviewResponseV1Schema.parse(value),
            }),
          confirm: async (request: ProviderProfileMigrationConfirmRequest, options?: PluginCancellationOptions) =>
            await executeMutation({
              binding,
              options,
              prepare: () => DaemonProviderProfileMigrationConfirmRequestV1Schema.parse({
                ...request,
                machineId: input.machineId,
              }),
              dispatch: async (parsed) => await dispatchWhenProvidersEnabled({
                featureGate: input.featureGate,
                request: parsed,
                dispatch: async () => await input.machineServices.confirmProfileMigration(parsed),
              }),
              parseResult: (value) => DaemonProviderProfileMigrationConfirmResponseV1Schema.parse(value),
              failure: (error) => DaemonProviderProfileMigrationConfirmResponseV1Schema.parse({
                status: 'error',
                error,
              }),
              errorContext: (parsed) => ({
                machineId: parsed.machineId,
                sourceProfileId: parsed.sourceProfileId,
              }),
            }),
          confirmConflict: async (request: ProviderProfileMigrationConflictConfirmRequest, options?: PluginCancellationOptions) =>
            await executeMutation({
              binding,
              options,
              prepare: () => DaemonProviderProfileMigrationConflictConfirmRequestV1Schema.parse({
                ...request,
                machineId: input.machineId,
              }),
              dispatch: async (parsed) => await dispatchWhenProvidersEnabled({
                featureGate: input.featureGate,
                request: parsed,
                dispatch: async () => await input.machineServices.confirmProfileMigrationConflict(parsed),
              }),
              parseResult: (value) => DaemonProviderProfileMigrationConflictConfirmResponseV1Schema.parse(value),
              failure: (error) => DaemonProviderProfileMigrationConflictConfirmResponseV1Schema.parse({
                status: 'error',
                error,
              }),
              errorContext: (parsed) => ({
                machineId: parsed.machineId,
                sourceProfileId: parsed.sourceProfileId,
              }),
            }),
        }),
      });
    },
  });
}
