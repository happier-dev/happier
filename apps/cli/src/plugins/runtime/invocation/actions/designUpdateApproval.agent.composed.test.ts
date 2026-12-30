import { fileURLToPath } from 'node:url';
import { expect, it, onTestFinished } from 'vitest';

import { ActionExecuteResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import type { BoundApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { changeSessionApprovalConsentV1 } from '@happier-dev/protocol/actions/sessionApprovalConsentPolicyV1';
import { loadSessionApprovalConsentsV1, type SessionApprovalConsentsStoreV1 } from '@happier-dev/protocol/actions/sessionApprovalConsentsV1';
import { createTargetActionApprovalDecision } from '@happier-dev/protocol/actions/targetActionApprovalDecision';
import { TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { admitTargetActionApprovalTransition } from '@happier-dev/protocol/approvals/targetActionApprovalRequestTransition';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { readBundledPluginManifest } from '@/plugins/projection/registry/builtIn/manifestFile';
import { ingestCanonicalPluginManifest } from '@/plugins/manifest/ingest';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { dispatchBuiltInHappierTool } from '@/agent/tools/happierTools/dispatchBuiltInHappierTool';
import { createExternalActionRuntime } from '@/daemon/externalActions/externalActionRuntime.testkit';
import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';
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
    expect(await invoke({ projectKey: 'next-project' })).toMatchObject({
        ok: true, result: approvalRequired.data.details,
    });
    expect(approvals).toEqual(['artifact.update', 'artifact.update']);
});

it('reuses an approved Design edit only for the declared Artifact in the asking Session', async () => {
    const localId = DESIGN_ACTION_IDS.update;
    const actionId = formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId });
    const artifactId = '11111111-1111-4111-8111-111111111111';
    const anotherDesign = '33333333-3333-4333-8333-333333333333';
    const approvalId = '22222222-2222-4222-8222-222222222222';
    const serverId = 'design-home';
    const accountId = 'design-owner';
    const sessionId = 'design-session';
    let headerVersion = 1;
    const body = JSON.stringify(emptyWork);
    const settings = normalizeActionsSettingsV1({ v: 1, actions: {
        [actionId]: { approvalRequiredSurfaces: ['agent'] },
    } });
    const written: string[] = [];
    const host = createActionExecutor({
        ...createUnavailableActionTransportDeps(),
        actionAutomations: createEmptyActionAutomationPort(accountId),
        readActionsSettings: () => settings,
        artifactAction: async ({ actionId: effect, input }) => {
            if (effect === 'artifact.update') {
                const { artifactId } = ArtifactActionInputSchemasV1[effect].parse(input);
                written.push(artifactId);
                headerVersion++;
                return { artifactId, revision: { headerVersion, bodyVersion: 1 } };
            }
            if (effect !== 'artifact.get') throw new Error(`Unexpected Artifact effect ${effect}`);
            const { artifactId } = ArtifactActionInputSchemasV1[effect].parse(input);
            return { artifact: { artifactId, header: { kind: emptyWork.kind, title: 'Pricing' }, body,
                revision: { headerVersion, bodyVersion: 1 }, access: 'owner', ownerAccountId: accountId, publicAudience: 'none',
                storedSizeBytes: body.length, seq: 1, createdAt: 1, updatedAt: 1 } };
        },
    });
    const owners = createProductionPluginInvocationServiceOwners({
        actionExecutor: host,
        invokeContributedAction: async () => { throw new Error('Expected only built-in Artifact Actions'); },
    });
    const bundled = readBundledPluginManifest({ manifestRelativePath: 'assets/bundled-plugin-manifests/design.json' },
        fileURLToPath(new URL('../../../../../', import.meta.url)));
    const admitted = ingestCanonicalPluginManifest(bundled, { manifestAuthority: 'bundled_first_party', purpose: 'admission' });
    if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
    const declaration = admitted.manifest.contributes.actions?.find(action => action.id === localId);
    if (!declaration) throw new Error('The bundled Design edit is missing');
    const action = designActions[localId];
    const runtime = createExternalActionRuntime('global', DESIGN_PLUGIN_ID, undefined, undefined, undefined, undefined,
        owners, 'writesRemote', undefined, { executionTarget: 'account', localId, surfaces: ['agent'],
            inputSchema: declaration.inputSchema, confirmationWhen: declaration.confirmationWhen, confirmation: declaration.confirmation,
            approvalScope: declaration.approvalScope, runAccount: action.run, readAccountScope: async () => ({ serverId, accountId }) });
    onTestFinished(() => runtime.dispose());

    let request: TargetActionApprovalRequestV1 | null = null;
    let asked: (() => void) | undefined;
    const read = async () => request;
    const update = async ({ request: next }: { request: TargetActionApprovalRequestV1 }) => {
        if (!request) throw new Error('Missing approval');
        const transition = admitTargetActionApprovalTransition(request, next);
        if (transition.ok) request = TargetActionApprovalRequestV1Schema.parse(next);
        return transition;
    };
    const requestCurrentIntent = createTargetActionCurrentIntentAdapter({ read, update,
        create: async next => { request = next; return { artifactId: approvalId, request: next }; },
        subscribeChanges: () => { asked?.(); return { dispose() {} }; },
    });
    const decider = createActionExecutor({ ...createUnavailableActionTransportDeps(),
        targetActionApprovalReplay: createTargetActionApprovalDecision({ read, update }) });
    const decide = (decision: 'approve' | 'reject') => decider.execute('approval.request.decide',
        { artifactId: approvalId, decision }, { surface: 'cli', authority: 'present_user', runtimeAccountId: accountId });
    let row: Awaited<ReturnType<SessionApprovalConsentsStoreV1['list']>>['items'][number] | undefined;
    const consentStore: SessionApprovalConsentsStoreV1 = {
        list: async () => ({ items: row ? [row] : [] }),
        create: async ({ header, body }) => {
            const revision = { headerVersion: 1, bodyVersion: 1 };
            row = { artifactId: 'session-consent', header, body, revision, ownerAccountId: accountId };
            return { artifactId: row.artifactId, revision };
        },
        update: async () => { throw new Error('Unexpected consent update'); },
    };
    const teamProfile: BoundApprovalProfileV1 = {
        resolution: { status: 'available', requestedId: 'team-ask' },
        profile: { id: 'team-ask', name: 'Team Ask', actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } },
    };
    const lifetime = new AbortController();
    onTestFinished(() => lifetime.abort());
    const invoke = (options: { id?: string; home?: string; session?: string; teamAsk?: boolean; requester?: string } = {}) => {
        const session = options.session ?? sessionId;
        const requester = options.requester ?? accountId;
        const bridge = createActionToolExecutorBridge({
            surface: 'agent', prepareContributedToolInputAtExecution: true, getActionsSettings: () => settings,
            executor: { execute: async (id, input, context) => {
                const identity = parseQualifiedPluginActionId(id);
                if (!identity) throw new Error('Expected a contributed Action');
                const approvalContext: ActionExecutorContext = {
                    ...context, authority: 'account_automation', runtimeAccountId: requester,
                    serverId, serverIdentityId: serverId,
                    defaultSessionId: session, signal: lifetime.signal,
                    actionCaller: { kind: 'session', sessionId: session, starterDepth: 0, turnDepth: 0 },
                    sessionApprovalConsents: requester === accountId ? await loadSessionApprovalConsentsV1(consentStore, session) : null,
                    ...(options.teamAsk ? { approvalProfileId: 'team-ask', approvalProfile: teamProfile,
                        approvalProfileTeamOrGroupDerived: true } : {}),
                };
                const attempt = await executeContributedAction({
                    runtimeRegistry: runtime, actionId: buildQualifiedPluginContributionKey(identity), input, actionsSettings: settings,
                    approvalContext, context: { surface: 'agent', invocationSurface: 'agent', defaultSessionId: session, approvalInputCustody: 'live_only' },
                    requestCurrentIntent,
                });
                if (!attempt.matched) throw new Error('Design Action missing from the fixture');
                return attempt.result;
            } },
        });
        return dispatchBuiltInHappierTool({ toolName: 'action_execute', sessionId: session, surface: 'agent',
            pluginToolCatalog: [], getActionsSettings: () => settings,
            args: { actionId, input: { ref: { serverId: options.home ?? serverId, artifactId: options.id ?? artifactId },
                expectedRevision: { headerVersion, bodyVersion: 1 }, projectKey: 'next-project' } },
            deps: { changeTitle: async () => { throw new Error('Unexpected Session title change'); },
                executeActionByToolName: bridge.executeActionByToolName } });
    };
    const untilAsked = async (options?: Parameters<typeof invoke>[0]) => {
        request = null;
        const registered = new Promise<void>(resolve => { asked = resolve; });
        const pending = invoke(options);
        await Promise.race([registered, pending.then(result => { throw new Error(JSON.stringify(result)); })]);
        return { pending, opened: TargetActionApprovalRequestV1Schema.parse(request) };
    };

    const { pending, opened } = await untilAsked();
    expect(opened).toMatchObject({ status: 'open', artifactApprovalScope: { kind: 'artifact', artifactId } });
    expect(await decide('approve')).toMatchObject({ ok: true });
    const approvedByPerson = await pending;
    expect(approvedByPerson).toMatchObject({ ok: true });
    expect(approvedByPerson).not.toHaveProperty('allowedInSession');
    expect(await changeSessionApprovalConsentV1(consentStore, { sessionId, actionId: opened.qualifiedActionId,
        audience: 'agent', mode: 'allowed' })).toMatchObject({ ok: true });
    const sessionAllowed = await invoke();
    const retainedResult = JSON.stringify(sessionAllowed);
    expect(ActionExecuteResultSchema.parse(JSON.parse(retainedResult))).toMatchObject({ ok: true, allowedInSession: true });
    expect(ActionExecuteResultSchema.parse(JSON.parse(JSON.stringify(approvedByPerson)))).not.toHaveProperty('allowedInSession');
    expect(await invoke({ id: anotherDesign })).toMatchObject({ ok: true, allowedInSession: true });
    expect(written).toEqual([artifactId, artifactId, anotherDesign]);
    for (const options of [{ session: 'other-session' }, { requester: 'another-account' }, { teamAsk: true }]) {
        const stillAsks = await untilAsked(options);
        expect(await decide('reject')).toMatchObject({ ok: true });
        expect(await stillAsks.pending).toMatchObject({ ok: false });
    }
    row = undefined;
    written.length = 1;

    const { artifactApprovalScope } = opened;
    if (!artifactApprovalScope) throw new Error('The approval did not offer “On this Design”');
    expect(await changeSessionApprovalConsentV1(consentStore, { sessionId, actionId: opened.qualifiedActionId,
        audience: 'agent', scope: artifactApprovalScope, mode: 'allowed' })).toMatchObject({ ok: true });

    expect(await invoke()).toMatchObject({ ok: true, allowedInSession: true });
    expect(written).toEqual([artifactId, artifactId]);
    for (const options of [{ id: anotherDesign }, { session: 'other-session' }, { requester: 'another-account' },
        { teamAsk: true }, { home: 'other-home' }]) {
        const askedAgain = await untilAsked(options);
        if ('home' in options) expect(askedAgain.opened).not.toHaveProperty('artifactApprovalScope');
        expect(await decide('reject')).toMatchObject({ ok: true });
        expect(await askedAgain.pending).toMatchObject({ ok: false });
    }
    expect(written).toEqual([artifactId, artifactId]);
});
