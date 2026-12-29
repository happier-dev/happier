import {
    DATABASE_ACCESS_READ_ACTION_ID_V1,
    DATABASE_CONNECTION_RESOURCE_ID_V1,
    DATABASE_PLUGIN_ID_V1,
    DatabaseDemandSnapshotV1Schema,
    DATABASE_TARGETS_LIST_ACTION_ID_V1,
    type DatabaseDemandSnapshotV1,
    readDatabaseProviderReadRecoveryDetailsV1,
} from '@happier-dev/database-protocol';
import {
    DatabaseTargetsListResultV1Schema,
    type DatabaseAccessReadResultV1,
    type DatabaseDescriptorV1,
    type DatabaseOperationResultV1,
    type DatabaseTargetV1,
    type DatabaseTargetsListInputV1,
    type DatabaseTargetsListResultV1,
} from '@happier-dev/plugin-sdk/database';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk';
import { databaseActionLocalIdV1 } from '@happier-dev/plugin-sdk/actions';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { createPluginUiResourceStore } from '@happier-dev/plugin-ui/advanced';
import { encodeWorkbenchSubPath, type WorkbenchPlace, type WorkbenchTargetDisplay } from './subPath.js';
import type { WorkbenchClient } from '../models.js';
import { WorkbenchOperationError } from '../operationError.js';
import { DATABASE_CHECKOUT_SAVED_TARGETS_ACTION_LOCAL_ID_V1, DATABASE_ENGINE_CAPABILITIES_ACTION_LOCAL_ID_V1 } from '../../actionIdsDatabaseConnections.js';
import { databaseEngineCapabilitiesResult } from '../../capabilities.js';
import { databaseOperationActions } from '../../operationActions.js';
import { isOneTimeConnectionTarget, ONE_TIME_CONNECTION_AGENT_ACCESS, workbenchTargetKey } from '../../targetIdentity.js';
import type { OneTimeConnection } from './oneTimeConnection.js';
import { pendingOneTimeConnectionDemand } from '../../connectionDemand.js';

type HostOptions = Readonly<{
  /** Page mounts own a host location. */
  pageLocation: boolean;
  pageTarget?: DatabaseTargetV1;
  pageDisplay?: WorkbenchTargetDisplay;
}>;

export function createHostTargetCatalogueClient(hostApi: Pick<PluginUiHostApi, 'executeAction'>) {
  return {
    async targets(input: DatabaseTargetsListInputV1, signal?: AbortSignal): Promise<DatabaseTargetsListResultV1> {
      const result: unknown = await hostApi.executeAction(
        databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1),
        projectNativeJsonValueForTransport(input),
        { signal },
      );
      // The daemon validates the declared result.
      const discovered = result as DatabaseTargetsListResultV1;
      if (input.scope.kind !== 'worktree' || input.include || discovered.completeness.complete) return discovered;

      let saved: DatabaseTargetsListResultV1;
      try {
        saved = DatabaseTargetsListResultV1Schema.parse(await hostApi.executeAction(
          DATABASE_CHECKOUT_SAVED_TARGETS_ACTION_LOCAL_ID_V1,
          projectNativeJsonValueForTransport(input),
          { signal },
        ));
      } catch {
        signal?.throwIfAborted();
        return discovered;
      }
      const seen = new Set(discovered.targets.map(({ target }) => workbenchTargetKey(target)));
      const local = saved.targets.filter(({ target }) => !seen.has(workbenchTargetKey(target)));
      const { installationId, workspace } = input.scope;
      const machineId = workspace.kind === 'managed' ? workspace.controller.machineId : workspace.machineId;
      let engineCapabilities: ReturnType<typeof databaseEngineCapabilitiesResult.parse> = [];
      if (local.length) {
        try {
          engineCapabilities = databaseEngineCapabilitiesResult.parse(await hostApi.executeAction(
            DATABASE_ENGINE_CAPABILITIES_ACTION_LOCAL_ID_V1, { machineId, installationId }, { signal },
          ));
        } catch {
          signal?.throwIfAborted();
        }
      }
      const contributed = new Map(engineCapabilities.map(({ engine, capabilities }) => [engine, capabilities]));
      return {
        ...discovered,
        targets: [...discovered.targets, ...local.map(descriptor => {
          const capabilities = contributed.get(descriptor.engine);
          return capabilities ? { ...descriptor, capabilities: [...capabilities] } : descriptor;
        })],
        completeness: saved.completeness,
      };
    },
  };
}

/** Opens one place of a database page; every place goes back to the database's root, which a phone shows as the rail (lab tablesp). */
export function replaceWorkbenchPageLocation(
  hostApi: PluginUiHostApi,
  place: WorkbenchPlace,
  target?: DatabaseTargetV1,
  display?: WorkbenchTargetDisplay,
  signal?: AbortSignal,
) {
  return hostApi.replacePageLocation(encodeWorkbenchSubPath(place, target, display), {
    backLocation: encodeWorkbenchSubPath(undefined, target, display),
    preserveUnsavedChanges: true,
    ...(signal ? { signal } : {}),
  });
}

/**
 * The renderer borrows its mounted Resource's connection demand for read Actions.
 * Committing effects use Action.Control bindings and publish through that same Resource owner.
 */
export function createHostWorkbenchClient(
  hostApi: PluginUiHostApi,
  options: HostOptions,
): WorkbenchClient & Readonly<{
  describe(target: DatabaseTargetV1, signal: AbortSignal): Promise<Readonly<{
    descriptor: DatabaseDescriptorV1; connection: 'watch' | 'standalone';
  }>>;
  connectOnce(target: DatabaseTargetV1, takeCredential: () => OneTimeConnection | undefined, signal: AbortSignal): Promise<DatabaseDescriptorV1>;
  pageReadRefusal(): PluginError | undefined;
  subscribePageReadRefusal(listener: () => void): () => void;
  dispose(): void;
}> {
  let subPath: string | undefined;
  const pageTargetKey = options.pageTarget && workbenchTargetKey(options.pageTarget);
  const pageReadListeners = new Set<() => void>();
  const listeners = new Set<Parameters<WorkbenchClient['subscribeOwnWrites']>>();
  const demands = new Map<string, Readonly<{ ready: Promise<DatabaseDemandSnapshotV1 | null>; attached: Promise<string>;
    failed(): boolean; lost(): boolean; refusal(): PluginError | undefined; subscriptionId(): string; dispose(): void }>>();
  function notifyPageReadRefusal(targetKey: string) {
    if (targetKey === pageTargetKey) for (const listener of pageReadListeners) listener();
  }
  function releaseReadDemand(targetKey: string) {
    const held = demands.get(targetKey);
    demands.delete(targetKey);
    held?.dispose();
    if (held?.refusal()) notifyPageReadRefusal(targetKey);
  }
  function demand(target: DatabaseTargetV1, connectingOnce = false) {
    const targetKey = workbenchTargetKey(target);
    const held = demands.get(targetKey);
    if (held && !held.lost()) return held;
    if (held) releaseReadDemand(targetKey);
    const input = projectNativeJsonValueForTransport({ operation: 'describe', target });
    let subscriptionId: string;
    let previous: DatabaseDemandSnapshotV1 | undefined;
    let refusal: PluginError | undefined;
    let resolveReady!: (snapshot: DatabaseDemandSnapshotV1 | null) => void;
    let rejectReady!: (error: unknown) => void;
    const ready = new Promise<DatabaseDemandSnapshotV1 | null>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
    let failed = false;
    void ready.catch(() => { failed = true; });
    let admission: ReturnType<PluginUiHostApi['watchResource']>;
    let resolveAttached!: (subscriptionId: string) => void;
    let rejectAttached!: (error: unknown) => void;
    const attached = new Promise<string>((resolve, reject) => { resolveAttached = resolve; rejectAttached = reject; });
    void attached.catch(() => {});
    // Only a read-access refusal of the held watch replaces the page; any other failure keeps the mounted rows beside its own error.
    function settleWatch(error?: PluginError) {
      const next = error && readDatabaseProviderReadRecoveryDetailsV1(error.code, error.details) ? error : undefined;
      if (next) rejectReady(next);
      if (refusal === next) return;
      refusal = next;
      notifyPageReadRefusal(targetKey);
    }
    const store = createPluginUiResourceStore({ client: {
      skipInitialReadOnLiveWatch: true,
      watchResource(resource, listener, requestOptions) {
        const selected = { ...requestOptions, input };
        admission = hostApi.watchResource(resource, event => {
          if (event.kind === 'error') {
            // A held watch names the refused code, then its recovery.
            const [code = event.code, reason] = event.diagnostics;
            settleWatch(new PluginError({ code, retryable: false, ...(reason === undefined ? {} : { details: { reason } }) }));
          }
          listener(event);
        }, selected);
        return admission.then(handle => {
          settleWatch();
          subscriptionId = handle.subscriptionId;
          resolveAttached(subscriptionId);
          changed();
          if (handle.initialSnapshot !== undefined) return handle;
          // Old acknowledgements leave the store to load the descriptor from the mounted Resource.
          return { dispose: () => handle.dispose() };
        }, error => {
          rejectAttached(error);
          if ('environment' in target && isPluginError(error)
            && (error.code === 'plugin_resource_transport_unavailable' || error.code === 'plugin_resource_transport_not_supported')) {
            // The watch could not be established. The Action relay still admits every standalone request.
            resolveReady(null);
          } else {
            rejectReady(error);
          }
          throw error;
        });
      },
      async readResource(resource, requestOptions) {
        // Snapshot and invoke use the same admitted producer, including its selected target.
        await admission;
        const selected = { ...requestOptions, input };
        return await hostApi.readResource(resource, selected);
      },
    } });
    const selected = store.getEntry(DATABASE_CONNECTION_RESOURCE_ID_V1).select({
      decode(content) {
        const payload: unknown = JSON.parse(new TextDecoder().decode(content.bytes));
        if (isOneTimeConnectionTarget(target) && payload && typeof payload === 'object'
          && 'oneTimeConnectionPending' in payload && payload.oneTimeConnectionPending === pendingOneTimeConnectionDemand.oneTimeConnectionPending) {
          return pendingOneTimeConnectionDemand;
        }
        return DatabaseDemandSnapshotV1Schema.parse(payload);
      },
    }, snapshot => snapshot);
    function changed() {
      const snapshot = selected.getSnapshot();
      if (snapshot.error) rejectReady(new PluginError({ code: snapshot.error.code ?? 'action_failed',
        message: snapshot.error.message, retryable: snapshot.error.retryable, details: snapshot.error.details,
        failureCause: snapshot.error.failureCause, effectAttempted: snapshot.error.effectAttempted }));
      const next = snapshot.value;
      if (!next) return;
      if ('oneTimeConnectionPending' in next) {
        if (!connectingOnce) rejectReady(new PluginError({ code: 'database_target_unavailable' }));
        return;
      }
      if (next === previous) return;
      const before = previous;
      previous = next;
      if (subscriptionId) resolveReady(next);
      const { access } = next.descriptor;
      if (access && next.worktreeAgentAccess !== undefined && next.worktreeAgentAccess !== before?.worktreeAgentAccess) {
        const policy = { setBy: 'machine' as const, agentAccess: next.worktreeAgentAccess, access };
        for (const [, onWorktreeAccess] of listeners) onWorktreeAccess?.(target, policy);
      }
      if (!before) return;
      const lastWrite = next.relationRevisions[0];
      const beforeRevision = before.relationRevisions[0]?.revision ?? 0;
      if (before.ownWriteRevision !== next.ownWriteRevision) {
        for (const [listener] of listeners) listener({ target });
      } else if (lastWrite && lastWrite.revision !== beforeRevision) {
        const change = lastWrite.revision === beforeRevision + 1 ? { target, relation: lastWrite.relation } : { target };
        for (const [listener] of listeners) listener(change);
      }
      if (before.statisticsRevision !== next.statisticsRevision) {
        for (const [listener] of listeners) listener({ target, statisticsEnabled: true });
      }
    }
    const unsubscribe = selected.subscribe(changed, true);
    // A connection that was open and ended with its computer never comes back under the same subscription.
    function lost() {
      const { subscription } = selected.getSnapshot();
      return previous !== undefined && !refusal && (subscription === 'reconnecting' || subscription === 'ended');
    }
    const value = { ready, attached, failed: () => failed, lost, refusal: () => refusal, subscriptionId: () => subscriptionId, dispose() {
      const error = Object.assign(new Error('The database connection demand was released'), { name: 'AbortError' });
      rejectAttached(error);
      rejectReady(error);
      unsubscribe();
      store.dispose();
    } };
    demands.set(targetKey, value);
    return value;
  }
  function dispose() {
    for (const held of demands.values()) held.dispose();
    demands.clear();
  }
  async function executeOperation(input: Parameters<WorkbenchClient['operation']>[0], signal: AbortSignal, subscriptionId?: string) {
    signal.throwIfAborted();
    const result: unknown = await hostApi.executeAction(
      databaseActionLocalIdV1(databaseOperationActions[input.operation].id),
      projectNativeJsonValueForTransport(subscriptionId === undefined ? input : { ...input, subscriptionId }),
      { signal },
    );
    // The daemon validates the declared result in packages/protocol/src/plugins/actions/invocation.ts:916.
    return result as DatabaseOperationResultV1;
  }
  async function waitForConnectionDemand(target: DatabaseTargetV1, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (target.kind === 'session_file') return;
    const held = demand(target);
    const snapshot = await (signal ? new Promise<DatabaseDemandSnapshotV1 | null>((resolve, reject) => {
      const onAbort = () => reject(signal.reason);
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
      // This waiter may stop independently of the watch shared by mounted workbenches.
      void held.ready.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
    }) : held.ready);
    signal?.throwIfAborted();
    const refusal = held.refusal();
    if (refusal) throw refusal;
    if (snapshot) return { snapshot, subscriptionId: held.subscriptionId() };
  }
  async function readDemandSubscriptionId(target: DatabaseTargetV1, signal?: AbortSignal) {
    return (await waitForConnectionDemand(target, signal))?.subscriptionId;
  }
  return {
    dispose,
    pageReadRefusal: () => pageTargetKey === undefined ? undefined : demands.get(pageTargetKey)?.refusal(),
    subscribePageReadRefusal(listener) {
      pageReadListeners.add(listener);
      return () => { pageReadListeners.delete(listener); };
    },
    async connectOnce(target, takeCredential, signal) {
      signal.throwIfAborted();
      const subscriptionId = await demand(target, true).attached;
      signal.throwIfAborted();
      const oneTimeConnection = takeCredential();
      if (!oneTimeConnection) throw new PluginError({ code: 'database_target_unavailable' });
      const result = await executeOperation({ operation: 'describe', target, oneTimeConnection }, signal, subscriptionId);
      if (!result.ok) throw new WorkbenchOperationError(result);
      if (result.operation !== 'describe') throw new PluginError({ code: 'plugin_resource_result_invalid' });
      return result.descriptor;
    },
    readDemandSubscriptionId,
    writeDemandSubscriptionId(target) {
      if (isOneTimeConnectionTarget(target)) return demands.get(workbenchTargetKey(target))?.subscriptionId();
    },
    releaseReadDemand(target) {
      releaseReadDemand(workbenchTargetKey(target));
    },
    retryReadDemand(target) {
      const targetKey = workbenchTargetKey(target);
      const held = demands.get(targetKey);
      if (held?.failed() || held?.refusal()) releaseReadDemand(targetKey);
    },
    async describe(target, signal) {
      const connected = await waitForConnectionDemand(target, signal);
      if (connected) return { descriptor: connected.snapshot.descriptor, connection: 'watch' };
      const result = await executeOperation({ operation: 'describe', target }, signal);
      if (!result.ok) throw new WorkbenchOperationError(result);
      if (result.operation !== 'describe') throw new PluginError({ code: 'plugin_resource_result_invalid' });
      return { descriptor: result.descriptor, connection: 'standalone' };
    },
    ...createHostTargetCatalogueClient(hostApi),
    machineDisplayName: (request, options) => hostApi.readMachineDisplayName(request, options),
    async operation(input, signal) {
      const subscriptionId = await readDemandSubscriptionId(input.target, signal);
      try {
        return await executeOperation(input, signal, subscriptionId);
      } catch (error) {
        if (subscriptionId === undefined || !isPluginError(error) || error.code !== 'plugin_resource_demand_unavailable') throw error;
        // A restarted computer refuses the old connection before it runs anything. Reads that fail together share the new one.
        const targetKey = workbenchTargetKey(input.target);
        if (demands.get(targetKey)?.subscriptionId() === subscriptionId) releaseReadDemand(targetKey);
        return await executeOperation(input, signal, await readDemandSubscriptionId(input.target, signal));
      }
    },
    async access(target, signal) {
      if (isOneTimeConnectionTarget(target)) {
        const demand = await waitForConnectionDemand(target, signal);
        const access = demand?.snapshot.descriptor.access;
        if (!access) throw new PluginError({ code: 'database_target_unavailable' });
        return { setBy: 'connectionOwner', agentAccess: ONE_TIME_CONNECTION_AGENT_ACCESS, access };
      }
      const result: unknown = await hostApi.executeAction(
        databaseActionLocalIdV1(DATABASE_ACCESS_READ_ACTION_ID_V1),
        projectNativeJsonValueForTransport({ target }),
        { signal },
      );
      // The daemon validates the declared result in packages/protocol/src/plugins/actions/invocation.ts:916.
      return result as DatabaseAccessReadResultV1;
    },
    subscribeOwnWrites(...listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        dispose();
      };
    },
    observePageLocation(current) {
      subPath = current;
    },
    async navigate(location, signal) {
      if (!options.pageLocation) return;
      if (encodeWorkbenchSubPath(location, options.pageTarget, options.pageDisplay) === subPath) return;
      ({ subPath } = await replaceWorkbenchPageLocation(hostApi, location, options.pageTarget, options.pageDisplay, signal));
    },
    async openRoot() {
      if (!options.pageLocation) return;
      const next = encodeWorkbenchSubPath(undefined, options.pageTarget, options.pageDisplay);
      if (next === subPath) return;
      ({ subPath } = await hostApi.replacePageLocation(next, { preserveUnsavedChanges: true }));
    },
    async setUnsavedChanges(value) {
      await hostApi.setUnsavedChanges(value);
    },
    presentDeviceStorageError(error) {
      void hostApi.notify(
        error instanceof Error
          ? error.message
          : 'Console history could not be saved on this device',
        { severity: 'error' },
      ).catch(() => {});
    },
  };
}
