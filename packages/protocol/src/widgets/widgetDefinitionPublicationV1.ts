import type { ActionExecuteFailure } from '../actions/actionExecutionResult.js';
import type { ActionExecutorContext, ActionExecutorDeps } from '../actions/executor/types.js';
import { SessionSurfaceItemV1Schema } from '../sessions/board/item.js';
import { WidgetInstanceActionInputSchemasV1, type WidgetExpectedPageV1 } from './actionsV1.js';
import { readWidgetActionAccountScopeAdmissionV1 } from './widgetActionScopeV1.js';
import { projectWidgetAreaReadExceptionV1 } from './widgetAreaReadFailureV1.js';
import { projectWidgetDefinitionForSharedPublicationV1, readWidgetDefinitionNetworkOverrideV1, type WidgetDefinitionV1 } from './widgetDefinitionV1.js';
import { intersectUiSurfaceNetworkPoliciesV1, normalizeUiSurfaceCapabilityRequestV1 } from '../plugins/contributions/ui/hostedHtmlCapabilitiesV1.js';
import type { WidgetInstanceV1, WidgetSurfaceRefV1 } from './widgetInstanceV1.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { isPublicProfileWidgetSurfaceV1 } from './widgetPublicProfileAdmissionV1.js';

const failure = (errorCode: string): ActionExecuteFailure => ({ ok: false, errorCode, error: errorCode });

const caughtFailure = (error: unknown, signal?: AbortSignal) => failure(signal?.aborted ? 'cancelled'
  : error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'widget_definition_failed');

/**
 * A reference stays live, so its request carries what the page asked for when it was reviewed. The review
 * shows that, and the approved placement comes back here: another request of the page needs a new yes.
 */
function admitExpectedPages(definitions: readonly WidgetDefinitionV1[], expected: readonly WidgetExpectedPageV1[] | undefined):
  Readonly<{ ok: true; pages: Readonly<{ expectedPages?: WidgetExpectedPageV1[] }> }> | ActionExecuteFailure {
  const pages = definitions.map((definition): WidgetExpectedPageV1 => {
    const { id, body } = definition;
    const network = readWidgetDefinitionNetworkOverrideV1(definition);
    return { artifactId: id, ...(network ? { network } : {}),
      ...(body.kind === 'html' && body.requestedCapabilities ? { requestedCapabilities: body.requestedCapabilities } : {}) };
  });
  if (expected && !sameStrictJsonValue(expected, pages)) return failure('approval_stale');
  return { ok: true, pages: pages.length > 0 ? { expectedPages: pages } : {} };
}

/** A placed page keeps the network its definition had when it was reviewed, unless the placement names its own. */
function captureStoredNetwork<T extends WidgetInstanceV1>(instance: T, definition: WidgetDefinitionV1 | null, surface: WidgetSurfaceRefV1): T {
  const network = definition && readWidgetDefinitionNetworkOverrideV1(definition);
  return network && instance.networkOverride === undefined && !isPublicProfileWidgetSurfaceV1(surface)
    ? { ...instance, networkOverride: network } : instance;
}

/** A group's pages are captured like one placed widget, so its review names their network and Actions. */
export async function prepareWidgetGroupPublicationV1(
  deps: Pick<ActionExecutorDeps, 'widgetAccountScope' | 'widgetDefinitionArtifacts'>,
  input: unknown, context: ActionExecutorContext,
): Promise<Readonly<{ ok: true; input: ReturnType<(typeof WidgetInstanceActionInputSchemasV1)['widgets.group.add']['parse']> }> | ActionExecuteFailure> {
  const parsed = WidgetInstanceActionInputSchemasV1['widgets.group.add'].safeParse(input);
  if (!parsed.success) return failure('invalid_parameters');
  const args = parsed.data;
  const { expectedPages, ...rest } = args;
  const ids = [...new Set(args.group.children.flatMap(({ instance }) =>
    instance.definition.kind === 'artifact' ? [instance.definition.artifactId] : []))];
  const definitions = new Map<string, WidgetDefinitionV1>();
  if (ids.length > 0) {
    const scope = readWidgetActionAccountScopeAdmissionV1(deps, args.surface, context);
    if (!scope.ok) return scope;
    const port = deps.widgetDefinitionArtifacts;
    if (!port) return failure('widget_definition_unavailable');
    try {
      for (const definition of await Promise.all(ids.map(id => port.get(id, context.signal)))) {
        if (!definition) return failure('widget_definition_not_found');
        definitions.set(definition.id, definition);
      }
    } catch (error) {
      // The Gallery's review keeps Add possible while a read can still be tried again.
      return context.signal?.aborted ? failure('cancelled') : projectWidgetAreaReadExceptionV1(error);
    }
  }
  const admitted = admitExpectedPages([...definitions.values()], expectedPages);
  if (!admitted.ok) return admitted;
  const children = args.group.children.map(child => ({ ...child, instance: captureStoredNetwork(child.instance,
    child.instance.definition.kind === 'inline' ? child.instance.definition.definition
      : child.instance.definition.kind === 'artifact' ? definitions.get(child.instance.definition.artifactId) ?? null : null, args.surface) }));
  return { ok: true, input: { ...rest, group: { ...args.group, children }, ...admitted.pages } };
}

/** Copies capture stored egress before admission; Session publication also captures the body. */
export async function prepareWidgetDefinitionPublicationV1(
  deps: Pick<ActionExecutorDeps, 'widgetAccountScope' | 'widgetDefinitionArtifacts'>,
  input: unknown, context: ActionExecutorContext,
): Promise<Readonly<{ ok: true; input: ReturnType<(typeof WidgetInstanceActionInputSchemasV1)['widgets.item.add']['parse']> }> | ActionExecuteFailure> {
  const parsed = WidgetInstanceActionInputSchemasV1['widgets.item.add'].safeParse(input);
  if (!parsed.success) return failure('invalid_parameters');
  const { expectedPages, ...args } = parsed.data;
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
    } catch (error) { return caughtFailure(error, context.signal); }
  }
  const admittedPages = admitExpectedPages(instance.definition.kind === 'artifact' && definition ? [definition] : [], expectedPages);
  if (!admittedPages.ok) return admittedPages;
  const storedNetwork = definition && readWidgetDefinitionNetworkOverrideV1(definition);
  if (storedNetwork) {
    const ceiling = normalizeUiSurfaceCapabilityRequestV1(storedNetwork);
    const requested = normalizeUiSurfaceCapabilityRequestV1(instance.networkOverride ?? storedNetwork);
    if (!ceiling || !requested) return failure('invalid_parameters');
    const effective = intersectUiSurfaceNetworkPoliciesV1(requested, ceiling);
    if (effective.network !== requested.network || !sameStrictJsonValue(effective.networkOrigins, requested.networkOrigins)) {
      return failure('widget_network_change_requires_action');
    }
    instance = captureStoredNetwork(instance, definition, args.surface);
  }
  if (args.surface.owner.kind !== 'sessionBoard') return { ok: true, input: { ...args, instance, ...admittedPages.pages } };
  // The same Board grammar owns the privacy boundary at preview and at final upsert.
  const item = SessionSurfaceItemV1Schema.safeParse({ v: 1, title: instance.displayName ?? '',
    frame: 'card', height: { mode: 'auto', fallback: 'regular' }, source: { kind: 'widget', instance } });
  if (!item.success) return failure('invalid_widget_shared_content');
  return { ok: true, input: { ...args, instance } };
}
