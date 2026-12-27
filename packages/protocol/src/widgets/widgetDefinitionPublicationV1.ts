import type { ActionExecuteFailure } from '../actions/actionExecutionResult.js';
import type { ActionExecutorContext, ActionExecutorDeps } from '../actions/executor/types.js';
import { SessionSurfaceItemV1Schema } from '../sessions/board/item.js';
import { WidgetInstanceActionInputSchemasV1 } from './actionsV1.js';
import { readWidgetActionAccountScopeAdmissionV1 } from './widgetActionScopeV1.js';
import { projectWidgetDefinitionForSharedPublicationV1, readWidgetDefinitionNetworkOverrideV1 } from './widgetDefinitionV1.js';
import { intersectUiSurfaceNetworkPoliciesV1, normalizeUiSurfaceCapabilityRequestV1 } from '../plugins/contributions/ui/hostedHtmlCapabilitiesV1.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { isPublicProfileWidgetSurfaceV1 } from './widgetPublicProfileAdmissionV1.js';

const failure = (errorCode: string): ActionExecuteFailure => ({ ok: false, errorCode, error: errorCode });

/** Copies capture stored egress before admission; Session publication also captures the body. */
export async function prepareWidgetDefinitionPublicationV1(
  deps: Pick<ActionExecutorDeps, 'widgetAccountScope' | 'widgetDefinitionArtifacts'>,
  input: unknown, context: ActionExecutorContext,
): Promise<Readonly<{ ok: true; input: ReturnType<(typeof WidgetInstanceActionInputSchemasV1)['widgets.item.add']['parse']> }> | ActionExecuteFailure> {
  const parsed = WidgetInstanceActionInputSchemasV1['widgets.item.add'].safeParse(input);
  if (!parsed.success) return failure('invalid_parameters');
  const args = parsed.data;
  const scope = readWidgetActionAccountScopeAdmissionV1(deps, args.surface, context);
  if (!scope.ok) return scope;
  let instance = args.instance;
  let definition = instance.definition.kind === 'inline' ? instance.definition.definition : null;
  if (instance.definition.kind === 'artifact') {
    if (!deps.widgetDefinitionArtifacts) return failure('widget_definition_unavailable');
    try {
      definition = await deps.widgetDefinitionArtifacts.get(instance.definition.artifactId, context.signal);
      const currentScope = readWidgetActionAccountScopeAdmissionV1(deps, args.surface, context);
      if (!currentScope.ok) return currentScope;
      if (!definition) return failure('widget_definition_not_found');
      if (args.surface.owner.kind === 'sessionBoard') instance = { ...instance,
        definition: { kind: 'inline', definition: projectWidgetDefinitionForSharedPublicationV1(definition) } };
    } catch (error) {
      if (context.signal?.aborted) return failure('cancelled');
      return failure(error instanceof Error && 'code' in error && typeof error.code === 'string'
        ? error.code : 'widget_definition_failed');
    }
  }
  const storedNetwork = definition && readWidgetDefinitionNetworkOverrideV1(definition);
  if (storedNetwork) {
    const ceiling = normalizeUiSurfaceCapabilityRequestV1(storedNetwork);
    const requested = normalizeUiSurfaceCapabilityRequestV1(instance.networkOverride ?? storedNetwork);
    if (!ceiling || !requested) return failure('invalid_parameters');
    const effective = intersectUiSurfaceNetworkPoliciesV1(requested, ceiling);
    if (effective.network !== requested.network || !sameStrictJsonValue(effective.networkOrigins, requested.networkOrigins)) {
      return failure('widget_network_change_requires_action');
    }
    if (instance.networkOverride === undefined && !isPublicProfileWidgetSurfaceV1(args.surface)) {
      instance = { ...instance, networkOverride: storedNetwork };
    }
  }
  if (args.surface.owner.kind !== 'sessionBoard') return { ok: true, input: { ...args, instance } };
  // The same Board grammar owns the privacy boundary at preview and at final upsert.
  const item = SessionSurfaceItemV1Schema.safeParse({ v: 1, title: instance.displayName ?? '',
    frame: 'card', height: { mode: 'auto', fallback: 'regular' }, source: { kind: 'widget', instance } });
  if (!item.success) return failure('invalid_widget_shared_content');
  return { ok: true, input: { ...args, instance } };
}
