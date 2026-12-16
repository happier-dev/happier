import * as React from 'react';
import { CloudSavedEnvironmentListV1Schema, type CloudSavedEnvironmentV1 } from '@happier-dev/plugin-sdk/protocol';
import { PUBLIC_ACTION_OUTPUT_SCHEMAS } from '@happier-dev/protocol/actions/actionSpecs';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import type { AgentUiCloudDeclarationV1 } from '@happier-dev/protocol/plugins/contributions/agentUiGrammar';

import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

const execute = createFrontDoorActionExecute();

export type CloudSavedEnvironments =
  | Readonly<{ status: 'loading' }>
  | Readonly<{
      status: 'loaded';
      items: readonly CloudSavedEnvironmentV1[];
      more?: Readonly<{ load: () => void; pending: boolean }>;
    }>
  | Readonly<{
      status: 'unavailable';
      /** Present when the refusal followed a usable response from this scope. */
      items?: readonly CloudSavedEnvironmentV1[];
      message?: string;
      retry?: () => void;
    }>;

/** Where an Agent's saved cloud environments are read: its plugin's option Action, on the Machine that starts the cloud. */
export type CloudEnvironmentDiscovery = Readonly<{
  serverId: string;
  accountId: string;
  machineId: string;
  credentialRef?: QualifiedConnectedAccountRef;
  /** The selected checkout's SCM origin, which narrows a vendor list to that repository. */
  repositoryOrigin?: string;
}>;

/**
 * Read the first page when the Environment field opens. Continuations and retries use the same discovery scope.
 */
export function useCloudSavedEnvironments(
  discovery: CloudEnvironmentDiscovery | undefined,
  options: AgentUiCloudDeclarationV1['environment']['options'],
): CloudSavedEnvironments | undefined {
  const key = discovery && options
    ? JSON.stringify([
        discovery.serverId,
        discovery.accountId,
        discovery.machineId,
        options.actionId,
        options.fieldPath,
        discovery.credentialRef ?? null,
        discovery.repositoryOrigin ?? null,
      ])
    : null;
  const [settled, setSettled] = React.useState<Readonly<{
    key: string;
    value: CloudSavedEnvironments;
  }> | null>(null);
  const discoveryRef = React.useRef(discovery);
  discoveryRef.current = discovery;
  React.useEffect(() => {
    const discovery = discoveryRef.current;
    if (!discovery || !options || key === null) return;
    const lifetime = new AbortController();
    const settle = (value: CloudSavedEnvironments) => {
      if (!lifetime.signal.aborted) setSettled({ key, value });
    };
    const input = {
      actionId: options.actionId,
      fieldPath: options.fieldPath,
      machineId: discovery.machineId,
      draftInput: {
        ...(discovery.credentialRef ? { credentialRef: discovery.credentialRef } : {}),
        ...(discovery.repositoryOrigin ? { repositoryOrigin: discovery.repositoryOrigin } : {}),
      },
    };
    const context = {
      surface: 'ui',
      actionCaller: { kind: 'host' },
      serverId: discovery.serverId,
      expectedAccountId: discovery.accountId,
      signal: lifetime.signal,
    } as const;
    let items: readonly CloudSavedEnvironmentV1[] = [];
    const visitedCursors = new Set<string>();
    let pending = false;
    const loadPage = async (cursor?: string) => {
      if (pending || lifetime.signal.aborted) return;
      pending = true;
      const requestPage = () => { void loadPage(cursor); };
      const refuse = (message?: string) => settle({
        status: 'unavailable',
        ...(cursor === undefined ? {} : { items }),
        ...(message ? { message } : {}),
        retry: requestPage,
      });
      settle(cursor === undefined
        ? { status: 'loading' }
        : { status: 'loaded', items, more: { load: requestPage, pending: true } });
      try {
        const result = await execute('action.options.resolve', { ...input, ...(cursor ? { cursor } : {}) }, context);
        if (lifetime.signal.aborted) return;
        if (!result.ok) {
          // A typed refusal's own sentence; a bare code never reaches the person.
          refuse(result.error !== result.errorCode ? result.error : undefined);
          return;
        }
        const parsed = PUBLIC_ACTION_OUTPUT_SCHEMAS[
          'action.options.resolve'
        ].safeParse(result.result);
        if (!parsed.success) {
          refuse();
          return;
        }
        const page = CloudSavedEnvironmentListV1Schema.safeParse({
          items: parsed.data.options.map((option) => option.value),
          ...(parsed.data.nextCursor ? { nextCursor: parsed.data.nextCursor } : {}),
        });
        if (!page.success) {
          refuse();
          return;
        }
        const nextCursor = page.data.nextCursor;
        if (nextCursor && (nextCursor === cursor || visitedCursors.has(nextCursor))) {
          refuse();
          return;
        }
        if (cursor) visitedCursors.add(cursor);
        items = [...items, ...page.data.items];
        settle({
          status: 'loaded',
          items,
          ...(nextCursor ? { more: { load: () => { void loadPage(nextCursor); }, pending: false } } : {}),
        });
      } catch {
        refuse();
      } finally {
        pending = false;
      }
    };
    void loadPage();
    return () => lifetime.abort();
    // The routing reference and discovery inputs are captured by the same key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (!discovery || key === null) return undefined;
  return settled?.key === key ? settled.value : { status: 'loading' };
}
