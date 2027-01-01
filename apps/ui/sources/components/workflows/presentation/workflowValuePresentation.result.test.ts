import { expect, it } from 'vitest';

import { t } from '@/text';
import { formatWorkflowValueReference } from './workflowValuePresentation';

const keep = { kind: 'step' as const, id: 'keep', name: 'Keep the result', document: { text: 'x', references: [], attachments: [] },
    input: [], result: { kind: 'text' as const } };
const producer = { blockId: 'keep', scope: { kind: 'current' as const } };

it('names a step’s result without repeating the noun its name already ends with', () => {
    expect(formatWorkflowValueReference({ blocks: [keep] }, { kind: 'result', producer, path: [] })).toBe('Result of “Keep the result”');
});

it('counts a field in a row by its step and field, as every other sentence names it', () => {
    const field = formatWorkflowValueReference({ blocks: [keep] }, { kind: 'result', producer, path: ['verdict'] });
    expect(formatWorkflowValueReference({ blocks: [keep] }, { kind: 'loop_trailing_count', producer, path: ['verdict'], equals: 'done' }))
        .toBe(t('workflows.input.trailingCount', { source: field, value: '“done”' }));
});
