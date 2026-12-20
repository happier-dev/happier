import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
    buildAutomationPluginEventOccurrenceEvidenceV1,
    deriveAutomationOccurrenceKeyV1,
} from '@happier-dev/protocol/automations/automationOccurrenceV1';
import {
    buildSep3415EventSourceInstanceIdV1,
    MCP_EVENTS_EXTENSION_ID,
    McpEventsListRequestSchema,
    McpEventsPollRequestSchema,
    type McpEventDefinitionV1,
} from '@happier-dev/protocol/mcp/protocol2026V1';

import {
    discoverMcpAutomationEligibleEvents,
} from '../../../../../cli/src/mcp/events/projectMcpEventsToAutomationCatalog';
import {
    createMcpClientSep3415Transport,
    createSep3415EventObserverManager,
    type Sep3415AdmittedOccurrenceInput,
} from '../../../../../cli/src/mcp/events/sep3415EventObserver';

/** An external MCP peer supplies the descriptor and event; the real daemon adapter projects both. */
export async function createSourceProducedMcpEventFixture(input: Readonly<{
    serverId: string;
    serverTitle: string;
    eventName?: string;
    occurredAt?: string;
    triggerId?: string;
    sourceSelectorId?: string;
}>) {
    const sourceConfig = { serverId: input.serverId, eventName: input.eventName ?? 'incident.opened' };
    const triggerId = input.triggerId ?? 'mcp-event-trigger';
    // The Home assigns this selector when saving a trigger; it is not an MCP event identity.
    const sourceSelectorId = input.sourceSelectorId ?? '11111111-1111-4111-8111-111111111111';
    const descriptor = {
        name: sourceConfig.eventName,
        delivery: ['poll'],
        payloadSchema: {
            type: 'object', additionalProperties: false,
            properties: { incidentId: { type: 'string' } }, required: ['incidentId'],
        },
    } satisfies McpEventDefinitionV1;
    const server = new Server({ name: input.serverTitle, version: '1' }, {
        capabilities: { experimental: { [MCP_EVENTS_EXTENSION_ID]: {} } },
    });
    const client = new Client({ name: 'workflow-event-presentation-fixture', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    server.setRequestHandler(McpEventsListRequestSchema, async () => ({ events: [descriptor] }));
    server.setRequestHandler(McpEventsPollRequestSchema, async ({ params }) => ({
        events: params.cursor ? [] : [{
            eventId: 'incident-42-opened', name: sourceConfig.eventName,
            timestamp: input.occurredAt ?? '2026-12-13T15:00:00.000Z', data: { incidentId: 'incident-42' }, cursor: 'after-incident-42',
        }],
        cursor: 'after-incident-42', hasMore: false,
    }));
    const transport = createMcpClientSep3415Transport(client);
    const admission = createDeferred<Sep3415AdmittedOccurrenceInput>();
    const manager = createSep3415EventObserverManager({
        resolveTransport: () => transport,
        checkpointStore: {
            async loadCursor() { return null; },
            async saveCursor() {},
        },
        async admitOccurrence(observed) {
            admission.resolve(observed);
            return { kind: 'checkpointSafe' };
        },
    });
    try {
        await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
        const [entry] = await discoverMcpAutomationEligibleEvents({
            transport, serverId: input.serverId, serverTitle: input.serverTitle,
        });
        if (!entry) throw new Error('The MCP fixture did not declare its event');
        await manager.reconcileSubscriptions([{
            ...sourceConfig, subscriptionId: triggerId, mode: 'poll', enabled: true,
        }]);
        const observed = await admission.promise;
        const eventRef = entry.event.identity;
        const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({
            eventRef, sourceSelectorId, occurrenceId: observed.occurrenceId,
            occurredAt: observed.occurredAt, payload: observed.payload,
        });
        return {
            entry, eventRef, triggerId, sourceSelectorId, sourceConfig,
            sourceInstanceId: buildSep3415EventSourceInstanceIdV1(sourceConfig),
            observed, payload: observed.payload, evidence,
            occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }),
        };
    } finally {
        try {
            await manager.dispose();
        } finally {
            await Promise.allSettled([client.close(), server.close()]);
        }
    }
}
