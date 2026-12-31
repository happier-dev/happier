import { expect, it, vi } from 'vitest';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { SESSION_RUNTIME_REFRESH_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { confirmOwnUiRefusal, executeMachineActionAtDaemon, isUiMachineOwnedAdmissionAction } from './executeMachineActionAtDaemon';

const context: ActionExecutorContext = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } };
const reviewDigest = 'M'.repeat(43);
const refused = (actionArgs: unknown): ActionExecuteResult => ({ ok: false,
    errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required',
    details: { reviewDigest, review: { actionArgs, preview: { summary: 'Review the prepared effect' } } } });

it('uses signed Machine admission for an exact Connected Account restart and preserves its typed refusal', async () => {
    const actionId = SESSION_RUNTIME_REFRESH_ACTION_ID_V1;
    const purpose = { consumer: { pluginId: 'provider.test', localId: 'gateway' }, purpose: 'inference' };
    const connectedAccountModel = {
        modelRef: { source: 'connected_account', purpose, endpointTemplateId: 'messages',
            agentTargetKey: 'agent:happier.agent.claude/claude', modelId: 'anthropic/claude-sonnet' },
        binding: { purpose, target: { kind: 'group',
            service: { pluginId: 'account.test', localId: 'subscription' }, groupId: 'beta' } },
    };
    const previous = { sessionId: 'session', machineId: 'owner-machine', mode: 'force_current_cli' };
    const exact = { ...previous, connectedAccountModel };
    expect(isUiMachineOwnedAdmissionAction(actionId, previous)).toBe(false);
    expect(isUiMachineOwnedAdmissionAction(actionId, { ...exact, mode: 'if_stale' })).toBe(false);
    const refusal = { ok: false, errorCode: 'provider_binding_not_current', error: 'provider_binding_not_current' } as const;
    const reply = isUiMachineOwnedAdmissionAction(actionId, exact)
        ? await executeMachineActionAtDaemon(actionId, exact, context, async input => {
            expect(input).toEqual(exact);
            return refusal;
        })
        : { ok: false, errorCode: 'legacy_machine_rpc' };
    expect(reply).toEqual(refusal);
});

it('returns the Session message receipt from the Machine when the reply contains an added field', async () => {
    const input = { sessionId: 'session', message: 'Continue', reply: 'wait', localId: 'first-input' };
    const receipt = { status: 'replied', localId: 'first-input', outcome: { kind: 'answer', text: 'Ready' } };
    expect(await executeMachineActionAtDaemon('session.message.send', input, context, async () => ({
        ...receipt, outcome: { ...receipt.outcome, format: 'plain' },
    }))).toEqual({ ok: true, result: receipt });

    const refusal = { status: 'rejected', code: 'session_input_cancelled' };
    expect(await executeMachineActionAtDaemon('session.message.send', input, context, async () => ({
        ...refusal, displayHint: 'cancelled',
    }))).toEqual({ ok: true, result: refusal });
});

it.each([
    { status: 'accepted', localId: 'waiting-input',
        startFailure: { kind: 'launch_error', code: 'intent_changed', message: 'Session could not start.' } },
    { status: 'outcomeUnknown', localId: 'waiting-input', code: 'session_input_pending',
        settlementResult: { status: 'failed', localId: 'waiting-input', code: 'session_input_turn_failed' } },
])('keeps the fuller $status Session message reply when the Machine adds an answer field', async receipt => {
    const input = { sessionId: 'session', message: 'Continue', reply: 'wait', localId: receipt.localId };
    expect(await executeMachineActionAtDaemon('session.message.send', input, context, async () => ({
        ...receipt, displayHint: 'follow-up',
    }))).toEqual({ ok: true, result: receipt });
});

it('returns the exact Environment creation repair issues before dispatching the Machine Action', async () => {
    const execute = vi.fn();
    const result = await executeMachineActionAtDaemon('deployments.environments.create', {
        serverId: 'home', requestKey: 'create-preview', protection: 'nonProduction', purpose: 'preview',
        deployerMode: 'managers', name: 'private-preview-title',
    }, context, execute);
    expect(result).toMatchObject({ ok: false, errorCode: 'invalid_parameters', details: { issues: [
        { path: [], message: 'Select an existing or reviewed new Project.' },
        { path: [], message: 'A preview or its named companion derives from one template and existing Source.' },
        { path: [], message: 'Create selects an authored definition or an exact source copy.' },
    ] } });
    expect(JSON.stringify(result)).not.toContain('private-preview-title');
    expect(execute).not.toHaveBeenCalled();
});

it('keeps approval creation on the originating account executor', () => {
    expect(isUiMachineOwnedAdmissionAction('approval.request.create', {
        actionId: 'session.spawn_new', actionArgs: {}, summary: 'Create a Session', createdBy: 'voice',
    })).toBe(false);
    expect(isUiMachineOwnedAdmissionAction('session.spawn_new', {})).toBe(true);
});

it('sends a saved health alert Test to the computer that sends the alerts', () => {
    // Only that computer can review the saved destination and send to it.
    expect(isUiMachineOwnedAdmissionAction('notifications.test', { serverId: 'home', machineId: 'controller',
        sourceInstanceId: 'saved-check', channelId: 'saved-channel', channelIndex: 0, expectedSourceRevision: 'revision' })).toBe(true);
});

const workflow = 'repo:.happier/workflows/checks.yaml';
const definitionId = 'saved-checks';
const definition = { blocks: [{ id: 'check' }] };
const checkout = { machineId: 'repository-machine', directory: '/repository', workspaceRefId: 'checkout' };
const repositoryContext = { ...context, serverId: 'home',
    externalActionTarget: { kind: 'machine', machineId: checkout.machineId, project: checkout } } as const;

it.each([
    { actionId: 'workflow.definition.list', repo: { includeRepo: true }, account: {} },
    { actionId: 'workflow.definition.list', repo: { repositoryOnly: true }, account: {} },
    { actionId: 'workflow.definition.get', repo: { workflow }, account: { definitionId } },
    { actionId: 'workflow.definition.update', repo: { workflow, expectedHash: 'a'.repeat(64), yaml: 'version: 1' },
        account: { definitionId, expectedRevision: { headerVersion: 1, bodyVersion: 1 }, definition, metadata: { title: 'Checks' } } },
    { actionId: 'workflow.validate', repo: { workflow }, account: { definition } },
] as const)('uses the checkout daemon only for repository operands of $actionId', ({ actionId, repo, account }) => {
    const spec = getActionSpec(actionId);
    const savedInput = spec.inputSchema.parse(account);
    const repositoryInput = spec.inputSchema.parse(repo);
    expect(isUiMachineOwnedAdmissionAction(actionId, savedInput)).toBe(false);
    expect(spec.machineRuntimeDemandForInput?.(savedInput, repositoryContext) ?? null).toBeNull();
    expect(isUiMachineOwnedAdmissionAction(actionId, repositoryInput)).toBe(true);
    expect(spec.machineRuntimeDemandForInput?.(repositoryInput, repositoryContext)).toEqual({
        target: repositoryContext.externalActionTarget, serverId: repositoryContext.serverId,
    });
});

it.each([false, true])('executes only the candidate reviewed for a first Deploy of a saved Compose Environment (intent changed: %s)', async changed => {
    const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
    const { computeActionReviewDigestV1 } = await import('@happier-dev/protocol/actions/decisionAuthority');
    const { DeploymentDeployInputV1Schema } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
    const { createDeploymentCandidatePublicationV1 } = await import('@happier-dev/protocol/deployments/deploymentCandidatePublicationV1');
    const { bindPresentUserActionConfirmation } = await import('./presentUserConfirmation');
    const actionId = 'deployments.deploy';
    // Environment detail's Deploy button supplies only the Environment and target; the Action adds Home.
    const input = { serverId: 'home', environmentId: 'environment', targetLinkId: 'target' };
    const candidateFor = (requestId: string) => {
        const publication = createDeploymentCandidatePublicationV1({
            actionId, accountId: 'owner', serverIdentityId: input.serverId, environmentId: input.environmentId,
            requestId, requestEnvelopeDigest: `signed-envelope-${requestId}`, source: { id: 'source', revision: 1 },
        });
        return DeploymentDeployInputV1Schema.parse({ ...input, expectedRevision: 1, expectedTargetLinkRevision: 1,
            requestKey: `generated-key-${requestId}`, contentArtifactId: publication.contentArtifactId,
            contentHeaderVersion: 1, contentBodyVersion: 3 });
    };
    const receivingContext: ActionExecutorContext = { ...context, serverId: 'home', runtimeAccountId: 'owner',
        actionRequestId: 'original-press', interactivePresentation: 'unavailable' };
    const deploymentBoundary = { ok: false, errorCode: 'deployment_boundary_observed', error: 'deployment_boundary_observed' } as const;
    const effectInputs: unknown[] = [];
    const preview = { kind: 'ownServer', services: ['web'] };
    const executor = createActionExecutor({
        // Stand in for the daemon's artifact I/O. Compact input authors a candidate for this
        // signed request. Prepared input opens the existing reviewed artifact at its pinned versions.
        prepareDeploymentAction: async ({ input: operands, context: invocation }) => {
            if ('contentArtifactId' in operands) return { input: operands, preview };
            if (!invocation.actionRequestId) throw new Error('Expected a signed request identity');
            return { input: candidateFor(invocation.actionRequestId), preview };
        },
        resolveEnvironmentApprovalScope: async () => ({ scope: { kind: 'environment', environmentId: input.environmentId } }),
        deploymentAction: async (_actionId, operands) => {
            effectInputs.push(operands);
            return deploymentBoundary;
        },
    } satisfies Partial<ActionExecutorDeps> as ActionExecutorDeps);
    const confirm = vi.fn(async () => true);
    const received: ActionExecuteResult[] = [];
    const result = await executeMachineActionAtDaemon(actionId, input, context, async (operands, digest, reviewedInput) => {
        const submitted = changed && digest ? { ...input, onFailure: 'keepPartial' } : operands;
        const invocation = digest === undefined ? receivingContext : bindPresentUserActionConfirmation(actionId, submitted,
            { ...receivingContext, actionRequestId: 'confirmed-press' }, digest, reviewedInput);
        const reply = await executor.execute(actionId, submitted, invocation);
        received.push(reply);
        return reply;
    }, confirm);
    const candidate = candidateFor('original-press');
    const shownPreview = expect.objectContaining({ actionArgs: candidate, deploymentRolloutSemanticInput: input });
    expect(received[0]).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required', details: {
        review: { actionArgs: candidate, preview: shownPreview }, reviewDigest: expect.any(String),
    } });
    expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ actionId, preview: shownPreview }));

    // Diagnose the loop without accepting the second refusal as the expected outcome.
    if (!result.ok && result.errorCode === 'action_interactive_review_required') {
        const first = received[0];
        if (first.ok) throw new Error('Expected a carried review');
        const firstDigest = (first.details as { reviewDigest: string }).reviewDigest;
        const second = result.details as { reviewDigest: string; review: Parameters<typeof computeActionReviewDigestV1>[1] };
        expect(second.reviewDigest).toBe(computeActionReviewDigestV1(actionId, second.review));
        expect(second.reviewDigest).not.toBe(firstDigest);
    }
    expect({ result: result.ok ? 'ok' : result.errorCode, effectInputs }).toEqual({
        result: changed ? 'action_interactive_review_required' : deploymentBoundary.errorCode,
        effectInputs: changed ? [] : [candidate],
    });
});

it.each([
    { target: 'own-server', changed: false }, { target: 'own-server', changed: true },
    { target: 'platform', changed: false }, { target: 'platform', changed: true },
    { target: 'own-server', changed: false, preview: true },
])('continues the $target Teardown Ask (volume preview: $preview, changed target revision: $changed)', async ({ target, changed, preview }) => {
    const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
    const { bindPresentUserActionConfirmation } = await import('./presentUserConfirmation');
    const { DEPLOYMENT_TEARDOWN_ACTION_ID_V1: actionId } = await import('@happier-dev/protocol/deployments/deploymentActionIdsV1');
    const { createDeploymentCandidatePublicationV1, projectDeploymentReviewedCandidateV1 } = await import('@happier-dev/protocol/deployments/deploymentCandidatePublicationV1');
    const { ExternalActionExecutionAuthorizationV1Schema } = await import('@happier-dev/protocol/actions/externalActionApi');
    const { createActionAutomationPortV1 } = await import('@happier-dev/protocol/actions/executor/actionAutomationAdmission');
    const { ActionsSettingsV1Schema } = await import('@happier-dev/protocol/actions/actionSettings');
    const volumes = [{ name: 'preview-postgres', machineId: 'controller' }];
    const input = { serverId: 'home', environmentId: 'environment', targetLinkId: target, reason: 'manual' as const,
        ...(preview ? { mode: 'preview' as const } : target === 'own-server'
            ? { volumes: volumes.map(volume => ({ ...volume, disposition: 'keep' as const })), removeEnvironment: true as const }
            : {}) };
    expect(isUiMachineOwnedAdmissionAction(actionId, input)).toBe(true);
    expect(isUiMachineOwnedAdmissionAction(actionId, { ...input, detachKeepRunning: true })).toBe(false);
    const reviewFacts = { summary: 'Remove the selected target', target, revision: 1 };
    const origin = { ...context, serverId: input.serverId, runtimeAccountId: 'owner', interactivePresentation: 'unavailable' as const,
        externalActionTarget: { kind: 'machine' as const, machineId: 'controller' }, actionsSettings: ActionsSettingsV1Schema.parse({
            v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['ui'] } },
        }) };
    const publication = createDeploymentCandidatePublicationV1({ ...input, actionId, accountId: 'owner', serverIdentityId: input.serverId,
        requestId: 'unconfirmed', requestEnvelopeDigest: 'A'.repeat(43), source: { id: 'source', revision: 1 } });
    const candidate = { ...input, expectedRevision: 1, expectedTargetLinkRevision: 1, requestKey: 'original-key',
        contentArtifactId: publication.contentArtifactId, contentHeaderVersion: 1, contentBodyVersion: 3 };
    const effects: unknown[] = [];
    let publications = 0;
    const executor = createActionExecutor({
        actionAutomations: createActionAutomationPortV1({ accountId: 'owner', seed: async () => ({ v: 1, rows: [] }), settle: async () => [] }),
        resolveEnvironmentApprovalScope: async () => ({ scope: { kind: 'environment', environmentId: input.environmentId } }),
        // The native Artifact boundary can publish on the first press and open an exact Home-authorized candidate on Confirm.
        prepareDeploymentTeardown: async ({ input: operands, context }) => {
            const authorized = context.externalActionExecutionAuthorization?.binding.deploymentCandidatePublication?.reviewed;
            const revision = changed && context.actionRequestId === 'confirmed' ? 2 : 1;
            if (authorized) {
                expect(authorized).toEqual(projectDeploymentReviewedCandidateV1(candidate));
                expect(operands).toEqual({ ...input, requestKey: candidate.requestKey });
                return { input: { ...candidate, expectedTargetLinkRevision: revision }, preview: { ...reviewFacts, revision } };
            }
            publications += 1;
            return { input: { ...candidate, contentArtifactId: publications === 1 ? candidate.contentArtifactId : 'new-candidate' }, preview: reviewFacts };
        },
        deploymentAction: async (_actionId, operands) => {
            if ('mode' in operands && operands.mode === 'preview') return { ok: true, kind: 'preview', volumes };
            effects.push(operands);
            return { ok: true, environmentId: input.environmentId, revision: 2, deploymentId: 'teardown', deploymentRevision: 1, state: 'succeeded' };
        },
    } satisfies Partial<ActionExecutorDeps> as ActionExecutorDeps);
    const confirm = vi.fn(async () => true);
    const result = await executeMachineActionAtDaemon(actionId, input, context, async (operands, digest, reviewed) => {
        const requestId = digest ? 'confirmed' : 'unconfirmed';
        const pins = projectDeploymentReviewedCandidateV1(reviewed);
        const externalActionExecutionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'issued-by-home', binding: {
            actionId, accountId: 'owner', custodianAccountId: 'owner', machineId: 'controller', installationId: 'installation',
            authentication: { kind: 'account', tokenEpoch: 1 }, deploymentChildRoot: true,
            requestId, requestEnvelopeDigest: 'A'.repeat(43), serverIdentityId: input.serverId, target: origin.externalActionTarget,
            deploymentCandidatePublication: { ...publication, ...(pins ? { reviewed: pins } : {}) },
        } });
        const invocation = { ...origin, actionRequestId: requestId };
        const authorizedInvocation = digest
            ? bindPresentUserActionConfirmation(actionId, operands, invocation, digest, reviewed) : invocation;
        const executed = await executor.execute(actionId, operands, { ...authorizedInvocation, externalActionExecutionAuthorization });
        return executed.ok ? executed.result : executed;
    }, confirm);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(result, JSON.stringify(result)).toMatchObject(changed
        ? { ok: false, errorCode: 'action_interactive_review_required' }
        : preview ? { ok: true, result: { ok: true, kind: 'preview', volumes } } : { ok: true });
    expect(effects).toEqual(changed || preview ? [] : [candidate]);
    expect(publications).toBe(preview ? 0 : 1);
});

it('replays the receiving Machine’s prepared Open destination after confirmation', async () => {
    const actionId = 'projects.open';
    const materialization = { kind: 'clone', destinationParentPath: '/requested', destinationDirectoryName: 'repo',
        authentication: 'connected_account' };
    const input = getActionSpec(actionId).inputSchema.parse({ serverId: 'home', machineId: 'machine',
        source: { kind: 'folder', path: '/source' }, materialization });
    const prepared = getActionSpec(actionId).inputSchema.parse({ ...input,
        materialization: { ...materialization, destinationParentPath: '/member/private' } });
    const execute = vi.fn(async (operands: unknown, digest: string): Promise<ActionExecuteResult> =>
        digest === reviewDigest && sameStrictJsonValue(operands, prepared)
            ? { ok: true, result: { kind: 'opened' } } : refused(prepared));
    const confirm = vi.fn(async () => true);
    const result = await confirmOwnUiRefusal(actionId, input, context, refused(prepared), confirm, execute);
    expect(result).toMatchObject({ ok: true, result: { kind: 'opened' } });
    expect(confirm).toHaveBeenCalledExactlyOnceWith({ actionId, input: prepared, context,
        preview: { summary: 'Review the prepared effect' } });
    expect(execute).toHaveBeenCalledExactlyOnceWith(prepared, reviewDigest, undefined, { summary: 'Review the prepared effect' });
});

it('presents a value-free carried review while retaining private operands under the declared live custody', async () => {
    const input = getActionSpec('secrets.create').inputSchema.parse({ name: 'Private token', kind: 'token', value: 'private-value' });
    const review = { name: 'Private token', kind: 'token' };
    const confirm = vi.fn(async () => true);
    const execute = vi.fn(async (): Promise<ActionExecuteResult> => ({ ok: true, result: { secretId: 'created-secret' } }));
    const result = await confirmOwnUiRefusal('secrets.create', input, context, refused(review), confirm, execute);
    expect(result).toMatchObject({ ok: true, result: { secretId: 'created-secret' } });
    expect(confirm).toHaveBeenCalledExactlyOnceWith({ actionId: 'secrets.create', input: review, context,
        preview: { summary: 'Review the prepared effect' } });
    expect(execute).toHaveBeenCalledExactlyOnceWith(input, reviewDigest, undefined, { summary: 'Review the prepared effect' });
});

it.each([false, true])('settles a carried review before dispatch when aborted=%s', async aborted => {
    const controller = new AbortController();
    const input = { action: { pluginId: 'acme.tasks', localId: 'create' }, input: { title: 'A task' } };
    const execute = vi.fn();
    const result = await confirmOwnUiRefusal('action.invoke', input, { ...context, signal: controller.signal },
        refused(input), async () => {
            if (aborted) controller.abort();
            return false;
        }, execute);
    expect(result).toMatchObject({ ok: false, errorCode: aborted ? 'cancelled' : 'approval_canceled', effectAttempted: false });
    expect(execute).not.toHaveBeenCalled();
});
