import {
  PluginError,
} from '@happier-dev/plugin-sdk';
import type {
  ComposerReferenceResolutionV1,
  HookEventEnvelopeV1,
  PluginAgentCompositionResultV1,
  PluginContributionIdentityV1,
  PromptBlockV1,
} from '@happier-dev/protocol';
import { resolvePluginLocalizedStringV2Text as readLocalizedString } from '@happier-dev/protocol/plugins/contributions/public-types';

import { logger } from '@/ui/logger';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { TargetHookSessionRequester } from '@/plugins/runtime/lifecycle/contributions/targetHooks';
import { resolveAgentToolsDelivery } from '@/agent/tools/happierTools/runtime/resolveAgentToolsDelivery';
import { resolveAgentRoutingId } from '@/plugins/projection/registry/agentRoutingIdentity';
import type { ResolvedCatalogEntry } from '@/plugins/projection/registry/types';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { projectExecutablePluginToolCatalog } from '@/plugins/runtime/toolCatalog';
import type { ProjectedPluginToolCatalogEntry } from '@/plugins/runtime/toolCatalog';
import type { ResolvedPluginHookHandler } from '@/plugins/runtime/types';
import { dispatchPluginHookEvent } from './dispatchPluginHookEvent';

type HookPayload = Record<string, unknown>;
type HookRuntimeRegistry = Parameters<typeof dispatchPluginHookEvent>[0]['runtimeRegistry'];

export type ToolPromptContribution = Readonly<{
  pluginId: string;
  id: string;
  name?: string | null;
  title?: string | null;
  promptSnippet?: string | null;
  promptGuidelines?: readonly string[] | null;
}>;

/**
 * The one active next-turn tool selection. The provider loop owns its lifetime;
 * the existing native MCP bridge consumes it when registering this turn's tools.
 */
export type AgentCompositionToolSelection = Readonly<{
  /** Plugins whose valid composition result is consumed for this next turn. */
  managedPluginIds: readonly string[];
  /** Exact projected plugin tools admitted for composition-managed plugins. */
  selectedTools: readonly PluginContributionIdentityV1[];
  /**
   * Immutable executable descriptors admitted with this turn. These are a
   * turn-local selection snapshot, not another current catalog: MCP uses the
   * descriptor for listing and carries its process-local occurrence to the daemon
   * action owner for execution currentness.
   */
  selectedToolBindings: readonly AgentCompositionSelectedToolBinding[];
}>;

export type AgentCompositionSelectedToolBinding = Readonly<{
  tool: ProjectedPluginToolCatalogEntry;
  expectedContributorOccurrenceId: string;
}>;

export type AgentCompositionResolution = AgentCompositionToolSelection & Readonly<{
  toolPromptContributions: readonly ToolPromptContribution[];
  promptAssetBlocks: readonly PromptBlockV1[];
  additionalInstructions: readonly Readonly<{
    pluginId: string;
    text: string;
  }>[];
}>;

type AgentCompositionRuntimeRegistry = HookRuntimeRegistry & Pick<
  ResolvedExecutablePluginRuntimeRegistry,
  'contributes' | 'targetActionInvocations' | 'resolvePromptAssetBlocks' | 'readPluginOccurrenceId'
>;

const AGENT_TRANSFORM_HOOK_TIMEOUT_MS = 2_000;
const AGENT_STREAM_TOKEN_HOOK_TIMEOUT_MS = 100;
const AGENT_COMPOSITION_HANDLER_TIMEOUT_MS = 1_000;
const AGENT_COMPOSITION_AGGREGATE_TIMEOUT_MS = 3_000;
const MAX_AGENT_COMPOSITION_INSTRUCTIONS_PER_PLUGIN_BYTES = 8 * 1024;
const MAX_AGENT_COMPOSITION_INSTRUCTION_BYTES = 32 * 1024;

function isRecord(value: unknown): value is HookPayload {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readOptionalString(value: unknown): string | undefined {
  const normalized = typeof value === 'string' ? value.trim() : '';
  return normalized.length > 0 ? normalized : undefined;
}

function readTimestampMs(payload: HookPayload): number {
  const timestampMs = payload.timestampMs;
  return typeof timestampMs === 'number' && Number.isFinite(timestampMs) && timestampMs >= 0
    ? Math.trunc(timestampMs)
    : Date.now();
}

function buildHookEnvelope(params: Readonly<{
  eventId: HookEventEnvelopeV1['eventId'];
  category: HookEventEnvelopeV1['category'];
  scope: HookEventEnvelopeV1['scope'];
  payload: HookPayload;
}>): HookEventEnvelopeV1 {
  const sessionId = readOptionalString(params.payload.sessionId);
  const agentId = readOptionalString(params.payload.agentId);
  const turnId = readOptionalString(params.payload.turnId);
  return {
    hookVersion: 1,
    eventId: params.eventId,
    category: params.category,
    scope: params.scope,
    ...(sessionId ? { happySessionId: sessionId } : {}),
    ...(agentId ? { agentId } : {}),
    ...(turnId ? { turnId } : {}),
    timestampMs: readTimestampMs(params.payload),
    payload: params.payload,
  };
}

async function dispatchTransformHookWithRuntimeRegistry(params: Readonly<{
  runtimeRegistry: HookRuntimeRegistry;
  eventId: HookEventEnvelopeV1['eventId'];
  scope: HookEventEnvelopeV1['scope'];
  payload: HookPayload;
  signal?: AbortSignal;
}>): Promise<HookPayload> {
  const result = await dispatchPluginHookEvent({
    runtimeRegistry: params.runtimeRegistry,
    event: buildHookEnvelope({
      eventId: params.eventId,
      category: 'augmentation',
      scope: params.scope,
      payload: params.payload,
    }),
    handlerTimeoutMs: AGENT_TRANSFORM_HOOK_TIMEOUT_MS,
    ...(params.signal ? { context: { signal: params.signal } } : {}),
  });
  const transformed = result.aggregate?.result;
  return isRecord(transformed) ? transformed : params.payload;
}

export async function transformAgentContextThroughPluginRuntimeRegistry(
  runtimeRegistry: HookRuntimeRegistry,
  payload: HookPayload,
  options?: Readonly<{ signal?: AbortSignal }>,
): Promise<HookPayload> {
  return await dispatchTransformHookWithRuntimeRegistry({
    runtimeRegistry,
    eventId: 'agent.context.before',
    scope: 'agent',
    payload,
    ...(options?.signal ? { signal: options.signal } : {}),
  });
}

async function dispatchTransformHook(params: Readonly<{
  eventId: HookEventEnvelopeV1['eventId'];
  scope: HookEventEnvelopeV1['scope'];
  payload: HookPayload;
  signal?: AbortSignal;
}>): Promise<HookPayload> {
  let lease: Awaited<ReturnType<typeof acquireAuthoritativePluginRuntimeRegistryLease>> | null = null;
  try {
    lease = await acquireAuthoritativePluginRuntimeRegistryLease();
    return await dispatchTransformHookWithRuntimeRegistry({
      runtimeRegistry: lease.registry,
      eventId: params.eventId,
      scope: params.scope,
      payload: params.payload,
      ...(params.signal ? { signal: params.signal } : {}),
    });
  } catch {
    logger.debug('[plugins] Plugin transform hook dispatch failed; using prior payload', {
      hookId: params.eventId,
      error: 'plugin_hook_dispatch_failed',
    });
    return params.payload;
  } finally {
    if (lease) {
      await lease.release().catch(() => {
        logger.debug('[plugins] Failed to release plugin runtime registry lease after hook dispatch', {
          hookId: params.eventId,
          error: 'plugin_hook_registry_release_failed',
        });
      });
    }
  }
}

export async function transformSessionInputThroughPluginHooks(payload: HookPayload): Promise<HookPayload> {
  return await dispatchTransformHook({
    eventId: 'session.input.transform',
    scope: 'session',
    payload,
  });
}

export async function transformSessionInputThroughRuntimeRegistry(
  runtimeRegistry: HookRuntimeRegistry,
  payload: HookPayload,
  options?: Readonly<{ signal?: AbortSignal }>,
): Promise<HookPayload> {
  return await dispatchTransformHookWithRuntimeRegistry({
    runtimeRegistry,
    eventId: 'session.input.transform',
    scope: 'session',
    payload,
    ...(options?.signal ? { signal: options.signal } : {}),
  });
}

export async function transformAgentContextThroughPluginHooks(payload: HookPayload): Promise<HookPayload> {
  return await dispatchTransformHook({
    eventId: 'agent.context.before',
    scope: 'agent',
    payload,
  });
}

export async function transformAgentRequestThroughPluginHooks(
  payload: HookPayload,
  options?: Readonly<{ signal?: AbortSignal }>,
): Promise<HookPayload> {
  return await dispatchTransformHook({
    eventId: 'agent.request.before',
    scope: 'agent',
    payload,
    ...(options?.signal ? { signal: options.signal } : {}),
  });
}

export async function transformAgentRequestThroughRuntimeRegistry(
  runtimeRegistry: HookRuntimeRegistry,
  payload: HookPayload,
  options?: Readonly<{ signal?: AbortSignal }>,
): Promise<HookPayload> {
  try {
    return await dispatchTransformHookWithRuntimeRegistry({
      runtimeRegistry,
      eventId: 'agent.request.before',
      scope: 'agent',
      payload,
      ...(options?.signal ? { signal: options.signal } : {}),
    });
  } catch (error) {
    if (options?.signal?.aborted) throw error;
    logger.debug('[plugins] Plugin ACP request hook dispatch failed; using prior payload');
    return payload;
  }
}

export async function observeAgentStreamTokenThroughRuntimeRegistry(
  runtimeRegistry: HookRuntimeRegistry,
  payload: HookPayload,
): Promise<void> {
  const result = await dispatchPluginHookEvent({
    runtimeRegistry,
    event: buildHookEnvelope({
      eventId: 'agent.stream.token',
      category: 'lifecycle',
      scope: 'agent',
      payload,
    }),
    handlerTimeoutMs: AGENT_STREAM_TOKEN_HOOK_TIMEOUT_MS,
  });
  if (result.validationError) {
    logger.debug('[plugins] agent.stream.token payload validation failed (non-fatal)', {
      error: result.validationError,
    });
  }
}

export async function observeAgentStreamTokenThroughPluginHooks(payload: HookPayload): Promise<void> {
  let lease: Awaited<ReturnType<typeof acquireAuthoritativePluginRuntimeRegistryLease>> | null = null;
  try {
    lease = await acquireAuthoritativePluginRuntimeRegistryLease();
    await observeAgentStreamTokenThroughRuntimeRegistry(lease.registry, payload);
  } catch {
    logger.debug('[plugins] Plugin stream token hook dispatch failed (non-fatal)');
  } finally {
    if (lease) {
      await lease.release().catch(() => {
        logger.debug('[plugins] Failed to release plugin runtime registry lease after stream token hook dispatch');
      });
    }
  }
}

export async function resolvePluginToolPromptContributions(
  options?: Readonly<{ excludePluginIds?: readonly string[] }>,
): Promise<readonly ToolPromptContribution[]> {
  let lease: Awaited<ReturnType<typeof acquireAuthoritativePluginRuntimeRegistryLease>> | null = null;
  try {
    lease = await acquireAuthoritativePluginRuntimeRegistryLease();
    return resolvePluginToolPromptContributionsThroughRuntimeRegistry(
      lease.registry,
      options,
    );
  } catch {
    logger.debug('[plugins] Failed to resolve plugin tool prompt contributions');
    return Object.freeze([]);
  } finally {
    if (lease) {
      await lease.release().catch(() => {
        logger.debug('[plugins] Failed to release plugin runtime registry lease after tool prompt resolution');
      });
    }
  }
}

export function resolvePluginToolPromptContributionsThroughRuntimeRegistry(
  runtimeRegistry: HookRuntimeRegistry & Readonly<{
    contributes: Readonly<{
      actions?: readonly Readonly<{
        pluginId?: string;
        admittedTarget?: Readonly<{ declaration: Readonly<{
          id: string;
          title: string | Readonly<{ fallback: string }>;
          surfaces: readonly string[];
          tool?: Readonly<{
            name: string;
            title?: string | Readonly<{ fallback: string }>;
            promptSnippet?: string;
            promptGuidelines?: readonly string[];
          }>;
        }> }>;
      }>[];
    }>;
  }>,
  options?: Readonly<{ excludePluginIds?: readonly string[] }>,
): readonly ToolPromptContribution[] {
  const excludedPluginIds = new Set(options?.excludePluginIds ?? []);
  return Object.freeze((runtimeRegistry.contributes.actions ?? [])
    .flatMap((action) => {
      const pluginId = readOptionalString(action.pluginId);
      const declaration = action.admittedTarget?.declaration;
      const definition = declaration?.tool;
      if (
        !pluginId
        || !declaration
        || !definition
        || excludedPluginIds.has(pluginId)
        || (!definition.promptSnippet && (definition.promptGuidelines?.length ?? 0) === 0)
      ) {
        return [];
      }
      return [Object.freeze({
        pluginId,
        id: declaration.id,
        name: definition.name,
        title: readLocalizedString(definition.title ?? declaration.title),
        promptSnippet: definition.promptSnippet ?? null,
        promptGuidelines: definition.promptGuidelines ?? null,
      })];
    }));
}

export async function resolvePluginPromptAssetBlocks(params: Readonly<{
  agentId: string;
  onOptionalUnavailable?: (fact: import('@/agent/prompting/contributions/resolvePromptAssetContributionBlocks').OptionalPromptAssetUnavailable) => void;
  selectedAsset?: Readonly<{ pluginId: string; localId: string }>;
  sessionId?: string;
  machineId?: string;
  featureIds?: readonly string[];
  excludePluginIds?: readonly string[];
  signal?: AbortSignal;
}>): Promise<readonly import('@happier-dev/protocol').PromptBlockV1[]> {
  const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
  try {
    return await lease.registry.resolvePromptAssetBlocks(params);
  } finally {
    await lease.release();
  }
}

function qualifiedContributionKey(pluginId: string, localId: string): string {
  return `${pluginId}\0${localId}`;
}

function resolveAvailableAgentToolIds(params: Readonly<{
  runtimeRegistry: AgentCompositionRuntimeRegistry;
  pluginId: string;
  toolDelivery: ReturnType<typeof resolveAgentToolsDelivery>;
}>): readonly string[] {
  if (params.toolDelivery !== 'native_mcp') {
    return Object.freeze([]);
  }
  const availableToolIds = new Set(
    projectExecutablePluginToolCatalog(params.runtimeRegistry)
      .filter((tool) => tool.surfaces.includes('agent'))
      .map((tool) => tool.toolId),
  );
  return Object.freeze(params.runtimeRegistry.contributes.actions.flatMap((action) => (
    action.pluginId === params.pluginId
    && availableToolIds.has(`${params.pluginId}/${action.definition.id}`)
      ? [action.definition.id]
      : []
  )).slice(0, 128));
}

function resolvePromptAssetTarget(params: Readonly<{
  pluginId: string;
  reference: string | Readonly<{ pluginId: string; localId: string }>;
}>): Readonly<{ pluginId: string; localId: string }> {
  return typeof params.reference === 'string'
    ? { pluginId: params.pluginId, localId: params.reference }
    : params.reference;
}

function resolveCurrentPluginAgentIdentity(params: Readonly<{
  runtimeRegistry: AgentCompositionRuntimeRegistry;
  routingId: string | null;
}>): PluginContributionIdentityV1 | null {
  if (params.routingId === null) return null;
  const matches = (params.runtimeRegistry.contributes.agents ?? []).filter((agent) => (
    agent.id === params.routingId && typeof agent.pluginId === 'string' && agent.pluginId.length > 0
  ));
  if (matches.length !== 1) return null;
  const agent = matches[0]!;
  return Object.freeze({
    pluginId: agent.pluginId!,
    localId: agent.identity?.localId ?? agent.definition.id,
  });
}

function resolveApplicablePromptAssetIds(params: Readonly<{
  runtimeRegistry: AgentCompositionRuntimeRegistry;
  pluginId: string;
  promptAgent: PluginContributionIdentityV1 | null;
}>): readonly string[] {
  const { promptAgent } = params;
  if (!promptAgent) return Object.freeze([]);
  return Object.freeze((params.runtimeRegistry.contributes.promptAssets ?? []).flatMap((asset) => {
    if (asset.pluginId !== params.pluginId) return [];
    const target = resolvePromptAssetTarget({
      pluginId: asset.pluginId,
      reference: asset.definition.target.agent,
    });
    return target.pluginId === promptAgent.pluginId && target.localId === promptAgent.localId
      ? [asset.definition.id]
      : [];
  }).slice(0, 128));
}

function buildAgentCompositionEnvelope(params: Readonly<{
  sessionId: string;
  agentId: string;
  runtimeFamily: 'hostSession' | 'acpSession';
}>): HookEventEnvelopeV1 {
  return buildHookEnvelope({
    eventId: 'agent.composition.resolve',
    category: 'augmentation',
    scope: 'agent',
    payload: {
      sessionId: params.sessionId,
      agentId: params.agentId,
      runtimeFamily: params.runtimeFamily,
      declaredToolIds: [],
      declaredPromptAssetIds: [],
    },
  });
}

function buildHandlerScopedCompositionEnvelope(params: Readonly<{
  handler: ResolvedPluginHookHandler;
  envelope: HookEventEnvelopeV1;
  runtimeRegistry: AgentCompositionRuntimeRegistry;
  toolDelivery: ReturnType<typeof resolveAgentToolsDelivery>;
  promptAgent: PluginContributionIdentityV1 | null;
}>): HookEventEnvelopeV1 {
  const payload = isRecord(params.envelope.payload) ? params.envelope.payload : {};
  return Object.freeze({
    ...params.envelope,
    payload: Object.freeze({
      sessionId: payload.sessionId,
      agentId: payload.agentId,
      runtimeFamily: payload.runtimeFamily,
      declaredToolIds: resolveAvailableAgentToolIds({
        runtimeRegistry: params.runtimeRegistry,
        pluginId: params.handler.pluginId,
        toolDelivery: params.toolDelivery,
      }),
      declaredPromptAssetIds: resolveApplicablePromptAssetIds({
        runtimeRegistry: params.runtimeRegistry,
        pluginId: params.handler.pluginId,
        promptAgent: params.promptAgent,
      }),
    }),
  });
}

function isDeclaredCompositionSelection(params: Readonly<{
  selected: readonly string[] | undefined;
  declared: readonly string[];
}>): boolean {
  if (params.selected === undefined) return true;
  const declared = new Set(params.declared);
  return params.selected.every((id) => declared.has(id));
}

function readCompositionResult(value: unknown): PluginAgentCompositionResultV1 | null {
  return isRecord(value) ? value as PluginAgentCompositionResultV1 : null;
}

function selectedCompositionIds(params: Readonly<{
  selected: readonly string[] | undefined;
  declared: readonly string[];
}>): readonly string[] {
  return Object.freeze(params.selected === undefined ? [...params.declared] : [...params.selected]);
}

function deepFreezeTurnSnapshot<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value !== 'object' || value === null || seen.has(value)) return value;
  seen.add(value);
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if ('value' in descriptor) deepFreezeTurnSnapshot(descriptor.value, seen);
  }
  return Object.freeze(value);
}

function snapshotSelectedTool(tool: ProjectedPluginToolCatalogEntry): ProjectedPluginToolCatalogEntry {
  // The provider turn outlives the registry lease. Copy and freeze the bounded
  // projection before release so a reload or retained author object cannot
  // mutate this turn's advertised executable descriptor.
  return deepFreezeTurnSnapshot(structuredClone(tool));
}

function readAdditionalInstructionBytes(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}

const EMPTY_SELECTED_TOOLS: readonly PluginContributionIdentityV1[] = Object.freeze([]);
const EMPTY_SELECTED_TOOL_BINDINGS: readonly AgentCompositionSelectedToolBinding[] = Object.freeze([]);
const EMPTY_TOOL_PROMPT_CONTRIBUTIONS: readonly ToolPromptContribution[] = Object.freeze([]);
const EMPTY_AGENT_COMPOSITION_RESOLUTION: AgentCompositionResolution = Object.freeze({
  managedPluginIds: Object.freeze([]),
  selectedTools: EMPTY_SELECTED_TOOLS,
  selectedToolBindings: EMPTY_SELECTED_TOOL_BINDINGS,
  toolPromptContributions: EMPTY_TOOL_PROMPT_CONTRIBUTIONS,
  promptAssetBlocks: Object.freeze([]),
  additionalInstructions: Object.freeze([]),
});

/**
 * Resolves one next-turn Agent composition through the existing hook, action,
 * Resource, and prompt owners. It does not own a tool registry, persistence,
 * provider request mutation, or a Session lifecycle.
 */
export async function resolveAgentCompositionThroughRuntimeRegistry(
  runtimeRegistry: AgentCompositionRuntimeRegistry,
  params: Readonly<{
    sessionId: string;
    agentId: string;
    agentCatalogEntry?: ResolvedCatalogEntry | null;
    runtimeFamily: 'hostSession' | 'acpSession';
    machineId?: string;
    featureIds?: readonly string[];
    projectId?: string;
    sessionRequester?: TargetHookSessionRequester;
    /** The other person this work runs for; `null` where nobody is known. */
    requesterAccountId?: string | null;
    signal?: AbortSignal;
  }>,
): Promise<AgentCompositionResolution> {
  const routingId = resolveAgentRoutingId(params.agentId, runtimeRegistry.contributes.agents ?? []);
  const promptAgent = resolveCurrentPluginAgentIdentity({ runtimeRegistry, routingId });
  const toolDelivery = resolveAgentToolsDelivery(
    routingId ?? params.agentId,
    params.agentCatalogEntry === undefined ? runtimeRegistry.contributes : params.agentCatalogEntry,
  );
  const envelope = buildAgentCompositionEnvelope(params);
  let dispatch: Awaited<ReturnType<typeof dispatchPluginHookEvent>>;
  try {
    const dispatchComposition = () => dispatchPluginHookEvent({
      runtimeRegistry,
      event: envelope,
      context: { signal: params.signal, sessionRequester: params.sessionRequester,
        ...(params.requesterAccountId ? { actionRequesterAccountId: params.requesterAccountId } : {}) },
      handlerTimeoutMs: AGENT_COMPOSITION_HANDLER_TIMEOUT_MS,
      aggregateTimeoutMs: AGENT_COMPOSITION_AGGREGATE_TIMEOUT_MS,
      dispatchMode: 'concurrent',
      buildHandlerEvent: ({ handler, envelope: event }) => buildHandlerScopedCompositionEnvelope({
        handler,
        envelope: event,
        runtimeRegistry,
        toolDelivery,
        promptAgent,
      }),
    });
    dispatch = params.sessionRequester
      ? await runWithServerHttpBaseUrl(params.sessionRequester.account.serverHttpBaseUrl, dispatchComposition)
      : await dispatchComposition();
  } catch (error) {
    if (params.signal?.aborted) throw error;
    logger.debug('[plugins] Agent composition dispatch failed; preserving the static prompt contribution path', {
      error: 'agent_composition_dispatch_failed',
    });
    return emptyAgentCompositionResolution();
  }
  const handlers = runtimeRegistry.hookHandlersByHookId.get('agent.composition.resolve') ?? [];
  const handlersByKey = new Map<string, ResolvedPluginHookHandler>();
  for (const candidate of handlers) {
    const key = `${candidate.pluginId}\u0000${candidate.localId ?? ''}`;
    if (!handlersByKey.has(key)) handlersByKey.set(key, candidate);
  }
  const selectedToolKeys = new Set<string>();
  const selectedAssetRefs = new Map<string, Readonly<{ pluginId: string; localId: string }>>();
  const additionalInstructions: Array<Readonly<{ pluginId: string; text: string }>> = [];
  const managedPluginIds = new Set<string>();
  const instructionBytesByPluginId = new Map<string, number>();
  let aggregateInstructionBytes = 0;

  for (const outcome of dispatch.outcomes) {
    const handler = handlersByKey.get(`${outcome.pluginId}\u0000${outcome.localId ?? ''}`);
    if (!handler || outcome.status !== 'fulfilled') continue;
    const result = readCompositionResult(outcome.result);
    if (!result) continue;
    const declaredToolIds = resolveAvailableAgentToolIds({
      runtimeRegistry,
      pluginId: handler.pluginId,
      toolDelivery,
    });
    const declaredPromptAssetIds = resolveApplicablePromptAssetIds({
      runtimeRegistry,
      pluginId: handler.pluginId,
      promptAgent,
    });
    if (!isDeclaredCompositionSelection({ selected: result.enabledToolIds, declared: declaredToolIds })
      || !isDeclaredCompositionSelection({ selected: result.enabledPromptAssetIds, declared: declaredPromptAssetIds })) {
      logger.debug('[plugins] Ignoring Agent composition result with foreign or undeclared ids', {
        pluginId: handler.pluginId,
        hookId: handler.hookId,
      });
      continue;
    }
    managedPluginIds.add(handler.pluginId);
    for (const localId of selectedCompositionIds({
      selected: result.enabledToolIds,
      declared: declaredToolIds,
    })) {
      selectedToolKeys.add(qualifiedContributionKey(handler.pluginId, localId));
    }
    for (const localId of selectedCompositionIds({
      selected: result.enabledPromptAssetIds,
      declared: declaredPromptAssetIds,
    })) {
      const selectedAsset = Object.freeze({ pluginId: handler.pluginId, localId });
      selectedAssetRefs.set(
        qualifiedContributionKey(handler.pluginId, localId),
        selectedAsset,
      );
    }
    if (result.additionalInstructions) {
      const bytes = readAdditionalInstructionBytes(result.additionalInstructions);
      const pluginInstructionBytes = instructionBytesByPluginId.get(handler.pluginId) ?? 0;
      if (
        pluginInstructionBytes + bytes <= MAX_AGENT_COMPOSITION_INSTRUCTIONS_PER_PLUGIN_BYTES
        && aggregateInstructionBytes + bytes <= MAX_AGENT_COMPOSITION_INSTRUCTION_BYTES
      ) {
        instructionBytesByPluginId.set(handler.pluginId, pluginInstructionBytes + bytes);
        aggregateInstructionBytes += bytes;
        additionalInstructions.push(Object.freeze({
          pluginId: handler.pluginId,
          text: result.additionalInstructions,
        }));
      }
    }
  }

  params.signal?.throwIfAborted();
  let selectedTools: readonly PluginContributionIdentityV1[] = EMPTY_SELECTED_TOOLS;
  let selectedToolBindings: readonly AgentCompositionSelectedToolBinding[] = EMPTY_SELECTED_TOOL_BINDINGS;
  let toolPromptContributions: readonly ToolPromptContribution[] = EMPTY_TOOL_PROMPT_CONTRIBUTIONS;
  if (selectedToolKeys.size > 0) {
    const availableTools = projectExecutablePluginToolCatalog(runtimeRegistry)
      .filter((tool) => tool.surfaces.includes('agent'));
    const nextSelectedTools: PluginContributionIdentityV1[] = [];
    const nextSelectedToolBindings: AgentCompositionSelectedToolBinding[] = [];
    for (const tool of availableTools) {
      const separatorIndex = tool.toolId.indexOf('/');
      if (separatorIndex <= 0 || separatorIndex === tool.toolId.length - 1) continue;
      const pluginId = tool.toolId.slice(0, separatorIndex);
      const localId = tool.toolId.slice(separatorIndex + 1);
      if (!selectedToolKeys.has(qualifiedContributionKey(pluginId, localId))) continue;
      nextSelectedTools.push(Object.freeze({ pluginId, localId }));
      const occurrenceId = runtimeRegistry.readPluginOccurrenceId?.(pluginId)?.trim();
      // A partial registry must never turn an unbound local id into a live MCP
      // tool. The canonical executable registry always stamps this fact.
      if (!occurrenceId) continue;
      nextSelectedToolBindings.push(Object.freeze({
        tool: snapshotSelectedTool(tool),
        expectedContributorOccurrenceId: occurrenceId,
      }));
    }
    selectedTools = Object.freeze(nextSelectedTools);
    selectedToolBindings = Object.freeze(nextSelectedToolBindings);
    if (selectedTools.length > 0) {
      const promptContributionsByKey = new Map(
        resolvePluginToolPromptContributionsThroughRuntimeRegistry(runtimeRegistry)
          .map((tool) => [qualifiedContributionKey(tool.pluginId, tool.id), tool] as const),
      );
      toolPromptContributions = Object.freeze(selectedTools.flatMap((tool) => {
        const key = qualifiedContributionKey(tool.pluginId, tool.localId);
        const contribution = promptContributionsByKey.get(key);
        return contribution ? [contribution] : [];
      }));
    }
  }
  const promptAssetBlocks = (await Promise.all([...selectedAssetRefs.values()].map(async (selectedAsset) => {
    try {
      return await runtimeRegistry.resolvePromptAssetBlocks({
        agentId: routingId ?? params.agentId,
        sessionId: params.sessionId,
        ...(params.requesterAccountId === undefined ? {} : { requesterAccountId: params.requesterAccountId }),
        selectedAsset,
        ...(params.machineId ? { machineId: params.machineId } : {}),
        ...(params.featureIds ? { featureIds: params.featureIds } : {}),
        ...(params.projectId ? { projectId: params.projectId } : {}),
        ...(params.signal ? { signal: params.signal } : {}),
      });
    } catch (error) {
      if (params.signal?.aborted) throw error;
      logger.debug('[plugins] Ignoring unavailable Agent composition prompt asset', {
        pluginId: selectedAsset.pluginId,
        localId: selectedAsset.localId,
        error: 'prompt_asset_unavailable',
      });
      return Object.freeze([]) as readonly PromptBlockV1[];
    }
  }))).flat();
  return Object.freeze({
    managedPluginIds: Object.freeze([...managedPluginIds]),
    selectedTools,
    selectedToolBindings,
    toolPromptContributions,
    promptAssetBlocks: Object.freeze([...promptAssetBlocks]),
    additionalInstructions: Object.freeze(additionalInstructions),
  });
}

function emptyAgentCompositionResolution(): AgentCompositionResolution {
  return EMPTY_AGENT_COMPOSITION_RESOLUTION;
}

/**
 * Direct-runtime composition reads the canonical registry under one lease.
 * Plugin-local failures preserve the static prompt path; cancellation still
 * reaches the turn owner rather than being reclassified as a plugin failure.
 */
export async function resolveAgentCompositionThroughPluginHooks(params: Readonly<{
  sessionId: string;
  agentId: string;
  agentCatalogEntry?: ResolvedCatalogEntry | null;
  runtimeFamily: 'hostSession' | 'acpSession';
  machineId?: string;
  featureIds?: readonly string[];
  projectId?: string;
  signal?: AbortSignal;
}>): Promise<AgentCompositionResolution> {
  let lease: Awaited<ReturnType<typeof acquireAuthoritativePluginRuntimeRegistryLease>> | null = null;
  try {
    lease = await acquireAuthoritativePluginRuntimeRegistryLease();
    return await resolveAgentCompositionThroughRuntimeRegistry(lease.registry, params);
  } catch (error) {
    if (params.signal?.aborted) throw error;
    logger.debug('[plugins] Agent composition failed; preserving the prior prompt contribution path', {
      error: 'agent_composition_failed',
    });
    return emptyAgentCompositionResolution();
  } finally {
    if (lease) {
      await lease.release().catch(() => {
        logger.debug('[plugins] Failed to release plugin runtime registry lease after Agent composition');
      });
    }
  }
}

/**
 * Resolves through the currently leased canonical target-registration adapter.
 * The caller owns prompt delivery; this helper owns no reference persistence,
 * provider selection, or fallback registry.
 */
export async function resolvePluginComposerReferenceThroughRuntimeRegistry(
  runtimeRegistry: Pick<ResolvedExecutablePluginRuntimeRegistry, 'composerReferences'>,
  params: Readonly<{
    reference: PluginContributionIdentityV1;
    candidateId: string;
    signal: AbortSignal;
  }>,
): Promise<ComposerReferenceResolutionV1> {
  const references = runtimeRegistry.composerReferences;
  if (!references) {
    throw new PluginError({
      code: 'composer_reference_unavailable',
      message: 'Composer references are unavailable',
    });
  }
  return await references.resolve(params);
}

export async function resolvePluginComposerReference(params: Readonly<{
  reference: PluginContributionIdentityV1;
  candidateId: string;
  signal: AbortSignal;
}>): Promise<ComposerReferenceResolutionV1> {
  const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
  try {
    return await resolvePluginComposerReferenceThroughRuntimeRegistry(lease.registry, params);
  } finally {
    await lease.release();
  }
}
