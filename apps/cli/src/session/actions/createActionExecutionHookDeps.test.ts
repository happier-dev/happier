import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ActionExecuteAfterHookPayloadSchema,
  ActionExecuteBeforeHookPayloadSchema,
} from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';

const mocks = vi.hoisted(() => ({
  intercept: vi.fn(),
  observe: vi.fn(),
  release: vi.fn(async () => {}),
  tryAcquireLease: vi.fn(),
}));

vi.mock('@/plugins/runtime/reload/runtimeLease', () => ({
  tryAcquireAuthoritativePluginRuntimeRegistryLease: mocks.tryAcquireLease,
}));
vi.mock('@/plugins/runtime/hooks/execution/dispatchExecutionInterceptionHooks', () => ({
  interceptActionExecutionThroughRuntimeRegistry: mocks.intercept,
  observeActionExecutionThroughRuntimeRegistry: mocks.observe,
}));

import { createActionExecutionHookDeps } from './createActionExecutionHookDeps';
import * as plainData from '@/plugins/runtime/plainData';

describe('createActionExecutionHookDeps', () => {
  beforeEach(() => vi.clearAllMocks());
  it('delivers a completed Review only to a plugin runtime for its invoking Account', async () => {
    mocks.tryAcquireLease.mockReturnValue({
      registry: { hookHandlersByHookId: new Map([['action.execute.after', [{}]]]), contributes: { activationTargets: [] } },
      release: mocks.release,
    });
    const deps = createActionExecutionHookDeps();
    if (!deps.observeActionExecution) throw new Error('expected the Action observer');
    const signal = new AbortController().signal;
    const observe = (actorAccountId: string, surface: 'ui' | 'cli') => deps.observeActionExecution?.({
      actionId: 'review.start',
      input: { source: { kind: 'pullRequest' } },
      context: { surface, signal, machineAdmission: { actorAccountId, custodianAccountId: 'owner',
        machineId: 'machine-1', installationId: 'installation-1', role: 'use', encryptionMode: 'plain' } },
      caller: { kind: 'host' },
      result: { ok: true, result: { reviewRound: { roundId: 'round-1' } } },
    });

    await observe('guest', 'ui');
    expect(mocks.observe).not.toHaveBeenCalled();
    await observe('owner', 'ui');
    expect(mocks.observe).toHaveBeenCalledTimes(1);
    expect(mocks.observe).toHaveBeenLastCalledWith(expect.objectContaining({ signal, actionMachineId: 'machine-1' }));
    await observe('owner', 'cli');
    expect(mocks.observe).toHaveBeenCalledTimes(2);
  });

  it('keeps a verified guest binding out of the installed Review hook', async () => {
    mocks.tryAcquireLease.mockReturnValue({
      registry: { hookHandlersByHookId: new Map([['action.execute.after', [{}]]]), contributes: { activationTargets: [] } },
      release: mocks.release,
    });
    const binding = {
      custodianAccountId: 'owner', serverIdentityId: 'home', machineId: 'machine-1',
      installationId: 'installation-1', actionId: 'review.start', requestId: 'request',
      requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine-1' },
      authentication: { kind: 'account', tokenEpoch: 1 },
      accountEncryptionMode: 'plain', admittedMachineRole: 'use',
    } as const;
    const deps = createActionExecutionHookDeps();
    const { observeActionExecution } = deps;
    if (!observeActionExecution) throw new Error('expected the Action observer');
    const observe = (accountId: string) => observeActionExecution({
      actionId: 'review.start',
      input: { source: { kind: 'pullRequest' } },
      context: { externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({
        v: 1, token: 'verified-home-root', binding: { ...binding, accountId },
      }) },
      caller: { kind: 'host' },
      result: { ok: true, result: { reviewRound: { roundId: 'round-1' } } },
    });
    await observe('guest');
    expect(mocks.observe).not.toHaveBeenCalled();
    await observe('owner');
    expect(mocks.observe).toHaveBeenCalledTimes(1);
  });

  it('does not clone Action input or result when the runtime has no hook consumers', async () => {
    const clones = vi.spyOn(plainData, 'clonePluginPlainData');
    mocks.tryAcquireLease.mockReturnValue({
      registry: { hookHandlersByHookId: new Map(), contributes: { activationTargets: [] } },
      release: mocks.release,
    });
    const input = { sessionId: 'session-1', title: 'Title' };
    const context = { surface: 'cli' as const };
    const caller = { kind: 'host' as const };
    const deps = createActionExecutionHookDeps();
    try {
      await deps.interceptActionExecution?.({ actionId: 'session.title.set', input, context, caller });
      await deps.observeActionExecution?.({ actionId: 'session.title.set', input, context, caller,
        result: { ok: true, result: { updated: true } } });
      expect(clones).not.toHaveBeenCalled();
    } finally { clones.mockRestore(); }
  });
  it('projects a full internal plugin caller to the strict public caller shape for before and after hooks', async () => {
    let beforePayload: unknown;
    let afterPayload: unknown;
    mocks.tryAcquireLease.mockReturnValue({
      registry: { hookHandlersByHookId: new Map([
        ['action.execute.before', [{}]], ['action.execute.after', [{}]],
      ]), contributes: { activationTargets: [] } },
      release: mocks.release,
    });
    mocks.intercept.mockImplementation(async (params: Readonly<{ payload: unknown }>) => {
      const { payload } = params;
      beforePayload = payload;
      // Strict parsing is the public ABI boundary: extra authority must fail.
      const parsed = ActionExecuteBeforeHookPayloadSchema.parse(payload);
      return { status: 'continue', input: parsed.input };
    });
    mocks.observe.mockImplementation(async (params: Readonly<{ payload: unknown }>) => {
      const { payload } = params;
      afterPayload = payload;
      ActionExecuteAfterHookPayloadSchema.parse(payload);
    });

    const fullCaller = {
      kind: 'plugin' as const,
      pluginId: 'acme.channels',
      contributionLocalId: 'inbound',
      materialization: {
        pluginId: 'acme.channels',
        machineId: 'machine-1',
        materializationId: 'materialization-current',
      },
    };
    const context = {
      surface: 'plugin' as const,
      defaultSessionId: 'session-1',
      actionCaller: fullCaller,
    };
    const deps = createActionExecutionHookDeps();
    if (!deps.interceptActionExecution || !deps.observeActionExecution) {
      throw new Error('expected Action hook dependencies');
    }

    await expect(deps.interceptActionExecution({
      actionId: 'session.title.set',
      input: { sessionId: 'session-1', title: 'Updated' },
      context,
      caller: fullCaller,
    })).resolves.toEqual({
      status: 'continue',
      input: { sessionId: 'session-1', title: 'Updated' },
    });
    await deps.observeActionExecution({
      actionId: 'session.title.set',
      input: { sessionId: 'session-1', title: 'Updated' },
      context,
      caller: fullCaller,
      result: { ok: true, result: { updated: true } },
    });

    for (const payload of [beforePayload, afterPayload]) {
      expect(payload).toEqual(expect.objectContaining({
        invocation: expect.objectContaining({
          caller: { kind: 'plugin', pluginId: 'acme.channels' },
        }),
      }));
      const caller = (payload as { invocation: { caller: Record<string, unknown> } }).invocation.caller;
      expect(caller).not.toHaveProperty('contributionLocalId');
      expect(caller).not.toHaveProperty('materialization');
    }
    expect(mocks.release).toHaveBeenCalledTimes(2);
  });

  it('preserves the api surface in before and after hook payloads', async () => {
    const observedSurfaces: string[] = [];
    mocks.tryAcquireLease.mockReturnValue({
      registry: { hookHandlersByHookId: new Map([
        ['action.execute.before', [{}]], ['action.execute.after', [{}]],
      ]), contributes: { activationTargets: [] } },
      release: mocks.release,
    });
    mocks.intercept.mockImplementation(async (params: Readonly<{ payload: unknown }>) => {
      const parsed = ActionExecuteBeforeHookPayloadSchema.parse(params.payload);
      observedSurfaces.push(parsed.invocation.surface);
      return { status: 'continue', input: parsed.input };
    });
    mocks.observe.mockImplementation(async (params: Readonly<{ payload: unknown }>) => {
      const parsed = ActionExecuteAfterHookPayloadSchema.parse(params.payload);
      observedSurfaces.push(parsed.invocation.surface);
    });
    const deps = createActionExecutionHookDeps();
    if (!deps.interceptActionExecution || !deps.observeActionExecution) {
      throw new Error('expected Action hook dependencies');
    }
    const context = {
      surface: 'api' as const,
      authority: 'account_automation' as const,
      actionCaller: { kind: 'host' as const },
    };

    await deps.interceptActionExecution({
      actionId: 'machines.list',
      input: {},
      context,
      caller: context.actionCaller,
    });
    await deps.observeActionExecution({
      actionId: 'machines.list',
      input: {},
      context,
      caller: context.actionCaller,
      result: { ok: true, result: { machines: [] } },
    });

    expect(observedSurfaces).toEqual(['api', 'api']);
  });

  it('skips payload cloning and hook dispatch when registered hooks filter on other actionIds', async () => {
    const clones = vi.spyOn(plainData, 'clonePluginPlainData');
    mocks.tryAcquireLease.mockReturnValue({
      registry: {
        hookHandlersByHookId: new Map([['action.execute.after', [{
          registration: { definition: { filters: { actionIds: ['review.start'] } } },
        }]]]),
        contributes: {
          activationTargets: [{
            manifest: {
              contributes: {
                hooks: [{ on: 'action.execute.after', filters: { actionIds: ['review.start'] } }],
              },
            },
          }],
        },
      },
      release: mocks.release,
    });
    const deps = createActionExecutionHookDeps();
    try {
      await deps.observeActionExecution?.({
        actionId: 'workflow.run.start',
        input: { workflowId: 'plugin:happier.design/panel' },
        context: { surface: 'cli' },
        caller: { kind: 'host' },
        result: { ok: true, result: { runId: 'run-1' } },
      });
      expect(clones).not.toHaveBeenCalled();
      expect(mocks.observe).not.toHaveBeenCalled();

      await deps.observeActionExecution?.({
        actionId: 'review.start',
        input: { source: { kind: 'pullRequest' } },
        context: { surface: 'cli', machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner',
          machineId: 'machine-1', installationId: 'installation-1', role: 'use', encryptionMode: 'plain' } },
        caller: { kind: 'host' },
        result: { ok: true, result: { reviewRound: { roundId: 'round-1' } } },
      });
      expect(mocks.observe).toHaveBeenCalledTimes(1);
    } finally {
      clones.mockRestore();
    }
  });
});
