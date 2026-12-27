import type {
  ActionExecuteAfterHookPayload,
  ActionExecuteBeforeHookPayload,
  ActionExecutorDeps,
  PluginJsonValueV2,
} from '@happier-dev/protocol';
import { REVIEW_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isUnapprovedWorkForAnotherPersonV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';

import { hasInstalledRuntimeAccountCustody, readAdmittedActionRequesterAccountId } from '@/daemon/lifecycle/requesterWorkAttribution';
import { clonePluginPlainData } from '@/plugins/runtime/plainData';
import { matchesActionHookFilter } from '@/plugins/projection/hooks/matchesHookRegistrationFilters';
import { tryAcquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import {
  interceptActionExecutionThroughRuntimeRegistry,
  observeActionExecutionThroughRuntimeRegistry,
} from '@/plugins/runtime/hooks/execution/dispatchExecutionInterceptionHooks';

function cloneHookJsonValue(value: unknown, path: string): PluginJsonValueV2 {
  return clonePluginPlainData(value, {
    path,
    invalid: (message) => new Error(message),
  }) as PluginJsonValueV2;
}

function readSessionId(input: unknown, defaultSessionId: string | null | undefined): string | undefined {
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const candidate = Reflect.get(input, 'sessionId');
    if (typeof candidate === 'string' && candidate.trim().length > 0) return candidate.trim();
  }
  const fallback = typeof defaultSessionId === 'string' ? defaultSessionId.trim() : '';
  return fallback.length > 0 ? fallback : undefined;
}

function resolveSurface(surface: unknown): ActionExecuteBeforeHookPayload['invocation']['surface'] {
  return surface === 'ui'
    || surface === 'voice'
    || surface === 'agent'
    || surface === 'mcp'
    || surface === 'cli'
    || surface === 'rpc'
    || surface === 'api'
    || surface === 'plugin'
    ? surface
    : 'cli';
}

/**
 * Hooks observe the stable public caller identity only. Materialization and
 * contribution facts are host-private authority, not hook ABI fields.
 */
function projectHookCaller(
  caller: Parameters<NonNullable<ActionExecutorDeps['interceptActionExecution']>>[0]['caller'],
): ActionExecuteBeforeHookPayload['invocation']['caller'] {
  if (caller.kind === 'session') return { kind: 'session', sessionId: caller.sessionId };
  return caller.kind === 'plugin'
    ? { kind: 'plugin', pluginId: caller.pluginId }
    : { kind: 'host' };
}

function buildBeforePayload(
  request: Parameters<NonNullable<ActionExecutorDeps['interceptActionExecution']>>[0],
): ActionExecuteBeforeHookPayload {
  const sessionId = readSessionId(request.input, request.context.defaultSessionId);
  return {
    actionId: request.actionId,
    input: cloneHookJsonValue(request.input, 'action interception input'),
    invocation: {
      surface: resolveSurface(request.context.surface),
      ...(sessionId ? { sessionId } : {}),
      caller: projectHookCaller(request.caller),
    },
    timestampMs: Date.now(),
  };
}

function buildAfterPayload(
  observation: Parameters<NonNullable<ActionExecutorDeps['observeActionExecution']>>[0],
): ActionExecuteAfterHookPayload {
  const before = buildBeforePayload({
    actionId: observation.actionId,
    input: observation.input,
    context: observation.context,
    caller: observation.caller,
    ...(observation.context.signal ? { signal: observation.context.signal } : {}),
  });
  if (observation.result.ok) {
    let result: PluginJsonValueV2 | undefined;
    try {
      result = cloneHookJsonValue(observation.result.result, 'action observation result');
    } catch {
      // The observational ABI never publishes a non-JSON host result or private authority object.
    }
    return {
      ...before,
      outcome: { status: 'succeeded', ...(result !== undefined ? { result } : {}) },
      timestampMs: Date.now(),
    };
  }
  return {
    ...before,
    outcome: { status: 'failed', code: observation.result.errorCode },
    timestampMs: Date.now(),
  };
}

export function createActionExecutionHookDeps(observeHostActionExecution?: ActionExecutorDeps['observeActionExecution']): Pick<
  ActionExecutorDeps,
  'interceptActionExecution' | 'observeActionExecution'
> {
  return Object.freeze({
    interceptActionExecution: async (request) => {
      const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
      if (!lease) return { status: 'unchanged' as const };
      try {
        if (!hasActionHookConsumer(lease.registry, 'action.execute.before', request.actionId)) {
          return { status: 'unchanged' as const };
        }
        let payload: ActionExecuteBeforeHookPayload;
        try {
          payload = buildBeforePayload(request);
        } catch {
          return { status: 'failed' as const, code: 'plugin_hook_payload_invalid' };
        }
        return await interceptActionExecutionThroughRuntimeRegistry({
          runtimeRegistry: lease.registry,
          payload,
          ...(request.signal ? { signal: request.signal } : {}),
        });
      } finally {
        await lease.release();
      }
    },
    observeActionExecution: async (observation) => {
      await observeHostActionExecution?.(observation);
      let actionMachineId: string | undefined;
      let actionRequesterAccountId: string | undefined;
      if (observation.actionId === REVIEW_START_ACTION_ID_V1) {
        // The installed plugin runtime resolves sources through the daemon's
        // Account. A foreign requester may run the Review here without sharing
        // its settled receipt with the custodian's plugins, and neither may another person's
        // turn in this Account's Session: the hook reads sources with this Account's sign-ins.
        const { machineAdmission, externalActionExecutionAuthorization, externalActionTarget,
          executionRunTargetMachineId, defaultSessionMachineId } = observation.context;
        if (!hasInstalledRuntimeAccountCustody(machineAdmission, externalActionExecutionAuthorization)
          || isUnapprovedWorkForAnotherPersonV1(observation.context)) return;
        // A provider read can return from the Account runtime to the Machine that admitted the Review.
        actionMachineId = (machineAdmission?.machineId
          ?? (externalActionTarget?.kind === 'machine' ? externalActionTarget.machineId : undefined)
          ?? executionRunTargetMachineId ?? defaultSessionMachineId) ?? undefined;
        // The hook keeps the relation in this Account's storage, which refuses a caller it cannot name.
        actionRequesterAccountId = readAdmittedActionRequesterAccountId(observation.context);
      }
      const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
      if (!lease) return;
      try {
        if (!hasActionHookConsumer(lease.registry, 'action.execute.after', observation.actionId)) return;
        await observeActionExecutionThroughRuntimeRegistry({
          runtimeRegistry: lease.registry,
          payload: buildAfterPayload(observation),
          ...(actionMachineId === undefined ? {} : { actionMachineId }),
          ...(actionRequesterAccountId === undefined ? {} : { actionRequesterAccountId }),
          ...(observation.context.signal ? { signal: observation.context.signal } : {}),
        });
      } finally {
        await lease.release();
      }
    },
  });
}

function hasActionHookConsumer(
  registry: NonNullable<ReturnType<typeof tryAcquireAuthoritativePluginRuntimeRegistryLease>>['registry'],
  hookId: 'action.execute.before' | 'action.execute.after',
  actionId: string,
): boolean {
  // Declared hooks may still need on-demand activation. Dispatch retains the
  // authoritative filter matching, activation and failure decisions; actionIds
  // is checked here via the same canonical filter owner so unrelated Actions
  // avoid cloning payloads or activating unrelated plugins.
  const activeHandlers = registry.hookHandlersByHookId.get(hookId);
  if (activeHandlers?.some(handler => matchesActionHookFilter(handler.registration?.definition?.filters, actionId))) {
    return true;
  }
  return registry.contributes.activationTargets.some(target =>
    target.manifest.contributes.hooks.some(hook =>
      hook.on === hookId && matchesActionHookFilter(hook.filters, actionId)));
}
