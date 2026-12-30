import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PluginWebhookAccountStatusResultV1Schema } from '@happier-dev/protocol/plugins/webhooks/statusV1';
import {
    PluginWebhookActionInputSchemasV1,
    PluginWebhookEndpointReadResultV1Schema,
    PluginWebhookEndpointRoutingPolicyUpdateResultV1Schema,
} from '@happier-dev/protocol/plugins/webhooks/endpointV1';

import { createDeferred, createRootLayoutFeaturesResponse, renderScreen, standardCleanup } from '@/dev/testkit';
import type { PluginWebhookAdministrationHttpClient } from '@/sync/api/plugins/webhooks/endpointActions';
import { HappyError } from '@/utils/errors/errors';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

// Device layout is external to this renderer; keep the canonical list adapter real.
vi.mock('@legendapp/list/react-native', async (importOriginal) => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return createCapturingLegendListMock({ original: await importOriginal<Record<string, unknown>>() }).module;
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    const translate = (key: string, params?: Record<string, unknown>) => params
        ? `${key}(${Object.entries(params).map(([name, value]) => `${name}=${String(value)}`).join(',')})`
        : key;
    return createTextModuleMock({ translate, translateLoose: translate });
});

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

// Load the real screen after its platform boundaries during collection, so
// transform/initialization is not charged to an individual interaction test.
await import('./PluginWebhookAdministrationScreen');

const { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } =
    await import('@/sync/api/capabilities/serverFeaturesClient');

function setWebhookFeature(enabled: boolean): void {
    primeServerFeaturesSnapshot({
        snapshot: {
            status: 'ready',
            features: createRootLayoutFeaturesResponse({ features: { plugins: { enabled: true, webhooks: { enabled } } } }),
        },
    });
}

beforeEach(() => {
    setWebhookFeature(true);
});

afterEach(() => {
    standardCleanup();
    resetServerFeaturesClientForTests();
});

const ENDPOINT_ID = 'wh_ep_AAECAwQFBgcICQoLDA0ODw';
const SECTION = `settings.plugins.webhooks.endpoint.${ENDPOINT_ID}.allowedSenders`;

type Stored = { revision: number; senders: string[] | null };

/**
 * The server boundary: the endpoint read and the revision-checked policy update, validated by the real protocol
 * schemas and holding one stored list, as the server owner does.
 */
function createServer(stored: Stored, senderPolicyKind: 'emailSenderAllowListV1' | null = 'emailSenderAllowListV1') {
    const calls: string[] = [];
    const client: PluginWebhookAdministrationHttpClient = {
        executeAction: vi.fn(async (actionId: string, input: unknown) => {
            calls.push(actionId);
            if (actionId === 'plugin.webhook.endpoint.read') {
                return PluginWebhookEndpointReadResultV1Schema.parse({
                    webhookEndpointId: ENDPOINT_ID,
                    revision: stored.revision,
                    contribution: { pluginId: 'happier.channel.email', localId: 'resend-inbound' },
                    targetMaterialization: { machineId: 'machine-1', materializationId: 'materialization-1', pluginId: 'happier.channel.email' },
                    sourceInstanceId: 'source-1',
                    routing: 'accountEndpoint',
                    readiness: 'ready',
                    ...(stored.senders && senderPolicyKind ? { routingPolicy: { kind: senderPolicyKind, allowedSenderIds: stored.senders } } : {}),
                    ...(senderPolicyKind ? { senderPolicyKind } : {}),
                    publicUrl: 'https://server.example/v1/plugins/webhooks/opaque',
                    createdAt: 1,
                });
            }
            if (actionId === 'plugin.webhook.endpoint.routingPolicy.update') {
                const parsed = PluginWebhookActionInputSchemasV1['plugin.webhook.endpoint.routingPolicy.update'].parse(input);
                if (!('routingPolicy' in parsed)) throw new Error('This page edits the sender list only.');
                if (parsed.expectedRevision !== stored.revision) {
                    throw new HappyError('idempotency_conflict', false, { code: 'idempotency_conflict', status: 409 });
                }
                stored.revision += 1;
                stored.senders = parsed.routingPolicy.allowedSenderIds.map((sender) => sender.toLowerCase());
                return PluginWebhookEndpointRoutingPolicyUpdateResultV1Schema.parse({
                    webhookEndpointId: ENDPOINT_ID,
                    revision: stored.revision,
                    routingPolicy: { kind: parsed.routingPolicy.kind, allowedSenderIds: stored.senders },
                });
            }
            throw new Error(`unexpected ${actionId}`);
        }) as PluginWebhookAdministrationHttpClient['executeAction'],
        readStatus: vi.fn(async () => PluginWebhookAccountStatusResultV1Schema.parse({
            endpoints: [{
                webhookEndpointId: ENDPOINT_ID,
                revision: stored.revision,
                contribution: { pluginId: 'happier.channel.email', localId: 'resend-inbound' },
                targetMaterialization: { machineId: 'machine-1', materializationId: 'materialization-1', pluginId: 'happier.channel.email' },
                sourceInstanceId: 'source-1',
                routing: 'accountEndpoint',
                readiness: 'ready',
                targetStatus: 'current',
                publicUrl: 'https://server.example/v1/plugins/webhooks/opaque',
                createdAt: 1,
                queue: { queued: 0, retrying: 0, claimed: 0, deadLetter: 0, oldestPendingAtMs: null },
            }],
            nextEndpointCursor: null,
            deadLetters: [],
        })),
        replayDelivery: vi.fn(),
        discardDelivery: vi.fn(),
    };
    return { client, calls };
}

async function openAllowedSenders(client: PluginWebhookAdministrationHttpClient) {
    const { PluginWebhookAdministrationScreen } = await import('./PluginWebhookAdministrationScreen');
    const screen = await renderScreen(<PluginWebhookAdministrationScreen client={client} />);
    await vi.waitFor(() => expect(screen.findByTestId(`${SECTION}.header`)).not.toBeNull());
    return screen;
}

describe('PluginWebhookAdministrationScreen allowed senders', () => {
    it('reads the endpoint only when opened, refuses wildcards, and adds and removes exact senders under the revision', async () => {
        const stored: Stored = { revision: 1, senders: null };
        const { client, calls } = createServer(stored);
        const screen = await openAllowedSenders(client);
        try {
            expect(calls).toEqual([]);
            await screen.pressByTestIdAsync(`${SECTION}.header`);
            await vi.waitFor(() => expect(screen.findByTestId(`${SECTION}.empty`)).not.toBeNull());
            expect(calls).toEqual(['plugin.webhook.endpoint.read']);
            expect(screen.getTextContent()).toContain('settingsPlugins.webhookAdministration.allowedSenders.emptyTitle');

            await act(async () => screen.changeTextByTestId(`${SECTION}.draft`, '*@example.com'));
            await screen.pressByTestIdAsync(`${SECTION}.add`);
            expect(screen.getTextContent()).toContain('settingsPlugins.webhookAdministration.allowedSenders.wildcard');
            await act(async () => screen.changeTextByTestId(`${SECTION}.draft`, 'not an address'));
            await screen.pressByTestIdAsync(`${SECTION}.add`);
            expect(screen.getTextContent()).toContain('settingsPlugins.webhookAdministration.allowedSenders.emailInvalid');
            expect(calls).toEqual(['plugin.webhook.endpoint.read']);

            await act(async () => screen.changeTextByTestId(`${SECTION}.draft`, ' Alice@Example.com '));
            await screen.pressByTestIdAsync(`${SECTION}.add`);
            await vi.waitFor(() => expect(screen.findByTestId(`${SECTION}.sender.alice@example.com`)).not.toBeNull());
            expect(stored).toEqual({ revision: 2, senders: ['alice@example.com'] });
            expect(calls).toEqual(['plugin.webhook.endpoint.read', 'plugin.webhook.endpoint.routingPolicy.update']);
            expect(screen.findByTestId(`${SECTION}.empty`)).toBeNull();

            await act(async () => screen.changeTextByTestId(`${SECTION}.draft`, 'ALICE@example.com'));
            await screen.pressByTestIdAsync(`${SECTION}.add`);
            expect(screen.getTextContent()).toContain('settingsPlugins.webhookAdministration.allowedSenders.duplicate');
            expect(stored.revision).toBe(2);

            await vi.waitFor(() => expect(screen.findHostByTestId(`${SECTION}.sender.alice@example.com.remove`)?.props.disabled).toBeFalsy());
            await screen.pressByTestIdAsync(`${SECTION}.sender.alice@example.com.remove`);
            await vi.waitFor(() => expect(screen.findByTestId(`${SECTION}.empty`)).not.toBeNull());
            expect(stored).toEqual({ revision: 3, senders: [] });
        } finally {
            await screen.unmount();
        }
    });

    it('re-reads after a revision conflict and shows the list someone else saved', async () => {
        const stored: Stored = { revision: 1, senders: [] };
        const { client } = createServer(stored);
        const screen = await openAllowedSenders(client);
        try {
            await screen.pressByTestIdAsync(`${SECTION}.header`);
            await vi.waitFor(() => expect(screen.findByTestId(`${SECTION}.empty`)).not.toBeNull());
            // Another device saves first.
            stored.revision = 5;
            stored.senders = ['bob@example.com'];
            await act(async () => screen.changeTextByTestId(`${SECTION}.draft`, 'alice@example.com'));
            await screen.pressByTestIdAsync(`${SECTION}.add`);
            await vi.waitFor(() => expect(screen.findByTestId(`${SECTION}.sender.bob@example.com`)).not.toBeNull());
            expect(screen.getTextContent()).toContain('settingsPlugins.webhookAdministration.allowedSenders.conflict');
            expect(stored).toEqual({ revision: 5, senders: ['bob@example.com'] });
        } finally {
            await screen.unmount();
        }
    });

    it('refreshes an open sender list when the endpoint status advances', async () => {
        const stored: Stored = { revision: 1, senders: ['alice@example.com'] };
        const { client, calls } = createServer(stored);
        const screen = await openAllowedSenders(client);
        try {
            await screen.pressByTestIdAsync(`${SECTION}.header`);
            await vi.waitFor(() => expect(screen.findByTestId(`${SECTION}.sender.alice@example.com`)).not.toBeNull());
            await screen.pressByTestIdAsync('settings.plugins.webhooks.refresh');
            expect(calls).toEqual(['plugin.webhook.endpoint.read']);

            stored.revision = 2;
            stored.senders = ['bob@example.com'];
            await screen.pressByTestIdAsync('settings.plugins.webhooks.refresh');
            await vi.waitFor(() => expect(screen.findByTestId(`${SECTION}.sender.bob@example.com`)).not.toBeNull());
            expect(screen.findByTestId(`${SECTION}.sender.alice@example.com`)).toBeNull();
            expect(calls).toEqual(['plugin.webhook.endpoint.read', 'plugin.webhook.endpoint.read']);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps the newest sender list when an older refresh fails last', async () => {
        const stored: Stored = { revision: 1, senders: ['alice@example.com'] };
        const { client } = createServer(stored);
        const started = createDeferred<void>();
        const olderRead = createDeferred<never>();
        const execute = client.executeAction;
        const screen = await openAllowedSenders({ ...client, executeAction: (actionId, input) => {
            if (actionId === 'plugin.webhook.endpoint.read' && stored.revision === 2) {
                started.resolve();
                return olderRead.promise;
            }
            return execute(actionId, input);
        } });
        try {
            await screen.pressByTestIdAsync(`${SECTION}.header`);
            await vi.waitFor(() => expect(screen.findByTestId(`${SECTION}.sender.alice@example.com`)).not.toBeNull());

            stored.revision = 2;
            await screen.pressByTestIdAsync('settings.plugins.webhooks.refresh');
            await started.promise;

            stored.revision = 3;
            stored.senders = ['carol@example.com'];
            await screen.pressByTestIdAsync('settings.plugins.webhooks.refresh');
            await vi.waitFor(() => expect(screen.findByTestId(`${SECTION}.sender.carol@example.com`)).not.toBeNull());

            await act(async () => olderRead.reject(new HappyError('Connection lost', false)));
            expect(screen.findByTestId(`${SECTION}.loadError`)).toBeNull();
            expect(screen.findByTestId(`${SECTION}.sender.carol@example.com`)).not.toBeNull();
        } finally {
            await screen.unmount();
        }
    });

    it('says when an endpoint has no sender check instead of offering a list', async () => {
        const { client } = createServer({ revision: 1, senders: null }, null);
        const screen = await openAllowedSenders(client);
        try {
            await screen.pressByTestIdAsync(`${SECTION}.header`);
            await vi.waitFor(() => expect(screen.findByTestId(`${SECTION}.unchecked`), screen.getTextContent()).not.toBeNull());
            expect(screen.findByTestId(`${SECTION}.draft`)).toBeNull();
        } finally {
            await screen.unmount();
        }
    });
});
