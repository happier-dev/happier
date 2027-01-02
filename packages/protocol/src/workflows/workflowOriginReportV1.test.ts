import { describe, expect, it } from 'vitest';

import {
  ScopedWorkflowOriginReportRequestSchema,
  ScopedWorkflowOriginReportResponseSchema,
} from './workflowOriginReportV1.js';

describe('scoped Workflow origin report', () => {
  const report = { runId: 'run-1', revision: 1, content: { t: 'encrypted', c: 'ciphertext' } };

  it('keeps the Workflow origin report readable when Home adds response metadata', () => {
    expect(ScopedWorkflowOriginReportResponseSchema.parse({
      report: { ...report, newPresentation: true, content: { ...report.content, newMetadata: true } },
      newResponseField: true,
    })).toEqual({ report });
  });

  it('requires the known ciphertext and leaves report requests exact', () => {
    for (const content of [{ t: 'plain', c: 'ciphertext' }, { t: 'encrypted' }]) {
      expect(ScopedWorkflowOriginReportResponseSchema.safeParse({ report: { ...report, content } }).success).toBe(false);
    }
    expect(ScopedWorkflowOriginReportRequestSchema.safeParse({
      operation: 'ack', runId: 'run-1', revision: 1, newRequestField: true,
    }).success).toBe(false);
  });
});
