import { describe, expect, it } from 'vitest';

import * as workflows from './index.js';

describe('Pull request admission facts', () => {
  const historical = {
    occurrenceKey: 'github-checks-occurrence',
    repository: 'acme/widgets',
    headSha: 'a'.repeat(40),
    number: 7,
  };

  it('keeps an omitted repair decision distinct from the admitted checks decisions', () => {
    const schema = workflows.WorkflowPrAdmissionReviewFactsV1Schema;
    expect(schema.parse(historical)).toEqual(historical);
    for (const automaticLocatorRepair of [true, false]) {
      const current = { ...historical, automaticLocatorRepair };
      expect(schema.parse(current)).toEqual(current);
    }
    expect(schema.safeParse({ ...historical, automaticLocatorRepair: 'false' }).success).toBe(false);
  });
});

describe('Workflow storage operation authority', () => {
  it('requires executor proof for worker writes and unknown operations while admitting Account reads and controls', () => {
    const classifier = workflows.isWorkflowRunExecutorStorageOperationV1;
    expect(classifier).toBeTypeOf('function');
    for (const operation of ['get', 'read_state.set', 'wait', 'list', 'invocations.list', 'invocations.get', 'invocations.current', 'invocations.publish_draft', 'invocations.complete_review', 'invocations.recover', 'pause', 'resume', 'cancel', 'delete', 'run-key.census', 'run-key.commit']) {
      expect(classifier(operation)).toBe(false);
    }
    for (const operation of ['admit', 'initialize', 'accepted-snapshot.resolve', 'invocations.admit', 'invocations.fact', 'transition', 'recovery.list', 'result-delivery.settle', 'managed-birth.lookup', 'future-operation', undefined]) {
      expect(classifier(operation)).toBe(true);
    }
  });
});
