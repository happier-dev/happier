import { describe, expect, it } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ACTION_SPEC_SEARCH_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-posthog/manifest';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { projectDaemonContributedActionDefinition } from './createCommittedContributedActionDeps';

describe('PostHog connected flag Actions', () => {
    it('lets an agent discover the account Action to turn a flag on or off', async () => {
        const manifest = PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST);
        const definitions = manifest.contributes.actions.map(declaration =>
            projectDaemonContributedActionDefinition(manifest, declaration));
        const executor = createActionExecutor({
            ...createUnavailableActionTransportDeps(),
            listContributedActionDefinitions: () => definitions,
        });

        const result = await executor.execute(ACTION_SPEC_SEARCH_ACTION_ID_V1, {
            query: 'Turn a PostHog flag on or off',
        }, { surface: 'agent' });
        expect(result).toMatchObject({
            ok: true, result: { actionSpecs: expect.arrayContaining([expect.objectContaining({
                id: formatQualifiedPluginActionId({ pluginId: manifest.id, localId: 'posthog/set-connected-flag-enabled' }),
                executionPlacement: 'account',
            })]) },
        });
    });
});
