import { normalizeScmRepoRootRelativePath } from '../../scm/pathScope.js';
import { buildReviewFindingsVerifyInstructionsV1 } from '../../reviews/reviewFindingsApplyInputV1.js';
import type { WorkflowAuthoredProducerRef, WorkflowCondition } from '../workflowReferenceV1.js';
import { WorkflowDefinitionV1Schema, walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, type WorkflowBlock, type WorkflowDefinitionV1 } from '../workflowV1.js';
import { document, literal, result } from './definitionParts.js';

/** Git paths are repository-relative. A root file or a finding without a file belongs to the root group. */
export function groupReviewImplementationFindingsV1(
  findings: readonly Readonly<{ commentIds: readonly string[]; path?: string }>[],
  pathStyle: 'posix' | 'win32',
): string[][] {
  const groups = new Map<string, Set<string>>();
  for (const finding of findings) {
    const path = normalizeScmRepoRootRelativePath(finding.path ?? '', pathStyle);
    const folder = path.ok && path.relativePath.includes('/') ? path.relativePath.split('/')[0]! : '';
    const bucket = groups.get(folder) ?? new Set<string>();
    for (const id of finding.commentIds) bucket.add(id);
    if (bucket.size) groups.set(folder, bucket);
  }
  return [...groups.values()].map(group => [...group]);
}

/** The linked Review whose content key an inline implementation needs at admission. */
export function readImplementReviewFindingsWorkflowReviewV1(definition: WorkflowDefinitionV1): string | undefined {
  const reviewIds = new Set<string>();
  for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))) {
    if (block.kind !== 'action' || block.actionId !== 'review.apply' || !block.input?.linkImplementation) continue;
    const review = block.input.reviewId;
    if (review?.kind !== 'literal' || typeof review.value !== 'string' || !review.value.trim()) return undefined;
    reviewIds.add(review.value);
  }
  return reviewIds.size === 1 ? reviewIds.values().next().value : undefined;
}

export function buildImplementReviewFindingsWorkflowV1(params: Readonly<{
  reviewId: string;
  groups: readonly (readonly string[])[];
  checkFix: boolean;
}>) {
  const { reviewId, groups, checkFix } = params;
  const body: WorkflowBlock[] = [{
    kind: 'action', id: 'prepare', name: 'Prepare selected findings', actionId: 'review.apply',
    input: { reviewId: literal(reviewId), destination: literal('prompt'),
      commentIds: { kind: 'item', field: 'value', path: ['commentIds'] },
      linkImplementation: { kind: 'item', field: 'value', path: ['first'] },
      ...(checkFix ? { checkFix: literal(true) } : {}) },
  }];
  const outer = { kind: 'outer', levels: 1 } as const;
  const producer = (blockId: string): WorkflowAuthoredProducerRef => ({ blockId, scope: { kind: 'current' } });
  const from = (blockId: string) => ({ kind: 'from_step' as const, producer: producer(blockId) });
  const workspace = groups.length === 1 ? { kind: 'project_checkout' } as const
    : { kind: 'new_worktree', source: { kind: 'original' } } as const;
  const baseline = result('baseline', ['entries', 0, 'sha']);
  const fixingCommit = result('head', ['entries', 0, 'sha']);
  const freshCommit: WorkflowCondition = { kind: 'all', conditions: [
    { kind: 'exists', value: baseline }, { kind: 'exists', value: fixingCommit },
    { kind: 'compare', operator: 'neq', left: baseline, right: fixingCommit },
  ] };
  const work: WorkflowBlock[] = [];
  if (checkFix) work.push({
    kind: 'action', id: 'baseline', name: 'Read the starting commit',
    actionId: 'scm.log.list', input: { limit: literal(1) }, execution: { workspace },
  });
  work.push({
    kind: 'step', id: 'fix', name: 'Implement the findings', result: { kind: 'text' },
    document: document('Carry out the prepared verification and fix request for this group of findings.'),
    input: [result('prepare', ['prompt'], outer)],
    execution: { participant: { kind: 'input', name: 'implementer' },
      workspace: checkFix ? from('baseline') : workspace },
  });
  if (checkFix) work.push({
    kind: 'action', id: 'head', name: 'Pin the fixing commit', actionId: 'scm.log.list',
    input: { limit: literal(1), cwd: { kind: 'workspace', producer: producer('fix'), field: 'directory' } },
    execution: { workspace: from('fix') },
  }, {
    kind: 'if', id: 'has-fixing-commit', name: 'Check the new commit', when: freshCommit, otherwise: [],
    then: [{
      kind: 'action', id: 'read-fixed-findings', name: 'Read the selected findings after implementation',
      actionId: 'reviews.comments.list',
      input: { reviewId: literal(reviewId), includeHistory: literal(true), allPages: literal(true),
        commentIds: result('prepare', ['commentIds'], { kind: 'outer', levels: 2 }) },
    }, {
      kind: 'step', id: 'check', name: 'Double-check the fix', result: { kind: 'text' },
      reviewVerification: result('prepare', ['verification'], { kind: 'outer', levels: 2 }),
      execution: { participant: { kind: 'input', name: 'checker' },
        workspace: { kind: 'from_step', producer: { blockId: 'fix', scope: outer } },
        executionTarget: { kind: 'detached_run' }, permissionMode: 'read-only' },
      document: document([
        buildReviewFindingsVerifyInstructionsV1(true),
        'Read the exact supplied Git commit and its change. Judge the committed code at that revision, not the working directory.',
        'Check only the supplied comments. If a fix is present, record suggest_ignore with suggestionReason.kind "already_fixed".',
      ].join('\n')),
      input: [result('head', ['entries', 0, 'sha'], outer), literal(reviewId), result('read-fixed-findings', ['items'])],
    }],
  });
  body.push({ kind: 'if', id: 'implement-accepted', name: 'Implement the accepted findings',
    when: { kind: 'compare', operator: 'eq', left: result('prepare', ['status']), right: literal('prepared') }, then: work, otherwise: [] });
  return WorkflowDefinitionV1Schema.parse({
    version: 1, defaults: {}, inputs: [
      { name: 'implementer', presentation: { title: { key: 'reviewWalkthrough.detail.implementer', fallback: 'Who implements the findings' } }, valueType: 'json', required: true, inputType: { hostType: 'agentParticipant' } },
      ...(checkFix ? [{ name: 'checker', presentation: { title: { key: 'reviewWalkthrough.detail.fixChecker', fallback: 'Who checks the fixes' } }, valueType: 'json', required: true, inputType: { hostType: 'agentParticipant' } }] : []),
    ],
    blocks: [{ kind: 'loop', id: 'groups', name: 'For each group of findings',
      repetition: { kind: 'items', items: literal(groups.map((commentIds, index) => ({ commentIds: [...commentIds], first: index === 0 }))),
        execution: 'parallel', failurePolicy: 'collect_outcomes' },
      body }],
  });
}
