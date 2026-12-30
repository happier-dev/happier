import type { ActionExecuteFailure } from '../actions/actionExecutionResult.js';
import type { ActionExecutorContext, ActionExecutorDeps } from '../actions/executor/types.js';
import { SessionSurfaceItemV1Schema } from '../sessions/board/item.js';
import { WidgetInstanceActionInputSchemasV1, type WidgetExpectedPageV1 } from './actionsV1.js';
import { readWidgetActionAccountScopeAdmissionV1 } from './widgetActionScopeV1.js';
import { projectWidgetAreaReadExceptionV1 } from './widgetAreaReadFailureV1.js';
import { projectWidgetDefinitionForSharedPublicationV1, readWidgetDefinitionNetworkOverrideV1, type WidgetDefinitionV1 } from './widgetDefinitionV1.js';
import { intersectUiSurfaceNetworkPoliciesV1, normalizeUiSurfaceCapabilityRequestV1 } from '../plugins/contributions/ui/hostedHtmlCapabilitiesV1.js';
import type { WidgetInstanceV1, WidgetSurfaceRefV1 } from './widgetInstanceV1.js';
import type { WidgetLayoutGroupV1 } from './widgetLayoutItemV1.js';
import type { HomeHubLayoutIntent } from '../home/homeHubLayoutV1.js';
import type { WorkBoardIntentV1 } from '../boards/workBoardV1.js';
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

/** Placed pages keep the network their definitions have at the review, which names it with their Actions. */
async function preparePlacedPages(
  deps: Pick<ActionExecutorDeps, 'widgetAccountScope' | 'widgetDefinitionArtifacts'>, surface: WidgetSurfaceRefV1,
  instances: readonly WidgetInstanceV1[], expectedPages: readonly WidgetExpectedPageV1[] | undefined, context: ActionExecutorContext,
): Promise<Readonly<{ ok: true; instances: readonly WidgetInstanceV1[]; pages: Readonly<{ expectedPages?: WidgetExpectedPageV1[] }> }> | ActionExecuteFailure> {
  const ids = [...new Set(instances.flatMap(instance =>
    instance.definition.kind === 'artifact' ? [instance.definition.artifactId] : []))];
  const definitions = new Map<string, WidgetDefinitionV1>();
  if (ids.length > 0) {
    const scope = readWidgetActionAccountScopeAdmissionV1(deps, surface, context);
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
  return { ok: true, pages: admitted.pages, instances: instances.map(instance => captureStoredNetwork(instance,
    instance.definition.kind === 'inline' ? instance.definition.definition
      : instance.definition.kind === 'artifact' ? definitions.get(instance.definition.artifactId) ?? null : null, surface)) };
}

/** A group's pages are captured like one placed widget. */
export async function prepareWidgetGroupPublicationV1(
  deps: Pick<ActionExecutorDeps, 'widgetAccountScope' | 'widgetDefinitionArtifacts'>,
  input: unknown, context: ActionExecutorContext,
): Promise<Readonly<{ ok: true; input: ReturnType<(typeof WidgetInstanceActionInputSchemasV1)['widgets.group.add']['parse']> }> | ActionExecuteFailure> {
  const parsed = WidgetInstanceActionInputSchemasV1['widgets.group.add'].safeParse(input);
  if (!parsed.success) return failure('invalid_parameters');
  const { expectedPages, ...args } = parsed.data;
  const prepared = await preparePlacedPages(deps, args.surface, args.group.children.map(child => child.instance), expectedPages, context);
  if (!prepared.ok) return prepared;
  return { ok: true, input: { ...args, group: withInstances(args.group, prepared.instances), ...prepared.pages } };
}

const withInstances = (group: WidgetLayoutGroupV1, instances: readonly WidgetInstanceV1[]): WidgetLayoutGroupV1 =>
  ({ ...group, children: group.children.map((child, index) => ({ ...child, instance: instances[index]! })) });

type LayoutInput = Readonly<{ intent: HomeHubLayoutIntent | WorkBoardIntentV1; expectedPages?: readonly WidgetExpectedPageV1[] }>;

/** A layout request that places a page is prepared like the widget Action for the same placement. */
export async function prepareWidgetLayoutPublicationV1<T extends LayoutInput>(
  deps: Pick<ActionExecutorDeps, 'widgetAccountScope' | 'widgetDefinitionArtifacts'>,
  input: T, surface: WidgetSurfaceRefV1, context: ActionExecutorContext,
): Promise<Readonly<{ ok: true; input: T }> | ActionExecuteFailure> {
  const { expectedPages, ...args } = input;
  const { intent } = args;
  if (intent.kind !== 'widget_add' && intent.kind !== 'add' && intent.kind !== 'group_add') return { ok: true, input };
  const prepared = await preparePlacedPages(deps, surface,
    intent.kind === 'group_add' ? intent.group.children.map(child => child.instance) : [intent.instance], expectedPages, context);
  if (!prepared.ok) return prepared;
  const placed = intent.kind === 'group_add' ? { ...intent, group: withInstances(intent.group, prepared.instances) }
    : { ...intent, instance: prepared.instances[0]! };
  return { ok: true, input: { ...args, intent: placed, ...prepared.pages } as T };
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
