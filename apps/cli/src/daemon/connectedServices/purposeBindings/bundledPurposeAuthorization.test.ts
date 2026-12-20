import { describe, expect, it } from 'vitest';
import type { LoadedPlugin } from '@/plugins/discovery/load/installed';
import { readCanonicalPluginManifest } from '@/plugins/manifest/normalize';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { buildPluginContributionRegistry } from '@/plugins/projection/registry/normalize/package';
import { SOCIAL_ACTIONS, SOCIAL_PURPOSE } from '../../../../../../packages/plugins/social/src/actionIds';
import { PLUGIN_MANIFEST as SOCIAL_MANIFEST } from '../../../../../../packages/plugins/social/src/manifest';
import { BING_PURPOSE } from '../../../../../../packages/plugins/seo/src/bing';
import { GSC_PURPOSE } from '../../../../../../packages/plugins/seo/src/gscContract';
import { PLUGIN_MANIFEST as SEO_MANIFEST } from '../../../../../../packages/plugins/seo/src/manifest';
import { SEO_ACTION_IDS } from '../../../../../../packages/plugins/seo/src/seoActionIds';
import { resolveRegistryConnectedAccountActionCredentialPurposeAuthorization } from './deriveRegistryConnectedAccountPurposeAuthorizations';

function bundledActions(source: unknown) {
  const manifest = readCanonicalPluginManifest(source);
  if (!manifest) throw new Error('Expected a canonical bundled manifest');
  const root = `/bundled/${manifest.id}`;
  const loaded: LoadedPlugin = {
    pluginId: manifest.id,
    pluginRootPath: root,
    manifestPath: `${root}/plugin.json`,
    daemonEntryPath: `${root}/daemon.js`,
    devDaemonEntryPath: null,
    manifest,
    sourceSpec: { kind: 'path', locator: root, trustPolicy: 'local_trusted', installPolicy: 'link' },
  };
  const { actionsById } = createResolvedContributionRegistry({
    actions: buildPluginContributionRegistry({ loadedPlugins: [loaded] }).actions.map((action) => ({
      ...action,
      provenance: 'first_party' as const,
      source: { kind: 'path' as const },
    })),
  });
  return { pluginId: manifest.id, actionsById };
}

// A bundled plugin has no installation review, so it never carries an optional access selection.
describe('bundled Connected Account purposes', () => {
  it.each([
    { name: 'Social account-info', source: SOCIAL_MANIFEST, actionId: SOCIAL_ACTIONS.accountInfo, fieldPath: 'account', purpose: SOCIAL_PURPOSE },
    { name: 'SEO Search Console report', source: SEO_MANIFEST, actionId: SEO_ACTION_IDS.gscReport, fieldPath: 'connectedAccount', purpose: GSC_PURPOSE },
    { name: 'SEO Bing sync', source: SEO_MANIFEST, actionId: SEO_ACTION_IDS.searchSync, fieldPath: 'bingAccount', purpose: BING_PURPOSE },
  ])('authorizes the $name credential purpose without an install-time optional grant', ({ source, actionId, fieldPath, purpose }) => {
    const { pluginId, actionsById } = bundledActions(source);
    expect(
      // The purpose-binding snapshot reads this authorization for every account operand.
      resolveRegistryConnectedAccountActionCredentialPurposeAuthorization({
        registry: { actionsById },
        qualifiedActionId: `${pluginId}/${actionId}`,
        fieldPath,
        requireSelect: false,
        resolveOptionalAccess: () => [],
      }),
    ).toMatchObject({ purpose: { purpose } });
  });
});
