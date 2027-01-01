import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { createMachineFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { SessionModelSelectionV2Schema, sessionModelSelectionV2TeamBindingIntent } from '@happier-dev/protocol/providers/selection/v2';
import type { MachineAgentInventoryItem } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import type { WorkflowReplayAgentOverrideV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { describeAgentReadinessCause } from '@/components/sessions/model/sessionReadinessPresentation';
import { withWorkflowAuthoringEngineFields } from '@/sync/domains/workflows/workflowAuthoringEngineSelection';

vi.mock('socket.io-client', async importOriginal => (
    await import('@/dev/testkit/harness/sessionOpsNetworkBoundary')
).createSessionOpsSocketIoClientBoundary(importOriginal));
const network = await installSessionOpsNetworkBoundary();
const { setActiveServer } = await import('@/sync/domains/server/serverRuntime');
const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { FeaturesResponseSchema } = await import('@happier-dev/protocol/features/payload/featuresResponseSchema');
const { storage } = await import('@/sync/domains/state/storageStore');
const { serverAccountScopedResourceKey } = await import('@/sync/domains/scope/serverAccountScope');
const { machineAgentInventoryStore } = await import('@/agents/machineAgents/machineAgentInventoryStore');
const { useWorkflowRunAgentReadiness } = await import('./useWorkflowRunAgentReadiness');
const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');

afterEach(async () => {
    await standardCleanup();
    await serverScopedRpcSocketPool.stopAll();
    serverScopedRpcSocketPool.resetForTests();
    storage.setState(storage.getInitialState(), true);
});
afterAll(() => network.dispose());

describe('Workflow model source readiness', () => {
    it.each(['native', 'account_provider_connection', 'team_resource'] as const)(
        'uses existing credential readiness for a %s selection without probing', async source => {
            const server = await network.addHome(`https://${source}-workflow-readiness.test`, 'account');
            await setActiveServer({ serverId: server.id });
            primeServerFeaturesSnapshot({ serverId: server.id, snapshot: { status: 'ready', features: FeaturesResponseSchema.parse({ features: {} }) } });
            const scope = { serverId: server.id, accountId: 'account' };
            const machine = createMachineFixture({ id: source, activeAt: Date.now() });
            storage.setState({ profileScope: scope });
            storage.getState().applyMachines([machine], true, { sourceServerId: server.id, sourceAccountId: scope.accountId });
            const item: MachineAgentInventoryItem = {
                agentId: 'codex', title: 'Codex', installed: true, version: null, latestVersion: null,
                update: { supported: false, command: null }, signIn: { status: 'signedOut', loginSupport: 'status_only' },
                platform: { supported: true }, install: { available: false, mode: 'manual', sizeBytes: null, guideUrl: null }, dependencies: [],
            };
            machineAgentInventoryStore.publish(serverAccountScopedResourceKey(scope, 'machine-agents', machine.id), {
                status: 'ready', lastCheckedAt: Date.now(), items: [item],
            });
            const modelSelection = SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: 1, ref: {
                source, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'model-a',
                ...(source === 'account_provider_connection' ? { providerConnectionId: 'pc_work' } : {}),
                ...(source === 'team_resource' ? { teamId: 'team-1', resourceId: 'resource-1', expectedResourceRevision: 1, deliveryMode: 'brokered' } : {}),
            } });
            const definition = createWorkflowDefinitionFixture({ defaults: {
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }, modelSelection,
            } });
            network.resetRequests();
            const hook = await renderHook((reviewedDefinition: typeof definition) => useWorkflowRunAgentReadiness({
                enabled: true, machineId: machine.id, definition: reviewedDefinition,
            }), { initialProps: definition });
            if (source === 'native') expect(hook.getCurrent()).toBeTruthy();
            else expect(hook.getCurrent()).toBeNull();
            if (source === 'team_resource') {
                // Run now's editor writes the picker's Team binding and clears the imported V2 model.
                const defaults = withWorkflowAuthoringEngineFields(definition.defaults, {
                    agentTarget: definition.defaults.agentTarget!,
                    modelSelection: null,
                    teamCredentialBindings: [sessionModelSelectionV2TeamBindingIntent(modelSelection, {
                        executionMachineId: machine.id,
                        application: { agentTargetKey: modelSelection.ref.agentTargetKey,
                            implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
                            endpointTemplateId: 'cliproxyapi-openai-responses', protocol: 'openai-responses' },
                    })],
                    sessionConfigOptionOverrides: { v: 1, updatedAt: 2, overrides: {
                        reasoning_effort: { value: 'minimal', updatedAt: 2 },
                    } },
                });
                await hook.rerender(createWorkflowDefinitionFixture({ defaults }));
                expect(hook.getCurrent()).toBeNull();
            }
            expect(network.requests.filter(request => request.method === 'capabilities.detect')).toEqual([]);
        },
    );

    const codex = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
    const claude = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
    const codexSignIn = () => describeAgentReadinessCause({ title: 'Codex', state: 'needsSignIn' });

    async function repeatFixture(
        name: string,
        definition: WorkflowDefinitionV1,
        child?: WorkflowDefinitionV1,
    ) {
        const server = await network.addHome(`https://${name}-workflow-readiness.test`, 'account');
        await setActiveServer({ serverId: server.id });
        const scope = { serverId: server.id, accountId: 'account' };
        const machine = createMachineFixture({ id: name, activeAt: Date.now() });
        storage.setState({ profileScope: scope });
        storage.getState().applyMachines([machine], true, { sourceServerId: server.id, sourceAccountId: scope.accountId });
        const codexInventory: MachineAgentInventoryItem = {
            agentId: 'codex', title: 'Codex', installed: true, version: null, latestVersion: null,
            update: { supported: false, command: null }, signIn: { status: 'signedOut', loginSupport: 'status_only' },
            platform: { supported: true }, install: { available: false, mode: 'manual', sizeBytes: null, guideUrl: null }, dependencies: [],
        };
        const inventoryKey = serverAccountScopedResourceKey(scope, 'machine-agents', machine.id);
        const claudeInventory: MachineAgentInventoryItem = {
            ...codexInventory, agentId: 'claude', title: 'Claude', signIn: { ...codexInventory.signIn, status: 'signedIn' },
        };
        machineAgentInventoryStore.publish(inventoryKey, {
            status: 'ready', lastCheckedAt: Date.now(), items: [
                codexInventory,
                claudeInventory,
            ],
        });
        const accepted = await materializeWorkflowAcceptedSnapshotV1({
            definition, admission: { kind: 'user' },
            effects: { resolveTargetAvailability: async () => true,
                readWorkflowDefinition: async () => child ? { definition: child, sourceKey: 'builtin:child', version: 1 } : null },
            context: { source: { kind: 'inline' }, inputs: {}, machineId: machine.id, executionTarget: { kind: 'session' },
                workspaceTarget: { project: { machineId: machine.id, directory: '/repo', checkoutRootPath: '/repo' } },
                authorization: { principal: { kind: 'host' } } },
        });
        if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
        return { enabled: true, machineId: machine.id, definition: accepted.snapshot.definition,
            materializedLeaves: accepted.snapshot.materializedLeaves, frozenChildren: accepted.snapshot.frozenChildren,
            inventoryKey, claudeInventory };
    }

    it.each(['ready', 'signed-out'] as const)('uses the %s replacement for the accepted step', async availability => {
        const definition = createWorkflowDefinitionFixture({ defaults: { agentTarget: availability === 'ready' ? codex : claude } });
        const fixture = await repeatFixture(`replacement-${availability}`, definition);
        const hook = await renderHook((agentOverride?: WorkflowReplayAgentOverrideV1) =>
            useWorkflowRunAgentReadiness({ ...fixture, agentOverride }), { initialProps: undefined });
        expect(hook.getCurrent()).toBe(availability === 'ready' ? codexSignIn() : null);
        const { id: blockId } = definition.blocks[0]!;
        await hook.rerender({ sourceKey: '$root', blockId, agentTarget: availability === 'ready' ? claude : codex });
        expect(hook.getCurrent()).toBe(availability === 'ready' ? null : codexSignIn());
    });

    it('keeps blocking on the accepted step with the same id in another Workflow', async () => {
        const child = createWorkflowDefinitionFixture({ defaults: { agentTarget: codex } });
        const definition = createWorkflowDefinitionFixture({ ...child, blocks: [...child.blocks,
            { kind: 'workflow', id: 'call', workflowRef: 'builtin:child', input: {} }] });
        const fixture = await repeatFixture('replacement-other-source', definition, child);
        const hook = await renderHook(() => useWorkflowRunAgentReadiness({ ...fixture,
            agentOverride: { sourceKey: '$root', blockId: child.blocks[0]!.id, agentTarget: claude } }));
        expect(hook.getCurrent()).toBe(codexSignIn());
    });

    it('names the child step with a removed Agent only after its inventory is ready', async () => {
        const base = createWorkflowDefinitionFixture({ defaults: { agentTarget: codex } });
        const root = { ...base.blocks[0]!, name: 'Root review' };
        const child = createWorkflowDefinitionFixture({ ...base, blocks: [{ ...root, name: 'Child review' }] });
        const definition = createWorkflowDefinitionFixture({ ...base,
            blocks: [root, { kind: 'workflow', id: 'call', workflowRef: 'builtin:child', input: {} }],
        });
        const { inventoryKey, claudeInventory, ...fixture } = await repeatFixture('removed-child-agent', definition, child);
        const agentOverride = { sourceKey: '$root', blockId: root.id, agentTarget: claude };
        for (const status of ['loading', 'error', 'ready'] as const) {
            machineAgentInventoryStore.publish(inventoryKey, { status, lastCheckedAt: Date.now(), items: [claudeInventory] });
            const hook = await renderHook(() => useWorkflowRunAgentReadiness({ ...fixture, agentOverride }));
            if (status === 'ready') expect(hook.getCurrent()).toContain('Child review');
            else expect(hook.getCurrent()).toBeNull();
        }
    });

    it.each(['root handler', 'nested handler', 'failure-only call', 'at the end'] as const)(
        'checks accepted steps in the correct phase (%s)', async placement => {
            const step = createWorkflowDefinitionFixture().blocks[0]!;
            const wait = { kind: 'wait' as const, id: 'approval', document: { text: 'Ready?', references: [], attachments: [] } };
            const call = { kind: 'workflow' as const, id: 'call', workflowRef: 'builtin:child', input: {} };
            const child = createWorkflowDefinitionFixture({ defaults: { agentTarget: codex },
                ...(placement === 'nested handler' ? { blocks: [wait], onRunFailure: [step] } : { blocks: [step] }) });
            const definition = createWorkflowDefinitionFixture({ defaults: { agentTarget: codex },
                blocks: placement === 'nested handler' ? [call] : [wait],
                ...(placement === 'root handler' ? { onRunFailure: [step] }
                    : placement === 'failure-only call' ? { onRunFailure: [call] }
                    : placement === 'at the end' ? { alwaysAtEnd: [call] } : {}),
            });
            const fixture = await repeatFixture(placement.replaceAll(' ', '-'), definition, child);
            const hook = await renderHook((frozenChildren: typeof fixture.frozenChildren) =>
                useWorkflowRunAgentReadiness({ ...fixture, frozenChildren }), { initialProps: fixture.frozenChildren });
            expect(hook.getCurrent()).toBe(placement === 'at the end' ? codexSignIn() : null);
            if (placement === 'nested handler') {
                await hook.rerender({});
                expect(hook.getCurrent()).toBe(codexSignIn());
            }
        },
    );

    it("names the sign-in for a step on the Agent's own default model although an own connection starts the Agent", async () => {
        const server = await network.addHome('https://own-connection-workflow.test', 'account');
        await setActiveServer({ serverId: server.id });
        const scope = { serverId: server.id, accountId: 'account' };
        const machine = createMachineFixture({ id: 'own-connection', activeAt: Date.now() });
        storage.setState({ profileScope: scope });
        storage.getState().applyMachines([machine], true, { sourceServerId: server.id, sourceAccountId: scope.accountId });
        const key = serverAccountScopedResourceKey(scope, 'machine-agents', machine.id);
        machineAgentInventoryStore.publish(key, { status: 'ready', lastCheckedAt: Date.now(), items: [{
            agentId: 'codex', title: 'Codex', installed: true, version: null, latestVersion: null,
            update: { supported: false, command: null }, signIn: { status: 'signedOut', loginSupport: 'status_only' },
            platform: { supported: true }, install: { available: false, mode: 'manual', sizeBytes: null, guideUrl: null }, dependencies: [],
        }], credentialSelectionsByAgentId: { codex: { credentialBindings: null, readOwnConnection: () => ({ label: 'Work' }) } } });
        expect(machineAgentInventoryStore.read(key).agents[0]?.state).toBe('ready');
        const definition = createWorkflowDefinitionFixture({ defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } });
        const hook = await renderHook(() => useWorkflowRunAgentReadiness({ enabled: true, machineId: machine.id, definition }));
        expect(hook.getCurrent()).toBeTruthy();

        const [step] = definition.blocks;
        const wait = { kind: 'wait' as const, id: 'approval', document: { text: 'Ready?', references: [], attachments: [] } };
        const withCleanup = createWorkflowDefinitionFixture({ ...definition, blocks: [wait], alwaysAtEnd: [step!] });
        const materialized = await materializeWorkflowAcceptedSnapshotV1({
            definition: withCleanup, admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true },
            context: { source: { kind: 'inline' }, inputs: {}, machineId: machine.id, executionTarget: { kind: 'session' },
                workspaceTarget: { project: { machineId: machine.id, directory: '/repo', checkoutRootPath: '/repo' } },
                authorization: { principal: { kind: 'host' } } },
        });
        if (!materialized.ok) throw new Error(JSON.stringify(materialized.error));
        const repeat = await renderHook(() => useWorkflowRunAgentReadiness({ enabled: true, machineId: machine.id,
            materializedLeaves: materialized.snapshot.materializedLeaves }));
        expect(repeat.getCurrent()).toBeTruthy();
        const start = await renderHook((workflow: typeof definition) =>
            useWorkflowRunAgentReadiness({ enabled: true, machineId: machine.id, definition: workflow }), { initialProps: withCleanup });
        expect(start.getCurrent()).toBe(repeat.getCurrent());

        await start.rerender(createWorkflowDefinitionFixture({ ...definition, blocks: [wait], onRunFailure: [step!] }));
        expect(start.getCurrent()).toBeNull();

        await start.rerender(createWorkflowDefinitionFixture({ ...definition,
            blocks: [{ ...wait, onFailure: { then: 'stop', steps: [step!] } }] }));
        expect(start.getCurrent()).toBeNull();
    });
});
