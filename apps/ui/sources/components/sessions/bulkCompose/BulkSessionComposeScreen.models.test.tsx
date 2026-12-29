import * as React from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SessionModelSelectionIntentV1Schema } from '@happier-dev/protocol/providers/selection/v1';

import { storeBulkSessionComposerSeed } from '@/components/sessions/authoring/bulk/bulkSessionComposerHandoff';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createMachineFixture, createPlainMachineRowFixture, createReadyMachineAgentInventoryFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createProviderSettingsHarness, installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { t } from '@/text';

import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import '@/sync/syncEngine';

const route = vi.hoisted(() => ({ dataId: '' }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    params: () => route,
}).module);

vi.mock('socket.io-client', async (importOriginal) => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));

it.each([['gpt-5', 'gpt-5-mini', true], ['gpt-5', 'gpt-5', false]] as const)(
    'reads two ready Codex Sessions with models %s and %s before an explicit selection',
    async (first, second, mixed) => {
        const models = { a: first, b: second };
        const machine = createMachineFixture({ id: 'machine', activeAt: Date.now(), storageMode: 'plain' });
        const machineRow = createPlainMachineRowFixture({ id: machine.id, accountId: 'account', machine });
        const { projection, capabilities } = createReadyMachineAgentInventoryFixture([{ agentId: 'codex', title: 'Codex' }]);
        const rpc = createProviderSettingsHarness({ machines: [machine] });
        rpc.setResponse(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, {
            protocolVersion: 1, projection: { ...projection, agentsById: {
                codex: { ...projection.agentsById.codex, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            } },
        });
        rpc.setResponse(RPC_METHODS.CAPABILITIES_DETECT, capabilities);
        installProviderSettingsRpcBoundary(rpc);
        onTestFinished(() => rpc.reset());
        const features = createRootLayoutFeaturesResponse({
            features: { sessions: { enabled: true, agentSwitching: { enabled: true } } },
        });
        const boundary = createSessionReadBatchHttpBoundary(request => {
            const id = request.path.match(/^\/v2\/sessions\/([ab])$/)?.[1];
            if (id !== 'a' && id !== 'b') return undefined;
            return Response.json({ session: createPlainSessionCurrentProjectionRecordFixture({
                id, active: true, metadataVersion: 1,
                metadata: {
                    path: '/repo', host: 'host', flavor: 'codex', machineId: 'machine',
                    modelSelectionIntentV1: SessionModelSelectionIntentV1Schema.parse({
                        v: 1, updatedAt: 20,
                        selection: {
                            agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: models[id],
                        },
                    }),
                },
            }) });
        });
        const homes = await serveAccountHomes({
            homes: [{ key: 'home', serverUrl: 'https://bulk-models.test', accountId: 'account', currentAccount: true }],
            route: request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(features);
                if (request.path === '/v1/machines') return Response.json([machineRow]);
                if (request.path === '/v1/machines/machine') return Response.json({ machine: machineRow });
                if (request.path === ACP_CATALOG_ROWS_ROUTE_V1) {
                    return Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, definitions: [] } } });
                }
                return boundary.handle(request);
            },
        });
        onTestFinished(() => homes.dispose());
        const serverId = homes.homes.home!.id;
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        route.dataId = storeBulkSessionComposerSeed({ targets: ['a', 'b'].map(sessionId => ({ serverId, sessionId })) });
        const { BulkSessionComposeRoute } = await import('./BulkSessionComposeScreen');
        const { AgentInput } = await import('@/components/sessions/agentInput');
        const screen = await renderScreen(<BulkSessionComposeRoute />);
        onTestFinished(() => screen.unmount());
        const composer = () => screen.findByType<typeof AgentInput>(AgentInput).props;
        await expect.poll(() => composer().allowedPermissionModes).toContain('read-only');
        const codexKey = 'agent:happier.agent.codex/codex';
        if (mixed) {
            await expect.poll(() => composer().agentPickerOptions?.find(option => option.id === codexKey)).toMatchObject({
                id: codexKey, onSelectImmediate: expect.any(Function),
            });
        }
        expect(composer().engineLabel === t('session.participants.bulk.mixed')).toBe(mixed);
        if (mixed) {
            await act(async () => composer().onAgentPickerSelect?.(codexKey));
            expect(composer().engineLabel).toBe('Codex');
        }
    },
);
