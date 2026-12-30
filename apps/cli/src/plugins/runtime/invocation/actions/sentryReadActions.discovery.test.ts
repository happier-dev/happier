import { describe, expect, it } from 'vitest';
import { PLUGIN_MANIFEST, SENTRY_ACTION_IDS } from '@happier-dev/plugins-sentry/manifest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ACTION_SPEC_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createCommittedContributedActionSchemaReader, projectDaemonContributedActionDefinition } from './createCommittedContributedActionDeps';

describe('Sentry fixed source reads in Workflows', () => {
    it.each([SENTRY_ACTION_IDS.scan, SENTRY_ACTION_IDS.get])('publishes the Workflow contract for %s', async (localId) => {
        const manifest = PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST);
        const definitions = manifest.contributes.actions.map(declaration =>
            projectDaemonContributedActionDefinition(manifest, declaration));
        const list = () => definitions;
        const executor = createActionExecutor({
            ...createUnavailableActionTransportDeps(),
            listContributedActionDefinitions: list,
            readContributedActionSchemas: createCommittedContributedActionSchemaReader(list),
        });

        const id = formatQualifiedPluginActionId({ pluginId: manifest.id, localId });
        const result = await executor.execute(ACTION_SPEC_GET_ACTION_ID_V1, { id }, {
            surface: 'agent', authority: 'account_automation', workflowActionContractRead: true,
        });

        expect(result).toMatchObject({
            ok: true, result: { actionSpec: {
                id, executionPlacement: 'account', sideEffectClass: 'read',
                automation: { workflowStep: true },
            } },
        });
    });
});
