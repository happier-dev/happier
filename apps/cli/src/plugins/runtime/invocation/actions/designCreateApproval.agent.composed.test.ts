import { fileURLToPath } from 'node:url';
import { expect, it, onTestFinished } from 'vitest';

import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { dispatchBuiltInHappierTool } from '@/agent/tools/happierTools/dispatchBuiltInHappierTool';
import { ingestCanonicalPluginManifest } from '@/plugins/manifest/ingest';
import { readBundledPluginManifest } from '@/plugins/projection/registry/builtIn/manifestFile';
import { createExternalActionRuntime } from '@/daemon/externalActions/externalActionRuntime.testkit';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';

import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '../../../../../../../packages/plugins/design/src/actions/designActionIds';
import { designActions, emptyWork } from '../../../../../../../packages/plugins/design/src/actions/designActions';
import { createProductionPluginInvocationServiceOwners } from '../services/production';
import { executeContributedAction } from './executeContributedAction';

it('returns a pending Design create and creates exactly one Design on approval', async () => {
    const localId = DESIGN_ACTION_IDS.create;
    const actionId = formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId });
    const approvalId = '22222222-2222-4222-8222-222222222222';
    const artifactId = '11111111-1111-4111-8111-111111111111';
    const serverId = 'design-home';
    const accountId = 'design-owner';
    const sessionId = 'design-session';
    const settings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] }, actions: {
        'artifact.create': { approvalRequiredSurfaces: ['plugin'] },
    } });
    let approval: ApprovalRequest | undefined;
    const created: unknown[] = [];
    const host = createActionExecutor({
        ...createUnavailableActionTransportDeps(),
        actionAutomations: createEmptyActionAutomationPort(accountId),
        readActionsSettings: () => settings,
        artifactAction: async ({ actionId: effect, input }) => {
            if (effect !== 'artifact.create') throw new Error(`Unexpected Artifact effect ${effect}`);
            created.push(ArtifactActionInputSchemasV1[effect].parse(input));
            return { artifactId, revision: { headerVersion: 1, bodyVersion: 1 } };
        },
        isApprovalExecutionOriginCurrent: async () => true,
        approvalsCreate: async ({ request }) => {
            approval = request;
            return { artifactId: approvalId };
        },
        approvalsGet: async () => approval ?? null,
        approvalsUpdate: async ({ request }) => {
            approval = request;
            return { ok: true };
        },
    });
    const owners = createProductionPluginInvocationServiceOwners({
        actionExecutor: host,
        invokeContributedAction: async () => { throw new Error('Expected only built-in Artifact Actions'); },
    });
    const bundled = readBundledPluginManifest({ manifestRelativePath: 'assets/bundled-plugin-manifests/design.json' },
        fileURLToPath(new URL('../../../../../', import.meta.url)));
    const admitted = ingestCanonicalPluginManifest(bundled, { manifestAuthority: 'bundled_first_party', sourceProvenance: 'localSource', purpose: 'admission' });
    if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
    const declaration = admitted.manifest.contributes.actions?.find(action => action.id === localId);
    if (!declaration) throw new Error('The bundled Design create is missing');
    const action = designActions[localId];
    const runtime = createExternalActionRuntime('global', DESIGN_PLUGIN_ID, undefined, undefined, undefined, undefined,
        owners, 'writesRemote', undefined, { executionTarget: 'account', localId, surfaces: ['agent'],
            inputSchema: declaration.inputSchema, confirmationWhen: declaration.confirmationWhen, confirmation: declaration.confirmation,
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
                runtimeRegistry: runtime, actionId: buildQualifiedPluginContributionKey(identity),
                input, actionsSettings: settings, approvalContext,
                context: { surface: 'agent', invocationSurface: 'agent', defaultSessionId: sessionId },
            });
            if (!attempt.matched) throw new Error('Design Action missing from the fixture');
            return attempt.result;
        } },
    });
    const result = await dispatchBuiltInHappierTool({
        toolName: 'action_execute', sessionId, surface: 'agent', pluginToolCatalog: [], getActionsSettings: () => settings,
        args: { actionId, input: { title: 'Pricing' } },
        deps: { changeTitle: async () => { throw new Error('Unexpected Session title change'); },
            executeActionByToolName: bridge.executeActionByToolName },
    });
    expect(approval).toMatchObject({ status: 'open', actionId: 'artifact.create' });
    expect(result, JSON.stringify(result)).toMatchObject({
        ok: true, result: { kind: 'approval_request_created', artifactId: approvalId, actionId: 'artifact.create' },
    });
    expect(created).toHaveLength(0);
    const approve = () => host.execute('approval.request.decide', { artifactId: approvalId, decision: 'approve' },
        { surface: 'cli', authority: 'present_user', runtimeAccountId: accountId, serverId, serverIdentityId: serverId });
    const approved = await approve();
    expect(approved, JSON.stringify(approved)).toMatchObject({
        ok: true, result: { status: 'executed', execution: { ok: true } },
    });
    const replay = await approve();
    expect(replay, JSON.stringify(replay)).toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(created).toEqual([expect.objectContaining({ header: { kind: emptyWork.kind, title: 'Pricing' } })]);
});
