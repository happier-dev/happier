import { createRequire } from 'node:module';
import { defineDeferredDeclarationField } from '@happier-dev/protocol/plugins/contributions/deferredDeclarationFields';
import type { normalizePluginWorkflowContributionV1 as NormalizePluginWorkflowContributionV1 } from '@happier-dev/protocol/workflows/workflowPluginSourceV1';
import { projectPluginContributionRegistry, type PluginContributionRegistry } from './registry';
export type {
  PluginOwnedContribution, PluginOwnedSemanticContribution, PluginOwnedLocaleContribution,
  PluginOwnedUiRendererContribution, PluginOwnedClientExecutableContribution,
  PluginOwnedVoiceProviderContribution, PluginOwnedActionContribution, PluginOwnedContributionPoint,
  PluginOwnedAccountCollectionContribution, PluginOwnedOpenableContentViewerContribution,
  PluginOwnedComposerReferenceContribution, PluginOwnedComposerAttachmentContribution,
  PluginOwnedComposerControlContribution, PluginOwnedComposerRegionContribution, PluginContributionRegistry,
} from './registry';

let cachedNormalizeWorkflow: typeof NormalizePluginWorkflowContributionV1 | undefined;

function loadNormalizePluginWorkflowContributionV1(): typeof NormalizePluginWorkflowContributionV1 {
  if (!cachedNormalizeWorkflow) {
    const requireFromHere = createRequire(import.meta.url);
    const mod = requireFromHere('@happier-dev/protocol/workflows/workflowPluginSourceV1') as typeof import('@happier-dev/protocol/workflows/workflowPluginSourceV1');
    cachedNormalizeWorkflow = mod.normalizePluginWorkflowContributionV1;
  }
  return cachedNormalizeWorkflow;
}

function deferBundledWorkflowNormalization(value: unknown, pluginId: string): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !('definition' in value)) {
    return loadNormalizePluginWorkflowContributionV1()(value, pluginId);
  }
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
