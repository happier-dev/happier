import { describe, expect, it } from 'vitest';
import { createWorkflowDefinitionActions, type WorkflowDefinitionArtifactOperations } from './workflowDefinitions.js';

describe('workflow deletion trigger custody', () => {
  it('retires triggers before deleting the Artifact and retains the Artifact when retirement fails', async () => {
    const definitionId = '11111111-1111-4111-8111-111111111111';
    const effects: string[] = [];
    let retirementFails = true;
    const store: WorkflowDefinitionArtifactOperations = {
      read: async () => ({ artifactId: definitionId, ownerAccountId: 'owner', access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 }, body: null,
        header: { kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Test' } } }),
      list: async () => ({ items: [] }), create: async () => undefined,
      update: async () => ({ ok: false, errorCode: 'not_found', error: 'not_found' }),
      delete: async () => { effects.push('artifact'); return { ok: true }; },
    };
    const params = { artifactStore: store, encodeListCursor: () => '', assertDefinitionWriteAllowed: () => {},
      removeWorkflowTriggers: async () => {
        effects.push('triggers');
        if (retirementFails) throw new Error('offline');
        return undefined;
      } };
    const actions = createWorkflowDefinitionActions(params);
    await expect(actions.delete({ definitionId })).rejects.toThrow('offline');
    expect(effects).toEqual(['triggers']);
    effects.length = 0;
    retirementFails = false;
    await actions.delete({ definitionId });
    expect(effects).toEqual(['triggers', 'artifact']);
  });

  it("removes the caller's own triggers with a Workflow whose content this device can't open", async () => {
    const definitionId = '11111111-1111-4111-8111-111111111111';
    const revision = { headerVersion: 2, bodyVersion: 3 };
    const effects: unknown[] = [];
    const unreadable = async () => { throw Object.assign(new Error('content_unavailable'), { code: 'content_unavailable' }); };
    const actions = createWorkflowDefinitionActions({ encodeListCursor: () => '', assertDefinitionWriteAllowed: () => {},
      artifactStore: { read: unreadable, readPublicLinkResource: unreadable, list: async () => ({ items: [] }), create: async () => undefined,
        update: async () => ({ ok: false, errorCode: 'not_found', error: 'not_found' }),
        delete: async (artifactId, options) => { effects.push(['artifact', artifactId, options?.expectedRevision]); return { ok: true }; } },
      removeWorkflowTriggers: async id => { effects.push(['triggers', id]); return undefined; } });
    const lockedArtifact = { artifactId: definitionId, header: { kind: 'workflow-definition.v1' }, body: null, revision, access: 'admin' as const,
      owner: { kind: 'team' as const, teamId: 'team' }, canDelete: true, publicAudience: 'none' as const, seq: 1, createdAt: 1, updatedAt: 1 };
    await expect(actions.delete({ definitionId, expectedRevision: revision, lockedArtifact: { ...lockedArtifact, canDelete: false } }))
      .rejects.toMatchObject({ code: 'artifact_access_forbidden' });
    expect(effects).toEqual([]);
    await actions.delete({ definitionId, expectedRevision: revision, lockedArtifact });
    expect(effects).toEqual([['triggers', definitionId], ['artifact', definitionId, revision]]);
  });
});
