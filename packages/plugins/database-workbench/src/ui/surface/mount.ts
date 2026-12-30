import * as React from 'react';
import {
    type DatabaseDescriptorV1,
    type DatabaseTargetV1,
} from '@happier-dev/plugin-sdk/database';
import { computeSha256HexDigest, PluginError } from '@happier-dev/plugin-sdk';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { databaseStatementRangesV1 } from '@happier-dev/databases/statements';
import { useSurfaceContext } from '@happier-dev/plugin-ui';
import { useHostDatabaseWorkbench, usePluginHostReadiness, usePluginUiEphemeralSharedScope } from '@happier-dev/plugin-ui/hostApi';
import {
  createWorkbenchInstance,
  type WorkbenchInstance,
} from '../workbench.js';
import { createConsoleDeviceStorage } from '../consoleDeviceStorage.js';
import type { WorkbenchClient, WorkbenchLocation } from '../models.js';
import { createHostWorkbenchClient } from './hostClient.js';
import { bindMountedWorkbench } from './openWorkbench.js';
import type { WorkbenchTargetDisplay } from './subPath.js';
import { workbenchTargetKey } from '../workbench.js';
import { isOneTimeConnectionTarget } from '../../targetIdentity.js';
import { DATABASE_ONE_TIME_ADDRESS_FORGOTTEN, holdOneTimeConnection, type WorktreeScope } from './oneTimeConnection.js';
import type { WorkbenchLaunchInput } from './launch.js';
import { useWorkbenchMountLifetime } from './mountLifetime.js';
import { WORKBENCH_DISPLAY_PAGE_ROWS } from './pageSize.js';

export { WORKBENCH_DISPLAY_PAGE_ROWS } from './pageSize.js';
export { readWorkbenchLaunchInput, type WorkbenchLaunchInput } from './launch.js';

export function databaseTargetKey(descriptor: DatabaseDescriptorV1): string {
  // The instance keys targets by their canonical JSON; the page and the panel share that owner.
  return workbenchTargetKey(descriptor.target);
}

export function workbenchDetailsInstanceKey(targetKey: string, place: string): string {
  return computeSha256HexDigest(JSON.stringify([targetKey, place]));
}

export function useMountedWorkbenchAddress(context: RenderContext, instance: WorkbenchInstance | null, targetKey: string | null) {
  const { mountId } = useSurfaceContext();
  const sharedScope = usePluginUiEphemeralSharedScope();
  const { hostApi, signal } = context;
  React.useEffect(() => {
    if (!sharedScope || !mountId || !instance || !targetKey) return;
    const release = bindMountedWorkbench(sharedScope, mountId, { instance, targetKey, signal });
    if (!release) return;
    hostApi.publishCurrentUiContext({ detail: { address: { mountId } } });
    return () => {
      release();
      hostApi.publishCurrentUiContext(null);
    };
  }, [sharedScope, mountId, instance, targetKey, signal, hostApi]);
}

/** The mount owns its workbench for the current scope and Details launch. */
export function useWorkbenchMount(
  context: RenderContext,
  launch: WorkbenchLaunchInput | null,
  location: WorkbenchLocation | null,
  options: Readonly<{ pageLocation: boolean }>,
  linkedClient?: WorkbenchClient,
): WorkbenchInstance | null {
  const { hostApi } = context;
  const databaseHost = useHostDatabaseWorkbench();
  const activityResource = databaseHost?.activityResource;
  const lastLook = databaseHost?.lastLook;
  const accountScope = context.surface.accountScope;
  const scopeKey = launch ? JSON.stringify(launch.scope) : null;
  // The host binds Resource demands to the delivered Details launch.
  const detailsLaunchInput = context.surface.mount.kind === 'destination' && context.surface.mount.container === 'detailsTab'
    ? context.launchInput ?? context.launch?.input
    : undefined;
  const instance = React.useMemo(() => {
    if (!launch || !location) return null;
    return createWorkbenchInstance({
      client: linkedClient ?? createHostWorkbenchClient(hostApi, options),
      scope: launch.scope,
      location,
      ...(launch.descriptor ? { selectedTarget: launch.descriptor } : {}),
      cataloguePageRows: WORKBENCH_DISPLAY_PAGE_ROWS,
      consoleStorage: (descriptor) =>
        createConsoleDeviceStorage(hostApi, descriptor),
      statementRanges: databaseStatementRangesV1,
      activityResource,
      lastLook: lastLook && accountScope ? target => lastLook(accountScope, target) : undefined,
    });
    // In-page location changes go through the instance's navigation owner.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostApi, scopeKey, detailsLaunchInput, linkedClient, options.pageLocation, activityResource, lastLook, accountScope?.serverId, accountScope?.accountId]);
  React.useLayoutEffect(() => {
    instance?.client.observePageLocation?.(context.subPath);
  }, [instance, context.subPath]);
  const invalidateTargets = React.useCallback(() => {
    if (instance) instance.targets(instance.scope).invalidate();
  }, [instance]);
  const discoveryScope = instance && !launch?.descriptor && instance.scope.kind === 'worktree' ? instance.scope : null;
  useWorkbenchMountLifetime(instance, discoveryScope, invalidateTargets);
  return instance;
}

type LinkedWorkbenchFailure = { status: 'unavailable'; error: unknown };
type LinkedWorkbenchReady = {
  status: 'ready'; descriptor: DatabaseDescriptorV1; originScope?: WorktreeScope; error?: unknown;
};

type LinkedWorkbench =
  | { status: 'loading' }
  | (LinkedWorkbenchFailure & { retry?(): void })
  | (LinkedWorkbenchReady & { client: WorkbenchClient; retry(): void; reopening: boolean;
    openedAttempt?: number; refusal?: PluginError });

export function useLinkedWorkbench(
  context: RenderContext, target: DatabaseTargetV1, display: WorkbenchTargetDisplay | undefined, pageLocation = true,
): LinkedWorkbench {
  const { hostApi } = context;
  const targetKey = workbenchTargetKey(target);
  const oneTimeTarget = isOneTimeConnectionTarget(target);
  const machineBound = target.kind === 'worktree' || target.kind === 'session_file' || oneTimeTarget;
  const { pending, ready, revision } = usePluginHostReadiness(machineBound);
  const { revision: machineReturns } = usePluginHostReadiness();
  const sharedScope = usePluginUiEphemeralSharedScope();
  // The target key keeps the same mounted reads when only the relation or host readiness changes.
  const client = React.useMemo(() => createHostWorkbenchClient(hostApi, { pageLocation, pageTarget: target, pageDisplay: display }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hostApi, targetKey, pageLocation]);
  React.useEffect(() => () => client.dispose(), [client]);
  const refusal = React.useSyncExternalStore(client.subscribePageReadRefusal, client.pageReadRefusal, client.pageReadRefusal);
  const [attempt, setAttempt] = React.useState(0);
  const retry = React.useCallback(() => setAttempt(current => current + 1), []);
  const [settled, setSettled] = React.useState<{
    client: typeof client;
    attempt: number;
    revision: number;
    result: LinkedWorkbenchFailure | LinkedWorkbenchReady;
  }>();
  const current = settled?.client === client ? settled : undefined;
  const mounted = current?.result.status === 'ready' ? current.result : undefined;
  const reopening = mounted !== undefined && current?.attempt !== attempt;
  // The form releases the address on refusal. Only a fresh form submission can supply a new handoff.
  const refusedOneTimeAttempt = oneTimeTarget && current?.attempt === attempt && current.result.status === 'unavailable';
  // A saved connection opens without waiting for the page's Machine, so only one that failed asks again on its return.
  const seenReturns = React.useRef(machineReturns);
  React.useEffect(() => {
    if (seenReturns.current === machineReturns) return;
    seenReturns.current = machineReturns;
    if (!machineBound && current?.result.status === 'unavailable') retry();
  }, [machineReturns, current, retry, machineBound]);
  const connection = React.useRef({ client, ready, pending, revision });
  React.useLayoutEffect(() => {
    const previous = connection.current;
    connection.current = { client, ready, pending, revision };
    if (mounted && !refusal && !mounted.error && previous.client === client
      && (previous.ready !== ready || previous.pending !== pending || previous.revision !== revision)) {
      // A transport subscription can die with the Machine. Release it without replacing the mounted read models.
      client.releaseReadDemand?.(target);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, mounted, refusal, ready, pending, revision]);
  React.useEffect(() => {
    if (pending || refusedOneTimeAttempt || (mounted && !reopening)) return;
    client.releaseReadDemand?.(target);
    const request = new AbortController();
    const settle = (result: LinkedWorkbenchFailure | LinkedWorkbenchReady) => {
      if (!request.signal.aborted) setSettled({ client, attempt, revision, result });
    };
    const handoff = oneTimeTarget ? holdOneTimeConnection(sharedScope, target) : null;
    const describe = oneTimeTarget
      ? handoff?.hasCredential()
        ? client.connectOnce(target, handoff.take, request.signal)
        : Promise.reject(new PluginError({ code: DATABASE_ONE_TIME_ADDRESS_FORGOTTEN }))
      : client.describe(target, request.signal).then(result => result.descriptor);
    void describe.then(descriptor => {
      handoff?.settle({});
      settle({ status: 'ready', descriptor, originScope: handoff?.originScope });
    }, error => {
      if (!request.signal.aborted) handoff?.settle({ error });
      settle(mounted ? { ...mounted, error } : { status: 'unavailable', error });
    }).finally(() => handoff?.release());
    return () => request.abort();
    // The client is already scoped to this target's canonical key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, attempt, pending, revision, mounted, reopening, refusedOneTimeAttempt, oneTimeTarget, sharedScope]);
  if (current?.result.status === 'ready') return { ...current.result, refusal,
    client, retry, reopening, openedAttempt: current.result.error === undefined ? current.attempt : undefined };
  if (!current || current.attempt !== attempt
    || (!refusedOneTimeAttempt && (pending || current.revision !== revision))) return { status: 'loading' };
  return refusedOneTimeAttempt ? current.result : { ...current.result, retry };
}
