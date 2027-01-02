import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import './composedWorkflowHarnessCases.composed.testkit';
import { workflowTestCheckResultContractV1 } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { currentness, machineId, openRowProgress, projectDirectory, retainedConversationDefaults,
  rowFor, sealDirectAccepted, sessionInputBoundary, step, workflowDaemonProcess } from './composedWorkflowHarness.composed.testkit';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';

it.each(['negative', 'positive', 'legacy', 'malformed', 'execution failure'] as const)(
  'stores the outcome of an Agent check sent through the Session step executor (%s)', async kind => {
    const directory = await projectDirectory();
    const runId = randomUUID();
    const observation = { met: kind === 'positive', expected: 'The filter is listed', observed: kind === 'positive' ? 'Saved filter' : 'No filters' };
    const agentReply = kind === 'legacy' ? { completed: true } : { check: observation };
    const definition: WorkflowDefinitionV1 = {
      version: 1, purpose: 'test', inputs: [], defaults: retainedConversationDefaults(),
      blocks: [step('open_app'), step('step_1'), step('step_2'), step('check_2', { result: kind === 'legacy' ? { kind: 'json', schema: { type: 'object',
        additionalProperties: false, required: ['completed'], properties: { completed: { type: 'boolean', const: true } } } }
        : workflowTestCheckResultContractV1() })],
    };
    const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition });
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const sessionInput = sessionInputBoundary({ check_2: kind === 'execution failure' ? 'failed' : {
      kind: 'final_text', text: kind === 'malformed' ? 'The browser was unavailable' : JSON.stringify(agentReply),
    } });
    const coordinate = workflowDaemonProcess({ directory, storage, sessionInput });
    const run = await coordinate({ runId, attempt: 0, expectedRevision: storage.run().revision,
      accountCurrentness: currentness, acceptedEnvelope });
    const index = rowFor(storage, 'check_2')!;
    const progress = openRowProgress(storage, index);
    const records = ['$root', 'open_app', 'step_1', 'step_2', 'check_2'].map(blockId => {
      const row = rowFor(storage, blockId)!;
      return { index: row, progress: openRowProgress(storage, row) };
    });
    if (process.env.HAPPIER_REVIEW_TEST_RECORDS && kind !== 'legacy' && kind !== 'malformed') {
      await writeFile(join(process.env.HAPPIER_REVIEW_TEST_RECORDS, kind + '.json'), JSON.stringify({ records, revision: storage.run().revision }));
    }
    if (kind === 'malformed' || kind === 'execution failure') {
      expect(run.state).toBe('failed');
      expect(progress.reason?.code).not.toBe('browser_check_not_met');
      expect(progress).not.toHaveProperty('result');
      return;
    }
    expect(run.state).toBe(kind === 'negative' ? 'failed' : 'succeeded');
    expect(index.lifecycle).toBe(kind === 'negative' ? 'failed' : 'completed');
    expect(progress.result).toEqual(agentReply);
    if (kind === 'negative') expect(progress.reason).toMatchObject({ code: 'browser_check_not_met', message: observation.observed });
  },
);
