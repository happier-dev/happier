import { describe, expect, it } from 'vitest';

import { WorkflowGoalConditionV1Schema } from './workflowGoalConditionsV1.js';
import { WorkflowAddressedReadingV1Schema } from './workflowReadingV1.js';
import { executeWorkflowExperimentV1, WorkflowExperimentInputV1Schema } from './workflowExperimentV1.js';

const invocation = { runId: 'run', invocationRecordId: 'sample', invocationAttempt: '1' };
const observation = { kind: 'value', measure: 'latency', subject: 'home', unit: 's',
  value: 1.8, coverage: 'complete', period: { from: 0, to: 10 } } as const;

describe('Experiment measurement admission', () => {
  it('accepts a measured sample with a revision and refuses a catalog sample without one', async () => {
    const report = { reading: observation, source: { invocation, revision: 'abc', environment: 'local', runner: 'machine' } };
    const catalog = { reading: observation, source: { kind: 'catalog', invocation,
      action: { pluginId: 'com.acme.metrics', localId: 'latency' } } };
    const admitted = WorkflowExperimentInputV1Schema.parse({ phase: 'sample', reading1: report });
    await expect(executeWorkflowExperimentV1(admitted, async () => undefined, async () => undefined)).resolves.toEqual(report);
    expect(WorkflowAddressedReadingV1Schema.safeParse(catalog).success).toBe(true);
    expect(WorkflowExperimentInputV1Schema.safeParse({ phase: 'sample', reading1: catalog }).success).toBe(false);
  });

  it('explains why a command reading without a revision cannot establish a baseline', async () => {
    const report = { reading: observation, source: { invocation, environment: 'local', runner: 'machine' } };
    const input = WorkflowExperimentInputV1Schema.parse({
      phase: 'read_baseline', baseline: [{ results: { 'baseline-evidence': report } }],
    });
    await expect(executeWorkflowExperimentV1(input, async () => undefined, async () => undefined)).resolves.toEqual({
      hasValue: false, reason: 'revision_unavailable',
    });
  });

  it('requires the names of the criteria measured by the Experiment command', async () => {
    const criterion = { kind: 'measure', id: 'speed', name: 'Page speed', mustStay: false, proof: 'self',
      unit: 's', comparator: 'lt', target: '2', precision: 1 };
    const input = {
      phase: 'rule', objective: 'Speed up the home page', goodEnough: null, aimFor: '',
      measurement: 'measure.sh', confirmation: '', confirmationReset: '', repeats: 2,
      misses: 0, strikes: 1, boldness: 'careful',
    };
    const named = WorkflowExperimentInputV1Schema.parse({
      ...input, conditions: [{ ...criterion, measure: 'latency', subject: 'home' }],
    });
    await expect(executeWorkflowExperimentV1(named, async () => undefined, async () => undefined)).resolves.toMatchObject({
      samples: [{ measure: 'latency', subject: 'home', unit: 's' }, { measure: 'latency', subject: 'home', unit: 's' }],
    });
    const withSource = { ...criterion, source: { kind: 'command',
      input: { command: 'measurement.sh' }, report: { kind: 'reading' } } };
    expect(WorkflowGoalConditionV1Schema.safeParse(withSource).success).toBe(true);
    expect(WorkflowExperimentInputV1Schema.safeParse({ ...input, conditions: [withSource] }).success).toBe(false);
  });
});
