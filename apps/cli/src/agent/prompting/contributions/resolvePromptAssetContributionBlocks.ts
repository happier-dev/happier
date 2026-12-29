import type {
  PluginPromptAssetContributionV1,
  PromptBlockV1,
} from '@happier-dev/protocol';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { createPluginContributionIdentity } from '@happier-dev/protocol/plugins/contribution-identity';
import type { PluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';

export type PromptAssetContributionOwner = Readonly<{
  pluginId: string;
  occurrenceId: PluginRuntimeOccurrenceId;
  definition: PluginPromptAssetContributionV1;
}>;

export type PromptAssetAvailabilityDecision = Readonly<{
  applicable: boolean;
  enabled: boolean;
}>;

export type OptionalPromptAssetUnavailable = Readonly<{
  status: 'unavailable';
  reason: 'policy_unavailable' | 'policy_denied' | 'resource_unavailable';
}>;

type PromptAssetAvailability = NonNullable<PluginPromptAssetContributionV1['availability']>;
type PromptAssetReference = PluginPromptAssetContributionV1['resource'];

export class PluginPromptAssetConsumerError extends Error {
  readonly code:
    | 'PLUGIN_PROMPT_ASSET_IDENTITY_CONFLICT'
    | 'PLUGIN_PROMPT_ASSET_POLICY_UNAVAILABLE'
    | 'PLUGIN_PROMPT_ASSET_POLICY_DENIED'
    | 'PLUGIN_PROMPT_ASSET_RESOURCE_INVALID';

  constructor(code: PluginPromptAssetConsumerError['code'], message: string) {
    super(message);
    this.name = 'PluginPromptAssetConsumerError';
    this.code = code;
  }
}

type QualifiedReference = Readonly<{ pluginId: string; localId: string }>;

function qualifyReference(
  ownerPluginId: string,
  reference: PromptAssetReference,
): QualifiedReference {
  return typeof reference === 'string'
    ? { pluginId: ownerPluginId, localId: reference }
    : { pluginId: reference.pluginId, localId: reference.localId };
}

function qualifiedKey(reference: QualifiedReference): string {
  return buildQualifiedPluginContributionKey(createPluginContributionIdentity(reference));
}

function blockScope(kind: PluginPromptAssetContributionV1['kind']): PromptBlockV1['scope'] {
  switch (kind) {
    case 'systemPrompt':
      return 'session';
    case 'guidelines':
      return 'provider_behavior';
    case 'context':
      return 'first_turn';
  }
}

function compareContributions(
  left: PromptAssetContributionOwner,
  right: PromptAssetContributionOwner,
): number {
  const priority = (left.definition.priority ?? 0) - (right.definition.priority ?? 0);
  if (priority !== 0) return priority;
  return qualifiedKey({ pluginId: left.pluginId, localId: left.definition.id }).localeCompare(
    qualifiedKey({ pluginId: right.pluginId, localId: right.definition.id }),
  );
}

/**
 * Canonical prompt-plan handoff for manifest prompt assets.
 *
 * Resource bytes and availability decisions stay with their existing owners:
 * callers must bind `readResourceText` to the SVC11 current-occurrence resource
 * lease and `evaluateAvailability` to WS2's shared policy evaluator. This
 * function owns only qualification, target filtering, deterministic ordering,
 * and injection scope.
 */
export async function resolvePromptAssetContributionBlocks(params: Readonly<{
  agent: QualifiedReference;
  selectedAsset?: QualifiedReference;
  onOptionalUnavailable?: (fact: OptionalPromptAssetUnavailable) => void;
  contributions: readonly PromptAssetContributionOwner[];
  readResourceText(request: Readonly<{
    pluginId: string;
    resourcePluginId: string;
    resourceLocalId: string;
    occurrenceId: PluginRuntimeOccurrenceId;
    promptAssetLocalId: string;
  }>): Promise<string>;
  evaluateAvailability?: (
    availability: PromptAssetAvailability,
    context: Readonly<{
      pluginId: string;
      occurrenceId: PluginRuntimeOccurrenceId;
      promptAssetLocalId: string;
      agent: QualifiedReference;
    }>,
  ) => PromptAssetAvailabilityDecision;
}>): Promise<readonly PromptBlockV1[]> {
  const targetKey = qualifiedKey(params.agent);
  const selectedAssetKey = params.selectedAsset ? qualifiedKey(params.selectedAsset) : null;
  const targeted = params.contributions
    .filter((contribution) => {
      const target = qualifyReference(contribution.pluginId, contribution.definition.target.agent);
      return qualifiedKey(target) === targetKey;
    })
    .filter((contribution) => selectedAssetKey === null || qualifiedKey({
      pluginId: contribution.pluginId,
      localId: contribution.definition.id,
    }) === selectedAssetKey);
  if (selectedAssetKey !== null && targeted.length === 0) {
    throw new PluginPromptAssetConsumerError(
      'PLUGIN_PROMPT_ASSET_RESOURCE_INVALID',
      `Selected prompt asset '${selectedAssetKey}' is unavailable for the referenced Agent`,
    );
  }
  const applicable = targeted
    .slice()
    .sort(compareContributions);

  const qualifiedIds = new Set<string>();
  for (const contribution of applicable) {
    const id = qualifiedKey({ pluginId: contribution.pluginId, localId: contribution.definition.id });
    if (qualifiedIds.has(id)) {
      throw new PluginPromptAssetConsumerError(
        'PLUGIN_PROMPT_ASSET_IDENTITY_CONFLICT',
        `Multiple active prompt assets share qualified identity '${id}'`,
      );
    }
    qualifiedIds.add(id);
  }

  const handleContributionError = (error: unknown) => {
    if (selectedAssetKey !== null) throw error;
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    const reason = code === 'PLUGIN_PROMPT_ASSET_POLICY_UNAVAILABLE' ? 'policy_unavailable'
      : code === 'PLUGIN_PROMPT_ASSET_POLICY_DENIED' ? 'policy_denied'
      : code === 'plugin_resource_missing' ? 'resource_unavailable'
      : null;
    // A missing optional augmentation is not admission to stale, malformed,
    // cancelled or integrity-invalid Resource content.
    if (!reason) throw error;
    params.onOptionalUnavailable?.({ status: 'unavailable', reason });
  };

  type PreparedContribution =
    | { kind: 'error'; error: unknown }
    | { kind: 'read'; contribution: typeof applicable[number]; resource: ReturnType<typeof qualifyReference> };

  const prepared: PreparedContribution[] = [];
  for (const contribution of applicable) {
    try {
      const availability = contribution.definition.availability;
      if (availability) {
        if (!params.evaluateAvailability) {
          throw new PluginPromptAssetConsumerError(
            'PLUGIN_PROMPT_ASSET_POLICY_UNAVAILABLE',
            'Prompt asset availability cannot be evaluated by the shared policy owner',
          );
        }
        const decision = params.evaluateAvailability(availability, {
          pluginId: contribution.pluginId,
          occurrenceId: contribution.occurrenceId,
          promptAssetLocalId: contribution.definition.id,
          agent: params.agent,
        });
        if (!decision.applicable && selectedAssetKey === null) continue;
        if (!decision.applicable || !decision.enabled) {
          throw new PluginPromptAssetConsumerError(
            'PLUGIN_PROMPT_ASSET_POLICY_DENIED',
            'Prompt asset is disabled by current policy',
          );
        }
      }
      const resource = qualifyReference(contribution.pluginId, contribution.definition.resource);
      prepared.push({ kind: 'read', contribution, resource });
    } catch (error) {
      prepared.push({ kind: 'error', error });
    }
  }

  const settled = await Promise.all(
    prepared.map(async (item) => {
      if (item.kind === 'error') {
        return { ok: false as const, error: item.error };
      }
      try {
        const text = await params.readResourceText({
          pluginId: item.contribution.pluginId,
          resourcePluginId: item.resource.pluginId,
          resourceLocalId: item.resource.localId,
          occurrenceId: item.contribution.occurrenceId,
          promptAssetLocalId: item.contribution.definition.id,
        });
        return { ok: true as const, contribution: item.contribution, text };
      } catch (error) {
        return { ok: false as const, error };
      }
    }),
  );

  const blocks: PromptBlockV1[] = [];
  for (const outcome of settled) {
    try {
      if (!outcome.ok) throw outcome.error;
      if (!outcome.text.trim()) {
        throw new PluginPromptAssetConsumerError(
          'PLUGIN_PROMPT_ASSET_RESOURCE_INVALID',
          'Prompt asset resource is empty',
        );
      }
      blocks.push(Object.freeze({
        id: `plugin_prompt_asset.${qualifiedKey({
          pluginId: outcome.contribution.pluginId,
          localId: outcome.contribution.definition.id,
        })}`,
        scope: blockScope(outcome.contribution.definition.kind),
        text: outcome.text,
      }));
    } catch (error) {
      handleContributionError(error);
    }
  }

  return Object.freeze(blocks);
}
