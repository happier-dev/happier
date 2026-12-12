import { describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';

import { computeExternalActionRequestEnvelopeDigestV1, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';

import { createExternalActionRuntime } from '@/daemon/externalActions/externalActionRuntime.testkit';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createProductionPluginInvocationServiceOwners } from '../services/production';
import { executeContributedAction } from './executeContributedAction';

describe('hosted own-Account UI Artifact effects', () => {
    it.each([
        { caller: 'mounted UI', writes: true },
        { caller: 'Machine-placed mounted UI', writes: true, machine: true },
        { caller: 'Machine-placed mounted UI with explicit Ask', writes: false, machine: true, ask: true },
        { caller: 'Machine-placed mounted UI from another plugin', writes: false, machine: true, foreign: true },
        { caller: 'Machine-placed mounted UI on a shared Machine', writes: false, machine: true, shared: true },
        { caller: 'mounted UI with explicit Ask', writes: false, ask: true },
        { caller: 'mounted UI on a shared Machine', writes: false, shared: true },
        { caller: 'unattended agent', writes: false, unattended: true },
    ])('preserves the approval policy for $caller', async ({ writes, ask, shared, unattended, machine, foreign }) => {
        const pluginId = 'example.hosted-artifact';
        const localId = 'work/save';
        const occurrenceId = createPluginRuntimeOccurrenceId(pluginId);
        const artifactId = '11111111-1111-4111-8111-111111111111';
        const approvalArtifactId = '22222222-2222-4222-8222-222222222222';
        const revision = { headerVersion: 1, bodyVersion: 1 };
        const updated = { headerVersion: 2, bodyVersion: 2 };
        const effects: string[] = [];
        const approvals: string[] = [];
        const settings = normalizeActionsSettingsV1({ v: 1, actions: ask ? {
            'artifact.create': { approvalRequiredSurfaces: ['plugin'] },
            'artifact.update': { approvalRequiredSurfaces: ['ui'] },
        } : {} });
        const host = createActionExecutor({
            ...createUnavailableActionTransportDeps(),
            actionAutomations: createEmptyActionAutomationPort(shared ? 'guest' : 'owner'),
            readActionsSettings: () => settings,
            artifactAction: async ({ actionId }) => {
                if (actionId === 'artifact.get') return { artifact: {
                    artifactId, header: { title: 'Untitled design' }, body: '{}', revision,
                    access: 'owner', ownerAccountId: 'owner', publicAudience: 'none', storedSizeBytes: 2,
                    seq: 1, createdAt: 1, updatedAt: 1,
                } };
                effects.push(actionId);
                return { artifactId, revision: actionId === 'artifact.update' ? updated : revision };
            },
            approvalsCreate: async ({ request }) => {
                approvals.push(request.actionId);
                return { artifactId: approvalArtifactId };
            },
        });
        const owners = createProductionPluginInvocationServiceOwners({
            actionExecutor: host,
            invokeContributedAction: async () => { throw new Error('Expected only built-in Artifact Actions'); },
        });
        const runtime = createExternalActionRuntime('global', pluginId, async ({ services, signal }) => {
            await services.actions.execute('artifact.create', { artifactId, header: { title: 'Untitled design' }, body: '{}' }, { signal });
            await services.actions.execute('artifact.update', {
                artifactId, expectedRevision: revision, header: { title: 'Renamed design' }, body: '{}',
            }, { signal });
            await services.actions.execute('artifact.delete', { artifactId, expectedRevision: updated }, { signal });
        }, undefined, undefined, undefined, owners, 'writesRemote', undefined, {
            localId, occurrenceId, ...(machine ? {} : { executionTarget: 'account' }), surfaces: ['ui', 'agent'],
            placementBindings: ['detailsPanel'], confirmationWhen: { presentUserUi: false },
        });
        const surface = unattended ? 'agent' : 'ui';
        const accountId = shared ? 'guest' : 'owner';
        const installation = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(13));
        const envelope = { v: 1 as const, requestId: 'save-work', target: { kind: 'machine' as const, machineId: 'account-host' },
            input: { action: { pluginId, localId }, input: {} } };
        const approvalContext: ActionExecutorContext = {
            surface: unattended ? 'agent' : 'plugin', authority: 'account_automation',
            runtimeAccountId: accountId, serverId: 'home', serverIdentityId: 'home',
            ...(unattended ? {} : {
                actionRequestId: envelope.requestId, externalActionTarget: envelope.target,
                signExternalActionApprovalInput: ({ actionId, input, target, requesterConfirmation, sessionTargetsV1, authorization }) =>
                    signExternalActionApprovalInputV1({ actionId, input, target, requesterConfirmation, sessionTargetsV1,
                        authorizationToken: authorization.token, privateKey: installation.secretKey }),
                mountedHostedUiAction: true, actionCaller: {
                    kind: 'plugin', pluginId: foreign ? 'example.other-plugin' : pluginId,
                    occurrenceId, contributionLocalId: 'design-page', originSurface: 'ui',
                },
                externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({
                    v: 1, token: 'home-verified-root', binding: {
                        accountId, custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
                        serverIdentityId: 'home', machineId: envelope.target.machineId, installationId: 'installation',
                        actionId: 'action.invoke', requestId: envelope.requestId, target: envelope.target,
                        accountEncryptionMode: 'plain', admittedMachineRole: 'manage',
                        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                    },
                }),
            }),
        };
        const requestCurrentIntent = vi.fn(async (request: { fingerprint: string }) => machine
            ? { status: 'approved' as const, fingerprint: request.fingerprint }
            : { status: 'deferred' as const, artifactId: approvalArtifactId });
        const result = await executeContributedAction({
            runtimeRegistry: runtime, actionId: `${pluginId}/${localId}`, input: {},
            approvalContext, context: { surface, invocationSurface: surface },
            actionsSettings: settings, requestCurrentIntent,
        });
        if (unattended) {
            expect(result).toMatchObject({ matched: true, result: {
                ok: true, result: { kind: 'approval_request_created', artifactId: approvalArtifactId, actionId: 'action.invoke' },
            } });
            expect(effects).toEqual([]);
            expect(approvals).toEqual([]);
            return;
        }
        expect(result, JSON.stringify({ result, approvals, effects })).toMatchObject({ matched: true, result: { ok: true } });
        if (machine) expect(requestCurrentIntent).toHaveBeenCalledOnce();
        expect(effects).toEqual(writes ? ['artifact.create', 'artifact.update'] : []);
        expect(approvals).toEqual(writes ? ['artifact.delete'] : ['artifact.create', 'artifact.update', 'artifact.delete']);
    });
});
