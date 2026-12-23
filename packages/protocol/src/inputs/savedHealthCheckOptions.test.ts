import { describe, expect, it } from 'vitest';

import { createActionExecutor, type ActionExecutorDeps } from '../actions/actionExecutor.js';
import { readBuiltinWidgetDescriptorV1 } from '../widgets/builtinWidgetDescriptorV1.js';
import { resolveInputOptions } from './inputOptions.js';
import { SAVED_ENVIRONMENT_KEY_FLOW_SCOPE_V1, SAVED_HEALTH_CHECKS_OPTIONS_SOURCE_ID_V1 } from './savedHealthCheckOptions.js';

const context = {
  surface: 'ui',
  authority: 'present_user',
  actionCaller: { kind: 'host' },
  serverId: 'home-1',
} as const;
const resolve = (
  deps: ActionExecutorDeps,
  ctx: typeof context | Omit<typeof context, 'serverId'> = context,
) =>
  resolveInputOptions({
    deps,
    ctx,
    actionId: null,
    optionsSourceId: SAVED_HEALTH_CHECKS_OPTIONS_SOURCE_ID_V1,
    input: {},
    readFailure: () => null,
    resolveSessionId: () => null,
    reviewScope: () => undefined,
  });

describe('health.checks.saved options', () => {
  it('lets a widget setup narrow saved Check choices while keeping the saved address as its value', async () => {
    const checkout = { automationId: 'flow', triggerId: 'trigger-flow', label: 'Checkout' };
    const site = { automationId: 'site', triggerId: 'trigger-site', label: 'Billing' };
    const account = { serverId: 'home-1', accountId: 'person' } as const;
    const executor = createActionExecutor({
      widgetAccountScope: () => account,
      savedHealthChecksList: async args => ({ items: args.scope === SAVED_ENVIRONMENT_KEY_FLOW_SCOPE_V1
        ? [checkout] : [checkout, site] }),
    } as ActionExecutorDeps);
    const consumer = { kind: 'widget', surface: { ...account, owner: { kind: 'home' } },
      definition: { kind: 'builtin', id: 'service_check' } } as const;
    const discover = (draftInput: Record<string, string>) => executor.execute('action.options.resolve',
      { consumer, fieldPath: 'check', draftInput }, context);
    const choice = (item: typeof checkout) => ({ label: item.label,
      value: { serverId: account.serverId, automationId: item.automationId, triggerId: item.triggerId } });
    expect(await discover({ scope: SAVED_ENVIRONMENT_KEY_FLOW_SCOPE_V1 })).toMatchObject({ ok: true, result: { options: [choice(checkout)] } });
    expect(await discover({})).toMatchObject({ ok: true, result: { options: [choice(checkout), choice(site)] } });
  });

  it('offers the Home’s saved Checks by the name their host gives them, valued by their address only', async () => {
    const reads: unknown[] = [];
    // The host that opens private Check definitions is the boundary; the option projection stays real.
    const deps = {
      savedHealthChecksList: async (args: { serverId: string }) => {
        reads.push(args);
        return {
          items: [
            {
              automationId: 'automation-checkout',
              triggerId: 'trigger-1',
              label: 'Checkout',
              description: 'Key flow',
            },
            {
              automationId: 'automation-site',
              triggerId: 'trigger-1',
              label: 'billing.example.com',
            },
          ],
        };
      },
    } as unknown as ActionExecutorDeps;
    expect(await resolve(deps)).toEqual({
      ok: true,
      result: [
        {
          value: {
            serverId: 'home-1',
            automationId: 'automation-checkout',
            triggerId: 'trigger-1',
          },
          label: 'Checkout',
          description: 'Key flow',
        },
        {
          value: {
            serverId: 'home-1',
            automationId: 'automation-site',
            triggerId: 'trigger-1',
          },
          label: 'billing.example.com',
        },
      ],
    });
    expect(reads).toEqual([{ serverId: 'home-1' }]);
  });

  it('offers saved transition source ids by the saved Check name', async () => {
    const deps = {
      savedHealthChecksList: async () => ({
        items: [
          { automationId: 'check-a', triggerId: 'trigger-a', sourceInstanceId: 'native:a', label: 'Checkout' },
          { automationId: 'check-a', triggerId: 'trigger-b', sourceInstanceId: 'native:a', label: 'Checkout' },
        ],
      }),
    } as unknown as ActionExecutorDeps;
    expect(await resolveInputOptions({
      deps, ctx: context, actionId: null, optionsSourceId: 'host-input:savedHealthSourceId',
      input: {}, readFailure: () => null, resolveSessionId: () => null, reviewScope: () => undefined,
    })).toEqual({ ok: true, result: [{ value: 'native:a', label: 'Checkout' }] });
  });

  it('needs a selected Home and a host that can name Checks', async () => {
    let reads = 0;
    const deps = {
      savedHealthChecksList: async () => {
        reads++;
        return { items: [] };
      },
    } as unknown as ActionExecutorDeps;
    expect(
      await resolve(deps, {
        surface: 'ui',
        authority: 'present_user',
        actionCaller: { kind: 'host' },
      }),
    ).toMatchObject({ ok: false, errorCode: 'server_not_selected' });
    expect(reads).toBe(0);
    expect(await resolve({} as ActionExecutorDeps)).toMatchObject({
      ok: false,
      errorCode: 'unsupported_action',
    });
  });

  it('is the source of the Check widget’s one input, an optional address the widget schema admits', () => {
    const descriptor = readBuiltinWidgetDescriptorV1({
      kind: 'builtin',
      id: 'service_check',
    });
    expect(descriptor).toMatchObject({
      target: 'app',
      inputs: {
        fields: [
          {
            path: 'check',
            optionsSourceId: SAVED_HEALTH_CHECKS_OPTIONS_SOURCE_ID_V1,
          },
        ],
      },
    });
    // With no Check chosen, the widget covers every saved Check.
    expect(descriptor?.inputSchema).not.toHaveProperty('required');
    expect(descriptor?.inputSchema).toMatchObject({
      properties: {
        check: {
          required: ['serverId', 'automationId', 'triggerId'],
          additionalProperties: false,
        },
      },
    });
  });
});
