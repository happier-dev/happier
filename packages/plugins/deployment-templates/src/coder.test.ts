import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { RegistryStarterCatalogV1Schema } from '@happier-dev/protocol/registries/registryStarterV1';

it('does not ship a duplicate bundled Coder app descriptor in the data-services catalog (P45-R42)', () => {
  const catalog = JSON.parse(readFileSync(new URL('../resources/registry/apps.json', import.meta.url), 'utf8')) as { apps: { itemId: string; app: unknown }[] };
  expect(catalog.apps.find(entry => entry.itemId === 'coder')).toBeUndefined();
});
it('offers the official Docker workspace starter through the existing starter catalog', () => {
  const catalog = RegistryStarterCatalogV1Schema.parse(JSON.parse(readFileSync(new URL('../resources/registry/starters.json', import.meta.url), 'utf8')));
  expect(catalog.starters.find(entry => entry.itemId === 'coder-docker')?.starter).toMatchObject({ repository: 'https://github.com/coder/coder' });
});
