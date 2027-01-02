import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { computeExternalActionRequestEnvelopeDigestV1, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE } from '@happier-dev/protocol/plugins/actions/invocation';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { createActionExecutor, createHostReviewedChildPortV1, type ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { artifactWriteAttributionFromActionContextV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';

import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '../../../../../../../packages/plugins/design/src/actions/designActionIds';
import { designActions, emptyWork } from '../../../../../../../packages/plugins/design/src/actions/designActions';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';

import { executeExternalAction } from '@/daemon/externalActions/executeExternalAction';
import { createExternalActionRuntime } from '@/daemon/externalActions/externalActionRuntime.testkit';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createProductionPluginInvocationServiceOwners } from '../services/production';
import { executeContributedAction } from './executeContributedAction';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

describe('hosted own-Account UI Artifact effects', () => {
    it.each([
        { caller: 'mounted UI', writes: true },
        { caller: 'Machine-placed mounted UI', writes: true, machine: true },
        { caller: 'Machine-placed mounted UI with explicit Ask', writes: false, machine: true, ask: true },
        { caller: 'Machine-placed mounted UI with a declared root Ask', writes: false, machine: true, declaredAsk: true, rejectRoot: true },
        { caller: 'Machine-placed mounted UI with a saved root Ask', writes: false, machine: true, savedAsk: true, rejectRoot: true },
        { caller: 'Machine-placed mounted UI with consent withheld by the other custodian', writes: false, machine: true, shared: true, rejectRoot: true },
        { caller: 'Machine-placed mounted UI for a Person-only Action', writes: false, machine: true, personOnly: true },
        { caller: 'Machine-placed mounted UI from an unrelated Person using the owner receipt', writes: false, machine: true, foreignPerson: true },
        { caller: 'Machine-placed mounted UI from another plugin', writes: false, machine: true, foreign: true },
        { caller: 'Machine-placed mounted UI on a shared Machine', writes: false, machine: true, shared: true },
        { caller: 'mounted UI with explicit Ask', writes: false, ask: true },
        { caller: 'mounted UI on a shared Machine', writes: false, shared: true },
        // The press answers for the Action it names. What that Action changes in the other plugin's name is asked for.
        { caller: 'mounted UI from another plugin', writes: false, foreign: true },
        { caller: 'mounted UI from another plugin with a declared root Ask', writes: false, foreign: true, declaredAsk: true, rejectRoot: true },
        { caller: 'mounted UI from another plugin with a saved root Ask', writes: false, foreign: true, savedAsk: true, rejectRoot: true },
        { caller: 'unattended agent', writes: false, unattended: true },
    ])('preserves the approval policy for $caller', async ({
        writes, ask, shared, unattended, machine, foreign, declaredAsk, savedAsk, rejectRoot, personOnly, foreignPerson,
    }) => {
        const pluginId = 'example.hosted-artifact';
        const localId = 'work/save';
        const qualifiedActionId = formatQualifiedPluginActionId({ pluginId, localId });
        const occurrenceId = createPluginRuntimeOccurrenceId(pluginId);
        const artifactId = '11111111-1111-4111-8111-111111111111';
        const approvalArtifactId = '22222222-2222-4222-8222-222222222222';
        const revision = { headerVersion: 1, bodyVersion: 1 };
        const updated = { headerVersion: 2, bodyVersion: 2 };
        const effects: string[] = [];
        const approvals: string[] = [];
        const settings = normalizeActionsSettingsV1({ v: 1, actions: {
            ...(ask ? {
                'artifact.create': { approvalRequiredSurfaces: ['plugin'] },
                'artifact.update': { approvalRequiredSurfaces: ['ui'] },
            } : {}),
            ...(savedAsk ? { [qualifiedActionId]: { approvalRequiredSurfaces: ['ui'] } } : {}),
        } });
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
                if (actionId === 'artifact.delete') return { artifactId, deleted: true };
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
            ...(personOnly ? { personOnly: true } : {}),
            placementBindings: ['detailsPanel'], confirmationWhen: { presentUserUi: declaredAsk === true },
        });
        const surface = unattended ? 'agent' : 'ui';
        const accountId = shared ? 'guest' : 'owner';
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(13));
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
                        actionId: ACTION_INVOKE_ACTION_ID_V1, requestId: envelope.requestId, target: envelope.target,
                        accountEncryptionMode: 'plain', admittedMachineRole: 'manage',
                        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                    },
                }),
            }),
        };
        onTestFinished(() => runtime.dispose());
        if (foreignPerson) {
            // A real daemon admission must refuse a different Person presenting the owner's receipt.
            const result = await executeExternalAction({
                receivingCustody: testAccountActionCustody,
                actionId: ACTION_INVOKE_ACTION_ID_V1, envelope,
                executionAuthorization: approvalContext.externalActionExecutionAuthorization,
                principal: { accountId: 'unrelated', authentication: { kind: 'account', tokenEpoch: 1 }, authority: 'present_user' },
                currentMachineId: envelope.target.machineId, currentAccountId: 'owner',
                currentInstallationId: 'installation', currentServerId: 'home',
                externalActionMachineRequestPrivateKey: installation.secretKey,
                executor: createActionExecutor({
                    invokeContributedAction: async () => { throw new Error('Unrelated Person reached the Action executor'); },
                }),
                resolveTarget: async () => { throw new Error('Unrelated Person reached target selection'); },
                verifyExecutionAuthorization: async () => { throw new Error('Unrelated Person reached Home verification'); },
            });
            expect(result).toMatchObject({
                kind: 'invalid_request', errorCode: 'invalid_envelope', failureCause: { nativeErrorReason: 'authorization_principal' },
            });
            return;
        }
        // Current intent is a user decision boundary. Declared and saved Ask, and another
        // custodian's same UI press, cannot reach the handler when consent is withheld.
        const requestCurrentIntent = vi.fn(async (request: { fingerprint: string }) => {
            expect(effects).toEqual([]);
            if (rejectRoot) return { status: 'rejected' as const, code: PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE };
            return machine ? { status: 'approved' as const, fingerprint: request.fingerprint }
                : { status: 'deferred' as const, artifactId: approvalArtifactId };
        });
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
        if (rejectRoot || personOnly) {
            expect(result).toMatchObject({ matched: true, result: {
                ok: false, errorCode: personOnly ? 'present_user_required' : PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE,
            } });
            expect(requestCurrentIntent).toHaveBeenCalledTimes(personOnly ? 0 : 1);
            expect(effects).toEqual([]);
            expect(approvals).toEqual([]);
            return;
        }
        expect(result, JSON.stringify({ result, approvals, effects })).toMatchObject({ matched: true, result: { ok: true } });
        const reviewedRoot = machine && (shared || foreign);
        if (machine || foreign) expect(requestCurrentIntent).toHaveBeenCalledTimes(reviewedRoot ? 1 : 0);
        if (reviewedRoot) {
            // A person who approves the root has admitted its own host effects.
            expect(effects).toEqual(['artifact.create', 'artifact.update', 'artifact.delete']);
            expect(approvals).toEqual([]);
            return;
        }
        expect(effects).toEqual(writes ? ['artifact.create', 'artifact.update'] : []);
        expect(approvals).toEqual(writes ? ['artifact.delete'] : ['artifact.create', 'artifact.update', 'artifact.delete']);
    });
});

it.each([
    { name: 'host History', surface: 'ui', person: true },
    { name: 'mounted Design History', surface: 'ui', person: true, mounted: true },
    { name: 'background plugin', surface: 'plugin' },
    { name: 'Agent', surface: 'agent', session: true },
    { name: 'Workflow', surface: 'plugin', workflow: true },
    { name: 'automation', surface: 'plugin', automated: true },
    { name: 'external API', surface: 'ui', external: true },
] as const)('records the retained body version with the admitted author and ceiling for $name', async scenario => {
    const localId = DESIGN_ACTION_IDS.restore;
    const pluginId = DESIGN_PLUGIN_ID;
    const id = formatQualifiedPluginActionId({ pluginId, localId });
    const artifactId = '11111111-1111-4111-8111-111111111111';
    const accountId = 'owner';
    const serverId = 'home';
    const expectedRevision = { headerVersion: 3, bodyVersion: 3 };
    const previousRevision = { headerVersion: 3, bodyVersion: 1 };
    const revision = { headerVersion: 4, bodyVersion: 4 };
    const input = { ref: { serverId, artifactId }, expectedRevision, bodyVersion: previousRevision.bodyVersion };
    const target = { kind: 'machine', machineId: 'host' } as const;
    const requestId = 'restore';
    const envelope = { v: 1 as const, requestId, target, input: { action: { pluginId, localId }, input } };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
        v: 1, token: 'home-verified-root', binding: {
            accountId, custodianAccountId: accountId, authentication: { kind: 'account', tokenEpoch: 1 },
            serverIdentityId: serverId, machineId: target.machineId, installationId: 'installation',
            actionId: ACTION_INVOKE_ACTION_ID_V1, requestId, target,
            accountEncryptionMode: 'plain', admittedMachineRole: 'manage',
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        },
    });
    const settings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: {
        [id]: ['ui', 'agent', 'plugin'], 'artifact.update': ['ui', 'agent', 'plugin'],
    },
    });
    const body = JSON.stringify(emptyWork);
    const writes: unknown[] = [];
    const handlerFailures: unknown[] = [];
    const host = createActionExecutor({
        ...createUnavailableActionTransportDeps(),
        actionAutomations: createEmptyActionAutomationPort(accountId),
        readActionsSettings: () => settings,
        artifactAction: async ({ actionId, input, context }) => {
            if (actionId === 'artifact.update') {
                const update = ArtifactActionInputSchemasV1[actionId].parse(input);
                writes.push({ update, attribution: artifactWriteAttributionFromActionContextV1(context, 'body' in update) });
                return { artifactId, revision };
            }
            if (actionId !== 'artifact.get') throw new Error(`Unexpected Artifact effect ${actionId}`);
            const read = ArtifactActionInputSchemasV1[actionId].parse(input);
            return { artifact: { artifactId, header: { kind: emptyWork.kind, title: 'Pricing' }, body,
                revision: read.revision?.bodyVersion === previousRevision.bodyVersion ? previousRevision : expectedRevision,
                access: 'owner', ownerAccountId: accountId, publicAudience: 'none',
                storedSizeBytes: body.length, seq: 1, createdAt: 1, updatedAt: 1 } };
        },
    });
    const owners = createProductionPluginInvocationServiceOwners({
        actionExecutor: host,
        invokeContributedAction: async () => { throw new Error('Expected only built-in Artifact Actions'); },
    });
    const surface = scenario.surface;
    const mounted = 'mounted' in scenario;
    const person = 'person' in scenario;
    const runtime = createExternalActionRuntime('global', pluginId, undefined, undefined, undefined, undefined,
        owners, 'writesRemote', undefined, { executionTarget: 'account', localId, surfaces: ['ui', 'agent', 'plugin'],
            inputSchema: designActions[localId].inputSchema, placementBindings: ['detailsPanel'], confirmationWhen: { presentUserUi: false },
            runAccount: async (context, input) => {
                try { return await designActions[localId].run(context, input); }
                catch (error) {
                    handlerFailures.push(error instanceof Error ? error.stack : error);
                    throw error;
                }
            },
            readAccountScope: async () => ({ serverId, accountId }) });
    onTestFinished(() => runtime.dispose());
    const approvalContext: ActionExecutorContext = {
        surface: mounted ? 'plugin' : surface,
        authority: surface === 'ui' && !mounted ? 'present_user' : 'account_automation',
        serverId, serverIdentityId: serverId, runtimeAccountId: accountId,
        ...(person ? { externalActionExecutionAuthorization: authorization, externalActionTarget: target, actionRequestId: requestId } : {}),
        ...('external' in scenario ? { externalActionCredential: { accountId, principalId: 'external', credentialId: 'api-token', grant: API_TOKEN_FULL_GRANT_V1 } } : {}),
        ...(mounted ? { mountedHostedUiAction: true } : {}),
        actionCaller: mounted || scenario.name === 'background plugin' ? { kind: 'plugin', pluginId, originSurface: 'ui' }
            : 'session' in scenario ? { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 }
            : 'workflow' in scenario ? { kind: 'workflowRun', runId: 'run', authorization: {
                principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } }
            : 'automated' in scenario ? { kind: 'automationRun', runId: 'run', automationId: 'auto', cause: { kind: 'manual', invokedAt: 1 } }
            : { kind: 'host' },
    };
    const result = await executeContributedAction({
        runtimeRegistry: runtime, actionId: `${pluginId}/${localId}`, input, approvalContext,
        context: { surface, invocationSurface: surface }, actionsSettings: settings,
        ...(person ? { presentUserIntent: 'confirmed' } : {}),
    });
    expect(result, JSON.stringify({ result, handlerFailures })).toMatchObject({ matched: true, result: { ok: true } });
    expect(writes).toHaveLength(1);
    expect.soft(writes[0]).toMatchObject({ update: { restoredFromBodyVersion: previousRevision.bodyVersion } });
    expect.soft(writes[0]).toMatchObject({ attribution: {
        savedBy: { kind: person ? 'person' : 'agent', accountId },
    } });
    if (mounted) expect(writes[0]).not.toHaveProperty('attribution.authorityCeiling');
    else expect(writes[0]).toHaveProperty('attribution.authorityCeiling', 'account_automation');
});

it.each([
    { name: 'the person’s own press', person: true },
    { name: 'an Agent’s surface', agent: true },
    { name: 'a foreign page', foreign: true },
    { name: 'a replay after approval', replay: true },
    { name: 'a shared requester', shared: true },
    { name: 'a press on an Action also available to Agents', agentCallable: true },
] as const)('attributes a daemon Artifact update from $name with the original authority ceiling', async scenario => {
    const pluginId = 'example.daemon-artifact';
    const localId = 'save';
    const artifactId = '11111111-1111-4111-8111-111111111111';
    const accountId = 'shared' in scenario ? 'guest' : 'owner';
    const surface = 'agent' in scenario ? 'agent' : 'ui';
    const settings = normalizeActionsSettingsV1({ v: 1, actions: {} });
    const authors: ReturnType<typeof artifactWriteAttributionFromActionContextV1>[] = [];
    const host = createActionExecutor({
        ...createUnavailableActionTransportDeps(),
        actionAutomations: createEmptyActionAutomationPort(accountId),
        readActionsSettings: () => settings,
        artifactAction: async ({ actionId, input, context }) => {
            if (actionId === 'artifact.get') return { artifact: {
                artifactId, header: { title: 'Document' }, body: '{}',
                revision: { headerVersion: 1, bodyVersion: 1 },
                access: 'owner', ownerAccountId: accountId, publicAudience: 'none',
                storedSizeBytes: 2, seq: 1, createdAt: 1, updatedAt: 1,
            } };
            if (actionId !== 'artifact.update') throw new Error(`Unexpected Artifact effect ${actionId}`);
            const update = ArtifactActionInputSchemasV1[actionId].parse(input);
            const attribution = artifactWriteAttributionFromActionContextV1(context, 'body' in update);
            const { presentUserArtifactUpdate: _mark, ...unmarkedContext } = context;
            expect(attribution.authorityCeiling).toBe(
                artifactWriteAttributionFromActionContextV1(unmarkedContext, 'body' in update).authorityCeiling,
            );
            authors.push(attribution);
            return { artifactId, revision: { headerVersion: 2, bodyVersion: 2 } };
        },
    });
    const owners = createProductionPluginInvocationServiceOwners({
        actionExecutor: host,
        invokeContributedAction: async () => { throw new Error('Expected only built-in Artifact Actions'); },
    });
    const marks: (true | undefined)[] = [];
    const runtime = createExternalActionRuntime('global', pluginId, async ({ services, signal }) => {
        await services.actions.execute('artifact.update', {
            artifactId, expectedRevision: { headerVersion: 1, bodyVersion: 1 }, header: { title: 'Document' }, body: '{}',
        }, { signal });
    }, undefined, undefined, seed => { marks.push(seed.approvalContext?.presentUserArtifactUpdate); },
    owners, 'writesRemote', undefined, {
        localId, surfaces: ['ui', 'agent'], ...('agentCallable' in scenario ? {} : { personOnly: true }),
        placementBindings: [], confirmation: { title: 'Save', mountedReview: 'exact_input' },
    });
    onTestFinished(() => runtime.dispose());
    const approvalContext: ActionExecutorContext = {
        surface, authority: surface === 'ui' ? 'present_user' : 'account_automation',
        serverId: 'home', serverIdentityId: 'home', runtimeAccountId: accountId,
        actionCaller: surface === 'ui' ? { kind: 'host' } : { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 },
        ...('foreign' in scenario ? { foreignPage: { machineId: null, readSessionMachineId: () => null } } : {}),
        ...('replay' in scenario ? { approvedActionReplay: { artifactId } } : {}),
        ...('shared' in scenario ? { actionRequestAttributionV1: {
            requestRef: 'shared-request', requester: null, fromAnotherPerson: true,
            persona: { serverId: 'home', sessionId: 'shared-session' }, origin: null,
        } } : {}),
    };
    const result = await executeContributedAction({
        runtimeRegistry: runtime, actionId: `${pluginId}/${localId}`, input: {}, approvalContext,
        context: { surface, invocationSurface: surface }, actionsSettings: settings,
        ...(surface === 'ui' ? {
            presentUserIntent: 'confirmed',
            reviewedChild: createHostReviewedChildPortV1({ actionId: ACTION_INVOKE_ACTION_ID_V1,
                input: { action: { pluginId, localId }, input: {} }, context: approvalContext, reviewAdmitted: true }),
        } : {}),
    });
    if ('agent' in scenario) {
        expect(result).toMatchObject({ matched: true, result: { ok: false, errorCode: 'present_user_required' } });
        expect(authors).toEqual([]);
        expect(marks).toEqual([]);
        return;
    }
    if ('shared' in scenario) {
        expect(result).toMatchObject({ matched: true, result: { ok: false, errorCode: 'permission_denied' } });
        expect(authors).toEqual([]);
        expect(marks).toEqual([undefined]);
        return;
    }
    expect(result, JSON.stringify(result)).toMatchObject({ matched: true, result: { ok: true } });
    expect(authors).toMatchObject([{
        savedBy: { kind: 'person' in scenario ? 'person' : 'agent', accountId },
        authorityCeiling: 'account_automation',
    }]);
});
