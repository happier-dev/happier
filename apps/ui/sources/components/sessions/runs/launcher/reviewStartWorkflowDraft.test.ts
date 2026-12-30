import { describe, expect, it } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { actionSpecToActionDefinitionV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { resolveWorkflowContextInputsV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import { WorkflowProjectTargetV1Schema } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { projectNativeJsonValueForTransport, sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';

import { validateWorkflowEditorDraft } from '@/sync/domains/workflows/workflowAuthoring';
import { buildReviewStartWorkflowDraftSeed } from './reviewStartWorkflowDraft';

describe('prestart Review workflow authoring', () => {
    it('admits a saved launcher Review against its detached workspace and binds each triggering Session independently', async () => {
        const sourceSession = { serverId: 'home', sessionId: 'launcher-session' };
        const reviewers = ReviewStartInputSchema.parse({ instructions: 'Inspect', sourceSession, reviewers: [
            { kind: 'engine', engineId: 'roborev', includeSessionTranscript: true,
                runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                modelSelection: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'gpt-6.1-luna' },
                connectedServices: { v: 2, bindingsByServiceId: {
                    'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'work' },
                } } },
            { kind: 'engine', engineId: 'roborev',
                runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                modelSelection: { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId: 'sonnet' },
                connectedServices: null },
        ] }).reviewers;
        const seed = buildReviewStartWorkflowDraftSeed({
            input: { sessionId: sourceSession.sessionId, scope: 'repository',
                reviewers },
            instructions: 'Inspect the project and source transcript', sourceSession, name: 'Review habit',
            project: { machineId: 'machine-1', directory: '/repo' }, executionTarget: 'session',
        });
        if (!seed.draft) throw new Error('Expected an editable draft');
        const project = WorkflowProjectTargetV1Schema.parse(seed.project);
        const validation = validateWorkflowEditorDraft(seed.draft);
        expect(validation.valid, JSON.stringify(validation.issues)).toBe(true);
        const definition = validation.normalizedDefinition;
        if (!definition) throw new Error('Expected a normalized saved definition');
        const contract = actionSpecToActionDefinitionV1(getActionSpec('review.start'));
        const executor = createActionExecutor({});
        for (const session of [sourceSession, { ...sourceSession, sessionId: 'later-trigger-session' }]) {
            // Authenticated Session lookup and admission are the process boundary.
            const resolveSessionTarget = async (value: unknown) => value === session.sessionId || sameStrictJsonValue(value, session)
                ? { address: session, machineId: 'machine-1' } : null;
            const inputs = await resolveWorkflowContextInputsV1({ definition,
                inputs: session === sourceSession ? seed.inputValues : {},
                originSessionId: session === sourceSession ? undefined : session.sessionId, resolveSessionTarget });
            const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition,
                context: { source: { kind: 'inline' }, inputs, machineId: 'machine-1', executionTarget: { kind: 'session' },
                    workspaceTarget: { project: { machineId: project.machineId, directory: project.directory, checkoutRootPath: '/repo' } }, origin: { kind: 'direct',
                        ...(session === sourceSession ? {} : { originSessionId: session.sessionId }) },
                    authorization: { principal: { kind: 'host' } } }, admission: { kind: 'user' },
                effects: { resolveTargetAvailability: async () => true, resolveSessionTarget,
                    admitSessionAuthority: async target => sameStrictJsonValue(target.address, session),
                    readActionContract: async () => ({ inputSchema: projectNativeJsonValueForTransport(contract.inputSchema),
                        outputSchema: projectNativeJsonValueForTransport(contract.outputSchema ?? {}) }) } });
            expect(accepted, JSON.stringify(accepted.ok ? { ok: true } : accepted.error)).toMatchObject({ ok: true });
            if (!accepted.ok) throw new Error(accepted.error.code);
            const leaf = accepted.snapshot.materializedLeaves[0];
            expect(leaf?.actionInput).toMatchObject({ target: { kind: 'detached' }, sourceSession: session });
            // Saving and materializing a Hunt retains each panel member's own runner, model and Account route.
            expect(ReviewStartInputSchema.parse(leaf?.actionInput).reviewers).toEqual(reviewers);
            expect(leaf?.actionInput).not.toHaveProperty('sessionId');
            expect(leaf?.sessionAuthorityBindings).toEqual([
                { inputName: 'sourceSession', targets: [{ address: session, machineId: 'machine-1' }] },
                { targets: [{ address: session, machineId: 'machine-1' }] },
            ]);
            const prepared = await executor.prepare('review.start', leaf!.actionInput, { surface: 'agent', serverId: 'home',
                actionCaller: { kind: 'workflowRun', runId: 'workflow-1', authorization: {
                    principal: { kind: 'host' }, admittedPermissionCeiling: 'read-only' } },
                agentStartContext: { caller: { kind: 'originless', runId: 'workflow-1', runDepth: 0 },
                    baseline: { machineId: 'machine-1', directory: '/repo' }, ledSubtreeSessionIds: [],
                    workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'read-only' },
                executionRunTargetMachineId: 'machine-1', externalActionTarget: { kind: 'machine', machineId: 'machine-1', project } });
            expect(prepared).toMatchObject({ kind: 'ready' });
        }
        expect(seed).toMatchObject({ inputValues: { sourceSession } });
        expect(definition.inputs).toEqual([{ name: 'sourceSession', valueType: 'json', required: true,
            inputType: { hostType: 'session' }, defaultFrom: 'origin_session' }]);
    });

    it.each([true, false])('saves an editable detached Review without a legacy answer of %s', legacyAnswer => {
        const reviewer = { kind: 'engine', engineId: 'deepsec', options: { confirmedCostWarning: legacyAnswer, nested: { retained: true } } };
        const seed = buildReviewStartWorkflowDraftSeed({
            input: { target: { kind: 'detached' }, cwd: '/chosen/project',
                reviewers: [reviewer],
                steps: [{ kind: 'review', reviewers: [reviewer], instructions: 'Inspect this project' },
                    { kind: 'verify', reviewers: [{ ...reviewer, options: { confirmedCostWarning: !legacyAnswer, focus: 'changed files' } }], instructions: 'Verify the findings' }],
                engines: { deepsec: { confirmedCostWarning: legacyAnswer, mode: 'repository_security_audit' } },
                costConsent: legacyAnswer, newRoundCostConsent: legacyAnswer, then: 'report' },
            instructions: 'Inspect this project', sourceSession: null, name: 'Project Review',
            project: { machineId: 'chosen-machine', directory: '/chosen/project' }, executionTarget: 'detached_run',
        });
        expect(seed).toMatchObject({ project: { machineId: 'chosen-machine', directory: '/chosen/project' }, executionTarget: 'detached_run' });
        if (!seed.draft) throw new Error('Expected the ordinary editable draft');
        const validation = validateWorkflowEditorDraft(seed.draft);
        expect(validation.valid, JSON.stringify(validation.issues)).toBe(true);
        const block = validation.normalizedDefinition?.blocks[0];
        if (block?.kind !== 'action') throw new Error('Expected a Review Action');
        expect(block).toMatchObject({ actionId: 'review.start', input: {
            target: { kind: 'literal', value: { kind: 'detached' } },
            cwd: { kind: 'literal', value: '/chosen/project' },
            instructions: { kind: 'literal', value: 'Inspect this project' },
            reviewers: { kind: 'literal', value: [{ kind: 'engine', engineId: 'deepsec', options: { nested: { retained: true } } }] },
        } });
        expect(block.input.reviewers).toEqual({ kind: 'literal', value: [
            { kind: 'engine', engineId: 'deepsec', options: { nested: { retained: true } } },
        ] });
        expect(block.input.steps).toEqual({ kind: 'literal', value: [
            { kind: 'review', instructions: 'Inspect this project', reviewers: [{ kind: 'engine', engineId: 'deepsec', options: { nested: { retained: true } } }] },
            { kind: 'verify', instructions: 'Verify the findings', reviewers: [{ kind: 'engine', engineId: 'deepsec', options: { focus: 'changed files' } }] },
        ] });
        expect(block.input.engines).toEqual({ kind: 'literal', value: { deepsec: { mode: 'repository_security_audit' } } });
        expect(block.input).not.toHaveProperty('costConsent');
        expect(block.input).not.toHaveProperty('newRoundCostConsent');
        expect(block.input).not.toHaveProperty('sessionId');
        expect(block.input).not.toHaveProperty('sourceSession');
        expect(block.input).not.toHaveProperty('reviewRound');
    });
});
