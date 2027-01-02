import { fileURLToPath } from 'node:url';
import { expect, it, onTestFinished } from 'vitest';

import { ActionExecuteResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import type { BoundApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { changeSessionApprovalConsentV1 } from '@happier-dev/protocol/actions/sessionApprovalConsentPolicyV1';
import { loadSessionApprovalConsentsV1, type SessionApprovalConsentsStoreV1 } from '@happier-dev/protocol/actions/sessionApprovalConsentsV1';
import { createTargetActionApprovalDecision } from '@happier-dev/protocol/actions/targetActionApprovalDecision';
import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { admitTargetActionApprovalTransition } from '@happier-dev/protocol/approvals/targetActionApprovalRequestTransition';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type { PluginAccountActionHandler } from '@happier-dev/plugin-sdk/actions';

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

function readDesignActionDeclaration(localId: string) {
    const bundled = readBundledPluginManifest({ manifestRelativePath: 'assets/bundled-plugin-manifests/design.json' },
        fileURLToPath(new URL('../../../../../', import.meta.url)));
    const admitted = ingestCanonicalPluginManifest(bundled, { manifestAuthority: 'bundled_first_party', purpose: 'admission',
        sourceProvenance: 'localSource' });
    if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
    const declaration = admitted.manifest.contributes.actions?.find(action => action.id === localId);
    if (!declaration) throw new Error(`The bundled Design Action ${localId} is missing`);
    return declaration;
}

function designCreateApprovalFixture(options: {
    pluginId?: string;
    childChoice?: 'ask' | 'never';
    teamChoice?: 'ask' | 'never';
    run?: PluginAccountActionHandler;
} = {}) {
    const pluginId = options.pluginId ?? DESIGN_PLUGIN_ID;
    const localId = DESIGN_ACTION_IDS.create;
    const actionId = formatQualifiedPluginActionId({ pluginId, localId });
    const serverId = 'design-home';
    const sessionId = 'design-session';
    const requester = 'design-requester';
    const installedAccount = 'machine-account';
    const childAskId = '22222222-2222-4222-8222-222222222222';
    const parentAskId = '33333333-3333-4333-8333-333333333333';
    const choice = (mode: 'ask' | 'never') => mode === 'ask'
        ? { approvalRequiredSurfaces: ['plugin' as const] } : { enabled: false };
    const settings = normalizeActionsSettingsV1({ v: 1, actions: {
        ...(options.childChoice ? { 'artifact.create': choice(options.childChoice) } : {}),
    } });
    const profile: BoundApprovalProfileV1 = {
        resolution: { status: 'available', requestedId: 'team-policy' },
        profile: { id: 'team-policy', name: 'Team policy', actions: {
            ...(options.teamChoice ? { 'artifact.create': choice(options.teamChoice) } : {}),
        } },
    };
    const created: unknown[] = [];
    const asked: ApprovalRequest[] = [];
    const history: unknown[] = [];
    const host = createActionExecutor({
        ...createUnavailableActionTransportDeps(),
        actionAutomations: createEmptyActionAutomationPort(requester),
        readActionsSettings: () => settings,
        readApprovalProfile: async id => {
            if (id !== profile.profile?.id) throw new Error(`Unexpected approval profile ${id}`);
            return profile;
        },
        artifactAction: async ({ actionId: effect, input, context }) => {
            if (effect !== 'artifact.create') throw new Error(`Unexpected Artifact effect ${effect}`);
            const artifact = ArtifactActionInputSchemasV1[effect].parse(input);
            const artifactId = artifact.artifactId ?? '11111111-1111-4111-8111-111111111111';
            const bytes = 'uploadHandle' in artifact
                ? await context.artifactBinaryTransfer?.consume?.({ artifactId, uploadHandle: artifact.uploadHandle }) : undefined;
            if ('uploadHandle' in artifact && !bytes) throw new Error('Design upload reader unavailable');
            created.push({ input: artifact, requester: context.runtimeAccountId, binary: Boolean(bytes) });
            return { artifactId, revision: { headerVersion: 1, bodyVersion: 1 } };
        },
        approvalsCreate: async ({ request }) => { asked.push(request); return { artifactId: childAskId }; },
    });
    const owners = createProductionPluginInvocationServiceOwners({
        actionExecutor: host,
        invokeContributedAction: async () => { throw new Error('Expected only built-in Artifact Actions'); },
    });
    const action = designActions[localId];
    const declaration = readDesignActionDeclaration(localId);
    const runtime = createExternalActionRuntime('global', pluginId, undefined, undefined, undefined, undefined,
        owners, 'writesRemote', undefined, { executionTarget: 'account', localId, surfaces: ['agent', 'cli'],
            inputSchema: declaration.inputSchema, confirmationWhen: declaration.confirmationWhen, confirmation: declaration.confirmation,
            runAccount: options.run ?? action.run, readAccountScope: async () => ({ serverId, accountId: installedAccount }) });
    onTestFinished(() => runtime.dispose());
    let request: TargetActionApprovalRequestV1 | null = null;
    let announceAsk: () => void = () => {};
    const parentAsked = new Promise<void>(resolve => { announceAsk = resolve; });
    const read = async () => request;
    const update = async ({ request: next }: { request: TargetActionApprovalRequestV1 }) => {
        if (!request) throw new Error('Missing approval');
        const transition = admitTargetActionApprovalTransition(request, next);
        if (transition.ok) request = TargetActionApprovalRequestV1Schema.parse(next);
        return transition;
    };
    const requestCurrentIntent = createTargetActionCurrentIntentAdapter({
        read, update,
        create: async next => { request = next; return { artifactId: parentAskId, request: next }; },
        subscribeChanges: () => { announceAsk(); return { dispose() {} }; },
    });
    const decider = createActionExecutor({ ...createUnavailableActionTransportDeps(),
        targetActionApprovalReplay: createTargetActionApprovalDecision({ read, update }) });
    const run = async (input: unknown, admission: boolean | 'typed' = true) => {
        const surface = admission === 'typed' ? 'cli' : 'agent';
        // Let the typed command reach the handler without answering its manifest Ask.
        // The saved choice names Design create only and cannot answer the Artifact Action.
        const actionSettings = admission === 'typed'
            ? normalizeActionsSettingsV1({ ...settings, approvalWaivedSurfaces: {
                ...settings.approvalWaivedSurfaces, [actionId]: ['cli'],
            } }) : settings;
        const abort = new AbortController();
        onTestFinished(() => abort.abort());
        const result = await executeContributedAction({
            runtimeRegistry: runtime, actionId: buildQualifiedPluginContributionKey({ pluginId, localId }),
            input, actionsSettings: actionSettings, requestCurrentIntent,
            approvalContext: {
                surface, authority: surface === 'cli' ? 'present_user' : 'account_automation', runtimeAccountId: requester,
                serverId, serverIdentityId: serverId, defaultSessionId: sessionId, signal: abort.signal,
                actionCaller: surface === 'cli' ? { kind: 'host' } : { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
                ...(admission === true ? { sessionApprovalConsents: { sessionId, rows: [
                    { actionId, audience: 'agent', mode: 'allowed' },
                ] } } : {}),
                ...(options.teamChoice ? { approvalProfileId: 'team-policy', approvalProfile: profile,
                    approvalProfileTeamOrGroupDerived: true } : {}),
                ...(surface === 'agent' ? { actionRequestAttributionV1: { requestRef: 'design-turn',
                    requester: { serverId, accountId: requester }, persona: { serverId, sessionId }, origin: null } } : {}),
                sessionAllowedActionHistory: { sessionId, commit: async (_id, event) => { history.push(event); } },
            },
            context: { surface, invocationSurface: surface, defaultSessionId: sessionId, approvalInputCustody: 'live_only' },
        });
        if (!result.matched) throw new Error('Design Action missing from the fixture');
        return result.result;
    };
    const approve = async (pending: Promise<unknown>) => {
        await Promise.race([parentAsked, pending.then(result => { throw new Error(JSON.stringify(result)); })]);
        expect(request).toMatchObject({ status: 'open', qualifiedActionId: actionId });
        expect(await decider.execute('approval.request.decide', { artifactId: parentAskId, decision: 'approve' },
            { surface: 'cli', authority: 'present_user', runtimeAccountId: requester })).toMatchObject({ ok: true });
    };
    return { run, approve, parentAsked, created, asked, history, actionId, requester };
}

const createDesignInput = { title: 'Pricing', projectKey: 'web', projectSourceId: 'web-source' };

it.each([
    ['text Design', createDesignInput, false],
    ['Design from an image', { ...createDesignInput, images: [{ label: 'Mockup', mime: 'image/png',
        data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6zv8AAAAASUVORK5CYII=' }] }, true],
] as const)('saves one private %s for the Session requester under Always', async (_label, input, binary) => {
    const { run, created, asked, history, requester, actionId } = designCreateApprovalFixture();
    expect(await run(input)).toMatchObject({ ok: true, allowedInSession: true });
    expect(asked).toEqual([]);
    expect(created).toEqual([expect.objectContaining({ requester, binary, input: expect.objectContaining({
        header: { kind: emptyWork.kind, title: 'Pricing' },
        filing: { projectKey: 'web', projectSourceId: 'web-source' },
    }) })]);
    expect(history).toEqual([expect.objectContaining({ type: 'allowed-action', actionId, outcome: 'done' })]);
});

it('answers only the outer question when the person approves a Design create once', async () => {
    const { run, approve, created, asked, history } = designCreateApprovalFixture();
    const pending = run(createDesignInput, false);
    await approve(pending);
    expect(await pending).toMatchObject({ ok: true });
    expect(created).toHaveLength(1);
    expect(asked).toEqual([]);
    expect(history).toEqual([]);
});

const teamDesignInput = { ...createDesignInput, owner: { kind: 'team', teamId: 'requested-team' } };

it('keeps the document approval for a Team-owned Design under Session Always', async () => {
    const { run, created, asked, history } = designCreateApprovalFixture();
    const result = await run(teamDesignInput);
    expect(asked.map(request => request.actionId)).toEqual(['artifact.create']);
    expect(result).toMatchObject({ ok: true, result: { kind: 'approval_request_created', actionId: 'artifact.create' } });
    expect(created).toEqual([]);
    expect(history).toEqual([]);
});

it.each([
    ['a one-time approval', false],
    ['a typed command', 'typed'],
] as const)('saves one Design in the requested Team after %s', async (_label, admission) => {
    const { run, approve, parentAsked, created, asked, history, requester } = designCreateApprovalFixture();
    const pending = run(teamDesignInput, admission);
    if (admission === false) await approve(pending);
    const result = admission === 'typed' ? await Promise.race([pending, parentAsked.then(() => {
        throw new Error('The saved CLI allowance did not admit Design create');
    })]) : await pending;
    expect(result).toMatchObject({ ok: true });
    expect(asked).toEqual([]);
    expect(created).toEqual([expect.objectContaining({ requester, input: expect.objectContaining({
        owner: teamDesignInput.owner,
        filing: { projectKey: 'web', projectSourceId: 'web-source' },
    }) })]);
    expect(history).toEqual([]);
});

const explicitArtifactChoices = [
    ['person Ask', { childChoice: 'ask' }, true],
    ['Team Ask', { teamChoice: 'ask' }, true],
    ['person Never', { childChoice: 'never' }, false],
    ['Team Never', { teamChoice: 'never' }, false],
] as const;

it.each(explicitArtifactChoices.flatMap(([label, options, asks]) => [
    { label, options, asks, admission: 'a one-time approval', always: false },
    { label, options, asks, admission: 'Session Always', always: true },
]))('honors explicit $label on Create document under $admission', async ({ options, asks, always }) => {
    const { run, approve, created, asked, history } = designCreateApprovalFixture(options);
    const pending = run(createDesignInput, always);
    if (!always) await approve(pending);
    const result = await pending;
    if (asks) expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', actionId: 'artifact.create' } });
    else expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'action_disabled' });
    expect(asked.map(request => request.actionId)).toEqual(asks ? ['artifact.create'] : []);
    expect(created).toEqual([]);
    expect(history).toEqual([]);
});

it.each([
    ['second save', {}, true],
    ['different Account owner', { owner: { kind: 'account', accountId: 'somebody-else' } }, false],
    ['unrequested Team', { owner: { kind: 'team', teamId: 'other-team' } }, false],
    ['different Project', { filing: { projectKey: 'other' } }, false],
    ['different Project Source', { filing: { projectKey: 'web', projectSourceId: 'other-source' } }, false],
    ['a publication header', { header: { kind: emptyWork.kind, title: 'Pricing', public: true } }, false],
] as const)('keeps the ordinary Artifact approval for %s', async (_label, override, saveFirst) => {
    const { run, approve, created, asked } = designCreateApprovalFixture({
        run: async (_input, context) => {
            const child = { header: { kind: emptyWork.kind, title: 'Pricing' }, body: JSON.stringify(emptyWork),
                filing: { projectKey: 'web', projectSourceId: 'web-source' } };
            if (saveFirst) {
                const results = await Promise.all([context.services.actions.execute('artifact.create', child),
                    context.services.actions.execute('artifact.create', child)]);
                return results[1];
            }
            return await context.services.actions.execute('artifact.create', { ...child, ...override });
        },
    });
    const pending = run(createDesignInput, false);
    await approve(pending);
    await pending;
    expect(asked.map(request => request.actionId)).toEqual(['artifact.create']);
    expect(created).toHaveLength(saveFirst ? 1 : 0);
});

it('keeps the ordinary Artifact approval when another plugin has a Session Allow', async () => {
    const { run, created, asked } = designCreateApprovalFixture({ pluginId: 'example.design-like' });
    await run(createDesignInput);
    expect(asked.map(request => request.actionId)).toEqual(['artifact.create']);
    expect(created).toEqual([]);
});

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
        isApprovalExecutionOriginCurrent: async ({ origin }) =>
            origin.accountId === accountId && origin.serverId === serverId && origin.sessionId === sessionId,
        artifactAction: async ({ actionId: effect, input }) => {
            if (effect !== 'artifact.create') throw new Error(`Unexpected Artifact effect ${effect}`);
            created.push(ArtifactActionInputSchemasV1[effect].parse(input));
            return { artifactId, revision: { headerVersion: 1, bodyVersion: 1 } };
        },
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
    const action = designActions[localId];
    const declaration = readDesignActionDeclaration(localId);
    const runtime = createExternalActionRuntime('global', DESIGN_PLUGIN_ID, undefined, undefined, undefined, undefined,
        owners, 'writesRemote', undefined, { executionTarget: 'account', localId, surfaces: ['agent'],
            inputSchema: declaration.inputSchema, confirmationWhen: declaration.confirmationWhen, confirmation: declaration.confirmation,
            runAccount: action.run, readAccountScope: async () => ({ serverId, accountId }) });
    onTestFinished(() => runtime.dispose());
    const bridge = createActionToolExecutorBridge({
        surface: 'agent', prepareContributedToolInputAtExecution: true, getActionsSettings: () => settings,
        executor: { execute: async (_id, input, context) => {
            const approvalContext: ActionExecutorContext = {
                ...context, runtimeAccountId: accountId, serverId, serverIdentityId: serverId,
                actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
            };
            const attempt = await executeContributedAction({
                runtimeRegistry: runtime, actionId: buildQualifiedPluginContributionKey({ pluginId: DESIGN_PLUGIN_ID, localId }),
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
    expect(approved, JSON.stringify(approved)).toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(await approve()).toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(created).toEqual([expect.objectContaining({ header: { kind: emptyWork.kind, title: 'Pricing' } })]);
});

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
    const declaration = readDesignActionDeclaration(localId);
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
    const pending = {
        ok: true, result: { kind: 'approval_request_created', artifactId: approvalId, actionId: 'artifact.update' },
    };
    expect(await invoke({ title: 'New pricing' })).toMatchObject(pending);
    expect(await invoke({ projectKey: 'next-project' })).toMatchObject(pending);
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
    const declaration = readDesignActionDeclaration(localId);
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
