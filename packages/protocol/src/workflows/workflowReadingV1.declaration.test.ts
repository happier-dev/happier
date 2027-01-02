import { expect, it } from 'vitest';

import { bindWorkflowReadingV1, WorkflowReadingDeclarationV1Schema } from './workflowReadingV1.js';

it('reads a declared title for display and keeps it out of the saved binding', () => {
  const action = { pluginId: 'example.orders', localId: 'read' };
  const untitled = { measure: 'orders.time', unit: 'ms', granularity: 'hour' as const, subjectInput: 'order', previousSampleInput: 'previous' };
  const title = { key: 'plugins.orders.time', fallback: 'How long an order takes' };
  const declared = WorkflowReadingDeclarationV1Schema.parse({ ...untitled, title });
  expect(declared.title).toEqual(title);
  const bound = bindWorkflowReadingV1(action, declared, { order: 'first' });
  expect(bound).toBeDefined();
  expect(bound).toEqual(bindWorkflowReadingV1(action, untitled, { order: 'first' }));
});
