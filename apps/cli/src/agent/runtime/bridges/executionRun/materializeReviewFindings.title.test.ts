import { expect, it } from 'vitest';
import type { ExecutionRunState } from './executionRunTypes';
import { materializeReviewFindings } from './materializeReviewFindings';

const run = { runId: 'run-1', callId: 'call-1', backendId: 'panel', intent: 'review', intentInput: {} } as unknown as ExecutionRunState;

async function materializedFinding(finding: Readonly<{ title: string; summary: string }>) {
  const result = await materializeReviewFindings({ run, expectFindings: true, toolResult: { output: {} },
    structuredMeta: { kind: 'review_findings.v2', payload: {
      runRef: { runId: 'run-1', callId: 'call-1', backendId: 'panel' }, summary: 'Reviewed.', overviewMarkdown: 'Reviewed.',
      findings: [{ id: 'f1', severity: 'high', category: 'correctness', ...finding }], questions: [], assumptions: [], generatedAtMs: 1,
    } } } as Parameters<typeof materializeReviewFindings>[0]);
  const { title, summary } = (result.toolResult.output as { findings: Array<{ title: string; summary: string }> }).findings[0]!;
  return { title, summary };
}

it('titles a finding with its first sentence when a review tool gives one paragraph for both', async () => {
  const paragraph = 'The condition is inverted. With owner_id=1, `may_edit(3, 1)` returns True. Strangers can edit.';
  expect(await materializedFinding({ title: paragraph, summary: paragraph })).toEqual({
    title: 'The condition is inverted', summary: 'With owner_id=1, `may_edit(3, 1)` returns True. Strangers can edit.' });
  // The tool's first line became the title; the rest of its text follows.
  expect(await materializedFinding({ title: 'Totals drop a line. The loop stops early.',
    summary: 'Totals drop a line. The loop stops early.\n\nUse len(items).' })).toEqual({
    title: 'Totals drop a line', summary: 'The loop stops early.\n\nUse len(items).' });
  expect(await materializedFinding({ title: 'Compare the owner', summary: 'Compare the owner\n\n`!=` lets strangers in.' }))
    .toEqual({ title: 'Compare the owner', summary: '`!=` lets strangers in.' });
  // A tool that prints its title in bold: the title is already set off, so its marks go.
  expect(await materializedFinding({ title: '**Compare the owner**', summary: '**Compare the owner**\n\n`!=` lets strangers in.' }))
    .toEqual({ title: 'Compare the owner', summary: '`!=` lets strangers in.' });
});

it('keeps a title its reviewer wrote', async () => {
  for (const finding of [
    { title: 'Check the owner first', summary: 'The owner is refused.' },
    { title: 'Reads v1.2 files. Then stops.', summary: 'Another text.' },
    { title: 'Missing rollback', summary: 'Missing rollback' },
  ]) expect(await materializedFinding(finding)).toEqual(finding);
});
