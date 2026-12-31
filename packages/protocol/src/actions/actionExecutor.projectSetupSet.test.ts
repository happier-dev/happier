import { describe, expect, it } from 'vitest';
import { ActionSpecSchema } from './specs/definition.js';
import { getActionSpec } from './actionSpecs.js';
import { createActionExecutor, type ActionExecutorContext, type ActionExecutorDeps } from './actionExecutor.js';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '../approvals/approvalRequestV1.js';
import { decideApprovalRequestTransition } from '../approvals/approvalRequestTransition.js';
import { ActionApprovalRequestCreatedResultSchema, type ActionExecuteResult } from './actionExecutionResult.js';
import { normalizeActionsSettingsV1 } from './actionSettings.js';
import { ArtifactActionInputSchemasV1, type ArtifactDocumentV1Schema } from '../artifacts/artifactActionsV1.js';
import { ProjectAccountOrganizationV1Schema } from '../projects/projectAccountRowsV1.js';
import { ProjectSetupSetInputV1Schema, setProjectSetupV1, type ProjectSetupSetInputV1 } from '../projects/projectSetupSetV1.js';
import { ProjectDefinitionInspectOutputSchema } from './projectDefinitionActionFamily.js';
import { PROJECT_SETUP_SET_CHILD_ACTION_IDS_V1 as CHILD } from './projectActionIdsV1.js';
import { bindPresentUserActionConfirmationV1 } from './executor/approvalReview.js';
import type { z } from 'zod/mini';

it('returns the revision a Project visibility change ran into', async () => {
  const executor = createActionExecutor({
    projectsVisibilitySet: async () => ({ ok: false, errorCode: 'project_visibility_conflict', currentRevision: 7 }),
  } as Partial<ActionExecutorDeps> as ActionExecutorDeps);
  expect(await executor.execute('projects.visibility.set', {
    target: { serverId: 'home', projectKey: 'project' }, expectedRevision: 3, hidden: true,
  }, { surface: 'ui', authority: 'present_user', serverId: 'home' })).toMatchObject({
    ok: false, errorCode: 'project_visibility_conflict', details: { currentRevision: 7 },
  });
});

describe('setup decision protected Artifact children', () => {
  const root: ProjectSetupSetInputV1 = { projectRef: { serverId: 'home', projectKey: 'project' },
    workspace: { serverId: 'home', machineId: 'machine', workspaceId: 'checkout', rootPath: '/repo' },
    expectedRevision: 'absent', intent: { kind: 'personal', setupOverrides: { version: 1,
      workspace: { setup: [{ kind: 'command', command: 'echo first' }] } } } };
  it('retains the protected Artifact scope in the public reviewed-child declaration', () => {
    const childDeclaration = ActionSpecSchema.shape.hostReviewedChildren;
    expect(childDeclaration.parse([{ action: 'artifact.create', role: 'artifact.create' }]))
      .toEqual([{ action: 'artifact.create', role: 'artifact.create' }]);
    const declaration = childDeclaration.parse(getActionSpec('projects.setup.set').hostReviewedChildren);
    expect(typeof declaration === 'function' ? declaration(root) : declaration)
      .toContainEqual({ action: 'artifact.create', role: 'artifact.create',
        scopeInput: { header: { kind: 'project_setup.v1' } } });
  });
  it.each(['cli', 'ui', 'mcp'] as const)('creates and reopens accepted detail under one reviewed %s setup decision', async surface => {
    let invalidRepository = false;
    let hasRepositoryKey = false;
    let organization = ProjectAccountOrganizationV1Schema.parse({});
    let revision = -1;
    let ownerRead = true;
    const documents = new Map<string, z.infer<typeof ArtifactDocumentV1Schema>>();
    const acceptedIds: string[] = [];
    const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222',
      '44444444-4444-4444-8444-444444444444'];
    // Authenticated Artifact transport, Account row CAS, and Machine inspection are
    // process boundaries; executor admission, protected schemas and setup writer stay real.
    const artifactAction: NonNullable<ActionExecutorDeps['artifactAction']> = async ({ actionId, input }) => {
      if (actionId === 'artifact.create') {
        const created = ArtifactActionInputSchemasV1['artifact.create'].parse(input);
        if ('uploadPath' in created) throw new Error('Unexpected file upload');
        const accepted = created.header.kind === 'project_setup.v1';
        const artifactId = accepted ? ids[acceptedIds.length] : created.artifactId;
        if (!artifactId) throw new Error('Unexpected extra accepted detail');
        if (accepted) acceptedIds.push(artifactId);
        const currentRevision = { headerVersion: 1, bodyVersion: 1 };
        documents.set(artifactId, { artifactId, header: created.header, body: created.body,
          revision: currentRevision, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1 });
        return { artifactId, revision: currentRevision };
      }
      if (actionId === 'artifact.get') {
        const read = ArtifactActionInputSchemasV1['artifact.get'].parse(input);
        const artifact = documents.get(read.artifactId);
        return { artifact: artifact ? { ...artifact, access: ownerRead ? 'owner' : 'view' } : null };
      }
      throw new Error('Unexpected Artifact operation');
    };
    const deferredApprovals: string[] = [];
    const addQuestions: unknown[] = [];
    let stored: ApprovalRequestV2 | null = null;
    const executor = createActionExecutor({ artifactAction,
      readProjectSetupApprovalRow: async () => ({ organization, revision }),
      presentUserActionConfirmation: async ({ input, preview }) => {
        if (ProjectSetupSetInputV1Schema.safeParse(input).data?.intent.kind === 'addVariableNames') addQuestions.push(preview);
        return true;
      },
      approvalsCreate: async ({ request }) => {
        deferredApprovals.push(request.actionId);
        stored = ApprovalRequestV2Schema.parse(structuredClone(request));
        return { artifactId: 'setup-review' };
      },
      approvalsGet: async () => structuredClone(stored),
      approvalsUpdate: async ({ request, expectedStatus }) => {
        if (!stored) throw new Error('Missing setup approval');
        const next = ApprovalRequestV2Schema.parse(request);
        const transition = decideApprovalRequestTransition(stored, next, { expectedStatus });
        if (!transition.ok) return transition;
        stored = structuredClone(next);
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: async () => true,
      readActionsSettings: context => context.actionsSettings ?? normalizeActionsSettingsV1({ v: 1 }),
      projectDefinitionAction: async () => ProjectDefinitionInspectOutputSchema.parse({
        definition: invalidRepository
          ? { basis: { kind: 'present', hash: 'a'.repeat(64) }, document: { status: 'invalid', diagnostics: [] } }
          : hasRepositoryKey
            ? { basis: { kind: 'present', hash: 'b'.repeat(64) }, document: { status: 'valid', diagnostics: [],
              manifest: { version: 1, environmentVariables: [{ name: 'REPO_KEY', kind: 'secret', required: true }] } } }
            : { basis: { kind: 'absent' }, document: null },
        detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] }, importCandidates: [],
      }),
      projectsSetupSet: ({ input, context, executeCanonicalAction }) => setProjectSetupV1({
        execute: executeCanonicalAction,
        mutateOrganization: async mutation => {
          if (mutation.expectedRevision !== (revision < 0 ? 'absent' : revision)) return { status: 'conflict', revision };
          organization = await mutation.mutate(organization);
          revision += 1;
          return { status: 'updated', revision, value: organization };
        },
      }, input, context),
    });
    const context: ActionExecutorContext = { surface, authority: 'present_user', runtimeAccountId: 'owner',
      expectedAccountId: 'owner', serverId: 'home', serverIdentityId: 'home', actionRequestId: 'setup-request',
      actionCaller: { kind: 'host' },
      actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: {
        [CHILD.inspect]: { approvalRequiredSurfaces: ['ui', 'cli'] },
      } }) };
    const controlId = '33333333-3333-4333-8333-333333333333';
    expect(await executor.execute('artifact.create', { artifactId: controlId, header: { title: 'Control' }, body: 'ordinary' },
      { ...context, surface: 'ui', presentUserConfirmation: { actionId: 'artifact.create' } }))
      .toMatchObject({ ok: true, result: { artifactId: controlId } });
    expect(documents.get(controlId)?.body).toBe('ordinary');
    const executeSetup = async (input: ProjectSetupSetInputV1, requestContext = context): Promise<ActionExecuteResult> => {
      const result = await executor.execute('projects.setup.set', input, surface === 'ui' && input.intent.kind !== 'addVariableNames'
        ? bindPresentUserActionConfirmationV1('projects.setup.set', input, requestContext) : requestContext);
      const pending = result.ok ? ActionApprovalRequestCreatedResultSchema.safeParse(result.result) : null;
      if (input.intent.kind === 'addVariableNames' && surface !== 'ui') {
        expect(pending?.success).toBe(true);
        addQuestions.push(ApprovalRequestV2Schema.parse(stored).preview);
        expect(acceptedIds).toHaveLength(2);
      }
      if (!pending?.success) return result;
      expect(pending.data.actionId).toBe('projects.setup.set');
      const decided = await executor.execute('approval.request.decide', {
        artifactId: pending.data.artifactId, decision: 'approve',
      }, { ...context, surface: 'ui', presentUserConfirmation: { actionId: 'approval.request.decide' } });
      expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { execution: { ok: true } } });
      const execution = ApprovalRequestV2Schema.parse(stored).execution;
      if (!execution || !execution.ok) throw new Error('Setup approval did not execute');
      if (input.intent.kind === 'addVariableNames') {
        await executor.execute('approval.request.decide', {
          artifactId: pending.data.artifactId, decision: 'approve',
        }, { ...context, surface: 'ui', presentUserConfirmation: { actionId: 'approval.request.decide' } });
        expect(acceptedIds).toHaveLength(3);
      }
      return { ok: true, result: execution.result };
    };
    const first = await executeSetup(root);
    expect(first, JSON.stringify({ first, deferredApprovals })).toMatchObject({ ok: true,
      result: { ok: true, revision: 0, row: { setupContent: { artifactId: ids[0] } } } });
    invalidRepository = true;
    const saved = await executeSetup({ ...root, expectedRevision: 0,
      intent: { kind: 'personal', setupOverrides: { version: 1,
        ...(surface === 'mcp' ? {} : { environmentVariables: [] }),
        workspace: { setup: [{ kind: 'command', command: 'echo changed' }] } } } });
    if (!saved.ok) throw new Error(JSON.stringify(saved));
    expect(getActionSpec('projects.setup.set').outputSchema!.parse(saved.result)).toMatchObject({
      ok: true, revision: 1, row: { setupContent: { artifactId: ids[1] } },
      effectiveDefinition: null, compositionUnavailable: { code: 'invalid_manifest' },
    });
    invalidRepository = false;
    hasRepositoryKey = true;
    const add: ProjectSetupSetInputV1 = { ...root, expectedRevision: 1,
      intent: { kind: 'addVariableNames', names: ['BUILD_KEY'] } };
    const addContext = { ...context, actionsSettings: normalizeActionsSettingsV1({ v: 1,
      approvalWaivedSurfaces: { 'projects.setup.set': ['ui', 'cli', 'mcp'] },
    }) };
    const added = await executeSetup(add, addContext);
    expect(addQuestions).toHaveLength(1);
    const question = addQuestions[0];
    const warning = "If the Project has other keys, they will be used again.";
    if (surface === 'mcp') expect(question).not.toMatchObject({ summary: expect.stringContaining(warning) });
    else expect(question).toMatchObject({ summary: expect.stringContaining(warning) });
    expect(added, JSON.stringify(added)).toEqual({ ok: true, result: {
      ok: true, revision: 2, addedNames: ['BUILD_KEY'], alreadyPresentNames: [],
    } });
    expect(deferredApprovals).toEqual(surface === 'ui' ? [] : ['projects.setup.set', 'projects.setup.set', 'projects.setup.set']);
    expect(acceptedIds).toEqual(ids);
    expect(documents.size).toBe(4);
    const changedBody = documents.get(ids[1])?.body;
    if (typeof changedBody !== 'string') throw new Error('Accepted detail is unavailable');
    expect(JSON.parse(changedBody) as unknown).toMatchObject({ setupOverrides: { workspace: { setup: [{ command: 'echo changed' }] } } });
    const acceptedInput = { header: { kind: 'project_setup.v1' },
      body: JSON.stringify({ kind: 'project_setup.v1', setupOverrides: { version: 1 } }) };
    // A caller-supplied decoded root cannot manufacture host-child authority.
    expect(await executor.execute('artifact.create', acceptedInput, { ...context, surface: 'ui', presentUserConfirmation: { actionId: 'artifact.create' }, projectSetupSetRootInput: root }))
      .toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
    expect(await executor.execute('artifact.get', { artifactId: ids[0] }, context))
      .toMatchObject({ ok: true, result: { artifact: { artifactId: ids[0], access: 'owner' } } });
    ownerRead = false;
    expect(await executor.execute('artifact.get', { artifactId: ids[0] }, context))
      .toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
    expect(acceptedIds).toEqual(ids);
    expect(documents.size).toBe(4);
  });
});
