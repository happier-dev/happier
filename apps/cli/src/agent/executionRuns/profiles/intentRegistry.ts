import { readAgentRoutingIdForContributionIdentity } from '@happier-dev/agents/runtime/identity/routing';
import type {
  ExecutionRunIntent,
  PluginExecutionRunProfileContributionV2,
  PluginSourceCustodyV1,
  PromptBlockV1,
} from '@happier-dev/protocol';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { createPluginContributionIdentity } from '@happier-dev/protocol/plugins/contribution-identity';
import { PluginSourceCustodyV1Schema, pluginSourceCustodyV1Equal } from '@happier-dev/protocol/plugins/runtime/sourceCustody';
import { compilePluginJsonSchema, isValidPluginJsonSchemaValue } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { ReviewEngineScope } from '@happier-dev/protocol/reviews/reviewEngines';
import {
  projectReviewRunnerOptionContextV1,
  readHiddenReviewRunnerOptionPathsV1,
  readReviewEngineOptionsV1,
} from '@happier-dev/protocol/reviews/reviewStart';
import { readPersistedBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';

import type { ExecutionRunIntentProfile } from './ExecutionRunIntentProfile';
import { ReviewProfile } from './review/ReviewProfile';
import { PlanProfile } from './plan/PlanProfile';
import { DelegateProfile } from './delegate/DelegateProfile';
import { SideQuestionProfile } from './sideQuestion/SideQuestionProfile';
import { VoiceAgentProfile } from './voiceAgent/VoiceAgentProfile';
import { MemoryHintsProfile } from './memoryHints/MemoryHintsProfile';
import { TaskProfile } from './task/TaskProfile';
import { AgentProfile } from './agent/AgentProfile';
import { ScmCommitMessageProfile } from '@/agent/runtime/bridges/executionRun/kinds/scmCommitMessage/ScmCommitMessageProfile';
import { ScmDiffSummaryProfile } from '@/agent/runtime/bridges/executionRun/kinds/scmDiffSummary/ScmDiffSummaryProfile';
import {
  evaluateContributionAvailability,
  type ContributionPolicyFacts,
} from '@/plugins/runtime/policy/evaluate';

const PROFILES: Record<ExecutionRunIntent, ExecutionRunIntentProfile> = {
  review: ReviewProfile,
  plan: PlanProfile,
  delegate: DelegateProfile,
  agent: AgentProfile,
  task: TaskProfile,
  voice_agent: VoiceAgentProfile,
  side_question: SideQuestionProfile,
  memory_hints: MemoryHintsProfile,
  scm_commit_message: ScmCommitMessageProfile,
  scm_diff_summary: ScmDiffSummaryProfile,
};

const BUILT_IN_PROFILE_MAP: ReadonlyMap<ExecutionRunIntent, ExecutionRunIntentProfile> = Object.freeze(
  new Map(Object.entries(PROFILES) as [ExecutionRunIntent, ExecutionRunIntentProfile][]),
);

export type ExecutionRunProfileContributionCatalog = Readonly<{
  builtInProfilesByIntent: ReadonlyMap<ExecutionRunIntent, ExecutionRunIntentProfile>;
  profileDescriptorsById: ReadonlyMap<string, OwnedExecutionRunProfileDescriptor>;
  profileDescriptorIdsByIntent: ReadonlyMap<ExecutionRunIntent, readonly string[]>;
  runtimeProfilesById: ReadonlyMap<string, ExecutionRunIntentProfile>;
  resolveAgentIdentity?: ExecutionRunProfileCatalogOptions['resolveAgentIdentity'];
}>;

export type ExecutionRunProfileContributionCatalogInput =
  | PluginExecutionRunProfileContributionV2
  | Readonly<{
    pluginId: string;
    sourceCustody: PluginSourceCustodyV1;
    definition: PluginExecutionRunProfileContributionV2;
  }>;

export type OwnedExecutionRunProfileDescriptor = Readonly<{
  pluginId: string | null;
  sourceCustody: PluginSourceCustodyV1 | null;
  qualifiedId: string;
  definition: PluginExecutionRunProfileContributionV2;
  compatibleAgentIds: readonly string[];
}>;

export type ExecutionRunProfileCatalogOptions = Readonly<{
  resolveReviewScmScope?: Parameters<NonNullable<ExecutionRunIntentProfile['prepareStartParams']>>[0]['resolveReviewScmScope'];
  loadScmCommitMessageContext?: Parameters<NonNullable<ExecutionRunIntentProfile['prepareStartParams']>>[0]['loadScmCommitMessageContext'];
  captureScmCommitTarget?: Parameters<NonNullable<ExecutionRunIntentProfile['prepareStartParams']>>[0]['captureScmCommitTarget'];
  agentRoutingIds?: ReadonlyMap<string, string>;
  resolveAgentIdentity?: (agentId: string) => Readonly<{
    pluginId: string;
    localId: string;
  }> | null;
  resolvePolicyFacts?: (params: Readonly<{
    descriptor: OwnedExecutionRunProfileDescriptor;
    agentId: string;
    request: Parameters<NonNullable<ExecutionRunIntentProfile['prepareStartParams']>>[0]['request'];
  }>) => ContributionPolicyFacts;
  resolvePromptAssetBlocks?: (params: Readonly<{
    descriptor: OwnedExecutionRunProfileDescriptor;
    promptAsset: Readonly<{ pluginId: string; localId: string }>;
    agentId: string;
    request: Parameters<NonNullable<ExecutionRunIntentProfile['prepareStartParams']>>[0]['request'];
    cwd: string;
  }>) => Promise<readonly PromptBlockV1[]>;
}>;

export class ExecutionRunProfileSelectionError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

function failProfileSelection(code: string, message: string): never {
  throw new ExecutionRunProfileSelectionError(code, message);
}

function qualifyReference(
  ownerPluginId: string | null,
  reference: PluginExecutionRunProfileContributionV2['promptAsset'],
): Readonly<{ pluginId: string; localId: string }> {
  if (typeof reference !== 'string') return reference;
  if (!ownerPluginId) {
    return failProfileSelection(
      'execution_run_profile_identity_invalid',
      'Unowned execution-run profiles must use qualified contribution references',
    );
  }
  return Object.freeze({ pluginId: ownerPluginId, localId: reference });
}

function resolveCompatibleAgentId(
  descriptor: OwnedExecutionRunProfileDescriptor,
  request: Parameters<NonNullable<ExecutionRunIntentProfile['prepareStartParams']>>[0]['request'],
  options: ExecutionRunProfileCatalogOptions,
): string {
  const requestedAgentId = request.backendTarget.kind === 'builtInAgent'
    ? request.backendTarget.agentId
    : request.backendTarget.kind === 'backend' && request.backendTarget.sourceKind !== 'configured'
      ? request.backendTarget.backendId
      : null;
  if (!requestedAgentId) {
    return failProfileSelection(
      'execution_run_profile_agent_incompatible',
      `Execution-run profile '${descriptor.qualifiedId}' is not compatible with the selected Agent`,
    );
  }
  if (!isCompatibleAgentId(descriptor, requestedAgentId, options)) {
    return failProfileSelection(
      'execution_run_profile_agent_incompatible',
      `Execution-run profile '${descriptor.qualifiedId}' is not compatible with the selected Agent`,
    );
  }
  return requestedAgentId;
}

function isCompatibleAgentId(
  descriptor: OwnedExecutionRunProfileDescriptor,
  requestedAgentId: string,
  options: Pick<ExecutionRunProfileCatalogOptions, 'resolveAgentIdentity'>,
): boolean {
  if (!options.resolveAgentIdentity) return descriptor.compatibleAgentIds.includes(requestedAgentId);
  const requestedIdentity = options.resolveAgentIdentity(requestedAgentId);
  if (!requestedIdentity) return false;
  return descriptor.definition.compatibleAgents.some((reference) => {
    const compatibleIdentity = readProfileAgentIdentity(descriptor.pluginId, reference);
    return compatibleIdentity?.pluginId === requestedIdentity.pluginId
      && compatibleIdentity.localId === requestedIdentity.localId;
  });
}

function readProfileAgentIdentity(
  pluginId: string | null,
  reference: PluginExecutionRunProfileContributionV2['compatibleAgents'][number],
) {
  return typeof reference !== 'string' ? reference : pluginId ? { pluginId, localId: reference } : null;
}

function profileDefaultsPatch(
  descriptor: PluginExecutionRunProfileContributionV2,
): Readonly<{ retentionPolicy: 'ephemeral' | 'resumable'; runClass: 'bounded' | 'long_lived'; ioMode: 'request_response' | 'streaming' }> {
  return Object.freeze({
    retentionPolicy: descriptor.defaults.retention,
    runClass: descriptor.defaults.runClass === 'longLived' ? 'long_lived' : 'bounded',
    ioMode: descriptor.defaults.io === 'requestResponse' ? 'request_response' : 'streaming',
  });
}

function normalizeDescriptor(
  input: ExecutionRunProfileContributionCatalogInput,
  agentRoutingIds: ExecutionRunProfileCatalogOptions['agentRoutingIds'],
): OwnedExecutionRunProfileDescriptor {
  const owned = 'definition' in input;
  const definition = owned ? input.definition : input;
  const pluginId = owned ? input.pluginId : null;
  const sourceCustody = owned ? input.sourceCustody : null;
  return {
    pluginId,
    sourceCustody,
    qualifiedId: pluginId
      ? buildQualifiedPluginContributionKey(createPluginContributionIdentity({ pluginId, localId: definition.id }))
      : definition.id,
    definition,
    compatibleAgentIds: definition.compatibleAgents.flatMap(reference => {
      if (!agentRoutingIds) return [typeof reference === 'string' ? reference : reference.localId];
      const identity = readProfileAgentIdentity(pluginId, reference);
      const routingId = identity && readAgentRoutingIdForContributionIdentity(agentRoutingIds, identity);
      return routingId ? [routingId] : [];
    }),
  };
}

function withDescriptorBehavior(
  baseProfile: ExecutionRunIntentProfile,
  ownedDescriptor: OwnedExecutionRunProfileDescriptor,
  options: ExecutionRunProfileCatalogOptions,
): ExecutionRunIntentProfile {
  const descriptor = ownedDescriptor.definition;
  const actionIds = (descriptor.actions ?? []).flatMap((reference) => {
    return typeof reference.action === 'string'
      ? [ownedDescriptor.pluginId
        ? buildQualifiedPluginContributionKey(createPluginContributionIdentity({
          pluginId: ownedDescriptor.pluginId,
          localId: reference.action,
        }))
        : reference.action]
      : [`${reference.action.pluginId}/${reference.action.localId}`];
  });
  return Object.freeze({
    ...baseProfile,
    prepareStartParams: async (params) => {
      const requestedSourceCustody = params.request.profileSourceCustody === undefined
        ? null
        : PluginSourceCustodyV1Schema.safeParse(params.request.profileSourceCustody);
      if (
        ownedDescriptor.sourceCustody !== null
        && (requestedSourceCustody === null || !requestedSourceCustody.success)
      ) {
        return failProfileSelection(
          'execution_run_profile_stale',
          `Execution-run profile '${ownedDescriptor.qualifiedId}' is missing its source custody`,
        );
      }
      if (ownedDescriptor.sourceCustody !== null && requestedSourceCustody?.success) {
        if (!pluginSourceCustodyV1Equal(requestedSourceCustody.data, ownedDescriptor.sourceCustody)) {
          return failProfileSelection(
            'execution_run_profile_stale',
            `Execution-run profile '${ownedDescriptor.qualifiedId}' is not from the current source custody`,
          );
        }
      }
      const agentId = resolveCompatibleAgentId(ownedDescriptor, params.request, options);
      const input = params.request.intentInput;
      const engineOptions = baseProfile.intent === 'review' ? readReviewEngineOptionsV1(input, agentId)
        : input && typeof input === 'object' && !Array.isArray(input)
        && 'engines' in input && input.engines && typeof input.engines === 'object' && !Array.isArray(input.engines)
        ? (input.engines as Record<string, unknown>)[agentId] : undefined;
      if (baseProfile.intent === 'review' && descriptor.optionsInputHints) {
        const target = readPersistedBackendTargetRefV2(params.request.backendTarget);
        const context = projectReviewRunnerOptionContextV1(params.request,
          target.kind === 'agent' && 'identity' in target ? target.identity : options.resolveAgentIdentity?.(agentId),
          params.hasExplicitReviewRunnerBinding);
        if (readHiddenReviewRunnerOptionPathsV1(descriptor.optionsInputHints, engineOptions, context).length > 0) {
          return failProfileSelection('execution_run_profile_options_invalid',
            `Engine options do not match the reviewer for execution-run profile '${ownedDescriptor.qualifiedId}'`);
        }
      }
      if (descriptor.optionsSchema) {
        const validate = compilePluginJsonSchema(descriptor.optionsSchema);
        if (!isValidPluginJsonSchemaValue(validate, engineOptions === undefined ? {} : engineOptions)) {
          return failProfileSelection('execution_run_profile_options_invalid',
            `Engine options do not match execution-run profile '${ownedDescriptor.qualifiedId}'`);
        }
      } else if (engineOptions !== undefined && (engineOptions === null || typeof engineOptions !== 'object'
        || Array.isArray(engineOptions) || Object.keys(engineOptions).length > 0)) {
        return failProfileSelection('execution_run_profile_options_unsupported',
          `Execution-run profile '${ownedDescriptor.qualifiedId}' does not declare engine options`);
      }
      if (descriptor.availability) {
        const facts = options.resolvePolicyFacts?.({
          descriptor: ownedDescriptor,
          agentId,
          request: params.request,
        });
        const availability = facts
          ? evaluateContributionAvailability({ availability: descriptor.availability, facts })
          : { outcome: 'unavailable' as const, code: 'plugin_contribution_policy_fact_unavailable' };
        if (availability.outcome !== 'visible') {
          return failProfileSelection(
            availability.outcome === 'disabled'
              ? 'execution_run_profile_disabled'
              : 'execution_run_profile_unavailable',
            `Execution-run profile '${ownedDescriptor.qualifiedId}' is unavailable (${availability.code})`,
          );
        }
      }
      if (baseProfile.intent === 'review' && params.hasExplicitReviewRunnerBinding) {
        const { option, allowValue, code, message } = readRecord(descriptor.metadata?.explicitReviewRunnerRefusal);
        const value = typeof option === 'string' ? readRecord(engineOptions)[option] : undefined;
        if (typeof value === 'string' && typeof allowValue === 'string' && value !== allowValue
          && typeof code === 'string' && typeof message === 'string') {
          return failProfileSelection(code, message);
        }
      }
      const promptAsset = qualifyReference(ownedDescriptor.pluginId, descriptor.promptAsset);
      const promptAssetBlocks = options.resolvePromptAssetBlocks
        ? await options.resolvePromptAssetBlocks({
          descriptor: ownedDescriptor,
          promptAsset,
          agentId,
          request: params.request,
          cwd: params.cwd,
        })
        : Object.freeze([]);
      const basePatch = await baseProfile.prepareStartParams?.(params);
      const baseInstructions = typeof basePatch?.instructions === 'string'
        ? basePatch.instructions
        : params.request.instructions ?? '';
      const promptAssetText = promptAssetBlocks.map((block) => block.text).filter((text) => text.trim()).join('\n\n');
      return Object.freeze({
        ...(basePatch ?? {}),
        ...profileDefaultsPatch(descriptor),
        ...(promptAssetText ? {
          instructions: baseInstructions
            ? `${promptAssetText}\n\n${baseInstructions}`
            : promptAssetText,
        } : {}),
      });
    },
    listAvailableActionIds: (params) => {
      return Object.freeze(Array.from(new Set([
        ...(baseProfile.listAvailableActionIds?.(params) ?? []),
        ...actionIds,
      ])));
    },
  });
}

export function readRuntimeExecutionRunProfileContributions(
  registry: Pick<ResolvedExecutablePluginRuntimeRegistry, 'contributes' | 'readPluginSourceCustody'>,
): ExecutionRunProfileContributionCatalogInput[] {
  return (registry.contributes.executionRunProfiles ?? []).flatMap<ExecutionRunProfileContributionCatalogInput>((profile) => {
    if (!profile.pluginId) return [profile.definition];
    const sourceCustody = registry.readPluginSourceCustody?.(profile.pluginId);
    return sourceCustody ? [{ pluginId: profile.pluginId, sourceCustody, definition: profile.definition }] : [];
  });
}

export function buildExecutionRunProfileCatalog(
  profileDescriptors: readonly ExecutionRunProfileContributionCatalogInput[] = [],
  options: ExecutionRunProfileCatalogOptions = {},
): ExecutionRunProfileContributionCatalog {
  const profileDescriptorsById = new Map<string, OwnedExecutionRunProfileDescriptor>();
  const profileDescriptorIdsByIntent = new Map<ExecutionRunIntent, string[]>();
  const runtimeProfilesById = new Map<string, ExecutionRunIntentProfile>();
  const builtInProfilesByIntent = options.resolveReviewScmScope || options.loadScmCommitMessageContext || options.captureScmCommitTarget
    ? new Map([...BUILT_IN_PROFILE_MAP].map(([intent, profile]) => [intent, profile.prepareStartParams ? {
      ...profile,
      prepareStartParams: (params: Parameters<NonNullable<ExecutionRunIntentProfile['prepareStartParams']>>[0]) =>
        profile.prepareStartParams!({ ...params,
          ...(options.resolveReviewScmScope ? { resolveReviewScmScope: options.resolveReviewScmScope } : {}),
          ...(options.loadScmCommitMessageContext ? { loadScmCommitMessageContext: options.loadScmCommitMessageContext } : {}),
          ...(options.captureScmCommitTarget ? { captureScmCommitTarget: options.captureScmCommitTarget } : {}),
        }),
    } : profile] as const))
    : BUILT_IN_PROFILE_MAP;

  for (const input of profileDescriptors) {
    const descriptor = normalizeDescriptor(input, options.agentRoutingIds);
    if (profileDescriptorsById.has(descriptor.qualifiedId)) {
      throw new Error(`Duplicate execution-run profile contribution '${descriptor.qualifiedId}'`);
    }
    profileDescriptorsById.set(descriptor.qualifiedId, descriptor);
    const intentIds = profileDescriptorIdsByIntent.get(descriptor.definition.intent) ?? [];
    intentIds.push(descriptor.qualifiedId);
    profileDescriptorIdsByIntent.set(descriptor.definition.intent, intentIds);
    const baseProfile = builtInProfilesByIntent.get(descriptor.definition.intent);
    if (!baseProfile) {
      return failProfileSelection(
        'execution_run_profile_intent_unsupported',
        `Execution-run profile '${descriptor.qualifiedId}' declares an unsupported intent`,
      );
    }
    runtimeProfilesById.set(
      descriptor.qualifiedId,
      withDescriptorBehavior(baseProfile, descriptor, options),
    );
  }

  return Object.freeze({
    builtInProfilesByIntent,
    ...(options.resolveAgentIdentity ? { resolveAgentIdentity: options.resolveAgentIdentity } : {}),
    profileDescriptorsById: Object.freeze(profileDescriptorsById),
    profileDescriptorIdsByIntent: Object.freeze(new Map(
      Array.from(profileDescriptorIdsByIntent.entries()).map(([intent, ids]) => [
        intent,
        Object.freeze([...ids]),
      ] as const),
    )),
    runtimeProfilesById: Object.freeze(runtimeProfilesById),
  });
}

export function listExecutionRunSupportedIntents(): readonly ExecutionRunIntent[] {
  return Object.freeze(Array.from(BUILT_IN_PROFILE_MAP.keys()));
}

export function resolveExecutionRunIntentProfile(intent: ExecutionRunIntent): ExecutionRunIntentProfile {
  const profile = BUILT_IN_PROFILE_MAP.get(intent);
  if (!profile) {
    throw new Error(`Unsupported execution-run intent '${intent}'`);
  }
  return profile;
}

export function resolveExecutionRunIntentProfileFromCatalog(
  catalog: ExecutionRunProfileContributionCatalog,
  intent: ExecutionRunIntent,
  profileId?: string | null,
  profileSourceCustody?: PluginSourceCustodyV1 | null,
): ExecutionRunIntentProfile {
  const normalizedProfileId = typeof profileId === 'string' ? profileId.trim() : '';
  if (normalizedProfileId.length > 0) {
    const descriptor = catalog.profileDescriptorsById.get(normalizedProfileId) ?? null;
    if (!descriptor) {
      return failProfileSelection(
        'execution_run_profile_stale',
        `Execution-run profile '${normalizedProfileId}' is unknown or stale`,
      );
    }
    if (descriptor.definition.intent !== intent) {
      return failProfileSelection(
        'execution_run_profile_intent_mismatch',
        `Execution-run profile '${normalizedProfileId}' does not own intent '${intent}'`,
      );
    }
    if (descriptor.sourceCustody !== null && (
      !profileSourceCustody
      || !pluginSourceCustodyV1Equal(profileSourceCustody, descriptor.sourceCustody)
    )) {
      return failProfileSelection(
        'execution_run_profile_stale',
        `Execution-run profile '${normalizedProfileId}' is not from the current source custody`,
      );
    }
    const runtimeProfile = catalog.runtimeProfilesById.get(normalizedProfileId);
    if (!runtimeProfile) {
      return failProfileSelection(
        'execution_run_profile_runtime_unavailable',
        `Execution-run profile '${normalizedProfileId}' has no runtime profile`,
      );
    }
    return runtimeProfile;
  }

  return catalog.builtInProfilesByIntent.get(intent) ?? resolveExecutionRunIntentProfile(intent);
}

export type ExecutionRunProfileSelection = Readonly<{
  profileId: string;
  profileSourceCustody: PluginSourceCustodyV1 | null;
}>;

/** Inventory and admission select from the same catalog, preserving authored choices. */
export function resolveExecutionRunProfileSelectionForAgent(
  catalog: ExecutionRunProfileContributionCatalog,
  params: Readonly<{
    intent: ExecutionRunIntent;
    agentId: string;
    profileId?: string | null;
    profileSourceCustody?: PluginSourceCustodyV1 | null;
    reviewScope?: ReviewEngineScope;
  }>,
): ExecutionRunProfileSelection | null {
  const explicitProfileId = params.profileId?.trim();
  if (explicitProfileId) {
    resolveExecutionRunIntentProfileFromCatalog(catalog, params.intent, explicitProfileId, params.profileSourceCustody);
    const descriptor = catalog.profileDescriptorsById.get(explicitProfileId)!;
    if (!isCompatibleAgentId(descriptor, params.agentId, catalog)) {
      return failProfileSelection('execution_run_profile_agent_incompatible',
        `Execution-run profile '${explicitProfileId}' is not compatible with the selected Agent`);
    }
    return { profileId: explicitProfileId,
      profileSourceCustody: descriptor.sourceCustody };
  }
  let defaultSelection: ExecutionRunProfileSelection | null = null;
  const reviewScope = params.intent === 'review' ? params.reviewScope ?? 'worktree' : undefined;
  for (const profileId of catalog.profileDescriptorIdsByIntent.get(params.intent) ?? []) {
    const descriptor = catalog.profileDescriptorsById.get(profileId);
    if (!descriptor || !isCompatibleAgentId(descriptor, params.agentId, catalog)) continue;
    const selection = { profileId, profileSourceCustody: descriptor.sourceCustody };
    if (!reviewScope) return selection;
    const scopedDefaults = descriptor.definition.metadata?.reviewDefaultScopes;
    if (Array.isArray(scopedDefaults) && scopedDefaults.includes(reviewScope)) return selection;
    defaultSelection ??= selection;
  }
  return defaultSelection;
}

export function resolveExecutionRunProfileContributionDescriptor(
  catalog: ExecutionRunProfileContributionCatalog,
  profileId: string,
): PluginExecutionRunProfileContributionV2 | null {
  const descriptor = catalog.profileDescriptorsById.get(profileId);
  return descriptor ? { ...descriptor.definition, id: descriptor.qualifiedId } : null;
}

export function listExecutionRunProfileContributionDescriptors(
  catalog: ExecutionRunProfileContributionCatalog,
): readonly (PluginExecutionRunProfileContributionV2 & Readonly<{ sourceCustody: PluginSourceCustodyV1 | null }>)[] {
  return Object.freeze(Array.from(catalog.profileDescriptorsById.values()).map((descriptor) => {
    return Object.freeze({
      ...descriptor.definition,
      id: descriptor.qualifiedId,
      sourceCustody: descriptor.sourceCustody,
    });
  }));
}
