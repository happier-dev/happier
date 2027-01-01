import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { CHANNELS_PLUGIN_ID, READ_CHANNEL_ANSWER_ROUTE_ACTION_ID, SEND_CHANNEL_ANSWER_ACTION_ID } from '@happier-dev/channels-protocol/v1';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { readIndexedBundledDeclarationManifest } from '../../../src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { pluginPackageNameToPackageId, readBundledPluginPackageNames } from '../bundledPluginMembership.ts';

type BundledManifest = { packageName: string } & ReturnType<typeof PluginManifestV2Schema.safeParse>;

function readBundledManifests(cliRoot: string): BundledManifest[] {
  const repoRoot = fileURLToPath(new URL('../../../../../', import.meta.url));
  const directory = pathToFileURL(join(cliRoot, 'assets/bundled-plugin-manifests/'));
  return readBundledPluginPackageNames(repoRoot).map(packageName => ({ packageName, ...PluginManifestV2Schema.safeParse(
    readIndexedBundledDeclarationManifest(new URL(`${pluginPackageNameToPackageId(packageName)}.json`, directory))) }));
}

const ownCliRoot = fileURLToPath(new URL('../../../', import.meta.url));

/** What the sources here can't load of the generated plugin manifests. A direct daemon with any gets manifests of its own. */
export function readBundledManifestFindings(cliRoot = ownCliRoot): string[] {
  return readBundledManifests(cliRoot).flatMap(({ packageName, error }) => error
    ? [`${packageName} ${error.issues[0]?.path.join('.')}: ${error.issues[0]?.message}`] : []);
}

/** Actions offered to people but not to agents or plugins. They load all the same. */
export function readActionSurfaceFindings(): string[] {
  const findings: string[] = [];
  for (const { packageName, data: manifest } of readBundledManifests(ownCliRoot)) {
    for (const { id, surfaces, personOnly } of manifest?.contributes.actions ?? []) {
      const ui = surfaces.includes('ui');
      const agent = surfaces.includes('agent');
      const action = `${packageName} ${manifest?.id}:${id}`;
      if (ui && !agent && personOnly !== true) findings.push(`${action} lacks agent access`);
      // Channel replies use the actual calling Agent Session to find their conversation and consent.
      const usesCallingAgentSession = manifest?.id === CHANNELS_PLUGIN_ID
        && (id === READ_CHANNEL_ANSWER_ROUTE_ACTION_ID || id === SEND_CHANNEL_ANSWER_ACTION_ID);
      if (usesCallingAgentSession) {
        if (!agent || surfaces.length !== 1) findings.push(`${action} must be Agent-only`);
      } else if (personOnly !== true && (ui || agent) && !surfaces.includes('plugin')) {
        findings.push(`${action} lacks plugin access`);
      }
      if (personOnly === true && (!ui || agent)) findings.push(`${action} has a conflicting person-only declaration`);
    }
  }
  return findings;
}
