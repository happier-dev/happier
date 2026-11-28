// @happier-test-preparation source
import { Platform } from 'react-native';
import { expect, it } from 'vitest';
import { evaluatePluginActionPolicy } from '@happier-dev/protocol/plugins/actions/policy';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { PluginUiArtifactsManifestEntryV2Schema } from '@happier-dev/protocol/plugins/ui';

import { PLUGIN_MANIFEST } from '../../../../../../packages/plugins/telemetry/src/manifest';
import { TELEMETRY_EXCEPTION_SOURCE_ACTION_IDS } from '../../../../../../packages/plugins/telemetry/src/exceptions/sourceActions';
import { createPluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/reader';
import { createPluginUiProjectedActionResolver } from '@/sync/domains/plugins/ui/projection';
import { resolvesAccountActionLocally } from './accountActionPlacement';

it('places native exception reads in the invoking browser when the Collector is offline', async () => {
    const previousPlatform = Platform.OS;
    Object.assign(Platform, { OS: 'web' });
    try {
        for (const localId of Object.values(TELEMETRY_EXCEPTION_SOURCE_ACTION_IDS)) {
            const action = PLUGIN_MANIFEST.contributes.actions.find(candidate => candidate.id === localId);
            if (action?.execution.target !== 'account') throw new Error('Expected an Account exception source Action');
            expect(await resolvesAccountActionLocally({
                accountScope: { serverId: 'https://home.example.test', accountId: 'team-member' },
                action: { pluginId: PLUGIN_MANIFEST.id, localId },
                execution: action.execution,
                input: undefined,
                context: { surface: 'ui', authority: 'present_user' },
            }), localId).toBe(true);
        }
    } finally {
        Object.assign(Platform, { OS: previousPlatform });
    }
});

it('admits mounted exception list and detail reads without a Machine or an optional resource selection', () => {
    const manifest = PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST);
    const action = manifest.contributes.actions?.find(candidate => candidate.id === TELEMETRY_EXCEPTION_SOURCE_ACTION_IDS.get);
    if (action?.execution.target !== 'account') throw new Error('Expected an Account exception detail Action');
    const artifactId = action.execution.account.artifactId;
    const path = `react-native/${artifactId}/entry.cjs.bundle`;
    const digest = `sha256:${'b'.repeat(64)}`;
    const graph = PluginUiArtifactsManifestEntryV2Schema.parse({
        artifactId, tier: 'reactNative', entry: path, digest,
        files: [{ relativePath: path, digest, byteSize: 1 }],
        builtWith: { bundler: 'esbuild', version: '1.0.0' }, executable: { exports: [action.execution.account.exportName] },
        hostUiApiRange: '^1.0.0',
    });
    const reader = createPluginAccountAvailabilityReader({
        scope: { serverId: 'srv-local-a', accountId: 'team-member' },
        snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] },
        hostBundledUi: [{ pluginId: manifest.id, pluginVersion: manifest.version, displayName: manifest.displayName,
            packageName: '@happier-dev/plugins-telemetry', normalizedManifest: manifest, artifactGraphs: [graph], entriesById: {} }],
    });
    const resolveAction = createPluginUiProjectedActionResolver(reader.readAccountUiProjection()?.actionsById);
    for (const localId of [TELEMETRY_EXCEPTION_SOURCE_ACTION_IDS.scan, TELEMETRY_EXCEPTION_SOURCE_ACTION_IDS.get]) {
        const authorization = resolveAction({ pluginId: manifest.id, localId })?.authorization;
        if (!authorization) throw new Error(`Expected projected authorization for ${localId}`);
        expect(evaluatePluginActionPolicy({ ...authorization,
            generation: { ...authorization.generation, targetGenerationMode: 'declared' }, confirmation: 'notRequired',
        }), localId).toMatchObject({ outcome: 'visible' });
    }
});
