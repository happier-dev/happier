import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { ProjectAccountRowMutationRequestV1Schema, ProjectAccountRowV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionRequestEnvelopeV2Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ManagedMachinePublicFullV1Schema, type ManagedMachineEnrollmentIdentityV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { createDeferred, renderHook, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createMachineProvisionerOptionsFixture, createManagedControllerMachineFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { DEFAULT_SERVER_SCOPED_RPC_TIMEOUT_MS } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcTypes';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import type { ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';
import { defineProtocolObject, defineProtocolString } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';

const harness = createHomeGovernanceHarness();
const reviewedEnrollmentIdentity = { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user',
    role: 'server', adminAccessAtCreation: 'preauthorized' } satisfies ManagedMachineEnrollmentIdentityV1;
installHomeGovernanceBoundaries(harness);
const { resetScopedHomeActionExecutorsForTests } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
await import('@/sync/ops/actions/defaultActionExecutor');
beforeEach(async () => { await harness.reset(); resetScopedHomeActionExecutorsForTests(); });
afterEach(async () => { vi.useRealTimers(); vi.restoreAllMocks(); await harness.reset(); await standardCleanup(); });
describe('managed configurator uses the exact Home Action front door', () => {
    it.each(['acquired', 'session_holder_unavailable'] as const)('lists one saved account and attaches its selected workspace (%s)', async outcome => {
        const homeId = 'srv_attach_compute';
        const serverId = await harness.addHome({ name: 'Compute', serverUrl: 'https://attach.compute.test',
            serverIdentityId: homeId, accountId: 'owner', currentAccount: true });
        const contribution = { pluginId: 'test.machine.coder', localId: 'coder' };
        const controller = { machineId: 'host', installationId: 'installation' };
        const credential = {
            purpose: { consumer: contribution, purpose: 'native-session' },
            account: { service: { pluginId: 'test.machine.coder', localId: 'account' }, accountId: 'coder-alice' },
        };
        const nativeSelectors = { attachExisting: true };
        const descriptor = {
            schemaVersion: 1,
            launchSchema: defineProtocolObject({ existingWorkspaceId: defineProtocolString() }, { policy: 'closed' }).jsonSchema,
            workspaceAttachment: { when: { op: 'truthy' as const, path: 'existingWorkspaceId' } },
        };
        await answerExternalActionAccountForHome(harness, serverId, { ...controller,
            actionId: 'machines.provisioners.options', tokenEpoch: 0, execute: input => {
                expect(input).toEqual({ homeId, controller, contribution, credentials: [credential], selectors: nativeSelectors });
                return createMachineProvisionerOptionsFixture({ base: { launch: {} }, dimensions: {
                    size: [], location: [], duration: [], network: [], image: [{ id: 'outside-id', title: 'api-dev',
                        nativeFacts: { image: { id: 'api', title: 'API Development' }, workspaceStatus: 'running' },
                        assignments: [{ path: 'existingWorkspaceId', value: 'outside-id' }] }],
                } });
            } });
        const admitted = await answerExternalActionAccountForHome(harness, serverId, { ...controller,
            actionId: 'machines.managed.acquire', tokenEpoch: 0, execute: input => {
                expect(input).toMatchObject({ selection: { kind: 'one-off', homeId, controller,
                    launch: { provider: contribution, name: 'api-dev', choices: { existingWorkspaceId: 'outside-id' },
                        credentials: [credential] },
                    attachWorkspace: true, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
                return { managedId: 'attached' };
            }, failure: () => outcome === 'acquired' ? null : { errorCode: outcome, error: outcome } });
        harness.answer(serverId, '/v1/machines', { body: [admitted.machine] });
        await import('./useAttachableRemoteWorkspaces');
        const { readAttachableRemoteWorkspaces, attachRemoteWorkspace } = await import('./attachableRemoteWorkspaceActions');
        const scope = { serverId, accountId: 'owner' };
        const interest = new AbortController();
        const read = await readAttachableRemoteWorkspaces({ scope, homeId, controller, contribution, credentials: [credential],
            descriptor, selectors: nativeSelectors, signal: interest.signal });
        expect(read.kind, JSON.stringify(read.kind === 'failed' ? { ...read, routes: harness.requests.map(request => request.path) } : {})).toBe('ready');
        expect(read).toMatchObject({ kind: 'ready', workspaces: [{ id: 'outside-id', name: 'api-dev', template: 'API Development', status: 'running' }] });
        expect(harness.requestsFor('/v1/actions/machines.provisioners.options')).toHaveLength(1);
        expect(harness.requestsFor('/v1/actions/machines.managed.acquire')).toHaveLength(0);
        if (read.kind !== 'ready') throw new Error('Missing selectable workspace');
        const progress: string[] = [];
        const result = await attachRemoteWorkspace({ account: read, workspaceId: 'outside-id', signal: interest.signal,
            onApprovalPending: () => { throw new Error('Unexpected approval request'); },
            onProgress: value => progress.push(value.kind) });
        expect(result).toEqual(outcome === 'acquired' ? { kind: 'attached', managedId: 'attached', controller } : { kind: 'unsupported_platform' });
        expect(progress).toContain('acquiring');
        expect(harness.requestsFor('/v1/actions/machines.provisioners.options')).toHaveLength(1);
        expect(harness.requestsFor('/v1/actions/machines.managed.acquire')).toHaveLength(1);
    });

    it("reads home directly from machines.managed.acquire without an extra machines.managed.get RTT, and falls back when omitted", async () => {
        const homeId = "srv_attach_home_direct";
        const serverId = await harness.addHome({ name: "Compute", serverUrl: "https://attach-home.test",
            serverIdentityId: homeId, accountId: "owner", currentAccount: true });
        const contribution = { pluginId: "happier.machine.ssh", localId: "ssh" };
        const controller = { machineId: "host", installationId: "installation" };
        const hostId = "saved-host";
        const descriptor = {
            schemaVersion: 1,
            launchSchema: defineProtocolObject({ remoteHostId: defineProtocolString() }, { policy: "closed" }).jsonSchema,
            workspaceAttachment: { when: { op: "truthy" as const, path: "remoteHostId" } },
        };
        await answerExternalActionAccountForHome(harness, serverId, { ...controller,
            actionId: "machines.provisioners.options", tokenEpoch: 0, execute: () =>
                createMachineProvisionerOptionsFixture({ base: { launch: {} }, dimensions: {
                    size: [], location: [], duration: [], network: [], image: [
                        { id: hostId, title: "Saved server", assignments: [{ path: "remoteHostId", value: hostId }] },
                    ],
                } }) });
        let returnHomeOnAcquire = true;
        const admitted = await answerExternalActionAccountForHome(harness, serverId, { ...controller,
            actionId: "machines.managed.acquire", tokenEpoch: 0, execute: () =>
                returnHomeOnAcquire ? { managedId: "attached-direct", home: "/home/coder" } : { managedId: "attached-legacy" } });
        harness.answer(serverId, "/v1/machines", { body: [admitted.machine] });
        const legacyMachine = ManagedMachinePublicFullV1Schema.parse({
            id: "attached-legacy", homeId, custodianAccountId: "owner", controller, allocation: "bound",
            creationState: "active", desired: "start", desiredWhen: "now", intentRevision: 1,
            launch: { provider: contribution, schemaVersion: 1, name: "Saved server", choices: { remoteHostId: hostId } },
            resource: { contributionRef: contribution, schemaVersion: 1, value: { remoteHostId: hostId } },
            workspaceAttachment: { os: "linux", arch: "x64", home: "/home/legacy" },
            retention: { kind: "until-delete" }, wakeOnAcceptedMessage: false,
        });
        harness.answer(serverId, "/v1/machines/managed/actions/get", { body: legacyMachine });

        const { readAttachableRemoteWorkspaces, attachRemoteWorkspace } = await import("./attachableRemoteWorkspaceActions");
        const signal = new AbortController().signal;
        const onApprovalPending = () => { throw new Error("Unexpected approval request"); };
        const account = await readAttachableRemoteWorkspaces({ scope: { serverId, accountId: "owner" }, homeId, controller,
            contribution, descriptor, selectors: { remoteHostId: hostId }, signal, onApprovalPending });
        if (account.kind !== "ready") throw new Error("Expected ready attachable workspace account");

        // Direct path: home returned from acquire => 0 machines.managed.get calls.
        const direct = await attachRemoteWorkspace({ account, workspaceId: hostId, signal, onApprovalPending });
        expect(direct).toEqual({ kind: "attached", managedId: "attached-direct", controller, home: "/home/coder" });
        const getRequestsAfterDirect = harness.requests.filter(request => request.path.includes("machines/managed/actions/get") || request.path.includes("machines.managed.get"));
        expect(getRequestsAfterDirect).toHaveLength(0);

        // Fallback path: older controller omits home => falls back to machines.managed.get once.
        returnHomeOnAcquire = false;
        const legacy = await attachRemoteWorkspace({ account, workspaceId: hostId, signal, onApprovalPending });
        expect(legacy).toEqual({ kind: "attached", managedId: "attached-legacy", controller, home: "/home/legacy" });
        const getRequestsAfterLegacy = harness.requests.filter(request => request.path.includes("machines/managed/actions/get") || request.path.includes("machines.managed.get"));
        expect(getRequestsAfterLegacy).toHaveLength(1);
    });

    it.each(['acquired', 'session_holder_unavailable'] as const)('uses the saved SSH host for one existing-workspace acquire (%s)', async outcome => {
        const homeId = 'srv_ssh_attach';
        const serverId = await harness.addHome({ name: 'Compute', serverUrl: 'https://ssh.attach.test',
            serverIdentityId: homeId, accountId: 'owner', currentAccount: true });
        const contribution = { pluginId: 'happier.machine.ssh', localId: 'ssh' };
        const controller = { machineId: 'host', installationId: 'installation' };
        const hostId = 'saved-host';
        const descriptor = {
            schemaVersion: 1,
            launchSchema: defineProtocolObject({ remoteHostId: defineProtocolString() }, { policy: 'closed' }).jsonSchema,
            workspaceAttachment: { when: { op: 'truthy' as const, path: 'remoteHostId' } },
        };
        await answerExternalActionAccountForHome(harness, serverId, { ...controller,
            actionId: 'machines.provisioners.options', tokenEpoch: 0, execute: input => {
                expect(input).toEqual({ homeId, controller, contribution, selectors: { remoteHostId: hostId } });
                return createMachineProvisionerOptionsFixture({ base: { launch: {} }, dimensions: {
                    size: [], location: [], duration: [], network: [], image: [
                        { id: 'another-host', title: 'Another server', assignments: [{ path: 'remoteHostId', value: 'another-host' }] },
                        { id: hostId, title: 'SSH Remote Host', assignments: [{ path: 'remoteHostId', value: hostId }] },
                    ],
                } });
            } });
        const admitted = await answerExternalActionAccountForHome(harness, serverId, { ...controller,
            actionId: 'machines.managed.acquire', tokenEpoch: 0, execute: input => {
                expect(input).toEqual({
                    selection: { kind: 'one-off', homeId, controller,
                        launch: { provider: contribution, name: 'Saved server', choices: { remoteHostId: hostId }, schemaVersion: 1 },
                        attachWorkspace: true, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false },
                    enrollmentIdentity: { kind: 'existingUser', role: 'adopted' },
                });
                return { managedId: 'attached-ssh' };
            }, failure: () => outcome === 'acquired' ? null : { errorCode: outcome, error: outcome } });
        harness.answer(serverId, '/v1/machines', { body: [admitted.machine] });

        // Remote Hosts "Use folders here" reads the saved host by id and attaches it through the shared acquire.
        const { readAttachableRemoteWorkspaces, attachRemoteWorkspace } = await import('./attachableRemoteWorkspaceActions');
        const signal = new AbortController().signal;
        const onApprovalPending = () => { throw new Error('Unexpected approval request'); };
        const account = await readAttachableRemoteWorkspaces({ scope: { serverId, accountId: 'owner' }, homeId, controller,
            contribution, descriptor, savedHost: { id: hostId, name: 'Saved server' }, selectors: { remoteHostId: hostId }, signal, onApprovalPending });
        if (account.kind !== 'ready') throw new Error(`Expected the saved host listing: ${account.code}`);
        const result = await attachRemoteWorkspace({ account, workspaceId: hostId, signal, onApprovalPending });
        expect(result).toEqual(outcome === 'acquired'
            ? { kind: 'attached', managedId: 'attached-ssh', controller }
            : { kind: 'unsupported_platform' });
        expect(harness.requestsFor('/v1/actions/machines.provisioners.options')).toHaveLength(1);
        expect(harness.requestsFor('/v1/actions/machines.managed.acquire')).toHaveLength(1);
    });

    it.each(['accepted', 'action_refused', 'effect_refused'] as const)(
        'settles Start on a stopped attached workspace (%s)', async outcome => {
        const homeId = 'srv_start_workspace';
        const serverId = await harness.addHome({ name: 'Compute', serverUrl: 'https://start-workspace.test',
            serverIdentityId: homeId, accountId: 'owner', currentAccount: true });
        const controller = { machineId: 'host', installationId: 'installation' };
        const workspace = { v: 2, kind: 'managed', serverId: homeId, workspaceId: 'project-checkout',
            managedId: 'attached', controller, rootPath: '/home/guest/project' } as const;
        const provider = { pluginId: 'happier.machine.coder', localId: 'coder' };
        const machine = ManagedMachinePublicFullV1Schema.parse({
            id: workspace.managedId, homeId, custodianAccountId: 'owner', controller, allocation: 'bound',
            creationState: 'active', desired: 'stop', desiredWhen: 'now', intentRevision: 3,
            launch: { provider, schemaVersion: 1,
                name: 'API', choices: { existingWorkspaceId: 'native-id' } },
            resource: { contributionRef: provider, schemaVersion: 1, value: { workspaceId: 'native-id' } },
            workspaceAttachment: { os: 'linux', arch: 'x64', home: '/home/guest' },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            observation: { availability: 'present', observedAt: 1, power: 'stopped' },
        });
        harness.answer(serverId, '/v1/machines/managed/actions/get', { body: machine });
        const held = createDeferred<void>();
        let reachedController = false;
        const accepted = await answerExternalActionAccountForHome(harness, serverId, { ...controller,
            actionId: 'machines.managed.power.set', tokenEpoch: 0, requesterInvocation: 'optional', execute: async input => {
                reachedController = true;
                expect(input).toEqual({ homeId, managedId: machine.id, intent: 'start', when: 'now', expectedRevision: 3 });
                await held.promise;
                return outcome === 'effect_refused'
                    ? { kind: 'refused', code: 'controller_unavailable' }
                    : { kind: 'accepted', managedId: machine.id, intentRevision: 4 };
            }, failure: () => outcome === 'action_refused' ? {
                errorCode: 'controller_unavailable', error: 'Controller unavailable',
                details: { name: 'PluginError', code: 'controller_unavailable', message: 'Reconnect the controller.', remediation: { kind: 'retry' } },
            } : null });
        harness.answer(serverId, '/v1/machines', { body: [accepted.machine] });
        await publishMachineInventoryForTest({ serverId, accountId: 'owner' },
            [createManagedControllerMachineFixture({ id: controller.machineId, installationId: controller.installationId })]);
        const { useManagedWorkspaceStart } = await import('./useManagedWorkspaceStart');
        const hook = await renderHook(({ installationId }) => useManagedWorkspaceStart({ serverId,
            machineId: controller.machineId, rootPath: workspace.rootPath,
            workspace: { ...workspace, controller: { ...controller, installationId } },
        }), { initialProps: { installationId: 'replaced-installation' } });
        try {
            await waitForHomeGovernance(() => expect(harness.requestsFor('/v1/machines/managed/actions/get')).toHaveLength(1));
            expect(hook.getCurrent()).toBeNull();
            expect(harness.requestsFor('/v1/actions/machines.managed.power.set')).toHaveLength(0);
            await hook.rerender({ installationId: controller.installationId });
            await waitForHomeGovernance(() => expect(hook.getCurrent()).toMatchObject({ pending: false }));
            const current = hook.getCurrent()!;
            await act(async () => { current.start(); current.start(); });
            await waitForHomeGovernance(() => expect(harness.requestsFor('/v1/actions/machines.managed.power.set')).toHaveLength(1));
            expect(reachedController).toBe(true);
            expect(hook.getCurrent()?.pending).toBe(true);
            await act(async () => held.resolve());
            if (outcome === 'accepted') {
                await act(async () => {
                    harness.answer(serverId, '/v1/machines/managed/actions/get', { body: { ...machine,
                        desired: 'start', intentRevision: 4, observation: { ...machine.observation, observedAt: 2, power: 'running' } } });
                    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
                    publishHomeAccountChange(serverId, [machine.id], { feedPageConsumed: true, changeKinds: ['account'], managedMachineChangedIds: [machine.id] });
                });
                await waitForHomeGovernance(() => expect(hook.getCurrent()).toBeNull());
            } else {
                await waitForHomeGovernance(() => expect(hook.getCurrent()?.pending).toBe(false));
                expect(hook.getCurrent()).toMatchObject({
                    pending: false,
                    start: expect.any(Function),
                    failure: {
                        kind: outcome === 'effect_refused' ? 'refused' : 'failed', code: 'controller_unavailable',
                        ...(outcome === 'action_refused' ? { message: 'Reconnect the controller.', remediation: { kind: 'retry' } } : {}),
                    },
                });
            }
            await hook.rerender({ installationId: 'replaced-installation' });
            expect(hook.getCurrent()).toBeNull();
            await act(async () => current.start());
            expect(harness.requestsFor('/v1/actions/machines.managed.power.set')).toHaveLength(1);
        } finally {
            held.resolve();
            await hook.unmount();
        }
    });

    it.each([
        { providerId: 'coder', refusal: null },
        { providerId: 'ssh', refusal: null },
        { providerId: 'ssh', refusal: 'intent_changed' },
    ] as const)('settles $providerId Forget after row removal or preserves the $refusal refusal', async ({ providerId, refusal }) => {
        // Remote workspaces F9: Forget from the Project page never deletes the remote workspace (QA cut 29 step 7).
        const homeId = 'srv_forget_workspace';
        const serverId = await harness.addHome({ name: 'Compute', serverUrl: 'https://forget-workspace.test',
            serverIdentityId: homeId, accountId: 'owner', currentAccount: true });
        const controller = { machineId: 'host', installationId: 'installation' };
        const workspace = { v: 2, kind: 'managed', serverId: homeId, workspaceId: 'project-checkout',
            managedId: 'attached', controller, rootPath: '/home/guest/project' } as const;
        const provider = { pluginId: `happier.machine.${providerId}`, localId: providerId };
        const machine = ManagedMachinePublicFullV1Schema.parse({
            id: workspace.managedId, homeId, custodianAccountId: 'owner', controller, allocation: 'bound',
            creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 3,
            launch: { provider, schemaVersion: 1, name: 'api-dev', choices: { existingWorkspaceId: 'native-id' } },
            resource: { contributionRef: provider, schemaVersion: 1, value: { workspaceId: 'native-id' } },
            workspaceAttachment: { os: 'linux', arch: 'x64', home: '/home/guest' },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            observation: { availability: 'present', observedAt: 1, power: 'running' },
        });
        harness.answer(serverId, '/v1/machines/managed/actions/get', { body: machine });
        const retired: unknown[] = [];
        const acknowledge = createDeferred<void>();
        const { workspaceId, ...locator } = workspace;
        const rows = [workspaceId, 'sibling', 'other-attachment'].map((id, index) => {
            const key = { kind: 'workspace-ref', serverId: homeId, id };
            return ProjectAccountRowV1Schema.parse({ key, revision: 0, content: { t: 'plain', v: { key, value: {
                ...locator, id, rootPath: index === 0 ? workspace.rootPath : `${workspace.rootPath}-${id}`,
                managedId: index === 2 ? 'different-resource' : workspace.managedId, createdAtMs: 1,
            } } } });
        });
        harness.answer(serverId, 'POST /v1/account/project-rows/list', { select: () =>
            ({ body: { status: 'listed', coverage: 'complete', rows } }) });
        harness.answer(serverId, 'POST /v1/account/project-rows/mutate', { select: async value => {
            expect(retired).toHaveLength(1);
            const mutation = ProjectAccountRowMutationRequestV1Schema.parse(value);
            const changed = mutation.mutations.map(item => {
                const row = ProjectAccountRowV1Schema.parse({ key: item.key,
                    revision: item.expectedRevision === 'absent' ? 0 : item.expectedRevision + 1, content: item.content });
                const index = rows.findIndex(stored => JSON.stringify(stored.key) === JSON.stringify(row.key));
                if (index === -1) rows.push(row); else rows[index] = row;
                return row;
            });
            await acknowledge.promise;
            return { body: { status: 'updated', rows: changed, cursor: 1 } };
        } });
        // Home archives the attachment independently of the encrypted Project rows.
        harness.answer(serverId, '/v1/machines/managed/controller/admit-control', { select: value => {
            const request = value as { action?: string; input?: unknown };
            expect(request.action).toBe('machines.managed.retire');
            retired.push(request.input);
            if (refusal) return { status: 409, body: { code: refusal } };
            return { body: { machine: { ...machine, archivedAt: 5 }, replayed: false } };
        } });
        await publishMachineInventoryForTest({ serverId, accountId: 'owner' },
            [createManagedControllerMachineFixture({ id: controller.machineId, installationId: controller.installationId })]);
        const { useManagedWorkspaceForget } = await import('./useManagedWorkspaceForget');
        const hook = await renderHook(() => useManagedWorkspaceForget({ serverId,
            machineId: controller.machineId, rootPath: workspace.rootPath, workspace }));
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent()?.workspaceName).toBe('api-dev'));
            const current = hook.getCurrent()!;
            const outcome = current.forget();
            const liveRowIds = () => rows.flatMap(row => row.key.kind === 'workspace-ref' && row.content !== null ? [row.key.id] : []);
            if (refusal) {
                await expect(outcome).resolves.toMatchObject({ kind: 'failed', code: refusal });
                expect(liveRowIds()).toEqual([workspaceId, 'sibling', 'other-attachment']);
            } else {
                await waitForHomeGovernance(() => expect(liveRowIds()).toEqual(['other-attachment']));
                // The row update closes the Project while its HTTP acknowledgement is still in flight.
                await hook.unmount();
                acknowledge.resolve();
                await expect(outcome).resolves.toEqual({ kind: 'forgotten' });
            }
            expect(retired).toEqual([{ homeId, managedId: machine.id, expectedIntentRevision: 3, manualResponsibility: true }]);
            expect(harness.requestsFor('/v1/actions/machines.managed.delete')).toHaveLength(0);
            expect(harness.requestsFor('/v1/account/project-rows/mutate'), JSON.stringify(harness.requests.map(request => request.path)))
                .toHaveLength(refusal ? 0 : 1);
        } finally {
            acknowledge.resolve();
            await hook.unmount();
        }
    });

    it('can retry Project Forget after Home archives the attachment but the Project write fails', async () => {
        const homeId = 'srv_retry_forget';
        const serverId = await harness.addHome({ name: 'Compute', serverUrl: 'https://retry-forget.test',
            serverIdentityId: homeId, accountId: 'owner', currentAccount: true });
        const controller = { machineId: 'host', installationId: 'installation' };
        const workspace = { v: 2, kind: 'managed', serverId: homeId, workspaceId: 'checkout',
            managedId: 'attached', controller, rootPath: '/home/guest/project' } as const;
        const provider = { pluginId: 'happier.machine.ssh', localId: 'ssh' };
        let machine = ManagedMachinePublicFullV1Schema.parse({
            id: workspace.managedId, homeId, custodianAccountId: 'owner', controller, allocation: 'bound',
            creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 3,
            launch: { provider, schemaVersion: 1, name: 'api-dev', choices: { remoteHostId: 'saved-host' } },
            resource: { contributionRef: provider, schemaVersion: 1, value: { remoteHostId: 'saved-host' } },
            workspaceAttachment: { os: 'linux', arch: 'x64', home: '/home/guest' },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            observation: { availability: 'present', observedAt: 1, power: 'stopped' },
        });
        const key = { kind: 'workspace-ref', serverId: homeId, id: workspace.workspaceId };
        const { workspaceId: id, ...locator } = workspace;
        let row = ProjectAccountRowV1Schema.parse({ key, revision: 0,
            content: { t: 'plain', v: { key, value: { ...locator, id, createdAtMs: 1 } } } });
        harness.answer(serverId, '/v1/machines/managed/actions/get', { select: () => ({ body: machine }) });
        harness.answer(serverId, '/v1/machines/managed/controller/admit-control', { select: value => {
            expect(value).toMatchObject({ action: 'machines.managed.retire',
                input: { homeId, managedId: machine.id, expectedIntentRevision: machine.intentRevision, manualResponsibility: true } });
            const replayed = machine.archivedAt !== undefined;
            if (!replayed) machine = { ...machine, archivedAt: 5, intentRevision: 4 };
            return { body: { machine, replayed } };
        } });
        harness.answer(serverId, 'POST /v1/account/project-rows/list', { select: () =>
            ({ body: { status: 'listed', coverage: 'complete', rows: [row] } }) });
        let writeAvailable = false;
        harness.answer(serverId, 'POST /v1/account/project-rows/mutate', { select: value => {
            if (!writeAvailable) return { status: 503, body: { code: 'project_write_unavailable' } };
            const mutation = ProjectAccountRowMutationRequestV1Schema.parse(value);
            const changed = mutation.mutations.map(item => ProjectAccountRowV1Schema.parse({
                key: item.key, revision: item.expectedRevision === 'absent' ? 0 : item.expectedRevision + 1,
                content: item.content,
            }));
            row = changed.find(item => item.key.kind === 'workspace-ref' && item.key.id === id) ?? row;
            return { body: { status: 'updated', rows: changed, cursor: 1 } };
        } });
        await publishMachineInventoryForTest({ serverId, accountId: 'owner' },
            [createManagedControllerMachineFixture({ id: controller.machineId, installationId: controller.installationId })]);
        const { useManagedWorkspaceForget } = await import('./useManagedWorkspaceForget');
        const { useManagedWorkspacePowerState } = await import('./useManagedWorkspaceStart');
        const scope = { serverId, machineId: controller.machineId, rootPath: workspace.rootPath, workspace };
        const mountProject = () => renderHook(() => ({
            forget: useManagedWorkspaceForget(scope), power: useManagedWorkspacePowerState(scope),
        }));
        const first = await mountProject();
        await waitForHomeGovernance(() => expect(first.getCurrent().forget?.workspaceName).toBe('api-dev'));
        await expect(first.getCurrent().forget!.forget()).resolves.toMatchObject({ kind: 'failed' });
        expect(machine.archivedAt).toBe(5);
        expect(row.content).not.toBeNull();
        await first.unmount();

        writeAvailable = true;
        const reopened = await mountProject();
        try {
            await waitForHomeGovernance(() => expect(reopened.getCurrent().forget?.workspaceName).toBe('api-dev'));
            expect(reopened.getCurrent().power).toMatchObject({ start: null, stopped: false });
            await expect(reopened.getCurrent().forget!.forget()).resolves.toEqual({ kind: 'forgotten' });
            expect(row.content).toBeNull();
            expect(harness.requestsFor('/v1/actions/machines.managed.delete')).toHaveLength(0);
        } finally {
            await reopened.unmount();
        }
    });

    it('shares the selected availability answer across concurrent readers and launch-option edits', async () => {
        const homeId = 'srv_shared_availability';
        const serverId = await harness.addHome({ name: 'Build', serverUrl: 'https://shared-availability.example',
            serverIdentityId: homeId, accountId: 'shared-availability-owner', currentAccount: true });
        const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const bindingHook = await renderHook(() => ({ picker: useServerCredentialAccountScopeBinding(serverId),
            form: useServerCredentialAccountScopeBinding(serverId) }));
        await waitForHomeGovernance(() => expect(bindingHook.getCurrent().form.binding).not.toBeNull());
        const binding = bindingHook.getCurrent().form.binding!;
        const pickerBinding = bindingHook.getCurrent().picker.binding!;
        const held = createDeferred<void>();
        let available = true;
        await answerExternalActionAccountForHome(harness, serverId, {
            machineId: 'controller', installationId: 'installation', actionId: 'machines.provisioners.check', tokenEpoch: 0,
            execute: async () => {
                await held.promise;
                return available ? { available: true } : { available: false, code: 'lima_2_required' };
            },
        });
        await answerExternalActionAccountForHome(harness, serverId, {
            machineId: 'controller', installationId: 'installation', actionId: 'machines.provisioners.options', tokenEpoch: 0,
            execute: () => createMachineProvisionerOptionsFixture(),
        });
        const { createManagedProvisionerClient } = await import('./managedProvisionerClient');
        const { readManagedConfiguration } = await import('./readManagedConfiguration');
        const { refreshManagedProvisionerAvailability } = await import('./managedProvisionerAvailability');
        const nativeInput = { homeId, controller: { machineId: 'controller', installationId: 'installation' },
            contribution: { pluginId: 'happier.machine.lima', localId: 'lima' } };
        const read = (cpus: number, capturedBinding = binding, signal = new AbortController().signal,
            occurrenceId = 'lima-installed') => readManagedConfiguration({ binding: capturedBinding,
            client: createManagedProvisionerClient(capturedBinding.scope, homeId), nativeInput, selectors: { cpus },
            occurrenceId, signal, onApprovalPending() {} });
        const departed = new AbortController();
        const first = read(2, pickerBinding, departed.signal);
        await waitForHomeGovernance(() => expect(harness.requestsFor('/v1/actions/machines.provisioners.check').length).toBeGreaterThan(0));
        departed.abort();
        const concurrent = read(4);
        held.resolve();
        expect(await first).toEqual({ kind: 'retired' });
        expect(await concurrent).toMatchObject({ kind: 'settled', check: { available: true } });
        available = false;
        expect(await read(8)).toMatchObject({ kind: 'settled', check: { available: true } });
        expect(harness.requestsFor('/v1/actions/machines.provisioners.check')).toHaveLength(1);
        expect(harness.requestsFor('/v1/actions/machines.provisioners.options')).toHaveLength(3);
        refreshManagedProvisionerAvailability(binding, nativeInput);
        expect(await read(8)).toMatchObject({ kind: 'settled', check: { available: false, code: 'lima_2_required' } });
        expect(harness.requestsFor('/v1/actions/machines.provisioners.check')).toHaveLength(2);
        available = true;
        expect(await read(8, binding, new AbortController().signal, 'lima-reinstalled'))
            .toMatchObject({ kind: 'settled', check: { available: true } });
        expect(harness.requestsFor('/v1/actions/machines.provisioners.check')).toHaveLength(3);
        await bindingHook.unmount();
    });
    it('qualifies availability by credential selectors while sharing unrelated launch-option edits', async () => {
        const homeId = 'srv_credential_selectors';
        const serverId = await harness.addHome({ name: 'Build', serverUrl: 'https://credential-selectors.example',
            serverIdentityId: homeId, accountId: 'owner', currentAccount: true });
        const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const bindingHook = await renderHook(() => useServerCredentialAccountScopeBinding(serverId));
        await waitForHomeGovernance(() => expect(bindingHook.getCurrent().binding).not.toBeNull());
        const binding = bindingHook.getCurrent().binding!;
        const qualifiers: unknown[] = [];
        await answerExternalActionAccountForHome(harness, serverId, {
            machineId: 'host', installationId: 'installation', actionId: 'machines.provisioners.check', tokenEpoch: 0,
            execute: input => { qualifiers.push(input); return { available: true }; },
        });
        await answerExternalActionAccountForHome(harness, serverId, {
            machineId: 'host', installationId: 'installation', actionId: 'machines.provisioners.options', tokenEpoch: 0,
            execute: () => createMachineProvisionerOptionsFixture(),
        });
        const { createManagedProvisionerClient } = await import('./managedProvisionerClient');
        const { readManagedConfiguration } = await import('./readManagedConfiguration');
        const nativeInput = { homeId, controller: { machineId: 'host', installationId: 'installation' },
            contribution: { pluginId: 'custom.compute', localId: 'container' } };
        const provisioner = { credentialPurposeRequirements: [{ purpose: 'coordinator',
            optionalWhen: { op: 'eq' as const, path: 'route.transport', value: 'direct' } }] };
        const read = async (cpus: number, transport: string, retained = false) => {
            const selectors = { route: { transport }, cpus };
            return readManagedConfiguration({ binding, client: createManagedProvisionerClient(binding.scope, homeId),
                nativeInput, provisioner, occurrenceId: 'container-installed', signal: new AbortController().signal,
                selectors: retained ? async () => ({ kind: 'succeeded' as const, value: selectors }) : selectors,
                optionsAfterAvailableCheck: true, onApprovalPending() {} });
        };
        expect(await read(2, 'direct', true)).toMatchObject({ kind: 'settled', check: { available: true } });
        expect(await read(4, 'direct')).toMatchObject({ kind: 'settled', check: { available: true } });
        expect(await read(4, 'coordinator')).toMatchObject({ kind: 'settled', check: { available: true } });
        expect(qualifiers).toEqual([
            { ...nativeInput, selectors: { route: { transport: 'direct' } } },
            { ...nativeInput, selectors: { route: { transport: 'coordinator' } } },
        ]);
        expect(harness.requestsFor('/v1/actions/machines.provisioners.options')).toHaveLength(3);
        await bindingHook.unmount();
    });
    it('preserves an unsuccessful options Action’s typed native failure', async () => {
        const serverId = await harness.addHome({ name: 'Compute', serverUrl: 'https://failed-options.example',
            serverIdentityId: 'srv_failed_options', accountId: 'owner', currentAccount: true });
        const nativeCause = { httpStatusClass: '4xx', code: 'forbidden' } as const;
        const details = { kind: 'managedNative', nativeCause } as const;
        const failureCause = { phase: 'machines.provisioners.options', errorClass: 'ManagedMachineControllerError',
            errorCode: 'credential_scope_denied', httpStatus: null } as const;
        await answerExternalActionAccountForHome(harness, serverId, {
            machineId: 'host', installationId: 'installation', actionId: 'machines.provisioners.options', tokenEpoch: 0,
            execute: () => null,
            failure: () => ({ errorCode: 'action_failed', error: 'action_failed', details, failureCause }),
        });
        const { createManagedProvisionerClient } = await import('./managedProvisionerClient');
        const client = createManagedProvisionerClient({ serverId, accountId: 'owner' }, 'srv_failed_options');
        const input = { homeId: 'srv_failed_options', controller: { machineId: 'host', installationId: 'installation' },
            contribution: { pluginId: 'custom.compute', localId: 'vm' }, selectors: {} };
        expect(await client.execute('machines.provisioners.options', input))
            .toEqual({ kind: 'failed', code: 'action_failed', nativeCause, details, failureCause });
        expect(await client.read('machines.provisioners.options', input))
            .toEqual({ kind: 'failed', code: 'action_failed', nativeCause, details, failureCause });
    });

    it.each(['native', 'authored'] as const)('preserves the %s failure when options settle after approval', async (shape) => {
        const homeId = 'srv_failed_approval';
        const serverId = await harness.addHome({ name: 'Compute', serverUrl: 'https://failed-approval.example',
            serverIdentityId: homeId, accountId: 'owner', currentAccount: true });
        const actionId = 'machines.provisioners.options';
        const input = { homeId, controller: { machineId: 'host', installationId: 'installation' },
            contribution: { pluginId: 'custom.compute', localId: 'vm' }, selectors: {} };
        await answerExternalActionAccountForHome(harness, serverId, {
            machineId: input.controller.machineId, installationId: input.controller.installationId,
            actionId, tokenEpoch: 0,
            execute: () => ({ kind: 'approval_request_created', artifactId: 'native-approval', actionId }),
        });
        const nativeCause = { httpStatusClass: '4xx', code: 'forbidden' } as const;
        const nativeDetails = { kind: 'managedNative', nativeCause } as const;
        const { PluginError } = await import('@happier-dev/plugin-sdk/errors');
        const { readPluginActionError } = await import('@happier-dev/protocol/plugins/actions/invocation');
        const authored = readPluginActionError(new PluginError({ code: 'action_failed',
            message: '  Sign in to Docker: run sbx login  ', remediation: { kind: 'retry' }, details: nativeDetails }));
        const details = shape === 'authored' ? authored?.data : nativeDetails;
        const failureCause = { phase: actionId, errorClass: 'ManagedMachineControllerError' as const,
            errorCode: 'credential_scope_denied', httpStatus: null };
        const request: ApprovalRequestV2 = { v: 2, status: 'failed', createdAtMs: 1, updatedAtMs: 2,
            createdBy: { surface: 'system' }, requestedSurface: 'ui', actionId, actionArgs: input, summary: 'Read native options',
            executionOriginV1: { v: 1, authority: 'present_user', surface: 'ui', caller: { kind: 'host' },
                serverId: homeId, accountId: 'owner', actionId, requestId: 'options-request' },
            decision: { kind: 'approve', decidedAtMs: 2 },
            execution: { executedAtMs: 2, ok: false, errorCode: 'action_failed', error: 'action_failed', details, failureCause } };
        const { createManagedProvisionerClient } = await import('./managedProvisionerClient');
        let approval: ActionApprovalRegistration | undefined;
        const pending = createManagedProvisionerClient({ serverId, accountId: 'owner' }, homeId).read(actionId, input,
            { onApprovalPending: value => { approval = value; } });
        await waitForHomeGovernance(() => expect(approval).toBeDefined());
        expect(harness.requestsFor('/v1/machines/read-batch').length).toBeGreaterThan(0);
        expect(harness.requestsFor(`/v1/actions/${actionId}`)).toHaveLength(1);
        if (!approval || typeof approval === 'string') throw new Error('Expected the options approval continuation');
        approval.onTerminal?.('failed', { id: 'native-approval', title: null,
            header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request),
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 2, isDecrypted: true });
        expect(await pending).toEqual({ kind: 'failed', code: 'action_failed', nativeCause, details: nativeDetails, failureCause,
            ...(shape === 'authored' ? { message: 'Sign in to Docker: run sbx login', remediation: { kind: 'retry' } } : {}) });
    });

    it('reads a legacy controller catalog through strict native Action admission without inventing combinations', async () => {
        const serverId = await harness.addHome({ name: 'Compute', serverUrl: 'https://legacy-options.example', serverIdentityId: 'srv_legacy_options', accountId: 'owner', currentAccount: true });
        const price = { amount: '0.005', currency: 'EUR', unit: 'hour', source: 'native', observedAt: 10 };
        await answerExternalActionAccountForHome(harness, serverId, {
            machineId: 'host', installationId: 'installation', actionId: 'machines.provisioners.options', tokenEpoch: 0,
            execute: () => ({
                choices: [{ id: 'first', title: 'First complete launch', launch: { cpu: 2, image: 'linux' }, prices: [price] },
                    { id: 'second', title: 'Second complete launch', launch: { cpu: 4, image: 'windows' }, available: false }],
            }),
        });
        const { createManagedProvisionerClient } = await import('./managedProvisionerClient');
        const client = createManagedProvisionerClient({ serverId, accountId: 'owner' }, 'srv_legacy_options');
        const result = await client.read('machines.provisioners.options', { homeId: 'srv_legacy_options', controller: { machineId: 'host', installationId: 'installation' },
            contribution: { pluginId: 'custom.compute', localId: 'vm' }, selectors: {} });
        expect(result).toMatchObject({ kind: 'succeeded', value: { base: { launch: {} }, dimensions: { size: [
            { id: 'first', title: 'First complete launch', assignments: [{ path: 'cpu', value: 2 }, { path: 'image', value: 'linux' }], prices: [price] },
            { id: 'second', title: 'Second complete launch', available: false },
        ], image: [], location: [], network: [], duration: [] } } });
        expect(harness.requestsFor('/v1/actions/machines.managed.acquire')).toHaveLength(0);
    });
    it('keeps a slow native options refusal and its safe cause without retrying', async () => {
        const serverId = await harness.addHome({ name: 'Compute', serverUrl: 'https://native-options.example',
            serverIdentityId: 'srv_native_options', accountId: 'owner', currentAccount: true });
        const nativeCause = { httpStatusClass: '4xx', code: 'forbidden' } as const;
        let release!: () => void;
        const respondAfter = new Promise<void>(resolve => { release = resolve; });
        let issue!: () => void;
        const issued = new Promise<void>(resolve => { issue = resolve; });
        await answerExternalActionAccountForHome(harness, serverId, {
            machineId: 'host', installationId: 'installation', actionId: 'machines.provisioners.options', tokenEpoch: 0,
            execute: async () => {
                issue();
                await respondAfter;
                return createMachineProvisionerOptionsFixture({ code: 'provider_unavailable', nativeCause });
            },
        });
        const { createManagedProvisionerClient } = await import('./managedProvisionerClient');
        const client = createManagedProvisionerClient({ serverId, accountId: 'owner' }, 'srv_native_options');
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const pending = client.read('machines.provisioners.options', { homeId: 'srv_native_options',
            controller: { machineId: 'host', installationId: 'installation' },
            contribution: { pluginId: 'custom.compute', localId: 'vm' }, selectors: {} });
        await waitForHomeGovernance(() => expect(harness.requestsFor('/v1/actions/machines.provisioners.options')).toHaveLength(1));
        await issued;
        await vi.advanceTimersByTimeAsync(DEFAULT_SERVER_SCOPED_RPC_TIMEOUT_MS + 1);
        release();
        expect(await pending).toEqual({ kind: 'failed', code: 'provider_unavailable', nativeCause });
        await vi.advanceTimersByTimeAsync(DEFAULT_SERVER_SCOPED_RPC_TIMEOUT_MS + 1);
        expect(harness.requestsFor('/v1/actions/machines.provisioners.options')).toHaveLength(1);
    });
    it('refuses a catalog qualified for a different controller installation than the requested one', async () => {
        const serverId = await harness.addHome({ name: 'Compute', serverUrl: 'https://qualified-catalog.example', serverIdentityId: 'srv_qualified_catalog', accountId: 'owner', currentAccount: true });
        await answerExternalActionAccountForHome(harness, serverId, { machineId: 'host', installationId: 'installation',
            actionId: 'machines.provisioners.list', tokenEpoch: 0,
            execute: () => ({ controller: { machineId: 'host', installationId: 'replacement' }, provisioners: [] }) });
        const { createManagedProvisionerClient } = await import('./managedProvisionerClient');
        const client = createManagedProvisionerClient({ serverId, accountId: 'owner' }, 'srv_qualified_catalog');
        expect(await client.read('machines.provisioners.list', { homeId: 'srv_qualified_catalog',
            controller: { machineId: 'host', installationId: 'installation' } })).toEqual({ kind: 'failed', code: 'invalid_action_output' });
        expect(harness.requestsFor('/v1/actions/machines.provisioners.list')).toHaveLength(1);
    });
    it('keeps an encrypted offline admission receipt distinct from a completed Action and exposes its waiting row', async () => {
        const token = `e30.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'owner', tokenEpoch: 3,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })), 'base64url')}.signature`;
        const serverId = await harness.addHome({ name: 'Compute', serverUrl: 'https://receipt.compute.test', serverIdentityId: 'srv_compute',
            accountId: 'owner', accountEncryptionMode: 'e2ee', credentials: { token, secret: encodeBase64(new Uint8Array(32).fill(29), 'base64url') } });
        await harness.addHome({ name: 'Other', serverUrl: 'https://receipt.other.test', serverIdentityId: 'srv_other', accountId: 'other' });
        let receipts = 0;
        const controller = await answerExternalActionAccountForHome(harness, serverId, { machineId: 'host', installationId: 'installation',
            actionId: 'machines.managed.acquire', tokenEpoch: 3, execute: () => { throw new Error('Expected the offline admission receipt'); } });
        controller.machine.active = false;
        harness.answer(serverId, '/v1/machines', { body: [controller.machine] });
        harness.answer(serverId, 'POST /v1/actions/machines.managed.acquire', { select: value => {
            const authorized = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(value);
            const envelope = ExternalActionRequestEnvelopeV2Schema.parse(authorized.success ? authorized.data.envelope : value);
            receipts++;
            return { status: 409, body: { error: 'invalid_request', code: 'target_unavailable', requestId: envelope.requestId,
                managedAdmission: { managedId: 'waiting-managed' } } };
        } });
        const { createManagedProvisionerClient } = await import('./managedProvisionerClient');
        const client = createManagedProvisionerClient({ serverId, accountId: 'owner' }, 'srv_compute');
        expect(await client.execute('machines.managed.acquire', { selection: { kind: 'one-off', homeId: 'srv_compute',
            launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
            controller: { machineId: 'host', installationId: 'installation' }, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false },
            enrollmentIdentity: reviewedEnrollmentIdentity }))
            .toEqual({ kind: 'admitted', receipt: { managedId: 'waiting-managed' } });
        expect(receipts).toBe(1);
    });
    it('lists without acquiring and preserves normal Ask-first custody for Create', async () => {
        const serverId = await harness.addHome({ name: 'Compute', serverUrl: 'https://compute.example', serverIdentityId: 'srv_compute', accountId: 'owner', currentAccount: true });
        await harness.addHome({ name: 'Other', serverUrl: 'https://other.example', serverIdentityId: 'srv_other', accountId: 'other' });
        await answerExternalActionAccountForHome(harness, serverId, { machineId: 'host', installationId: 'installation',
            actionId: 'machines.provisioners.list', tokenEpoch: 0, execute: () => ({ provisioners: [] }) });
        const { createManagedProvisionerClient } = await import('./managedProvisionerClient');
        const client = createManagedProvisionerClient({ serverId, accountId: 'owner' }, 'srv_compute');
        expect(await client.execute('machines.provisioners.list', { homeId: 'srv_compute', controller: { machineId: 'host', installationId: 'installation' } })).toEqual({ kind: 'succeeded', value: { provisioners: [] } });
        expect(harness.requestsFor('/v1/actions/machines.provisioners.list')[0]?.serverId).toBe(serverId);
        expect(harness.requests.some(request => request.path.endsWith('/acquire'))).toBe(false);
        // Native Action admission owns its ordinary Artifact; the UI does not create an outer Ask.
        const controller = await answerExternalActionAccountForHome(harness, serverId, { machineId: 'host', installationId: 'installation',
            actionId: 'machines.managed.acquire', tokenEpoch: 0,
            execute: () => ({ kind: 'approval_request_created', artifactId: 'native-approval', actionId: 'machines.managed.acquire' }) });
        harness.answer(serverId, '/v1/machines', { body: [controller.machine] });
        const result = await client.execute('machines.managed.acquire', { selection: { kind: 'one-off', homeId: 'srv_compute',
            launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
            controller: { machineId: 'host', installationId: 'installation' }, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false },
            enrollmentIdentity: reviewedEnrollmentIdentity });
        expect(result).toMatchObject({ kind: 'approval_pending', approval: { artifactId: expect.any(String) } });
        expect(harness.requestsFor('/v1/actions/machines.managed.acquire')).toHaveLength(1);
        expect(await client.execute('machines.provisioners.list', { homeId: 'srv_other' })).toEqual({ kind: 'failed', code: 'server_target_mismatch' });
    });
});
