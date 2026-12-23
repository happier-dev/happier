import type { Server, Socket } from 'socket.io';
import { describe, expect, it } from 'vitest';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { forwardManagedInstallationResponse } from './forwardManagedInstallationResponse';

describe('forwardManagedInstallationResponse', () => {
    it('does not send an arming attestation request through ordinary capability access', async () => {
        const io = {} as Server;
        const socket = { id: 'terminal', data: {
            userId: 'automation-account', authAuthority: 'present_user', authTokenKind: 'terminal', clientType: 'user-scoped',
        } } as Socket;
        const params = { id: 'tool.systemTasks', method: 'attestAutomationArmingKey', params: {
            v: 1, homeId: 'srv_arming_home', accountId: 'automation-account', automationId: 'automation',
            templateVersion: 1, armingGrantId: '62f4b790-e312-4b1c-88a5-f04bcb3cce54', presetId: 'preset',
            resources: [], capability: 'restrictedEnrollmentAndFirstRun',
            delegate: { kind: 'teamController', accountId: 'custodian', machineId: 'machine', installationId: 'installation' },
        } };
        await expect(forwardManagedInstallationResponse({ io, socket, actorAccountId: 'automation-account',
            inboundAuthorization: undefined, method: `machine:${RPC_METHODS.CAPABILITIES_INVOKE}`, params, timeoutMs: null }))
            .resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
    });

    it('refuses a controller-less installation response instead of failing the socket call', async () => {
        const params = { id: 'tool.systemTasks', method: 'respond', params: {
            homeId: 'home', managedId: 'managed', requestId: 'request', operationId: 'operation', taskId: 'task',
            expectedIntentRevision: 0, resource: { contributionRef: { pluginId: 'fixture.cloud', localId: 'cloud' }, schemaVersion: 1, value: {} },
            expectedPromptKind: 'auth.approveRemoteProvisioning', answer: true } };
        // Socket.IO is the transport boundary; a controller-less request is refused before either is read.
        const io = {} as Server;
        const socket = { id: 'caller', data: {} } as Socket;
        await expect(forwardManagedInstallationResponse({ io, socket, actorAccountId: 'account', inboundAuthorization: undefined,
            method: `machine:${RPC_METHODS.CAPABILITIES_INVOKE}`, params, timeoutMs: null }))
            .resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
    });
    it('keeps this computer\'s own Account sign-in to remote-provisioning approval like a terminal, and leaves the app unrestricted', async () => {
        const io = {} as Server;
        const respond = (prompt: string) => ({ id: 'tool.systemTasks', method: 'respond', params: {
            homeId: 'home', managedId: 'managed', requestId: 'request', operationId: 'operation', taskId: 'task',
            controller: { machineId: 'controller-machine', installationId: 'controller-installation' },
            expectedIntentRevision: 0, expectedPromptKind: prompt, answer: true } });
        const call = (data: Record<string, unknown>, prompt: string) => forwardManagedInstallationResponse({ io,
            socket: { id: 'caller', data: { userId: 'account', authAuthority: 'present_user', clientType: 'user-scoped', ...data } } as Socket,
            actorAccountId: 'account', inboundAuthorization: undefined,
            method: `controller-machine:${RPC_METHODS.CAPABILITIES_INVOKE}`, params: respond(prompt), timeoutMs: null });
        for (const data of [
            { authTokenKind: 'terminal' },
            { authTokenKind: 'account', authMachineId: 'machine-bound-by-registration' },
        ]) {
            await expect(call(data, 'ssh.trustHost')).resolves.toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
        }
    });
});
