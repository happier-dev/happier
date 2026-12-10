import { definePlugin } from '@happier-dev/plugin-sdk';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { GITHUB_STAR_ACTION_ID_V1, GITHUB_STAR_CONTRIBUTION_IDS_V1, GITHUB_STAR_PLUGIN_ID_V1 } from '@happier-dev/protocol/plans/githubStarV1';
import { describe, expect, it } from 'vitest';

import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createEmptyActionAutomationPort } from '@/testkit/actionTransportDeps';
import { createDaemonExternalActionContributedInvoker } from './createDaemonExternalActionContributedInvoker';

const actionId = GITHUB_STAR_ACTION_ID_V1;
const localId = GITHUB_STAR_CONTRIBUTION_IDS_V1[actionId];
const target = { kind: 'machine', machineId: 'machine' } as const;
const input = { machineId: target.machineId, expectedLogin: 'test-user' };
const serverIdentityId = 'home';
const accountId = 'account';
const requestId = 'star-request';

describe('GitHub star signed Machine Action', () => {
    it('starts the handler only for the canonical UI root', async () => {
        const writes: unknown[] = [];
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-home-proof', binding: {
            actionId, target, requestId, serverIdentityId, machineId: target.machineId, installationId: 'installation',
            accountId, custodianAccountId: accountId, authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input }),
        } });
        const plugin = definePlugin({
            id: GITHUB_STAR_PLUGIN_ID_V1, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
            actions: {
                [localId]: {
                    title: 'Star Happier', surfaces: ['ui'], placementBindings: [], personOnly: true,
                    dangerLevel: 'writesRemote', confirmation: { title: 'Star Happier?' }, confirmationWhen: { presentUserUi: false },
                    run: async (received: unknown) => { writes.push(received); return { status: 'starred' }; },
                },
            },
        });
        const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
            plugins: [{ manifest: plugin.manifest, files: { 'daemon.mjs': 'export function activate() {}' },
                instantiateCommittedModule: () => ({ activate: plugin.activate }) }],
            runtimeOptions: {
                resolveCurrentMachineId: () => target.machineId,
                resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId, machineId: target.machineId }),
            },
        });
        const invoke = createDaemonExternalActionContributedInvoker({ acquireRuntimeRegistryLease: async () => ({
            registry: fixture.registry, source: 'ephemeral', durableRevision: -1, release: async () => {},
        }) });
        const executor = createActionExecutor({
            actionAutomations: createEmptyActionAutomationPort(accountId),
            invokeContributedAction: invoke,
        });
        const ui = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, runtimeAccountId: accountId,
            serverId: serverIdentityId, serverIdentityId, actionRequestId: requestId } as const;
        try {
            expect(await invoke({ action: { pluginId: plugin.manifest.id, localId }, input: {}, context: ui }))
                .toMatchObject({ ok: false, errorCode: 'plugin_action_unavailable' });
            expect(await executor.execute(actionId, input, ui)).toMatchObject({ ok: false, errorCode: 'present_user_required' });
            expect(writes).toEqual([]);
            const signed = await executor.execute(actionId, input, { ...ui, externalActionTarget: target,
                externalActionExecutionAuthorization: authorization,
                signExternalActionApprovalInput: () => { throw new Error('A direct UI press needs no approval replay'); },
            });
            expect(signed.ok, JSON.stringify(signed)).toBe(true);
            expect(signed).toMatchObject({ result: { status: 'starred' } });
            expect(writes, 'the contribution stars only as the login the person was shown').toEqual([{ expectedLogin: 'test-user' }]);
        } finally { await fixture.dispose(); }
    });
});
