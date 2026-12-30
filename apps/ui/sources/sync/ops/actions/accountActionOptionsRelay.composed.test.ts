import { afterAll, expect, it, vi } from 'vitest';
import { buildDeferredDaemonProjectionSections, daemonProjectionPluginSectionId,
    DaemonContributionRegistryProjectionDescribeRequestSchema, PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { buildPlatformTargetDraft } from '@/components/projects/deployments/platformTargetLink';
import { projectInputOptionsDependencies } from '@happier-dev/protocol/inputs';
import { projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';

vi.mock('socket.io-client', async importOriginal => (await import('@/dev/testkit/harness/sessionOpsNetworkBoundary'))
    .createSessionOpsSocketIoClientBoundary(importOriginal));
installApprovalCommonModuleMocks({ storage: original => original() });
const network = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { captureLazyActionAccountContext } = await import('./actionAccountContext');
const { createUiAccountAction } = await import('./accountActionDeps');
const { clearDaemonMergedProjectionCacheForTests, loadDaemonMergedProjectionCacheEntry } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
const { publishMachineContributionRegistryProjectionInvalidation } = await import('@/sync/ops/machineContributionRegistryProjectionRevision');
const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
afterAll(() => network.dispose());

it.each([
    // Cold computers are asked together, so a slow first one doesn't hold up the answer; the first that offers it is used.
    { scenario: 'first valid cold receiver', heldCurrent: false, selected: 'stale', initialReads: ['stale', 'current'] },
    { scenario: 'stale first and current second receiver', heldCurrent: false, selected: 'current', initialReads: ['stale', 'current'] },
    { scenario: 'held current receiver before a cold first receiver', heldCurrent: true, selected: 'current', initialReads: ['current'] },
])('routes Account options for $scenario without unrelated declaration reads or activation probes', async ({ heldCurrent, selected, initialReads }) => {
    network.resetRequests();
    const home = await network.addHome('https://compiled-options.test', 'owner', { serverIdentityId: 'srv_compiled_options' });
    const account = await captureLazyActionAccountContext(home.id);
    const initial = storage.getState();
    const pluginId = 'acme.compiled-options';
    let selectedDeclares = true;
    const projection = (declares: boolean) => PluginProjectionV2Schema.parse({ v: 2, generation: 1,
        installedPackagesById: {}, agentsById: {}, actionsById: {}, settingsById: {}, diagnostics: [],
        familiesById: { inputTypes: { family: 'inputTypes', entriesById: { [`${pluginId}/account`]: {
            id: `${pluginId}/account`, pluginId, pluginVersion: '1.0.0', definition: { id: 'account', title: 'Account',
                semantic: 'account', valueSchema: { type: 'string' }, options: { resource: 'target-options' } },
        } } } }, resourcesById: declares ? { [`${pluginId}/target-options`]: { pluginId, id: 'target-options',
            resourceKind: 'config', scope: 'global', accountRuntimeDeclared: true,
            execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
        } } : {},
    });
    const access = { custodian: { accountId: account.accountId, displayName: 'Owner' }, role: 'manage' as const,
        resourceMode: 'plain' as const, accessState: 'ready' as const };
    const machines = ['stale', 'current'].map((id, index) => createMachineFixture({ id, access, activeAt: Date.now(), createdAt: 2 - index }));
    storage.setState({ machines: Object.fromEntries(machines.map(machine => [machine.id, machine])),
        machineListByServerId: { [home.id]: machines }, machineListStatusByServerId: { [home.id]: 'idle' } });
    await publishMachineInventoryForTest(account, machines);
    network.setRpcAckResponder(async request => {
        expect(request.method).toBe(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
        return { ok: true, result: { protocolVersion: 1, projection: projection(selectedDeclares
            && request.targetId === selected) } };
    });
    const dispatched: string[] = [];
    const execute = createUiAccountAction({ account, transport: async request => {
        dispatched.push(request.machineId);
        return { choices: ['selected-account'] };
    } });
    const call = () => execute({ actionId: 'action.options.resolve', input: { optionsSourceId: `plugin-input:${pluginId}/account` },
        context: { serverId: home.id, runtimeAccountId: account.accountId, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } });
    try {
        const startReads = network.requests.length;
        if (heldCurrent) await loadDaemonMergedProjectionCacheEntry({ machineId: 'current', serverId: home.id,
            accountLifetime: account.accountLifetime, sections: ['familiesById.inputTypes', 'actionsById', 'resourcesById'], reuseFreshReady: true });
        expect(await call()).toEqual({ choices: ['selected-account'] });
        expect(dispatched).toEqual([selected]);
        expect(network.requests.slice(startReads).map(request => request.targetId)).toEqual(initialReads);
        const reads = network.requests.length;
        expect(await call()).toEqual({ choices: ['selected-account'] });
        expect(network.requests).toHaveLength(reads);
        selectedDeclares = false;
        publishMachineContributionRegistryProjectionInvalidation({ serverId: home.id, machineId: selected }, 'authority');
        expect(await call()).toMatchObject({ ok: false, errorCode: 'target_unavailable', details: { code: 'target_unavailable', diagnostic: { reason: 'plugin_options_declaration_absent' } } });
        expect(await execute({ actionId: 'action.invoke', input: { action: { pluginId: 'acme.options', localId: 'missing' } },
            context: { serverId: home.id, runtimeAccountId: account.accountId, surface: 'ui', actionCaller: { kind: 'host' } } }))
            .toMatchObject({ ok: false, details: { diagnostic: { reason: 'plugin_action_declaration_absent' } } });
        storage.setState({ machineListByServerId: { [home.id]: [] }, machines: {} });
        expect(await call()).toMatchObject({ ok: false, details: { diagnostic: { reason: 'own_reachable_machine_absent' } } });
        expect(dispatched).toEqual([selected, selected]);
        expect(network.requests).toHaveLength(reads + (heldCurrent ? 2 : 1));
    } finally {
        account.dispose(); clearDaemonMergedProjectionCacheForTests(); storage.setState(initial, true);
    }
});

it('names the missing own reachable Machine without attempting declaration reads', async () => {
    const home = await network.addHome('https://no-options-machine.test', 'owner', { serverIdentityId: 'srv_no_options_machine' });
    const account = await captureLazyActionAccountContext(home.id);
    const initial = storage.getState();
    try {
        storage.setState({ machineListByServerId: { [home.id]: [] }, machines: {} });
        const execute = createUiAccountAction({ account, transport: async () => { throw new Error('Must not dispatch'); } });
        expect(await execute({ actionId: 'action.options.resolve', input: { optionsSourceId: 'plugin-input:acme.options/account' },
            context: { serverId: home.id, runtimeAccountId: account.accountId, surface: 'ui', actionCaller: { kind: 'host' } } }))
            .toMatchObject({ ok: false, details: { code: 'target_unavailable', diagnostic: { reason: 'own_reachable_machine_absent' } } });
    } finally { account.dispose(); storage.setState(initial, true); }
});

it('routes the presented Triage Account Action with no extra describe frames', async () => {
    network.resetRequests();
    const home = await network.addHome('https://triage-account-relay.test', 'owner', { serverIdentityId: 'srv_triage_account_relay' });
    const account = await captureLazyActionAccountContext(home.id);
    const initial = storage.getState();
    const machineId = 'triage-receiver';
    const pluginId = 'happier.triage';
    const localId = 'sources/read-configured-v1';
    const access = { custodian: { accountId: account.accountId, displayName: 'Owner' }, role: 'manage' as const,
        resourceMode: 'plain' as const, accessState: 'ready' as const };
    const machine = createMachineFixture({ id: machineId, access, activeAt: Date.now() });
    const target = { machineId, serverId: home.id, accountLifetime: account.accountLifetime };
    const declaration = {
        id: localId, pluginId, occurrenceId: `${pluginId}:2`, title: 'Read configured sources',
        scopes: ['global'], surfaces: ['ui'], dangerLevel: 'safe', available: true,
        execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activate' } },
    };
    const makeProjection = (generation: number, available: boolean) => buildDeferredDaemonProjectionSections({
        protocolVersion: 1, projectionDigest: String(generation).repeat(64),
        projection: PluginProjectionV2Schema.parse({ v: 2, generation,
            actionsById: {
                [`${pluginId}/${localId}`]: { ...declaration, available },
                ...Object.fromEntries(Array.from({ length: 96 }, (_, index) => {
                    const neighbourId = `qa.action-neighbour-${index}`;
                    return [`${neighbourId}/read`, { ...declaration, id: 'read', pluginId: neighbourId,
                        occurrenceId: `${neighbourId}:2`, description: `Neighbouring Action documentation ${index} `.repeat(60) }];
                })),
            },
        }),
    });
    let answer = makeProjection(2, true);
    const reads: Array<'manifest' | 'section'> = [];
    const dispatched: string[] = [];
    try {
        storage.setState({ machines: { [machineId]: machine }, machineListByServerId: { [home.id]: [machine] },
            machineListStatusByServerId: { [home.id]: 'idle' } });
        await publishMachineInventoryForTest(account, [machine]);
        network.setRpcAckResponder(async packet => {
            expect(packet.method).toBe(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
            expect(packet.targetId).toBe(machineId);
            const { sectionRead } = DaemonContributionRegistryProjectionDescribeRequestSchema.parse(packet.payload);
            reads.push(sectionRead ? 'section' : 'manifest');
            return { ok: true, result: sectionRead
                ? answer.read(sectionRead.digest, sectionRead.offset, sectionRead.includeDigests)
                : answer.manifest };
        });
        const execute = createUiAccountAction({ account, transport: async invocation => {
            dispatched.push(invocation.machineId);
            return { selected: invocation.machineId };
        } });
        const call = () => execute({ actionId: 'action.invoke', input: { action: { pluginId, localId }, input: { v: 1 } },
            context: { serverId: home.id, runtimeAccountId: account.accountId, surface: 'ui', authority: 'present_user',
                actionCaller: { kind: 'host' } } });
        // The mounted page admits its own declarations before invoking an Action.
        expect(await loadDaemonMergedProjectionCacheEntry({ ...target,
            sections: [daemonProjectionPluginSectionId('actionsById', pluginId)] })).toMatchObject({ kind: 'ready' });
        const pageReads = reads.length;
        expect(await call()).toEqual({ selected: machineId });
        expect(reads.length - pageReads).toBe(0);

        answer = makeProjection(3, false);
        publishMachineContributionRegistryProjectionInvalidation(target, 'authority');
        expect(await call()).toMatchObject({ ok: false, details: { diagnostic: { reason: 'plugin_action_declaration_absent' } } });
        expect(dispatched).toEqual([machineId]);
        expect(reads.slice(pageReads)).toEqual(['manifest', 'section']);
    } finally {
        account.dispose(); clearDaemonMergedProjectionCacheForTests(); storage.setState(initial, true);
    }
});

it('does not misclassify a failed projection read as plugin_options_declaration_absent', async () => {
    network.resetRequests();
    const home = await network.addHome('https://projection-error-options.test', 'owner', { serverIdentityId: 'srv_projection_error' });
    const account = await captureLazyActionAccountContext(home.id);
    const initial = storage.getState();
    const machineId = 'machine-timeout';
    const machine = createMachineFixture({
        id: machineId,
        activeAt: Date.now(),
        access: { custodian: { accountId: account.accountId, displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
    });
    try {
        storage.setState({ machines: { [machineId]: machine }, machineListByServerId: { [home.id]: [machine] },
            machineListStatusByServerId: { [home.id]: 'idle' } });
        await publishMachineInventoryForTest(account, [machine]);
        network.setRpcAckResponder(async request => {
            expect(request.method).toBe(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
            return { ok: false, error: 'timeout' };
        });
        const execute = createUiAccountAction({ account, transport: async () => ({ choices: [] }) });
        const refused = await execute({
            actionId: 'action.options.resolve',
            input: { optionsSourceId: 'plugin-input:happier.deploy.railway/railway-project', actionId: 'happier.deploy.railway/actions/service-create', fieldPath: 'providerAccountId' },
            context: { serverId: home.id, runtimeAccountId: account.accountId, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } },
        });
        expect(refused).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
        expect((refused as { details?: { diagnostic?: { reason?: string } } }).details?.diagnostic?.reason).not.toBe('plugin_options_declaration_absent');
    } finally {
        account.dispose(); clearDaemonMergedProjectionCacheForTests(); storage.setState(initial, true);
    }
});

it('routes Team-brokered platform options for a requester with only a shared Manage Machine', async () => {
    const home = await network.addHome('https://team-options-relay.test', 'member', {
        serverIdentityId: 'srv_team_options', encryptionMode: 'e2ee',
    });
    const account = await captureLazyActionAccountContext(home.id);
    const initial = storage.getState();
    const machine = createMachineFixture({
        id: 'shared-team-controller', activeAt: Date.now(), accessClass: 'restricted',
        access: { custodian: { accountId: 'other-account', displayName: 'Machine owner' },
            role: 'manage', resourceMode: 'plain', accessState: 'ready' },
    });
    try {
        storage.setState({ machines: { [machine.id]: machine }, machineListByServerId: { [home.id]: [machine] },
            machineListStatusByServerId: { [home.id]: 'idle' } });
        await publishMachineInventoryForTest(account, [machine]);
        const target = { pluginId: 'happier.deploy.vercel', inspectLocalId: 'targets-inspect-v1', purpose: 'deploy.manage' };
        const purpose = { consumer: { pluginId: target.pluginId, localId: target.inspectLocalId }, purpose: target.purpose };
        const teamResource = { teamId: 'team-one', purpose,
            selection: { source: 'team_resource' as const, deliveryMode: 'brokered' as const, resourceId: 'team-credential-one' } };
        const draft = buildPlatformTargetDraft({ target, ownerAccountId: account.accountId, serverId: account.serverIdentityId!,
            environment: {}, repository: null, values: {}, teamResource });
        const actionId = 'happier.deploy.vercel/actions/targets-inspect-v1';
        const draftInput = projectInputOptionsDependencies(draft, undefined, actionId, []);
        const { resolveDeploymentDraftOptionsMachineId } = await import('./accountActionDeps');
        const optionsMachineId = resolveDeploymentDraftOptionsMachineId(account, machine.id, teamResource);
        const options = [{ value: 'provider-account', label: 'Provider account' }];
        const execute = createUiAccountAction({ account, transport: async request => {
            expect(request.machineId).toBe(machine.id);
            expect(projectDeploymentReadAdmissionV1('action.options.resolve', request.payload)).toEqual({
                actionId: 'action.options.resolve', teamPicker: { serverId: 'srv_team_options', fieldPath: 'providerAccountId',
                    teamId: 'team-one', resourceId: 'team-credential-one', purpose },
            });
            return { options };
        } });
        const context = { serverId: home.id, runtimeAccountId: account.accountId, surface: 'ui' as const,
            authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
        const optionsInput = { actionId, fieldPath: 'providerAccountId', draftInput };
        expect(await execute({ actionId: 'action.options.resolve', input: optionsInput,
            context: { ...context, ...(optionsMachineId ? { externalActionTarget: { kind: 'machine', machineId: optionsMachineId } } : {}) },
        })).toEqual({ options });
        const personalMachineId = resolveDeploymentDraftOptionsMachineId(account, machine.id, null);
        expect(await execute({ actionId: 'action.options.resolve', input: { ...optionsInput, draftInput: {} },
            context: { ...context, ...(personalMachineId ? { externalActionTarget: { kind: 'machine', machineId: personalMachineId } } : {}) },
        })).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
    } finally { account.dispose(); storage.setState(initial, true); }
});
