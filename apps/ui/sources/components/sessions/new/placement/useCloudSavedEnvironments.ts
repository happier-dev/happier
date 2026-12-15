import * as React from 'react';
import { CloudSavedEnvironmentListV1Schema, type CloudSavedEnvironmentV1 } from '@happier-dev/plugin-sdk/protocol';
import { PUBLIC_ACTION_OUTPUT_SCHEMAS } from '@happier-dev/protocol/actions/actionSpecs';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import type { AgentUiCloudDeclarationV1 } from '@happier-dev/protocol/plugins/contributions/agentUiGrammar';

import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

import type { CloudSavedEnvironments } from './AgentCloudEnvironmentFields';

const execute = createFrontDoorActionExecute();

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
 * The saved environments the Agent's option resolver lists, read once while the Environment field is mounted (the
 * Cloud step is open). A typed refusal keeps the resolver's message and offers a retry; the field then takes an ID.
 */
export function useCloudSavedEnvironments(
  discovery: CloudEnvironmentDiscovery | undefined,
  options: AgentUiCloudDeclarationV1['environment']['options'],
): CloudSavedEnvironments | undefined {
  const [attempt, setAttempt] = React.useState(0);
  const key = discovery && options
    ? JSON.stringify([
        discovery.serverId,
        discovery.accountId,
        discovery.machineId,
        options.actionId,
        options.fieldPath,
        discovery.credentialRef ?? null,
        discovery.repositoryOrigin ?? null,
        attempt,
      ])
    : null;
  const [settled, setSettled] = React.useState<Readonly<{
    key: string;
    value: CloudSavedEnvironments;
  }> | null>(null);
  const retry = React.useCallback(
    () => setAttempt((current) => current + 1),
    [],
  );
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
    const load = async () => {
      const items: CloudSavedEnvironmentV1[] = [];
      const visitedCursors = new Set<string>();
      let cursor: string | undefined;
      do {
        const result = await execute('action.options.resolve', { ...input, ...(cursor ? { cursor } : {}) }, context);
        if (lifetime.signal.aborted) return;
        if (!result.ok) {
          settle({
            status: 'unavailable',
            // A typed refusal's own sentence; a bare code never reaches the person.
            ...(result.error && result.error !== result.errorCode ? { message: result.error } : {}),
            retry,
          });
          return;
        }
        const parsed = PUBLIC_ACTION_OUTPUT_SCHEMAS[
          'action.options.resolve'
        ].safeParse(result.result);
        if (!parsed.success) {
          settle({ status: 'unavailable', retry });
          return;
        }
        const page = CloudSavedEnvironmentListV1Schema.safeParse({
          items: parsed.data.options.map((option) => option.value),
          ...(parsed.data.nextCursor ? { nextCursor: parsed.data.nextCursor } : {}),
        });
        if (!page.success) {
          settle({ status: 'unavailable', retry });
          return;
        }
        items.push(...page.data.items);
        cursor = page.data.nextCursor;
        if (cursor) {
          if (visitedCursors.has(cursor)) {
            settle({ status: 'unavailable', retry });
            return;
          }
          visitedCursors.add(cursor);
        }
      } while (cursor);
      settle({ status: 'loaded', items });
    };
    void load().catch(() => settle({ status: 'unavailable', retry }));
    return () => lifetime.abort();
    // The routing reference and discovery inputs are captured by the same key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, retry]);
  if (!discovery || key === null) return undefined;
  return settled?.key === key ? settled.value : { status: 'loading' };
}
