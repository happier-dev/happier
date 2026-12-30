import { expect, it } from 'vitest';
import { buildReviewStepsWorkflowV1, readAdmittedReviewWorkflowDocumentV1 } from './reviewAndConverge.js';
import { ReviewStartInputSchema } from '../../reviews/reviewStart.js';
import { materializeWorkflowAcceptedSnapshotV1 } from '../materializeWorkflowAcceptedSnapshotV1.js';
import { actionSpecToActionDefinitionV1 } from '../../actions/actionCatalog.js';
import { getActionSpec } from '../../actions/actionSpecs.js';
import { validateWorkflowDefinition } from '../workflowValidationV1.js';

it.each([1, 3])('stores transcript once in an accepted snapshot for %s reviewers', async count => {
  const transcript = 'unique-transcript-payload-'.repeat(4096);
  const review = ReviewStartInputSchema.parse({ scope: 'repository', instructions: 'Find defects.',
    sourceSession: { serverId: 'home', sessionId: 'source' },
    reviewers: Array.from({ length: count }, (_, index) => index % 2 === 0
      ? { kind: 'engine', engineId: 'codex', includeSessionTranscript: true }
      : { kind: 'session', session: { serverId: 'home', sessionId: 'reviewer' }, includeSessionTranscript: true }) });
  const built = buildReviewStepsWorkflowV1(review, { reviewId: 'review', roundOrdinal: 1 }, undefined, undefined, transcript);
  expect(JSON.stringify(built.definition)).not.toContain(transcript);
  expect(built.inputs.transcriptInput).toBe(transcript);
  expect(validateWorkflowDefinition(built.definition)).toMatchObject({ valid: true });
  const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: built.definition,
    context: { source: { kind: 'inline' }, inputs: built.inputs, machineId: 'machine', executionTarget: { kind: 'session' },
      workspaceTarget: { project: { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' } },
      origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
    admission: { kind: 'user' }, effects: {
      resolveTargetAvailability: async () => true,
      resolveSessionTarget: async () => ({ address: { serverId: 'home', sessionId: 'reviewer' }, machineId: 'machine' }),
      admitSessionAuthority: async () => true,
      readActionContract: async id => {
        const spec = actionSpecToActionDefinitionV1(getActionSpec(id));
        return { inputSchema: spec.inputSchema, outputSchema: spec.outputSchema ?? {} };
      },
    } });
  expect(accepted).toMatchObject({ ok: true });
  if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
  expect(JSON.stringify(accepted.snapshot).split(transcript)).toHaveLength(2);
  const parallel = built.definition.blocks.find(block => block.kind === 'parallel');
  if (parallel?.kind !== 'parallel') throw new Error('missing reviewers');
  for (const branch of parallel.branches) {
    const leaf = branch.blocks[0];
    if (leaf?.kind === 'action') expect(leaf.input.instructions).toMatchObject({ kind: 'text', input: expect.arrayContaining([{ kind: 'input', name: 'transcriptInput' }]) });
    else if (leaf?.kind === 'step') expect(leaf.input).toContainEqual({ kind: 'input', name: 'transcriptInput' });
  }
});

it('reuses the terminal result schema across participant rounds', () => {
  const review = ReviewStartInputSchema.parse({ scope: 'repository', instructions: 'Find defects.',
    reviewers: [{ kind: 'session', session: { serverId: 'home', sessionId: 'reviewer' } }] });
  const schema = () => {
    const built = buildReviewStepsWorkflowV1(review, { reviewId: 'review', roundOrdinal: 1 });
    const parallel = built.definition.blocks.find(block => block.kind === 'parallel');
    if (parallel?.kind !== 'parallel') throw new Error('missing reviewers');
    const leaf = parallel.branches[0]?.blocks[0];
    if (leaf?.kind !== 'step' || leaf.result?.kind !== 'json') throw new Error('missing result schema');
    return leaf.result.schema;
  };
  expect(schema()).toBe(schema());
});

it('keeps the exact mixed Review Document revision with the accepted operand', async () => {
  const subject = { kind: 'document', artifactId: 'release-notes', bodyVersion: 7 } as const;
  const edition = { ref: { kind: 'doc', artifactId: subject.artifactId, serverId: 'home' },
    revision: { headerVersion: 3, bodyVersion: subject.bodyVersion }, title: 'Release notes',
    markdown: 'The exact sentence reviewed by both reviewers.' } as const;
  const review = ReviewStartInputSchema.parse({ scope: 'document', subject, instructions: 'Find defects.',
    reviewers: [{ kind: 'engine', engineId: 'codex' }, { kind: 'session', session: { serverId: 'home', sessionId: 'reviewer' } }] });
  const built = buildReviewStepsWorkflowV1(review, { reviewId: 'review', roundOrdinal: 1 }, undefined, undefined,
    undefined, edition.title, edition);
  expect(validateWorkflowDefinition(built.definition)).toMatchObject({ valid: true });
  const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: built.definition,
    context: { source: { kind: 'inline' }, inputs: built.inputs, machineId: 'machine', executionTarget: { kind: 'session' },
      workspaceTarget: { project: { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' } },
      origin: { kind: 'direct', reviewRoundAdmitted: true }, authorization: { principal: { kind: 'host' } } },
    admission: { kind: 'user' }, effects: {
      resolveTargetAvailability: async () => true,
      resolveSessionTarget: async () => ({ address: { serverId: 'home', sessionId: 'reviewer' }, machineId: 'machine' }),
      admitSessionAuthority: async () => true,
      readActionContract: async id => {
        const spec = actionSpecToActionDefinitionV1(getActionSpec(id));
        return { inputSchema: spec.inputSchema, outputSchema: spec.outputSchema ?? {} };
      },
    } });
  expect(accepted).toMatchObject({ ok: true });
  if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
  expect(accepted.snapshot.inputs.request).toEqual(edition);
  expect(readAdmittedReviewWorkflowDocumentV1(accepted.snapshot)).toEqual({ subject, edition });
  expect(readAdmittedReviewWorkflowDocumentV1({ ...accepted.snapshot, origin: { kind: 'direct' } })).toBeUndefined();
  expect(readAdmittedReviewWorkflowDocumentV1({ ...accepted.snapshot, inputs: { ...accepted.snapshot.inputs,
    request: { ...edition, revision: { ...edition.revision, bodyVersion: 8 } } } })).toBeUndefined();
  expect(JSON.stringify(accepted.snapshot).split(edition.markdown)).toHaveLength(2);
});
