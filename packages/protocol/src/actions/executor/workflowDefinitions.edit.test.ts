import { roleInstructionsFromTextV1 } from '../../prompts/roles/roleInstructionsV1.js';
import { describe, expect, it, vi } from 'vitest';
import { createWorkflowDefinitionActions, type WorkflowDefinitionArtifactOperations } from './workflowDefinitions.js';
import { WorkflowDefinitionV1Schema } from '../../workflows/workflowV1.js';
import { WorkflowDefinitionEditOpV1Schema } from '../../workflows/workflowDefinitionEditV1.js';
import { resolveRoleSelectionV1 } from '../../prompts/roles/resolveRoleSelectionV1.js';
import { workflowDefinitionAgentCaller } from '../../workflows/workflowDefinition.testkit.js';

function harness(extraBlocks: readonly unknown[] = [], team?: { id: string; wholeTeam: boolean; savedRoleId?: string; savedEnvironment?: Record<string, string> }) {
    const definitionId = 'definition-1';
    const revision = { headerVersion: 2, bodyVersion: 3 };
    const metadata = { title: 'Original', description: 'Retained' };
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {
      ...(team ? {
        conversation: { kind: team.savedEnvironment ? 'fresh' : 'origin_session' },
        roleId: team.savedRoleId, environmentVariables: team.savedEnvironment,
        ...(team.savedEnvironment ? { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } : {}),
      } : { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } }),
    }, blocks: [{ kind: 'step', id: 'step-1', document: { text: 'Before', references: [], attachments: [] },
      input: [], result: { kind: 'text' } }, ...extraBlocks] });
    // Persistent Artifact storage is the system boundary; edit/normalization stay real.
    const update = vi.fn<WorkflowDefinitionArtifactOperations['update']>().mockResolvedValue({
      ok: true, revision: { headerVersion: 3, bodyVersion: 4 },
    });
    const read = vi.fn<WorkflowDefinitionArtifactOperations['read']>(async () => ({ artifactId: definitionId, ownerAccountId: 'owner', access: 'owner', revision,
        header: { kind: 'workflow-definition.v1', definitionId, revision, metadata },
        ...(team ? { owner: { kind: 'team' as const, teamId: team.id }, access: 'edit' as const } : {}),
        body: JSON.stringify({ kind: 'workflow-definition.v1', definition }) }));
    const list = vi.fn<WorkflowDefinitionArtifactOperations['list']>(async options => ({
      items: team && (!options.sharedWithTeamId || options.sharedWithTeamId === team.id) ? ['dependency', 'previous'].map(id => ({
        artifactId: id, header: { kind: 'role.v1', name: id === 'dependency' ? 'Release reviewer' : 'Previous reviewer' },
        headerVersion: 1, updatedAt: 0, access: 'edit', sharedWithTeamScope: team.wholeTeam ? 'team' : 'group',
      })) : [],
    }));
    const artifactStore: WorkflowDefinitionArtifactOperations = {
      read, update, list, create: async () => {}, delete: async () => ({ ok: true }),
    };
    const owner = createWorkflowDefinitionActions({ artifactStore, encodeListCursor: () => '',
      resolveMaterializer: async () => ({ effects: { resolveTargetAvailability: async () => true } }) });
    return { owner, update, read, list, definitionId, definition, revision, metadata };
}

describe('the shared definition edit owner', () => {
  it('renames a Team Workflow that already references an unreadable Role without listing dependencies', async () => {
    const { owner, update, list, definitionId, revision } =
      harness([], { id: 'release-team', wholeTeam: false, savedRoleId: 'previous' });
    const saved = await owner.edit({ definitionId, expectedRevision: revision, ops: [{ kind: 'rename', name: 'Renamed' }] },
      undefined, { surface: 'ui' });
    expect(saved.metadata.title).toBe('Renamed');
    expect(saved.definition.defaults.roleId).toBe('previous');
    expect(update).toHaveBeenCalledOnce();
    expect(list).not.toHaveBeenCalled();
  });

  it('refuses a changed personal environment value without listing Artifacts or including its value in the error', async () => {
    const { owner, update, list, definitionId, definition, metadata, revision } =
      harness([], { id: 'release-team', wholeTeam: false, savedEnvironment: { PRIVATE_ENV: 'original' } });
    await expect(owner.update({ definitionId, expectedRevision: revision, metadata,
      definition: { ...definition, defaults: { ...definition.defaults, environmentVariables: { PRIVATE_ENV: 'replacement' } } } },
      undefined, { surface: 'ui' })).rejects.toMatchObject({ code: 'invalid_input',
      details: { issues: [{ code: 'target_unavailable', path: '/defaults/environmentVariables/PRIVATE_ENV', message: 'PRIVATE_ENV' }] } });
    expect(update).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
  });

  it('does not re-review an unreadable Role already referenced at a different path in the saved Workflow', async () => {
    const { owner, list, definitionId, definition, metadata, revision } =
      harness([], { id: 'release-team', wholeTeam: false, savedRoleId: 'previous' });
    const saved = await owner.update({ definitionId, expectedRevision: revision, metadata,
      definition: { ...definition, defaults: { ...definition.defaults, roleId: undefined }, roles: [{ roleId: 'previous' }] } },
      undefined, { surface: 'ui' });
    expect(saved.definition.roles).toEqual([{ roleId: 'previous' }]);
    expect(list).not.toHaveBeenCalled();
  });


  it.each(['edit', 'update'] as const)('checks the owning Team can open a Role when saving through %s', async method => {
    const team = { id: 'release-team', wholeTeam: false, ...(method === 'update' ? { savedRoleId: 'previous' } : {}) };
    const { owner, update, definitionId, definition, revision, metadata } = harness([], team);
    const caller = { surface: 'ui' } as const;
    const save = () => method === 'edit'
      ? owner.edit({ definitionId, expectedRevision: revision, ops: [{ kind: 'set_default', field: 'roleId', value: 'dependency' }] },
        undefined, caller)
      : owner.update({ definitionId, expectedRevision: revision, metadata,
        definition: { ...definition, defaults: { ...definition.defaults, roleId: 'dependency' } } }, undefined, caller);
    await expect(save()).rejects.toMatchObject({ code: 'invalid_input',
      details: { issues: [{ code: 'target_unavailable', path: '/defaults/roleId', message: expect.stringContaining('Release reviewer') }] } });
    expect(update).not.toHaveBeenCalled();
    team.wholeTeam = true;
    const saved = await save();
    expect(saved.definition.defaults.roleId).toBe('dependency');
    expect(saved.revision).toEqual({ headerVersion: 3, bodyVersion: 4 });
  });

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
