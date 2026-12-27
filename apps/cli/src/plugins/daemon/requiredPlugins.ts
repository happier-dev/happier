import { deriveMarketplaceSourceId } from '@happier-dev/protocol/marketplace/marketplaceSourceRegistryV1';
import { getOrganizationPolicyPluginCatalog, getOrganizationPolicyPlugins, type OrganizationPolicyLoadResult } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';

import { configuration } from '@/configuration';
import { createPluginRegistryStateStore } from '@/plugins/store/registry/currentState';
import type { PluginStateRecord } from '@/plugins/store/state';
import { BUNDLED_FIRST_PARTY_PLUGIN_METADATA } from '@/plugins/projection/registry/sources/generatedBundledPluginManifests';
import { logger } from '@/ui/logger';

import type { DaemonPluginChangeService } from './changeService';
import { describeUserPluginChangeFailure } from './changeClient';

type RequiredPluginRefusal = Readonly<{ code: string; message: string }>;
let lastRefusals: Readonly<{ happyHomeDir: string; byPluginId: Map<string, RequiredPluginRefusal> }> | undefined;

export function readRequiredPluginRefusals(happyHomeDir: string): ReadonlyMap<string, RequiredPluginRefusal> | undefined {
  return lastRefusals?.happyHomeDir === happyHomeDir ? lastRefusals.byPluginId : undefined;
}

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

  const bring = async (pluginId: string, record: PluginStateRecord | undefined, catalogUrl: string | null): Promise<RequiredPluginRefusal | null> => {
    if (record?.state.enabled) return null;
    // One whose trust was removed earlier can't be switched on again, only installed again.
    const switchOn = record?.install.trust !== undefined;
    if (!switchOn && !catalogUrl) return {
      code: 'no_organization_catalog',
      message: 'Your organization has not configured a plugin catalog on this computer.',
    };
    const requested = await params.changeService.requestPluginChange(switchOn
      ? { kind: 'enable', pluginId }
      : { kind: 'installMarketplace', sourceId: deriveMarketplaceSourceId(catalogUrl!), pluginId });
    const settled = requested.kind === 'reviewRequired' && requested.reviewKind === 'installation'
      ? await params.changeService.decidePluginChange({ pendingChangeId: requested.pendingChangeId, decision: 'installAndTrust' })
      : requested;
    if (settled.kind === 'committed') return null;
    const { message } = describeUserPluginChangeFailure(settled);
    return { code: 'code' in settled ? settled.code : settled.kind, message };
  };

  const run = async (): Promise<void> => {
    const policy = configuration.organizationPolicy;
    const { required, installed } = await readRequiredPlugins(policy, params.happyHomeDir);
    if (lastRefusals?.happyHomeDir !== params.happyHomeDir) {
      lastRefusals = { happyHomeDir: params.happyHomeDir, byPluginId: new Map() };
    }
    const { byPluginId } = lastRefusals;
    for (const pluginId of byPluginId.keys()) {
      if (!required.includes(pluginId)) byPluginId.delete(pluginId);
    }
    const catalogUrl = getOrganizationPolicyPluginCatalog(policy)?.url ?? null;
    for (const pluginId of required) {
      const problem = await bring(pluginId, installed[pluginId], catalogUrl).catch((error: unknown) => {
        logger.warn('[ORGANIZATION POLICY] Required plugin installation failed', { pluginId, error });
        return { code: 'failed', message: 'The required plugin could not be installed on this computer.' };
      });
      if (problem) {
        byPluginId.set(pluginId, problem);
        logger.warn('[ORGANIZATION POLICY] A required plugin is not installed', { pluginId, problem: problem.code });
      } else {
        byPluginId.delete(pluginId);
      }
    }
  };

  return () => running ??= run().finally(() => { running = null; });
}
