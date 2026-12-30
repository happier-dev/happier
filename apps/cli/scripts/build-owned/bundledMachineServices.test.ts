import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest';
import { readBundledPluginPackageNames, syncCliBundledPluginMembership } from './bundledPluginMembership';
import { BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS } from '../../src/plugins/projection/registry/sources/generatedBundledPluginManifests';
import { readBundledPluginManifest, readBundledPluginManifestInput } from '../../src/plugins/projection/registry/builtIn/manifestFile';

const rootDir = fileURLToPath(new URL('../../../..', import.meta.url));

it('includes Machine services in workspace discovery and CLI bundled membership', () => {
  expect(readBundledPluginPackageNames(rootDir)).toContain('@happier-dev/plugins-machine-services');
  expect(() => syncCliBundledPluginMembership({ rootDir, mode: 'check' })).not.toThrow();
});

it('publishes Machine services with its daemon and saved-health setup declaration', () => {
  const locator = BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS.find(candidate => candidate.pluginId === 'happier.machine.services');
  expect(locator).toBeDefined();
  if (!locator) throw new Error('Machine services bundled locator is missing');
  expect(locator.daemonEntryPath).toBeTruthy();
  const manifest = PluginManifestV2Schema.parse(readBundledPluginManifest(locator));
  expect(manifest.contributes?.actions).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 'health/setup', execution: { target: 'daemon' } }),
  ]));
  expect(manifest.contributes?.projectNativeAdapters).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 'systemd', roles: ['nativeServiceLifecycle'] }),
    expect.objectContaining({ id: 'compose', roles: ['nativeServiceLifecycle'] }),
  ]));
});

it('renders Machine services declaration bytes identically across build locales', () => {
  const locator = BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS.find(candidate => candidate.pluginId === 'happier.machine.services');
  if (!locator) throw new Error('Machine services bundled locator is missing');
  const input = JSON.stringify(readBundledPluginManifestInput(locator));
  const render = (locale: string) => execFileSync(process.execPath, [
    '--experimental-strip-types', '--input-type=module', '--eval', `
      import { createHash } from 'node:crypto';
      import { readFileSync } from 'node:fs';
      import { renderCompactJsonLiteral, renderJsonLiteral } from './apps/cli/scripts/build-owned/bundledPlugins/literals.ts';
      const manifest = JSON.parse(readFileSync(0, 'utf8'));
      const digest = value => createHash('sha256').update(value).digest('hex');
      process.stdout.write(JSON.stringify([digest(renderCompactJsonLiteral(manifest)), digest(renderJsonLiteral(manifest))]));
    `,
  ], { cwd: rootDir, env: { ...process.env, LC_ALL: locale }, input, encoding: 'utf8' });
  expect(render('tr_TR.UTF-8')).toBe(render('en_US.UTF-8'));
});
