import { expect, it } from 'vitest';
import { MarketplaceIndexEntryV1Schema } from '@happier-dev/protocol/marketplace/marketplaceIndexV1';
import { registryPluginItemV1 } from '@happier-dev/protocol/registries/formats/registryPluginListingV1';

import { captureConsoleText } from '@/testkit/logger/captureOutput';

import { REGISTRY_CLI_PRESENTATION } from './registryPresentation';
import { findCompiledActionCliCommandAsync } from './compiledCommands';

it('names what a marketplace plugin adds', async () => {
  const url = 'https://catalog.example/plugins.json';
  const entry = MarketplaceIndexEntryV1Schema.parse({ pluginId: 'acme.notes', publisher: { id: 'acme', displayName: 'Acme' },
    display: { title: 'Notes', description: 'Team notes' },
    distribution: { kind: 'npm', registryOrigin: 'https://registry.npmjs.org', packageName: '@acme/notes', version: '1.0.0',
      integrity: `sha512-${Buffer.alloc(64, 1).toString('base64')}` },
    manifestDigest: `sha256:${'a'.repeat(64)}`, compatibility: { platforms: ['linux'] },
    summary: { contributions: ['actions', 'settings'], requiredHostAccess: [], optionalHostAccess: [], executableRealms: ['daemon'] },
    review: { status: 'unreviewed', reviewedAt: null }, categories: [], media: [], updatePolicy: 'allowed', links: {} });
  const item = registryPluginItemV1({ id: 'team', url, title: 'Team', format: 'happier-catalog', kinds: ['plugin'], enabled: true,
    addedAt: 0 }, entry, 1);
  const command = await findCompiledActionCliCommandAsync(['registries', 'items', 'read']);
  if (!command) throw new Error('No command reads a marketplace item');
  const output = captureConsoleText();
  try {
    expect(await REGISTRY_CLI_PRESENTATION.presentSuccess?.({ item }, { command, input: {}, callerInput: {}, json: false })).toBe(true);
    expect(output.text()).toMatch(/Adds.*actions, settings/);
  } finally {
    output.restore();
  }
});
