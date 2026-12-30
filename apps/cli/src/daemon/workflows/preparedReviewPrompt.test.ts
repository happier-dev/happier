import { expect, it } from 'vitest';
import { MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { ReviewPreparedRoundV1Schema } from '@happier-dev/protocol/reviews/reviewRoundActionsV1';
import { materializeWorkflowStepInput } from './input';

const file = (path: string, unifiedDiff: string) => ({ path, changeKind: 'modified', binary: false, generated: false, lockfile: false,
  linesAdded: 1, linesRemoved: 0, evidence: { state: 'available' as const, unifiedDiff }, occurrences: [] });
const prepare = (files: ReturnType<typeof file>[]) => {
  const comparison = { id: 'a'.repeat(64), source: { kind: 'revisionRange' as const, baseOid: 'b'.repeat(40), headOid: 'c'.repeat(40) },
    repository: { rootPath: '/repo' }, endpoints: { before: 'b'.repeat(40), after: 'c'.repeat(40) },
    inventory: { state: 'complete' as const, files, reasons: [] }, freshness: 'current' as const, attributionScope: 'unknown' as const };
  return ReviewPreparedRoundV1Schema.parse({ reviewRound: { reviewId: 'review', roundOrdinal: 1 }, comparisonId: comparison.id, comparison });
};
const materialize = (prepared: ReturnType<typeof prepare>) => materializeWorkflowStepInput({
  document: { text: 'Review this change.', references: [], attachments: [] }, references: [{ kind: 'input', name: 'prepared', path: [] }],
  runtime: { inputs: { prepared: JSON.parse(JSON.stringify(prepared)) }, resolveResult: async () => { throw new Error('unused'); }, resolveWorkspace: async () => { throw new Error('unused'); } },
});

it('names changes that do not fit a reviewer input and keeps the round the host reads back', async () => {
  const prepared = prepare([file('large.ts', `@@ -0,0 +1 @@\n+${'<'.repeat(MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES / 2)}\n`),
    file('small.ts', '@@ -0,0 +1 @@\n+const small = true;\n')]);
  const input = await materialize(prepared);

  expect(Buffer.byteLength(input.text, 'utf8')).toBeLessThanOrEqual(MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES);
  expect(input.text).toContain('const small = true;');
  expect(input.text).toContain('Changes not shown here: large.ts');
  expect(input.values).toEqual([prepared]);
});

it('keeps a near-limit patch whole alongside the omitted paths and checkout instructions', async () => {
  const maxBytes = MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES;
  const omitted = Array.from({ length: 12 }, (_, index) =>
    file(`src/${'nested/'.repeat(12)}file-${index}.ts`, '<'.repeat(maxBytes / 2)));
  const patchHead = '@@ -0,0 +1 @@\n+';
  const patchTail = '\n+export const complete = true;\n';
  const baseline = await materialize(prepare([file('included.ts', patchHead + patchTail), ...omitted]));
  const body = 'a'.repeat(maxBytes - Buffer.byteLength(baseline.text, 'utf8') - 32);
  const input = await materialize(prepare([
    file('included.ts', patchHead + body + patchTail),
    ...omitted.slice(0, -1),
    file(omitted.at(-1)!.path, patchHead + 'b'.repeat(96) + '\n'),
  ]));

  expect(Buffer.byteLength(input.text, 'utf8')).toBeLessThanOrEqual(maxBytes);
  expect(input.text.includes(`Changes in included.ts:\\n${patchHead.replace('\n', '\\n')}${body}`)).toBe(true);
  expect(input.text).toContain('+export const complete = true;');
  expect(input.text).toContain(`Changes not shown here: ${omitted.map(entry => entry.path).join(', ')}`);
  expect(input.text).toContain('comparing the before and after revisions in the repository folder');
  expect(input.text).toContain('return a partial review');
});
