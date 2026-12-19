import { describe, expect, it } from 'vitest';
import type { LoadedPlugin } from '@/plugins/discovery/load/installed';
import { readCanonicalPluginManifest } from '@/plugins/manifest/normalize';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { buildPluginContributionRegistry } from '@/plugins/projection/registry/normalize/package';
import {
  SOCIAL_ACTIONS,
  SOCIAL_PURPOSE,
} from '../../../../../../packages/plugins/social/src/actionIds';
import { PLUGIN_MANIFEST } from '../../../../../../packages/plugins/social/src/manifest';
import { resolveRegistryConnectedAccountActionCredentialPurposeAuthorization } from './deriveRegistryConnectedAccountPurposeAuthorizations';

// A bundled plugin has no installation review, so it never carries an optional access selection.
describe('bundled Social Connected Account purpose', () => {
  it('authorizes the account-info credential purpose without an install-time optional grant', () => {
    const manifest = readCanonicalPluginManifest(PLUGIN_MANIFEST);
    if (!manifest) throw new Error('Expected the canonical Social manifest');
    const root = `/bundled/${manifest.id}`;
    const loaded: LoadedPlugin = {
      pluginId: manifest.id,
      pluginRootPath: root,
      manifestPath: `${root}/plugin.json`,
      daemonEntryPath: `${root}/daemon.js`,
      devDaemonEntryPath: null,
      manifest,
      sourceSpec: {
        kind: 'path',
        locator: root,
        trustPolicy: 'local_trusted',
        installPolicy: 'link',
      },
    };
    const { actionsById } = createResolvedContributionRegistry({
      actions: buildPluginContributionRegistry({
        loadedPlugins: [loaded],
      }).actions.map((action) => ({
        ...action,
        provenance: 'first_party' as const,
        source: { kind: 'path' as const },
      })),
    });

    expect(
      // The purpose-binding snapshot reads this authorization for every Social account operand.
      resolveRegistryConnectedAccountActionCredentialPurposeAuthorization({
        registry: { actionsById },
        qualifiedActionId: `${manifest.id}/${SOCIAL_ACTIONS.accountInfo}`,
        fieldPath: 'account',
        requireSelect: false,
        resolveOptionalAccess: () => [],
      }),
    ).toMatchObject({ purpose: { purpose: SOCIAL_PURPOSE } });
  });
});
