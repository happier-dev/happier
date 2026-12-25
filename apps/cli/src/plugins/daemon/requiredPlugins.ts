import { deriveMarketplaceSourceId } from '@happier-dev/protocol/marketplace/marketplaceSourceRegistryV1';
import { getOrganizationPolicyPluginCatalog, getOrganizationPolicyPlugins, type OrganizationPolicyLoadResult } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';

import { configuration } from '@/configuration';
import { createPluginRegistryStateStore } from '@/plugins/store/registry/currentState';
import type { PluginStateRecord } from '@/plugins/store/state';
import { BUNDLED_FIRST_PARTY_PLUGIN_METADATA } from '@/plugins/projection/registry/sources/generatedBundledPluginManifests';
import { logger } from '@/ui/logger';

import type { DaemonPluginChangeService } from './changeService';

/** The plugins the organization requires that Happier doesn't bring itself, and what this computer has installed. */
async function readRequiredPlugins(policy: OrganizationPolicyLoadResult, happyHomeDir: string) {
  const required = (getOrganizationPolicyPlugins(policy)?.required ?? [])
    .filter(pluginId => !BUNDLED_FIRST_PARTY_PLUGIN_METADATA.some(plugin => plugin.pluginId === pluginId));
  const installed: Readonly<Record<string, PluginStateRecord>> = required.length === 0 ? {}
    : (await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins;
  return { required, installed };
}

/** For the administrator's own look at this computer: which required plugins aren't in use on it. */
export async function readMissingRequiredPluginIds(policy: OrganizationPolicyLoadResult, happyHomeDir: string): Promise<string[]> {
  const { required, installed } = await readRequiredPlugins(policy, happyHomeDir);
  return required.filter(pluginId => !installed[pluginId]?.state.enabled);
}

/**
 * Brings the plugins this computer's organization requires onto it, through the
 * same change service a person uses. The administrator who wrote the policy file
 * already made the decision the installation review asks for. A bundled plugin is
 * already here, and plugin admission keeps it on.
 */
export function createRequiredPluginInstaller(params: Readonly<{
  happyHomeDir: string;
  changeService: Pick<DaemonPluginChangeService, 'requestPluginChange' | 'decidePluginChange'>;
}>): () => Promise<void> {
  let running: Promise<void> | null = null;

  const bring = async (pluginId: string, record: PluginStateRecord | undefined, catalogUrl: string | null): Promise<string | null> => {
    if (record?.state.enabled) return null;
    // One whose trust was removed earlier can't be switched on again, only installed again.
    const switchOn = record?.install.trust !== undefined;
    if (!switchOn && !catalogUrl) return 'no_organization_catalog';
    const requested = await params.changeService.requestPluginChange(switchOn
      ? { kind: 'enable', pluginId }
      : { kind: 'installMarketplace', sourceId: deriveMarketplaceSourceId(catalogUrl!), pluginId });
    const settled = requested.kind === 'reviewRequired' && requested.reviewKind === 'installation'
      ? await params.changeService.decidePluginChange({ pendingChangeId: requested.pendingChangeId, decision: 'installAndTrust' })
      : requested;
    if (settled.kind === 'committed') return null;
    return 'code' in settled ? settled.code : settled.kind;
  };

  const run = async (): Promise<void> => {
    const policy = configuration.organizationPolicy;
    const { required, installed } = await readRequiredPlugins(policy, params.happyHomeDir);
    if (required.length === 0) return;
    const catalogUrl = getOrganizationPolicyPluginCatalog(policy)?.url ?? null;
    for (const pluginId of required) {
      const problem = await bring(pluginId, installed[pluginId], catalogUrl)
        .catch((error: unknown) => error instanceof Error ? error.message : 'failed');
      if (problem) logger.warn('[ORGANIZATION POLICY] A required plugin is not installed', { pluginId, problem });
    }
  };

  return () => running ??= run().finally(() => { running = null; });
}
