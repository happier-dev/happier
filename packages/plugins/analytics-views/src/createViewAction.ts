import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { encodeAnalyticsViewArtifact } from './viewArtifact.js';
import { AnalyticsViewDefinitionInputV1Schema, type AnalyticsViewDefinitionInputV1 } from './viewContract.js';

export const createViewAction = {
    execution: { target: 'account', invokingUi: true,
        account: { artifactId: 'view-authoring', exportName: 'activateAccount' } },
    scopes: ['global'], surfaces: ['ui', 'cli', 'agent', 'mcp', 'plugin'],
    dangerLevel: 'writesRemote', title: 'Create analytics view',
    confirmation: { title: 'Create this analytics view?' },
    inputSchema: AnalyticsViewDefinitionInputV1Schema,
    async run(input: AnalyticsViewDefinitionInputV1, { services, signal }: PluginAccountActionContext) {
        return projectNativeJsonValueForTransport(await services.actions.execute(
            'artifact.create', encodeAnalyticsViewArtifact(input), { signal },
        ));
    },
} as const;
