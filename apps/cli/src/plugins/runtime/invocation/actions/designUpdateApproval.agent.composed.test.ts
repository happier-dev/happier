import { expect, it, onTestFinished } from 'vitest';

import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { dispatchBuiltInHappierTool } from '@/agent/tools/happierTools/dispatchBuiltInHappierTool';
import { createExternalActionRuntime } from '@/daemon/externalActions/externalActionRuntime.testkit';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';

import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '../../../../../../../packages/plugins/design/src/actions/designActionIds';
import { designActions, emptyWork } from '../../../../../../../packages/plugins/design/src/actions/designActions';
import { createProductionPluginInvocationServiceOwners } from '../services/production';
import { executeContributedAction } from './executeContributedAction';

it('reports pending Artifact approval to an Agent for both a title edit and a Project-only edit', async () => {
    const localId = DESIGN_ACTION_IDS.update;
    const actionId = formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId });
    const artifactId = '11111111-1111-4111-8111-111111111111';
    const approvalId = '22222222-2222-4222-8222-222222222222';
    const serverId = 'design-home';
    const accountId = 'design-owner';
    const sessionId = 'design-session';
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const settings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] }, actions: {
        'artifact.update': { approvalRequiredSurfaces: ['plugin'] },
    } });
    const approvals: string[] = [];
    const body = JSON.stringify(emptyWork);
    const host = createActionExecutor({
        ...createUnavailableActionTransportDeps(),
        actionAutomations: createEmptyActionAutomationPort(accountId),
        readActionsSettings: () => settings,
        artifactAction: async ({ actionId: effect }) => {
            if (effect !== 'artifact.get') throw new Error(`Unexpected Artifact effect ${effect}`);
            return { artifact: { artifactId, header: { kind: emptyWork.kind, title: 'Pricing' }, body, revision,
                access: 'owner', ownerAccountId: accountId, publicAudience: 'none',
                storedSizeBytes: body.length, seq: 1, createdAt: 1, updatedAt: 1 } };
        },
        approvalsCreate: async ({ request }) => {
            approvals.push(request.actionId);
            return { artifactId: approvalId };
        },
    });
    const owners = createProductionPluginInvocationServiceOwners({
        actionExecutor: host,
        invokeContributedAction: async () => { throw new Error('Expected only built-in Artifact Actions'); },
    });
    const action = designActions[localId];
    const runtime = createExternalActionRuntime('global', DESIGN_PLUGIN_ID, undefined, undefined, undefined, undefined,
        owners, 'writesRemote', undefined, { executionTarget: 'account', localId, surfaces: ['agent'],
            inputSchema: action.inputSchema, confirmationWhen: action.confirmationWhen, confirmation: action.confirmation,
            runAccount: action.run, readAccountScope: async () => ({ serverId, accountId }) });
    onTestFinished(() => runtime.dispose());
    const bridge = createActionToolExecutorBridge({
        surface: 'agent', prepareContributedToolInputAtExecution: true, getActionsSettings: () => settings,
        executor: { execute: async (id, input, context) => {
            const identity = parseQualifiedPluginActionId(id);
            if (!identity) throw new Error('Expected the Agent to invoke a contributed Action');
            const approvalContext: ActionExecutorContext = {
                ...context, runtimeAccountId: accountId, serverId, serverIdentityId: serverId,
                actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
            };
            const attempt = await executeContributedAction({
                runtimeRegistry: runtime, actionId: buildQualifiedPluginContributionKey(identity), input, actionsSettings: settings, approvalContext,
                context: { surface: 'agent', invocationSurface: 'agent', defaultSessionId: sessionId },
            });
            if (!attempt.matched) throw new Error('Design Action missing from the fixture');
            return attempt.result;
        } },
    });
    const invoke = (edit: { title: string } | { projectKey: string }) => dispatchBuiltInHappierTool({
        toolName: 'action_execute', sessionId, surface: 'agent', pluginToolCatalog: [], getActionsSettings: () => settings,
        args: { actionId, input: { ref: { serverId, artifactId }, expectedRevision: revision, ...edit } },
        deps: { changeTitle: async () => { throw new Error('Unexpected Session title change'); },
            executeActionByToolName: bridge.executeActionByToolName },
    });
    const approvalRequired = {
        ok: false, errorCode: 'design_artifact_approval_required',
        data: { details: { kind: 'approval_request_created', artifactId: approvalId, actionId: 'artifact.update' } },
    };
    expect(await invoke({ title: 'New pricing' })).toMatchObject(approvalRequired);
    expect(await invoke({ projectKey: 'next-project' })).toMatchObject(approvalRequired);
    expect(approvals).toEqual(['artifact.update', 'artifact.update']);
});
