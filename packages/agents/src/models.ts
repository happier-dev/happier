import type { AgentId, CanonicalAgentId } from './types.js';
import { mergeAuthoredWithGeneratedAgentFacts, readBundledAgentFact } from './definitions/generatedFacts.js';
import type { AgentModelDescriptor } from '@happier-dev/protocol';

export type {
  AgentModelDescriptor,
  AgentModelOption,
  AgentModelOptionValueId,
} from '@happier-dev/protocol';

export type AgentModelNonAcpApplyScope = 'spawn_only' | 'next_prompt';

export type AgentModelConfig = Readonly<{
  supportsSelection: boolean;
  /**
   * When true, the provider accepts arbitrary model IDs even if we cannot list them.
   *
   * This is intended for CLIs like Claude Code where the set of available models
   * can depend on account state and/or interactive flows.
   */
  supportsFreeform?: boolean;
  /**
   * Optional provider-owned guard for freeform model ids.
   *
   * When absent, `supportsFreeform` means any non-empty model id can be entered.
   * When present, freeform ids must start with one of these prefixes. This keeps
   * provider-scoped remembered selections from preserving stale ids from another
   * provider while still allowing new provider-native model versions.
   */
  freeformModelIdPrefixes?: readonly string[];
  /**
   * How model changes should be described/applied for non-ACP sessions.
   *
   * ACP sessions may support live switching through advertised configuration or
   * the legacy `session/set_model` method; callers should
   * treat those as `live` regardless of this value.
   */
  nonAcpApplyScope: AgentModelNonAcpApplyScope;
  /**
   * ACP-specific model switching behavior hint for UI “effective policy” copy.
   *
   * - set_model: runtime can switch models without restarting the session
   * - restart_session: changing the model requires starting a new underlying session
   */
  acpApplyBehavior?: 'set_model' | 'restart_session';
  /**
   * Optional ACP `session/set_config_option` id used for model selection when declared.
   *
   * Many agents expose a `model` config option, but this is not guaranteed by ACP.
   */
  acpModelConfigOptionId?: string | null;
  /**
   * Controls whether Happy should attempt dynamic model probing for this provider.
   *
   * - `auto`: best-effort dynamic probing (CLI command and/or ACP session)
   * - `static-only`: skip dynamic probing and use catalog defaults only
   */
  dynamicProbe?: 'auto' | 'static-only';
  /** Optional account/environment control for dynamic model discovery. */
  dynamicProbeControl?: Readonly<{
    accountSettingId: string;
    environmentVariable?: string;
  }>;
  /** Same-plugin Provider catalog observed with one exact connected-account purpose. */
  nativeCatalogObservation?: Readonly<{
    providerLocalId: string;
    purpose: string;
    connectedServiceId: string;
    /** Ordered native credential sources; host owns reads, shell execution and HTTP. */
    nativeTarget?: Readonly<{
      endpointEnvironmentVariable?: string;
      credentialSources: readonly (
        | Readonly<{ kind: 'environment'; variable: string; headers: readonly Readonly<{ name: string; format: 'raw' | 'bearer' }>[] }>
        | Readonly<{ kind: 'jsonFile'; fileId: string; jsonPath: readonly string[]; defaultEndpointOnly?: boolean;
            /** When present, jsonPath is relative to the saved sign-in. The pin map is on the document. */
            pinnedEndpoint?: Readonly<{
              signInPath: readonly string[];
              urlPath: readonly string[];
              expiresAtPath: readonly string[];
              certificatePinsPath: readonly string[];
            }>;
            headers: readonly Readonly<{ name: string; format: 'raw' | 'bearer' }>[] }>
        | Readonly<{ kind: 'jsonCommand'; fileId: string; jsonPath: readonly string[]; requiredSettingSource: string;
            maxCredentialLength: number; headers: readonly Readonly<{ name: string; format: 'raw' | 'bearer' }>[] }>
      )[];
    }>;
  }>;
  /** A conversation held on a Provider can't be opened by the Agent's own sign-in. */
  conversationStaysWithProvider?: true;
  defaultMode: string | null;
  allowedModes: readonly string[];
  staticModels?: readonly AgentModelDescriptor[];
}>;

const AUTHORED_AGENT_MODEL_CONFIG: Readonly<Partial<Record<CanonicalAgentId, AgentModelConfig>>> = Object.freeze({});

export type AgentModelConfigFact = AgentModelConfig | null;

export const CANONICAL_AGENT_MODEL_CONFIG: Readonly<Record<CanonicalAgentId, AgentModelConfigFact>> =
  mergeAuthoredWithGeneratedAgentFacts<AgentModelConfig, null>({
    authored: AUTHORED_AGENT_MODEL_CONFIG,
    label: 'model config',
    readGenerated: (definition) => 'modelConfig' in definition ? definition.modelConfig : undefined,
    resolveMissing: () => null,
  });

export const AGENT_MODEL_CONFIG: Readonly<Record<CanonicalAgentId, AgentModelConfigFact>> = CANONICAL_AGENT_MODEL_CONFIG;

export function getAgentModelConfig(agentId: AgentId): AgentModelConfig | null {
  return readBundledAgentFact(AGENT_MODEL_CONFIG, agentId);
}

/** Whether going to the Agent's own sign-in would leave the conversation behind with the Provider it ran on. */
export function leavesConversationWithProvider(agentId: AgentId | null | undefined, change: Readonly<{
  ranOnProvider: boolean;
  hasMessages: boolean;
  toOwnSignIn: boolean;
}>): boolean {
  return change.ranOnProvider && change.hasMessages && change.toOwnSignIn
    && agentId != null && getAgentModelConfig(agentId)?.conversationStaysWithProvider === true;
}

/** Catalog-only callers must not treat compatibility selection modes as offered descriptors. */
export function getAgentStaticModels(
  agentId: AgentId,
  options?: Readonly<{ catalogOnly?: boolean }>,
): readonly AgentModelDescriptor[] {
  const config = getAgentModelConfig(agentId);
  if (config == null) {
    return [];
  }
  const staticModels = Array.isArray(config.staticModels) && config.staticModels.length > 0
    ? config.staticModels
    : options?.catalogOnly === true ? [] : config.allowedModes.map((id) => ({ id, name: id }));

  const seen = new Set<string>();
  return staticModels.filter((model) => {
    const id = typeof model.id === 'string' ? model.id.trim() : '';
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

export type AgentFreeformModelIdConfig = Readonly<{
  supportsFreeform?: boolean;
  freeformModelIdPrefixes?: readonly string[];
}>;

function normalizeFreeformModelId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function hasConstrainedFreeformModelIds(modelConfig: AgentFreeformModelIdConfig): boolean {
  return Array.isArray(modelConfig.freeformModelIdPrefixes)
    && modelConfig.freeformModelIdPrefixes.some((prefix) => normalizeFreeformModelId(prefix).length > 0);
}

export function isFreeformModelIdAllowed(
  modelConfig: AgentFreeformModelIdConfig,
  modelId: unknown,
): boolean {
  if (modelConfig.supportsFreeform !== true) return false;
  const normalized = normalizeFreeformModelId(modelId);
  if (!normalized) return false;
  const prefixes = (modelConfig.freeformModelIdPrefixes ?? [])
    .map((prefix) => normalizeFreeformModelId(prefix))
    .filter(Boolean);
  if (prefixes.length === 0) return true;
  return prefixes.some((prefix) => normalized.startsWith(prefix));
}
