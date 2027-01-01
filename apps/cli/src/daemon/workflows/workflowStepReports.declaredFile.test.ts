import { realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { createDeclaredWorkflowStepReportPublication, createWorkflowStepReportPreparation } from './workflowStepReports';

describe('declared cloud Workflow report', () => {
  it.each([
    { status: 'posted', artifactId: 'kept-artifact' },
    { status: 'discarded', reason: 'report_account_encryption_changed' },
  ] as const)('reports the declared file as $status when the Agent names another file', async outcome => {
    const directory = await realpath(await createTempDir('declared-workflow-report-'));
    try {
      await writeFile(join(directory, 'notes.md'), '# Authored report');
      await writeFile(join(directory, 'different.md'), '# Agent choice');
      const observed: Array<{ runId: string; invocationId: string; contents: string }> = [];
      const prepare = createWorkflowStepReportPreparation(
        async () => { throw new Error('The plain cloud path must use admitted Run custody'); },
        createDeclaredWorkflowStepReportPublication({ machineId: 'running-machine',
          publish: async (target, bytes) => {
            observed.push({ ...target, contents: Buffer.from(bytes).toString('utf8') });
            return outcome;
          },
        }),
      );
      const outcomes: unknown[] = [];
      const result = prepare({ runId: 'accepted-run', recordId: 'admitted-step', directory, sessionId: 'step-session',
        recordReportOutcome: received => outcomes.push(received),
        step: { kind: 'step', id: 'step', name: 'Write the report', input: [], document: { text: 'Write the report', references: [], attachments: [] },
          result: { kind: 'text' }, reportFile: { name: 'notes.md', mimeType: 'text/markdown' } },
        result: JSON.stringify({ summary: 'Finished', deliverables: [{ kind: 'workspace_file', path: 'different.md' }] }),
      });
      if (!('wait' in result)) throw new Error('Expected the report effect');
      const answer = await result.wait();
      expect(answer).toContain('notes.md');
      expect(answer).not.toContain('[object Object]');
      expect(outcomes).toEqual([outcome]);
      expect(observed).toEqual([{ runId: 'accepted-run', invocationId: 'admitted-step', contents: '# Authored report' }]);
    } finally {
      await removeTempDir(directory);
    }
  });
});
