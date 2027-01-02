import { describe, expect, it, vi } from 'vitest';

vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock();
});

const { formatWorkflowFieldLabel, formatWorkflowValueReference, formatWorkflowTriggerEventLabel } =
  await import('./workflowValuePresentation');

describe('a trigger event reference read as words (#184 F3)', () => {
  it('preserves a readable one-word plugin event name', () => {
    expect(formatWorkflowTriggerEventLabel({ pluginId: 'happier.example', localId: 'changed' }, null))
      .toBe('Changed');
  });

  it('names a plugin Event by its readable offline name without exposing its raw identity', () => {
    const label = formatWorkflowValueReference(
      { blocks: [] },
      {
        kind: 'trigger_event',
        event: { pluginId: 'happier.sentry', localId: 'issue-transition' },
        path: ['issueRef'],
      },
    );
    expect(label).not.toContain('happier.sentry');
    expect(label).not.toContain('/');
    expect(label).toBe(
      `Issue transition · ${formatWorkflowFieldLabel('issueRef')}`,
    );
  });

  it('preserves the category caller until it receives a loaded event name', () => {
    expect(formatWorkflowTriggerEventLabel({ pluginId: 'happier.sentry', localId: 'issue-transition' }))
      .toBe('Issue transition');
  });

  it('uses the picker name for the built-in Task becomes Ready Event offline', () => {
    expect(formatWorkflowTriggerEventLabel({ pluginId: 'happier.triage', localId: 'task-ready' }, null))
      .toBe('plugins.triage.text.taskBecomesReady');
  });

  it('names an Action phase event in words', () => {
    const label = formatWorkflowValueReference(
      { blocks: [] },
      {
        kind: 'trigger_event',
        event: { kind: 'action', phase: 'before' },
        path: [],
      },
    );
    expect(label).toBe('Before action');
  });
});
