import { fileURLToPath } from 'node:url';

import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { readIndexedBundledDeclarationManifest } from '../../../src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { pluginPackageNameToPackageId, readBundledPluginPackageNames } from '../bundledPluginMembership.ts';

/** What keeps the generated plugin manifests from fitting the sources beside them. A direct dev Home waits while there is any. */
export function readBundledManifestFindings(): string[] {
  const repoRoot = fileURLToPath(new URL('../../../../../', import.meta.url));
  const directory = new URL('../../../assets/bundled-plugin-manifests/', import.meta.url);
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
