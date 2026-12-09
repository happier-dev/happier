import { describe, expect, it } from 'vitest';

import { normalizeTaskInput, normalizeTaskResult } from './task';

describe('normalizeTaskInput', () => {
  it('infers create operation from TaskCreate tool names', () => {
    const normalized = normalizeTaskInput('TaskCreate', { subject: 'Do thing' });
    expect(normalized).toMatchObject({ operation: 'create', subject: 'Do thing' });
  });

  it('falls back to unknown operation for non-task tool names with primitive input', () => {
    const normalized = normalizeTaskInput('custom_tool', 123);
    expect(normalized).toEqual({ operation: 'unknown', value: 123 });
  });
});

describe('normalizeTaskResult', () => {
  it('preserves ordinary Task text containing literal metadata tags', () => {
    const output = 'hello\n<task_metadata>\nexample\n</task_metadata>\nworld';
    const normalized = normalizeTaskResult(output);
    expect(normalized).toEqual({ content: output });
    expect(normalized).not.toHaveProperty('_raw');
  });

  it('keeps already projected Task content when normalizing retained output', () => {
    const output = 'result\n<task_metadata>\nsession_id: provider-child\n</task_metadata>';
    const normalized = normalizeTaskResult({ output, content: 'result', status: 'ok' });
    expect(normalized).toMatchObject({ output, content: 'result', status: 'ok' });
  });

  it('normalizes output wrappers and preserves side fields', () => {
    expect(normalizeTaskResult({ output: 'result', status: 'ok' })).toMatchObject({ content: 'result', status: 'ok' });
  });
});
