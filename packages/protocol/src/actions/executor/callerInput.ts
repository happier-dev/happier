import type { ActionSpec } from '../actionSpecs.js';
import type { ActionExecutorContext } from '../actionExecutor.js';
import type { ActionExecuteFailure } from '../actionExecutionResult.js';
import { ACTION_ID_FAMILIES_V1 } from '../actionIds.js';
import { actionInputValidationFailure } from './actionInputValidation.js';
import { isMissingActionSecretInputError, readMissingActionSecretInputPaths } from '../actionInputHintsRuntime.js';
import { readProjectScriptCallerPlacementFailureV1 } from './projectActionPlacement.js';

export function callerInputSchema(spec: ActionSpec, ctx: ActionExecutorContext) {
  if (ctx.surface === 'cli') {
    // A request the Home signed for this Action (already admitted at ingress) may carry its requester transport's fields.
    if (spec.cli?.signedWholeInputSchema && ctx.externalActionExecutionAuthorization?.binding.actionId === spec.id) {
      return spec.cli.signedWholeInputSchema;
    }
    // Friendly argv has already been bound; admit only the declared whole Action input.
    return spec.cli?.wholeInputSchema ?? spec.inputSchema;
  }
  if (ctx.surface === 'agent' || ctx.surface === 'mcp' || ctx.surface === 'voice') {
    // Mounted Voice tool decoding validates unbound operands before the sharing host binds the Machine target.
    if (ctx.surface === 'voice' && ctx.voiceActionTransport === 'mounted_client'
      && ctx.externalActionTarget?.kind === 'machine' && spec.executionPlacement === 'machine'
      && spec.bindings?.voiceActionById === 'mounted_client') return spec.inputSchema;
    // It checks marks the same way, then binds the Account scope of the shared picture.
    if (ctx.surface === 'voice' && ctx.voiceActionTransport === 'mounted_client'
      && (ACTION_ID_FAMILIES_V1.media_annotation as readonly string[]).includes(spec.id)) return spec.inputSchema;
    // The narrower Voice form is for what the model may fill in. Without a transport the App sends: the person's own
    // words with what its Composer attaches, or a model's call it has already checked and bound to one Session.
    if (ctx.surface === 'voice' && !ctx.voiceActionTransport && spec.id === 'session.message.send') return spec.inputSchema;
    return spec.surfaceBindings?.[ctx.surface]?.inputSchema ?? spec.inputSchema;
  }
  if (ctx.surface === 'api') {
    return spec.surfaceBindings?.api?.inputSchema ?? spec.inputSchema;
  }
  return ctx.surface === 'plugin' && ctx.actionCaller?.kind === 'plugin'
    ? spec.surfaceBindings?.plugin?.inputSchema ?? spec.inputSchema
    : spec.inputSchema;
}

export async function bindCallerInput(
  spec: ActionSpec,
  input: unknown,
  ctx: ActionExecutorContext,
  hostInternal = false,
  admittedSchema?: ActionSpec['inputSchema'],
): Promise<Readonly<
  | { ok: true; input: unknown; inputSchema?: ActionSpec['inputSchema'] }
  | ActionExecuteFailure
>> {
  // Private children have no surface binding. Reuse a semantic parse handed
  // in by preparation, or let core admission validate after resolving targets.
  if (hostInternal) return { ok: true, input, inputSchema: admittedSchema === spec.inputSchema ? admittedSchema : undefined };
  const schema = callerInputSchema(spec, ctx);
  const result = admittedSchema === schema
    ? { success: true as const, data: input }
    : schema.safeParse(input ?? {});
  const parsed = !result.success && isMissingActionSecretInputError(result.error, input,
    readMissingActionSecretInputPaths(spec, input))
    ? { success: true as const, data: input } : result;
  if (!parsed.success) {
    return actionInputValidationFailure(parsed.error);
  }
  if (spec.id === 'projects.script.run') {
    const placementFailure = readProjectScriptCallerPlacementFailureV1(parsed.data);
    if (placementFailure) return placementFailure;
  }
  const caller = ctx.actionCaller ?? { kind: 'host' as const };
  const apiBinding = ctx.surface === 'api'
    ? spec.surfaceBindings?.api
    : undefined;
  const pluginBinding = ctx.surface === 'plugin' && caller.kind === 'plugin'
    ? spec.surfaceBindings?.plugin
    : undefined;
  const toolSurface = ctx.surface === 'agent' || ctx.surface === 'mcp' || ctx.surface === 'voice' ? ctx.surface : undefined;
  const toolBinding = toolSurface && schema !== spec.inputSchema ? spec.surfaceBindings?.[toolSurface] : undefined;
  const binding = apiBinding ?? pluginBinding ?? toolBinding;
  if (!binding?.bindInput) return { ok: true, input: parsed.data, inputSchema: schema };
  if (apiBinding && caller.kind !== 'host') {
    return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
  }
  if (pluginBinding && caller.kind !== 'plugin') {
    return { ok: false, errorCode: 'plugin_action_caller_required', error: 'plugin_action_caller_required' };
  }
  try {
    const bound = await binding.bindInput(parsed.data, {
      actionId: spec.id,
      surface: apiBinding ? 'api' : pluginBinding ? 'plugin' : toolSurface!,
      caller,
      ...(ctx.defaultSessionId !== undefined ? { defaultSessionId: ctx.defaultSessionId } : {}),
      ...(ctx.serverId !== undefined ? { serverId: ctx.serverId } : {}),
      ...(ctx.serverIdentityId !== undefined ? { serverIdentityId: ctx.serverIdentityId } : {}),
      ...(ctx.externalActionTarget !== undefined
        ? { externalActionTarget: ctx.externalActionTarget }
        : {}),
      ...(toolSurface === 'voice' && ctx.voiceCallAttemptId ? { voiceCallAttemptId: ctx.voiceCallAttemptId } : {}),
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });
    return { ok: true, input: bound };
  } catch {
    return {
      ok: false,
      errorCode: pluginBinding ? 'plugin_action_input_binding_failed' : 'invalid_parameters',
      error: pluginBinding ? 'plugin_action_input_binding_failed' : 'invalid_parameters',
    };
  }
}
