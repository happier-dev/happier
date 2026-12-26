import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionRequestEnvelopeSchema, ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { resolveManagedMachineWakeStateV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function spawnInput(machineId: string) {
    return {
        creationKey: 'cli-original', executionTarget: { serverId: configuration.activeServerId, machineId },
        directory: { kind: 'path', path: '/workspace' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    };
}

it('retains the canonical selector refusal when an explicit spawn Machine conflicts with the envelope', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-cli-spawn-selection-' }, async () => {
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 4,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
        const executor = createCliActionExecutorFromCredentials({
            credentials: { token, encryption: null, credentialProvenance: 'stored_session' }, externalActionClient: true,
            serverId: configuration.activeServerId, serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test',
            actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) },
        });
        const result = await executor.execute('session.spawn_new', {
            creationKey: 'selector-conflict',
            executionTarget: { serverId: configuration.activeServerId, machineId: 'selected-machine' },
            directory: { kind: 'path', path: '/workspace' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        }, { surface: 'cli', externalActionTarget: { kind: 'machine', machineId: 'envelope-machine' } });
        expect(result).toEqual({ ok: false, errorCode: 'target_not_local', error: 'target_not_local',
            details: { phase: 'target_machine_selection' } });
    });
});

it.each(['stored_session', 'api_token'] as const)('forwards an asleep CLI original to Home admission without a local wake or refusal (%s)', async credentialProvenance => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-cli-asleep-original-' }, async () => {
        const machineId = 'sleeping-guest';
        const token = credentialProvenance === 'api_token' ? 'hap_v1_11111111-1111-4111-8111-111111111111_' + 'A'.repeat(43)
            : `header.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 4,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
        const credentials = { token, encryption: null, credentialProvenance };
        const managed = ManagedMachineV1Schema.parse({ id: 'managed-sleeping', homeId: 'srv_home', custodianAccountId: 'owner',
            enrolledMachineId: machineId, allocation: 'bound', creationState: 'active', desired: 'stop', desiredWhen: 'now', intentRevision: 4,
            launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
            resource: { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            observation: { availability: 'present', power: 'stopped', storage: 'retained', observedAt: 1 },
        });
        const requests: string[] = [];
        const queries: unknown[] = [];
        expect(resolveManagedMachineWakeStateV1(managed, machineId)).toBe('asleep');
        const machine = { id: machineId, active: false, kind: 'persistent',
            installationId: 'sleeping-installation', revokedAt: null, replacedByMachineId: null,
            managedMachineRef: { homeId: managed.homeId, managedId: managed.id },
            access: { custodian: { accountId: 'owner', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } };
        // Only HTTP and the local daemon transport are substituted; the CLI owner and its parsers stay real.
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            if (url.endsWith(`/v1/machines/${machineId}`)) return { status: 200, data: { machine } };
            if (url.endsWith('/v1/machines')) return { status: 200, data: [machine] };
            throw new Error(`Unexpected HTTP read: ${url}`);
        });
        vi.spyOn(axios, 'request').mockImplementation(async request => {
            requests.push(String(request.url));
            queries.push(request.data);
            return { status: 200, data: { machines: [managed] } };
        });
        const forwarded: unknown[] = [];
        const actionId = 'agents.models.list';
        const actionUrl = `https://home.test/v1/actions/${actionId}`;
        const admissionUrl = `${actionUrl}/execution-authorization`;
        const response = (body: unknown) => {
            const envelope = ExternalActionRequestEnvelopeSchema.parse(body);
            forwarded.push(envelope);
            return ExternalActionResponseEnvelopeV1Schema.parse({ v: 1,
                actionId, requestId: envelope.requestId,
                execution: { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' } });
        };
        vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
            requests.push(String(url));
            if (url === admissionUrl) {
                forwarded.push(ExternalActionExecutionAuthorizationRequestV1Schema.parse(body).envelope);
                return { status: 401, data: { error: 'invalid_token' } };
            }
            return { status: 200, data: response(body) };
        });
        const local = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
            if (String(url) === actionUrl) {
                requests.push(String(url));
                return Response.json(response(JSON.parse(String(init?.body))));
            }
            return Response.json({ ok: false, errorCode: 'target_not_local', error: 'target_not_local' });
        });
        vi.stubGlobal('fetch', local);
        const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true, machineId,
            serverId: configuration.activeServerId, serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test',
            resolveServerFeaturesSnapshot: async () => ({ status: 'unsupported', reason: 'endpoint_missing' }),
            actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
        const input = { machineId, agentId: 'claude' };
        const result = await executor.execute(actionId, input, {
            surface: 'cli', externalActionTarget: { kind: 'machine', machineId },
        });
        const storedSession = credentialProvenance === 'stored_session';
        expect(result, JSON.stringify({ result, requests })).toMatchObject({
            ok: false, errorCode: storedSession ? 'invalid_token' : 'admission_unavailable',
        });
        expect(queries).toEqual([]);
        expect(requests).toEqual([storedSession ? admissionUrl : actionUrl]);
        expect(forwarded).toEqual([expect.objectContaining({ target: { kind: 'machine', machineId },
            input: expect.objectContaining(input) })]);
    });
});


it.each([
    { thrown: new ReferenceError('Missing dispatch dependency'), code: 'internal_error' },
    { thrown: Object.assign(new Error('Machine route refused'), { code: 'machine_inventory_unavailable' }),
        code: 'machine_inventory_unavailable' },
])('preserves the dispatch cause for $code', async ({ thrown, code }) => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-cli-dispatch-failure-' }, async () => {
        const machineId = 'remote-machine';
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 4,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
        const read = vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (url.endsWith('/v1/account/encryption')) throw thrown;
            if (url.endsWith(`/v1/machines/${machineId}`)) return { status: 404 };
            throw new Error(`Unexpected HTTP read: ${url}`);
        });
        const sent = vi.spyOn(axios, 'post');
        const log = vi.spyOn(logger, 'warnLocalFile');
        vi.stubGlobal('fetch', async () => Response.json({ ok: false, errorCode: 'target_not_local', error: 'target_not_local' }));
        const executor = createCliActionExecutorFromCredentials({
            credentials: { token, encryption: null, credentialProvenance: 'stored_session' },
            externalActionClient: true, serverId: configuration.activeServerId,
            serverIdentityId: 'srv_home', serverApiUrl: 'https://home.test',
            resolveServerFeaturesSnapshot: async () => ({ status: 'unsupported', reason: 'endpoint_missing' }),
            actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) },
        });
        const result = await executor.execute('session.spawn_new', spawnInput(machineId), {
            surface: 'cli', externalActionTarget: { kind: 'machine', machineId },
        });
        expect(result, JSON.stringify({ result, reads: read.mock.calls.map(([url]) => url) }))
            .toMatchObject({ ok: false, errorCode: code, failureCause: { phase: 'action.routing.dispatch' } });
        expect(sent).not.toHaveBeenCalled();
        if (code === 'internal_error') expect(log).toHaveBeenCalledWith('[Action] Unexpected routing dispatch error',
            expect.objectContaining({ actionId: 'session.spawn_new', errorClass: 'Error', stackFrames: expect.any(Array) }));
        else expect(log).not.toHaveBeenCalledWith('[Action] Unexpected routing dispatch error', expect.anything());
    });
});
