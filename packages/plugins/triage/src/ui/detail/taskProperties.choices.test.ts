import type { PropertyChoice } from '@happier-dev/plugin-ui';
import { describe, expect, it } from 'vitest';

import { INTERNAL_TASK_SOURCE_V1 } from '../../internalTasks/identity.js';
import { projectTriageTaskPropertiesV1 } from './taskProperties.js';

const text = ((_key: string, fallback: string) => fallback) as Parameters<typeof projectTriageTaskPropertiesV1>[0]['text'];
const base = {
  fields: ['assigneeIds', 'labelIds'] as const,
  values: { assigneeIds: ['gone-user'], labelIds: ['bug'] },
  candidates: new Map(),
  commit: () => undefined,
  text,
};


/** A property's choices as its picker reads them (round-8: the projector hands a reader). */
function listed(list: readonly PropertyChoice[] | Readonly<{ read(): readonly PropertyChoice[] }>): readonly PropertyChoice[] {
  return 'read' in list ? list.read() : list;
}

describe('task properties with a source directory', () => {
  it('names the Account of a Happier Task\u2019s people, on the pill and in the picker, and never for another source', () => {
    const faces: unknown[] = [];
    const project = (source: typeof INTERNAL_TASK_SOURCE_V1 | undefined) => {
      const items = projectTriageTaskPropertiesV1({ ...base, fields: ['assigneeIds'], values: { assigneeIds: ['ada'] },
        ...(source === undefined ? {} : { source }), assigneeLabels: new Map([['ada', 'Ada']]),
        assigneeDirectory: { choices: [{ id: 'ada', label: 'Ada' }], state: { status: 'ready' } },
        assigneeFace: (name, accountId) => { faces.push([name, accountId]); return name; } });
      const editor = items[0]!.editor!;
      return editor.kind === 'choice' || editor.kind === 'choices' ? listed(editor.choices) : [];
    };
    expect(project(INTERNAL_TASK_SOURCE_V1)).toEqual([{ id: 'ada', label: 'Ada', person: 'Ada', personAccountId: 'ada' }]);
    expect(project(undefined)).toEqual([{ id: 'ada', label: 'Ada', person: 'Ada' }]);
    expect(faces).toEqual([['Ada', 'ada'], ['Ada', undefined]]);
  });
  it('never shows the Account id of a person on a Happier Task whom the directory cannot name', () => {
    const items = projectTriageTaskPropertiesV1({ ...base, source: INTERNAL_TASK_SOURCE_V1, fields: ['assigneeIds'],
      values: { assigneeIds: ['b75efce3-account'] }, assigneeDirectory: { choices: [], state: { status: 'ready' } } });
    expect(items[0]).toMatchObject({ value: 'Someone' });
    const editor = items[0]!.editor!;
    expect(editor.kind === 'choice' && listed(editor.choices)).toMatchObject([{ id: 'b75efce3-account', label: 'Someone' }]);
  });
  it('shows the source priority label while preserving its numeric edit value', () => {
    const items = projectTriageTaskPropertiesV1({ ...base, fields: ['priority'], values: { priority: 2 },
      facts: [{ id: 'priority', importance: 'secondary', value: { kind: 'text', value: 'High' } }] });
    expect(items[0]).toMatchObject({ value: 'High', editor: { kind: 'number', value: 2 } });
  });
  it('offers people and labels as searchable choices, keeping a current value the directory no longer lists', () => {
    const items = projectTriageTaskPropertiesV1({
      ...base,
      fieldChoices: {
        assigneeIds: [{ id: 'ada', label: 'ada' }],
        labelIds: [{ id: 'bug', label: 'bug' }, { id: 'docs', label: 'docs' }],
      },
    });
    const assignees = items.find(item => item.id === 'assigneeIds')!.editor!;
    expect(assignees).toMatchObject({ kind: 'choices', searchable: true, value: ['gone-user'] });
    expect(assignees.kind === 'choices' && listed(assignees.choices)).toEqual([
      { id: 'ada', label: 'ada', person: 'ada' },
      { id: 'gone-user', label: 'gone-user', person: 'gone-user' },
    ]);
    const labels = items.find(item => item.id === 'labelIds')!.editor!;
    expect(labels).toMatchObject({ kind: 'choices', searchable: true, chips: true });
    expect(labels.kind === 'choices' && listed(labels.choices).map(choice => choice.id)).toEqual(['bug', 'docs']);
    expect(labels.kind === 'choices' && listed(labels.choices).every(choice => choice.person === undefined)).toBe(true);
  });

  it('commits the whole chosen set for the one field changed', () => {
    const commits: unknown[] = [];
    const items = projectTriageTaskPropertiesV1({
      ...base, commit: (fields) => { commits.push(fields); },
      fieldChoices: { assigneeIds: [{ id: 'ada', label: 'ada' }] },
    });
    const editor = items.find(item => item.id === 'assigneeIds')!.editor!;
    if (editor.kind === 'choices') void editor.onCommit(['gone-user', 'ada']);
    expect(commits).toEqual([{ assigneeIds: ['gone-user', 'ada'] }]);
  });

  it('never offers typed assignees: without a directory the picker keeps the current people and says why it lists no others', () => {
    const items = projectTriageTaskPropertiesV1({ ...base, assigneeLabels: new Map([['gone-user', 'Grace Hopper']]) });
    const editor = items.find(item => item.id === 'assigneeIds')!.editor!;
    expect(editor).toMatchObject({ kind: 'choices', value: ['gone-user'], directory: { status: 'unavailable' } });
    expect(editor.kind === 'choices' && listed(editor.choices)).toEqual([{ id: 'gone-user', label: 'Grace Hopper', person: 'Grace Hopper' }]);
  });

  it('says the Agent a task is assigned to, never that nobody has it', () => {
    const unassigned = { ...base, values: { assigneeIds: [] } };
    expect(projectTriageTaskPropertiesV1(unassigned)[0]).toMatchObject({ value: null, clearLabel: 'Unassigned' });
    expect(projectTriageTaskPropertiesV1({ ...unassigned, assignedAgent: 'OpenCode' })[0]).toMatchObject({ value: 'OpenCode' });
    // Its own mark stands beside its name, never a person's face.
    const agent = { assignedAgent: 'OpenCode', assignedAgentMark: 'mark', assigneeFace: (name: string) => `face of ${name}` };
    expect(projectTriageTaskPropertiesV1({ ...unassigned, ...agent })[0]).toMatchObject({ valueLeading: 'mark' });
    expect(projectTriageTaskPropertiesV1({ ...unassigned, ...agent, fields: [] })[0]).toMatchObject({ value: 'OpenCode', valueLeading: 'mark' });
    expect(projectTriageTaskPropertiesV1({ ...base, ...agent })[0]).toMatchObject({ valueLeading: 'face of gone-user' });
    // A person named beside it is still the assignee.
    expect(projectTriageTaskPropertiesV1({ ...base, assignedAgent: 'OpenCode' })[0]).toMatchObject({ value: 'gone-user' });
  });

  it('keeps typed names where the source offers no directory for that field', () => {
    const items = projectTriageTaskPropertiesV1({ ...base, fieldChoices: { assigneeIds: [{ id: 'ada', label: 'ada' }] } });
    expect(items.find(item => item.id === 'labelIds')!.editor!.kind).toBe('list');
  });
});
