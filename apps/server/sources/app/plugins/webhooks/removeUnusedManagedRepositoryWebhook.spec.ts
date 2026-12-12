import { SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { expect, it, vi } from 'vitest';

import { removeUnusedManagedRepositoryWebhook } from './removeUnusedManagedRepositoryWebhook';

vi.mock('@/storage/db', () => ({
    db: {
        pluginWebhookEndpoint: {
            findFirst: async () => { throw new Error('Database unavailable'); },
        },
    },
}));

it('reports an unconfirmed MCP cleanup when the endpoint lookup fails', async () => {
    await expect(removeUnusedManagedRepositoryWebhook({
        accountId: 'account',
        consumer: {
            id: 'trigger',
            automationId: 'automation',
            revision: 1,
            kind: 'pluginEvent',
            eventPluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1,
            eventLocalId: null,
            sourceSelectorId: null,
            definitionEnvelope: null,
            webhookEndpointId: 'endpoint',
        },
        forward: async () => { throw new Error('Unexpected forwarding'); },
    })).resolves.toEqual({ kind: 'unavailable', code: 'mcp_webhook_removal_unconfirmed' });
});
