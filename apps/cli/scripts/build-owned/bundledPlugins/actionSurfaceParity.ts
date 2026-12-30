import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { readIndexedBundledDeclarationManifest } from '../../../src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { pluginPackageNameToPackageId, readBundledPluginPackageNames } from '../bundledPluginMembership.ts';

/** What keeps generated plugin manifests from fitting the sources here. A direct daemon with any gets manifests of its own. */
export function readBundledManifestFindings(cliRoot = fileURLToPath(new URL('../../../', import.meta.url))): string[] {
  const repoRoot = fileURLToPath(new URL('../../../../../', import.meta.url));
  const directory = pathToFileURL(join(cliRoot, 'assets/bundled-plugin-manifests/'));
  const findings: string[] = [];
  for (const packageName of readBundledPluginPackageNames(repoRoot)) {
    const asset = new URL(`${pluginPackageNameToPackageId(packageName)}.json`, directory);
    const parsed = PluginManifestV2Schema.safeParse(readIndexedBundledDeclarationManifest(asset));
    if (!parsed.success) {
      const [issue] = parsed.error.issues;
      findings.push(`${packageName} ${issue?.path.join('.')}: ${issue?.message}`);
      continue;
    }
    const manifest = parsed.data;
    for (const { id, surfaces, personOnly } of manifest.contributes.actions ?? []) {
      const ui = surfaces.includes('ui');
      const agent = surfaces.includes('agent');
      const action = `${packageName} ${manifest.id}:${id}`;
      if (ui && !agent && personOnly !== true) findings.push(`${action} lacks agent access`);
      if ((ui || agent) && !surfaces.includes('plugin')) findings.push(`${action} lacks plugin access`);
      if (personOnly === true && (!ui || agent)) findings.push(`${action} has a conflicting person-only declaration`);
    }
  }
  return findings;
}
