import { join } from 'node:path';

import cliDistBuildManifest from '@happier-dev/cli-common/cliDistBuildManifest';

import { BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS } from '../sources/generatedBundledPluginManifests';
import { BUNDLED_FIRST_PARTY_AGENT_REGISTRATION_BINDINGS } from '../sources/generatedBundledPlugins';
import { readUnavailableManagedProviderKeys } from './managedRuntimePublication';

export function readPackagedRegistryInputs(
    runtimeRoot: string,
    locators = BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS,
    bindings = BUNDLED_FIRST_PARTY_AGENT_REGISTRATION_BINDINGS,
): string | null {
    const build = cliDistBuildManifest.readRecordedCliDistBuildManifestFingerprint(join(runtimeRoot, 'package-dist'));
    return build === null ? null : JSON.stringify([build, locators, bindings, [...readUnavailableManagedProviderKeys(runtimeRoot)].sort()]);
}
