import { defineDeferredDeclarationField, readPrecomputedDeclarationField } from '@happier-dev/protocol/plugins/contributions/deferredDeclarationFields';
import * as workflowNormalizer from './loadWorkflowNormalizer.cjs';
import { projectPluginContributionRegistry, type PluginContributionRegistry } from './registry';
export type {
  PluginOwnedContribution, PluginOwnedSemanticContribution, PluginOwnedLocaleContribution,
  PluginOwnedUiRendererContribution, PluginOwnedClientExecutableContribution,
  PluginOwnedVoiceProviderContribution, PluginOwnedActionContribution, PluginOwnedContributionPoint,
  PluginOwnedAccountCollectionContribution, PluginOwnedOpenableContentViewerContribution,
  PluginOwnedComposerReferenceContribution, PluginOwnedComposerAttachmentContribution,
  PluginOwnedComposerControlContribution, PluginOwnedComposerRegionContribution, PluginContributionRegistry,
} from './registry';

let cachedNormalizeWorkflow: ReturnType<typeof workflowNormalizer.load> | undefined;

function loadNormalizePluginWorkflowContributionV1(): ReturnType<typeof workflowNormalizer.load> {
  return cachedNormalizeWorkflow ??= workflowNormalizer.load();
}

function deferBundledWorkflowNormalization(value: unknown, pluginId: string): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !('definition' in value)) {
    return loadNormalizePluginWorkflowContributionV1()(value, pluginId);
  }
  const published = readPrecomputedDeclarationField(value, 'definition');
  if (published) return { ...value, definition: published.value };
  const raw = value as Readonly<Record<string, unknown>>;
  const deferred: Record<string, unknown> = {};
  for (const key of Object.keys(raw)) {
    if (key === 'definition') {
      let resolved = false;
      let cached: unknown;
      defineDeferredDeclarationField(
        deferred,
        'definition',
        () => {
          if (!resolved) {
            cached = loadNormalizePluginWorkflowContributionV1()(raw, pluginId).definition;
            resolved = true;
          }
          return cached;
        },
        { jsonObject: true },
      );
    } else {
      deferred[key] = raw[key];
    }
  }
  return deferred;
}

/** Contextual Workflow normalization follows the manifest's structural admission. */
export function buildPluginContributionRegistry(
  params: Omit<Parameters<typeof projectPluginContributionRegistry>[0], 'canonicalize'>,
): PluginContributionRegistry {
  return projectPluginContributionRegistry({ ...params,
    canonicalize: (entry, value, pluginId, sourceSpec) => entry.manifestKey === 'workflows'
      ? (sourceSpec?.kind === 'bundled'
        ? deferBundledWorkflowNormalization(value, pluginId)
        : loadNormalizePluginWorkflowContributionV1()(value, pluginId))
      : value,
  });
}
