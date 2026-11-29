import { describe, expect, it } from 'vitest';
import { getActionSpec } from './actionSpecs.js';
import { bindContextualActionToolInput } from './actionToolContext.js';

describe('selected entity Action context', () => {
  it.each(['discussion.archive', 'discussion.restore'] as const)('binds the declared Discussion operand for %s while preserving explicit input', actionId => {
    const context = { defaultDiscussionId: ' discussion-selected ' };
    const input = bindContextualActionToolInput({ actionId, input: {}, context });
    expect(getActionSpec(actionId).inputSchema.parse(input)).toEqual({ discussionId: 'discussion-selected' });
    const explicit = { discussionId: 'discussion-explicit' };
    expect(bindContextualActionToolInput({ actionId, input: explicit, context })).toBe(explicit);
    const unrelated = {};
    expect(bindContextualActionToolInput({ actionId: 'discussion.list', input: unrelated, context })).toBe(unrelated);
  });

  it('binds each Artifact content revision only to the matching document', () => {
    const context = { defaultArtifactId: 'document-selected', defaultArtifactRevision: { headerVersion: 2, bodyVersion: 3 } };
    const input = bindContextualActionToolInput({ actionId: 'artifact.delete', input: {}, context });
    expect(getActionSpec('artifact.delete').inputSchema.parse(input)).toEqual({
      artifactId: 'document-selected', expectedRevision: { headerVersion: 2, bodyVersion: 3 },
    });
    const explicit = { artifactId: 'document-explicit' };
    expect(bindContextualActionToolInput({ actionId: 'artifact.delete', input: explicit, context })).toBe(explicit);
    const revision = { artifactId: 'document-selected', expectedRevision: { headerVersion: 7, bodyVersion: 8 } };
    expect(bindContextualActionToolInput({ actionId: 'artifact.delete', input: revision, context })).toBe(revision);
    expect(bindContextualActionToolInput({ actionId: 'artifact.get', input: {}, context })).toEqual({ artifactId: 'document-selected' });
    const unrelated = {};
    expect(bindContextualActionToolInput({ actionId: 'artifact.create', input: unrelated, context })).toBe(unrelated);
  });
});
