import * as React from 'react';
import {
    type DatabaseDescriptorV1,
    type DatabaseTargetV1,
} from '@happier-dev/plugin-sdk/database';
import { computeSha256HexDigest } from '@happier-dev/plugin-sdk';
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
import { readWorkbenchLaunchInput, type WorkbenchLaunchInput } from './launch.js';
import { useWorkbenchMountLifetime } from './mountLifetime.js';

/**
 * One display window of rows or relations. Paging continues past it through the producer's
 * continuation; this sizes a screenful of work, it never cuts what the person can reach.
 */
export const WORKBENCH_DISPLAY_PAGE_ROWS = 50;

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
type LinkedWorkbenchReady = { status: 'ready'; descriptor: DatabaseDescriptorV1; client: WorkbenchClient };

type LinkedWorkbench =
  | { status: 'loading' }
  | (LinkedWorkbenchFailure & { retry(): void })
  | LinkedWorkbenchReady;

export function useLinkedWorkbench(
  context: RenderContext, target: DatabaseTargetV1, display: WorkbenchTargetDisplay | undefined, pageLocation = true,
): LinkedWorkbench {
  const { hostApi } = context;
  const launchInput = pageLocation && target.kind === 'worktree' && target.source.kind === 'sqlite_file'
    ? context.launchInput ?? context.launch?.input : undefined;
  const targetKey = workbenchTargetKey(target);
  const { pending, revision } = usePluginHostReadiness(target.kind === 'worktree');
  const [attempt, setAttempt] = React.useState(0);
  const retry = React.useCallback(() => setAttempt(current => current + 1), []);
  const [settled, setSettled] = React.useState<{
    hostApi: RenderContext['hostApi'];
    targetKey: string;
    attempt: number;
    revision: number;
    launchInput: typeof launchInput;
    result: LinkedWorkbenchFailure | LinkedWorkbenchReady;
  }>();
  React.useEffect(() => {
    if (pending) return;
    const client = createHostWorkbenchClient(hostApi, { pageLocation, pageTarget: target,
      pageDisplay: display });
    let active = true;
    const request = new AbortController();
    const settle = (result: LinkedWorkbenchFailure | LinkedWorkbenchReady) => {
      if (active) setSettled({ hostApi, targetKey, attempt, revision, launchInput, result });
    };
    const described = launchInput === undefined ? undefined : readWorkbenchLaunchInput(context)?.descriptor;
    if (described && workbenchTargetKey(described.target) === targetKey) {
      // The connect Action already described this file. Content reads still acquire their mounted connection demand.
      settle({ status: 'ready', descriptor: described, client });
    } else {
      void client.describe(target, request.signal).then(
        ({ descriptor }) => settle({ status: 'ready', descriptor, client }),
        error => settle({ status: 'unavailable', error }),
      );
    }
    return () => {
      active = false;
      request.abort();
      client.dispose();
    };
    // The target key keeps the same demand when only the relation changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostApi, targetKey, attempt, pageLocation, pending, revision, launchInput]);
  if (pending || settled?.hostApi !== hostApi || settled.targetKey !== targetKey
    || settled.attempt !== attempt || settled.revision !== revision || settled.launchInput !== launchInput)
    return { status: 'loading' };
  return settled.result.status === 'unavailable' ? { ...settled.result, retry } : settled.result;
}
