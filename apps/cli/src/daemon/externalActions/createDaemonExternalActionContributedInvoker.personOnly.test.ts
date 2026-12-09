import { describe, expect, it } from 'vitest';
import {
  API_TOKEN_FULL_GRANT_V1,
  ActionsSettingsV1Schema,
} from '@happier-dev/protocol';
import {
  createActionExecutor,
  type ActionExecutorDeps,
  type ActionExecutorContext,
} from '@happier-dev/protocol/actions';
import { ActionSurfaceSchema } from '@happier-dev/protocol/actions/metadata';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { createDaemonExternalActionContributedInvoker } from './createDaemonExternalActionContributedInvoker';
import { createExternalActionRuntime } from './externalActionRuntime.testkit';

// The daemon's generic `action.invoke` owner is the one path every external
// entry reaches: SDK and HTTP API tokens, and the external MCP `action_execute`
// tool (a PAT-backed MCP call is stamped `api` by the daemon ingress).
function createGenericInvokeExecutor(
  personOnly: boolean,
  onInvoked: () => void,
) {
  const runtime = createExternalActionRuntime(
    'global',
    'acme.external',
    onInvoked,
    undefined,
    undefined,
    undefined,
    undefined,
    'safe',
    undefined,
    {
      surfaces: personOnly
        ? ['ui', 'cli', 'plugin']
        : ['ui', 'cli', 'plugin', 'mcp', 'agent'],
      placementBindings: [],
      ...(personOnly ? { personOnly: true as const } : {}),
    },
  );
  const lease = {
    registry: runtime,
    source: 'ephemeral',
    durableRevision: -1,
    release: async () => {},
  } satisfies PluginRuntimeRegistryLease;
  const allSurfaces = Object.keys(ActionSurfaceSchema.shape);
  return createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) =>
      ActionsSettingsV1Schema.parse({
        v: 1,
        ...context.actionsSettings,
        approvalWaivedSurfaces: { 'action.invoke': allSurfaces },
      }),
    invokeContributedAction: createDaemonExternalActionContributedInvoker({
      acquireRuntimeRegistryLease: async () => lease,
    }),
  } as unknown as ActionExecutorDeps);
}

const fullAccessToken = {
  accountId: 'account-1',
  principalId: 'principal-1',
  credentialId: '11111111-1111-4111-8111-111111111111',
  grant: API_TOKEN_FULL_GRANT_V1,
};
const invocation = {
  action: { pluginId: 'acme.external', localId: 'inspect' },
  input: {},
};

describe('person-only contributed Action admission', () => {
  it('refuses API-token, MCP and agent callers before the handler runs', async () => {
    for (const context of [
      { surface: 'api', externalActionCredential: fullAccessToken },
      { surface: 'mcp' },
      { surface: 'agent' },
    ] as const) {
      let invoked = 0;
      const executor = createGenericInvokeExecutor(true, () => {
        invoked += 1;
      });
      await expect(
        executor.execute('action.invoke', invocation, context),
        context.surface,
      ).resolves.toMatchObject({
        ok: false,
        errorCode: 'plugin_action_unavailable',
      });
      expect(invoked, context.surface).toBe(0);
    }
  });

  it('still runs for the present person on UI and for ordinary Actions on every external path', async () => {
    let invoked = 0;
    await expect(
      createGenericInvokeExecutor(true, () => {
        invoked += 1;
      }).execute('action.invoke', invocation, {
        surface: 'ui',
        authority: 'present_user',
      }),
    ).resolves.toMatchObject({ ok: true, result: { surface: 'ui' } });
    expect(invoked).toBe(1);
    for (const context of [
      { surface: 'api', externalActionCredential: fullAccessToken },
      { surface: 'mcp' },
      { surface: 'agent' },
    ] as const) {
      await expect(
        createGenericInvokeExecutor(false, () => {
          invoked += 1;
        }).execute('action.invoke', invocation, context),
        context.surface,
      ).resolves.toMatchObject({
        ok: true,
        result: { surface: context.surface },
      });
    }
    expect(invoked).toBe(4);
  });
});
