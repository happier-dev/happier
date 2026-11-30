import { isValidElement } from 'react';
import { describe, expect, it } from 'vitest';
import { TaskStatusGlyph } from '@happier-dev/plugin-ui';

import { projectTriageTaskDraftStatusV1 } from './taskDraftStatus.js';

const text = ((_key: string, fallback: string) => fallback) as Parameters<
  typeof projectTriageTaskDraftStatusV1
>[0]['text'];

// polish-1130 follow-up (a), owner 2026-11-30: the New task Status pill wears the status mark the list rows wear.
describe('projectTriageTaskDraftStatusV1', () => {
  it('leads the draft status with the same status mark as its row, for the chosen or default status', () => {
    const statuses = [
      {
        id: 'todo',
        label: 'To do',
        isDefault: true,
        state: { presentation: 'active', stage: 'unstarted' },
      },
      {
        id: 'doing',
        label: 'In progress',
        state: { presentation: 'active', stage: 'started' },
      },
    ] as const;
    const mark = (value: unknown) =>
      projectTriageTaskDraftStatusV1({
        statuses,
        value,
        text,
        onChange: () => undefined,
      }).property?.valueLeading;
    const chosen = mark('doing');
    expect(
      isValidElement(chosen) && chosen.type === TaskStatusGlyph
        ? (chosen.props as { category: string }).category
        : null,
    ).toBe('started');
    const untouched = mark(undefined);
    expect(
      isValidElement(untouched) && untouched.type === TaskStatusGlyph
        ? (untouched.props as { category: string }).category
        : null,
    ).toBe('unstarted');
  });
});
