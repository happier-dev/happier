import { roleInstructionsFromTextV1 } from '../../prompts/roles/roleInstructionsV1.js';
import { describe, expect, it, vi } from 'vitest';
import { createWorkflowDefinitionActions, type WorkflowDefinitionArtifactOperations } from './workflowDefinitions.js';
import { WorkflowDefinitionV1Schema } from '../../workflows/workflowV1.js';
import { WorkflowDefinitionEditOpV1Schema } from '../../workflows/workflowDefinitionEditV1.js';
import { resolveRoleSelectionV1 } from '../../prompts/roles/resolveRoleSelectionV1.js';
import { workflowDefinitionAgentCaller } from '../../workflows/workflowDefinition.testkit.js';

function harness(extraBlocks: readonly unknown[] = []) {
    const definitionId = 'definition-1';
    const revision = { headerVersion: 2, bodyVersion: 3 };
    const metadata = { title: 'Original', description: 'Retained' };
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    }, blocks: [{ kind: 'step', id: 'step-1', document: { text: 'Before', references: [], attachments: [] },
      input: [], result: { kind: 'text' } }, ...extraBlocks] });
    // Persistent Artifact storage is the system boundary; edit/normalization stay real.
    const update = vi.fn<WorkflowDefinitionArtifactOperations['update']>().mockResolvedValue({
      ok: true, revision: { headerVersion: 3, bodyVersion: 4 },
    });
    const read = vi.fn<WorkflowDefinitionArtifactOperations['read']>(async () => ({ artifactId: definitionId, ownerAccountId: 'owner', access: 'owner', revision,
        header: { kind: 'workflow-definition.v1', definitionId, revision, metadata },
        body: JSON.stringify({ kind: 'workflow-definition.v1', definition }) }));
    const artifactStore: WorkflowDefinitionArtifactOperations = {
      read,
      update, list: async () => ({ items: [] }), create: async () => {}, delete: async () => ({ ok: true }),
    };
    const owner = createWorkflowDefinitionActions({ artifactStore, encodeListCursor: () => '',
      resolveMaterializer: async () => ({ effects: { resolveTargetAvailability: async () => true } }) });
    return { owner, update, read, definitionId, definition, revision, metadata };
}

describe('the shared definition edit owner', () => {
  it('saves workflow-local roles through the same edit owner and resolves external engines without another role model', async () => {
    const { owner, update, definitionId, revision } = harness();
    const role = { roleId: 'workflow_reviewer', name: 'Security reviewer', instructions: roleInstructionsFromTextV1('Review the change'),
      engine: { agentTargetKey: 'agent:acme.review/reviewer' }, runsAs: { kind: 'background_run', intent: 'task' } };
    const result = await owner.edit({ definitionId, expectedRevision: revision,
      ops: [WorkflowDefinitionEditOpV1Schema.parse({ kind: 'upsert_role', role })] }, undefined, { surface: 'ui' });
    expect(result.definition.roles).toEqual([role]);
    expect(JSON.parse(update.mock.calls[0]![0].body).definition.roles).toEqual([role]);
    expect(resolveRoleSelectionV1({ roleId: role.roleId, workflowRoles: result.definition.roles }))
      .toMatchObject({ ok: true, selection: { ...role, changedAt: 'workflow' } });
  });
  it('atomically edits the opened definition and keeps its private metadata', async () => {
    const { owner, update, read, definitionId, definition, revision, metadata } = harness();
    const result = await owner.edit({ definitionId, expectedRevision: revision,
      ops: [{ kind: 'set_step_prompt', blockId: 'step-1', text: 'After' }, { kind: 'rename', name: 'New' }] }, undefined,
    { ...workflowDefinitionAgentCaller(definition, 'editing-session'), runtimeAccountId: 'editor' });
    expect(result).toEqual({ definition: { ...definition, blocks: [{ ...definition.blocks[0],
      document: { text: 'After', references: [], attachments: [] } }] },
      revision: { headerVersion: 3, bodyVersion: 4 }, metadata: { ...metadata, title: 'New' }, changedBlockIds: ['step-1'] });
    expect(update).toHaveBeenCalledExactlyOnceWith({ artifactId: definitionId, expectedRevision: revision,
      header: { kind: 'workflow-definition.v1', definitionId, revision: result.revision, metadata: { ...metadata, title: 'New' }, previewSteps: ['After'],
        previewAgents: [{ pluginId: 'happier.agent.claude', localId: 'claude' }], previewReviewScopes: [] },
      body: JSON.stringify({ kind: 'workflow-definition.v1', definition: result.definition }),
      savedBy: { kind: 'agent', accountId: 'editor', sessionId: 'editing-session' } });
    expect(read).toHaveBeenCalledOnce();
  });

  it.each([{ headerVersion: 1, bodyVersion: 3 }, { headerVersion: 2, bodyVersion: 2 }])('compares both revision fields before applying any operation (%j)', async (expectedRevision) => {
    const { owner, update, definitionId } = harness();
    await expect(owner.edit({ definitionId, expectedRevision, ops: [{ kind: 'remove_block', blockId: 'missing' }] }))
      .rejects.toMatchObject({ code: 'currentness_conflict' });
    expect(update).not.toHaveBeenCalled();
  });

  it('rejects the whole batch at its first invalid target with an operation path', async () => {
    const { owner, update, definitionId, revision } = harness();
    await expect(owner.edit({ definitionId, expectedRevision: revision, ops: [
      { kind: 'set_step_prompt', blockId: 'step-1', text: 'Not saved' },
      { kind: 'remove_block', blockId: 'missing' },
    ] })).rejects.toMatchObject({ code: 'invalid_input', details: { issues: [{ code: 'unknown_block_id', path: ['ops', 1] }] } });
    expect(update).not.toHaveBeenCalled();
  });

  it('runs semantic validation on the edited document before any write', async () => {
    const { owner, update, definitionId, revision } = harness();
    await expect(owner.edit({ definitionId, expectedRevision: revision, ops: [
      { kind: 'set_final_output', finalOutput: { kind: 'result', producer: { blockId: 'missing', scope: { kind: 'current' } }, path: [] } },
    ] })).rejects.toMatchObject({ code: 'invalid_input' });
    expect(update).not.toHaveBeenCalled();
  });

  it('sets and clears saved deadlines for Agent, Action and Code steps', async () => {
    const { owner, update, read, definitionId, revision } = harness([
      { kind: 'action', id: 'list', actionId: 'session.list', input: {} },
      { kind: 'code', id: 'script', code: 'return null;' },
      { kind: 'wait', id: 'hold', document: { text: 'Check the result' } },
    ]);
    const caller = { surface: 'ui' } as const;
    const blocks = ['step-1', 'list', 'script'];
    const setDeadlines = (value: number | undefined) => blocks.map(blockId =>
      WorkflowDefinitionEditOpV1Schema.parse({ kind: 'set_step_setting', blockId, field: 'timeoutMs', value }));
    const saved = await owner.edit({ definitionId, expectedRevision: revision, ops: setDeadlines(1000) }, undefined, caller);
    const written = update.mock.calls[0]![0];
    const stored = JSON.parse(written.body);
    expect(stored.definition.blocks.slice(0, 3).map((block: { timeoutMs?: number }) => block.timeoutMs))
      .toEqual([1000, 1000, 1000]);

    read.mockResolvedValueOnce({ artifactId: definitionId, ownerAccountId: 'owner', access: 'owner',
      revision: saved.revision, header: written.header, body: written.body });
    await owner.edit({ definitionId, expectedRevision: saved.revision, ops: setDeadlines(undefined) }, undefined, caller);
    const cleared = WorkflowDefinitionV1Schema.parse(JSON.parse(update.mock.calls[1]![0].body).definition);
    for (const block of cleared.blocks) expect(block).not.toHaveProperty('timeoutMs');

    await expect(owner.edit({ definitionId, expectedRevision: revision, ops: [
      { kind: 'set_step_setting', blockId: 'hold', field: 'timeoutMs', value: 1000 },
    ] }, undefined, caller)).rejects.toMatchObject({
      code: 'invalid_input', details: { issues: [{ code: 'invalid_target', path: ['ops', 0] }] },
    });
    expect(update).toHaveBeenCalledTimes(2);
  });

  it('reports a lost Artifact CAS without reopening or replaying', async () => {
    const { owner, update, read, definitionId, revision } = harness();
    update.mockResolvedValue({ ok: false, errorCode: 'version_mismatch', error: 'Changed' });
    await expect(owner.edit({ definitionId, expectedRevision: revision, ops: [{ kind: 'rename', name: 'New' }] }, undefined, { surface: 'ui' }))
      .rejects.toMatchObject({ code: 'currentness_conflict' });
    expect(update).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledOnce();
  });
});
