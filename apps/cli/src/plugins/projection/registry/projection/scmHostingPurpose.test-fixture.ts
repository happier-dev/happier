import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';

import { createResolvedContributionRegistry } from '../createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '../fullProjection';
import { buildPluginConnectedAccountAdmissionProjectionV2, buildPluginProjectionV2 } from './v2';

// The DOM test supplies a real bundled manifest at the daemon RPC boundary.
process.stdin.setEncoding('utf8');
let input = '';
for await (const chunk of process.stdin) input += chunk;
const manifest = normalizePluginManifestV2(JSON.parse(input));
const provider = manifest.contributes.scmHostingProviders.find(entry => entry.authService !== undefined);
if (!provider) throw new Error('The fixture manifest needs a repository access purpose');
const rootPath = `/plugins/${manifest.id}`;
const registry = {
    ...createResolvedContributionRegistry(projectLoadedPluginContributes({
        provenance: 'first_party',
        loadResult: { diagnosticsByPluginId: {}, loadedPlugins: [{
            pluginId: manifest.id, manifest,
            pluginRootPath: rootPath, manifestPath: `${rootPath}/happier.plugin.json`,
            daemonEntryPath: `${rootPath}/daemon.mjs`, devDaemonEntryPath: null,
            sourceSpec: { kind: 'bundled', locator: `@happier-dev/plugins-scm-${provider.kind}`,
                resolvedVersion: manifest.version, trustPolicy: 'local_trusted', installPolicy: 'link' },
        }] },
    })),
    occurrenceIdsByPluginId: { [manifest.id]: createPluginRuntimeOccurrenceId(manifest.id) },
};
const inputs = { registry, generation: 1 };
process.stdout.write(JSON.stringify({
    admission: buildPluginConnectedAccountAdmissionProjectionV2(inputs),
    full: buildPluginProjectionV2(inputs),
}));
