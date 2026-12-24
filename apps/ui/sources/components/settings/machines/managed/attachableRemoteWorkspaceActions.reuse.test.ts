import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ManagedMachinePublicFullV1Schema, type ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { defineProtocolObject, defineProtocolString } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { readPluginActionError } from '@happier-dev/protocol/plugins/actions/invocation';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import { standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createMachineProvisionerOptionsFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { resetScopedHomeActionExecutorsForTests } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
await import('@/sync/ops/actions/defaultActionExecutor');

const contribution = { pluginId: 'test.machine.coder', localId: 'coder' };
const controller = { machineId: 'host', installationId: 'installation' };
const credential = {
    purpose: { consumer: contribution, purpose: 'native-session' },
    account: { service: { pluginId: 'test.machine.coder', localId: 'account' }, accountId: 'coder-alice' },
};
const descriptor = {
    schemaVersion: 1,
    launchSchema: defineProtocolObject({ existingWorkspaceId: defineProtocolString() }, { policy: 'closed' }).jsonSchema,
    workspaceAttachment: { when: { op: 'truthy' as const, path: 'existingWorkspaceId' } },
};

function createAttachedMachine(overrides?: Partial<Record<string, unknown>>): ManagedMachineV1 {
    return ManagedMachinePublicFullV1Schema.parse({
        id: 'managed-attached-1',
        homeId: 'srv_reuse_home',
        custodianAccountId: 'owner',
        controller,
        allocation: 'bound',
        creationState: 'active',
        desired: 'start',
        desiredWhen: 'now',
        intentRevision: 1,
        launch: {
            provider: contribution,
            schemaVersion: 1,
            name: 'qa-rws-workspace',
            choices: { existingWorkspaceId: 'ws-1' },
            credentials: [{ ...credential, configurationRevision: 'rev-1' }],
        },
        resource: { contributionRef: contribution, schemaVersion: 1, value: { workspaceId: 'ws-1' } },
        workspaceAttachment: { os: 'linux', arch: 'x64', home: '/home/coder' },
        retention: { kind: 'until-delete' },
        wakeOnAcceptedMessage: false,
        observation: { availability: 'present', observedAt: 1, power: 'running' },
        ...overrides,
    });
}

describe('attachRemoteWorkspace active attachment reuse (A3)', () => {
    beforeEach(async () => {
        await harness.reset();
        resetScopedHomeActionExecutorsForTests();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await harness.reset();
        await standardCleanup();
    });

    async function setupAccount(workspaceStatus: 'running' | 'stopped' | 'starting' = 'running', refusal?: PluginError) {
        const homeId = 'srv_reuse_home';
        const serverId = await harness.addHome({
            name: 'Reuse Home',
            serverUrl: 'https://reuse.compute.test',
            serverIdentityId: homeId,
            accountId: 'owner',
            currentAccount: true,
        });
        await answerExternalActionAccountForHome(harness, serverId, {
            ...controller,
            actionId: 'machines.provisioners.options',
            tokenEpoch: 0,
            execute: () => createMachineProvisionerOptionsFixture({
                base: { launch: {} },
                dimensions: {
                    size: [],
                    location: [],
                    duration: [],
                    network: [],
                    image: [{
                        id: 'ws-1',
                        title: 'qa-rws-workspace',
                        nativeFacts: { workspaceStatus },
                        assignments: [{ path: 'existingWorkspaceId', value: 'ws-1' }],
                    }],
                },
            }),
        });
        const admitted = await answerExternalActionAccountForHome(harness, serverId, {
            ...controller,
            actionId: 'machines.managed.acquire',
            tokenEpoch: 0,
            execute: () => ({ managedId: 'managed-newly-acquired', home: '/home/coder' }),
            ...(refusal ? { failure: () => ({ errorCode: refusal.code, error: refusal.code, details: readPluginActionError(refusal)?.data }) } : {}),
        });
        harness.answer(serverId, '/v1/machines', { body: [admitted.machine] });

        const { readAttachableRemoteWorkspaces } = await import('./attachableRemoteWorkspaceActions');
        const account = await readAttachableRemoteWorkspaces({
            scope: { serverId, accountId: 'owner' },
            homeId,
            controller,
            contribution,
            credentials: [credential],
            descriptor,
            selectors: { attachExisting: true },
            signal: new AbortController().signal,
        });
        if (account.kind !== 'ready') throw new Error(`Expected ready account, got ${account.code}`);
        return account;
    }

    it('reuses a matching active running attached workspace without calling machines.managed.acquire', async () => {
        const account = await setupAccount('running');
        const { attachRemoteWorkspace } = await import('./attachableRemoteWorkspaceActions');
        const result = await attachRemoteWorkspace({
            account,
            workspaceId: 'ws-1',
            existingMachines: [createAttachedMachine()],
            signal: new AbortController().signal,
            onApprovalPending: () => { throw new Error('Unexpected approval'); },
        });
        expect(result).toEqual({
            kind: 'attached',
            managedId: 'managed-attached-1',
            controller,
            home: '/home/coder',
            reused: true,
        });
        expect(harness.requestsFor('/v1/actions/machines.managed.acquire')).toHaveLength(0);
    });

    it.each([
        ['cross-account custodian', { custodianAccountId: 'other-account' }],
        ['cross-account enrollment', { enrollmentAccountId: 'other-account' }],
        ['cross-home', { homeId: 'srv_other_home' }],
        ['different controller installation', { controller: { machineId: 'host', installationId: 'other-inst' } }],
        ['stopped observation', { observation: { availability: 'present', observedAt: 1, power: 'stopped' } }],
        ['unavailable observation', { observation: { availability: 'unavailable', observedAt: 1 } }],
        ['absent observation', { observation: { availability: 'absent', observedAt: 1 } }],
        ['archived record', { archivedAt: 123 }],
        ['non-attached managed machine', { workspaceAttachment: undefined }],
        ['different workspace choice', {
            launch: {
                provider: contribution,
                schemaVersion: 1,
                name: 'qa-rws-workspace',
                choices: { existingWorkspaceId: 'ws-other' },
                credentials: [credential],
            },
        }],
        ['different credential', {
            launch: {
                provider: contribution,
                schemaVersion: 1,
                name: 'qa-rws-workspace',
                choices: { existingWorkspaceId: 'ws-1' },
                credentials: [{
                    ...credential,
                    account: { ...credential.account, accountId: 'coder-bob' },
                }],
            },
        }],
    ] as const)('fails closed and falls back to machines.managed.acquire on %s', async (_label, overrides) => {
        const account = await setupAccount('running');
        const { attachRemoteWorkspace } = await import('./attachableRemoteWorkspaceActions');
        const result = await attachRemoteWorkspace({
            account,
            workspaceId: 'ws-1',
            existingMachines: [createAttachedMachine(overrides)],
            signal: new AbortController().signal,
            onApprovalPending: () => { throw new Error('Unexpected approval'); },
        });
        expect(result).toEqual({
            kind: 'attached',
            managedId: 'managed-newly-acquired',
            controller,
            home: '/home/coder',
        });
        expect(harness.requestsFor('/v1/actions/machines.managed.acquire')).toHaveLength(1);
    });

    it('preserves the provider recovery link when first attachment is refused on power', async () => {
        const url = 'https://coder.example/@alice/demo';
        const message = 'Open in Coder to start the workspace.';
        const account = await setupAccount('stopped', new PluginError({
            code: 'managed_power_required', message, remediation: { kind: 'openUrl', url },
        }));
        const { attachRemoteWorkspace } = await import('./attachableRemoteWorkspaceActions');
        await expect(attachRemoteWorkspace({
            account, workspaceId: 'ws-1', signal: new AbortController().signal,
            onApprovalPending: () => { throw new Error('Unexpected approval'); },
        })).resolves.toEqual({ kind: 'stopped', message, openUrl: url });
    });

    it('names the repair the provider declares when it refuses for a missing tool', async () => {
        const message = 'The Coder CLI is missing on this computer.';
        const repairAction = { action: { pluginId: contribution.pluginId, localId: 'install-cli' }, input: {} };
        const account = await setupAccount('running', new PluginError({
            code: 'coder_cli_unavailable', message, remediation: { kind: 'openUrl', url: 'https://coder.com/docs/install/cli' },
        }));
        await answerExternalActionAccountForHome(harness, account.request.scope.serverId, {
            ...controller, actionId: 'machines.provisioners.check', tokenEpoch: 0,
            execute: () => ({ available: false, code: 'coder_cli_unavailable', prerequisites: [{
                requirement: { kind: 'managedDependency', id: { pluginId: contribution.pluginId, localId: 'coder-cli' } }, status: 'unavailable', reason: message, repairAction,
            }] }),
        });
        const { attachRemoteWorkspace } = await import('./attachableRemoteWorkspaceActions');
        await expect(attachRemoteWorkspace({
            account, workspaceId: 'ws-1', signal: new AbortController().signal,
            onApprovalPending: () => { throw new Error('Unexpected approval'); },
        })).resolves.toEqual({ kind: 'failed', code: 'coder_cli_unavailable', message, repairAction });
    });

    it('falls back to machines.managed.acquire when workspace status is stopped or skipReuse is true', async () => {
        const stoppedAccount = await setupAccount('stopped');
        const { attachRemoteWorkspace } = await import('./attachableRemoteWorkspaceActions');
        const stoppedResult = await attachRemoteWorkspace({
            account: stoppedAccount,
            workspaceId: 'ws-1',
            existingMachines: [createAttachedMachine()],
            signal: new AbortController().signal,
            onApprovalPending: () => { throw new Error('Unexpected approval'); },
        });
        expect(stoppedResult).toEqual({
            kind: 'attached',
            managedId: 'managed-newly-acquired',
            controller,
            home: '/home/coder',
        });
        expect(harness.requestsFor('/v1/actions/machines.managed.acquire')).toHaveLength(1);

        const runningAccount = await setupAccount('running');
        const forcedResult = await attachRemoteWorkspace({
            account: runningAccount,
            workspaceId: 'ws-1',
            existingMachines: [createAttachedMachine()],
            skipReuse: true,
            signal: new AbortController().signal,
            onApprovalPending: () => { throw new Error('Unexpected approval'); },
        });
        expect(forcedResult).toEqual({
            kind: 'attached',
            managedId: 'managed-newly-acquired',
            controller,
            home: '/home/coder',
        });
        expect(harness.requestsFor('/v1/actions/machines.managed.acquire')).toHaveLength(2);
    });
});
