import { expect, it } from 'vitest';
import { PluginProjectionV2Schema } from '@happier-dev/protocol';
import { supportsAgentControllerWorkspace } from '@happier-dev/protocol/plugins/contributions/agentSessionCapabilities';

import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { buildPluginProjectionV2 } from './v2';

it('projects controller workspace support exactly for bundled Agents with a runtime policy hook', async () => {
    const { registry, dispose } = await createAdmittedPluginRuntimeFixture();
    try {
        const { contributes, generation, acquireAgentCatalogEntry } = registry;
        const projection = PluginProjectionV2Schema.parse(buildPluginProjectionV2({ registry: contributes, generation }));
        const bundledAgents = contributes.agents.filter(agent => agent.source.kind === 'bundled');
        expect(bundledAgents.length).toBeGreaterThan(0);
        for (const agent of bundledAgents) {
            const projected = projection.agentsById[agent.id];
            expect(projected, agent.id).toBeDefined();
            const entry = await acquireAgentCatalogEntry?.(agent.id);
            expect(entry, agent.id).toBeTruthy();
            expect(supportsAgentControllerWorkspace(projected?.capabilities?.sessions), agent.id)
                .toBe(typeof entry?.resolveControllerWorkspaceToolPolicy === 'function');
        }
    } finally {
        await dispose();
    }
});
