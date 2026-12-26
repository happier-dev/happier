import { describe, expect, it } from 'vitest';

import { ENGLISH_WORK_MAP_LABELS_V1, projectWorkMapV1 } from './workMapProjectionV1.js';
import type { WorkflowDefinitionV1 } from './workflowV1.js';

describe('projectWorkMapV1', () => {
  it('keeps a frozen child’s branches in its own scope with caller-supplied labels', () => {
    const defaults = { agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.test', localId: 'agent' } } };
    const step = (id: string) => ({
      kind: 'step' as const, id, document: { text: `${id} prompt`, references: [], attachments: [] },
      input: [], result: { kind: 'text' as const },
    });
    const source: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults, blocks: [
      step('check'), { kind: 'workflow', id: 'child', workflowRef: 'example:child', input: {} },
    ] };
    const child: WorkflowDefinitionV1 = { ...source, blocks: [{
      kind: 'if', id: 'gate',
      when: { kind: 'exists', value: { kind: 'literal', value: true } },
      then: [step('check')], otherwise: [step('amend')],
    }] };
    const labels = {
      ...ENGLISH_WORK_MAP_LABELS_V1, yes: 'Continue', otherwise: 'Change course',
      condition: (_block: unknown, definition: Pick<WorkflowDefinitionV1, 'blocks'>) => `Rule: ${definition.blocks[0]?.id}`,
    };
    const nodes = projectWorkMapV1(source, labels, { frozenChildren: { 'example:child': child } });
    const named = new Map(nodes.map(node => [node.nodeId, node]));

    expect(named.get('["child","gate"]')).toMatchObject({ labelDetail: 'Rule: gate', parentNodeId: 'child' });
    expect(named.get('["child","gate#then"]')).toMatchObject({ label: 'Continue', parentNodeId: '["child","gate"]' });
    expect(named.get('["child","gate#otherwise"]')?.label).toBe('Change course');
    expect(named.get('["child","check"]')).toMatchObject({ parentNodeId: '["child","gate#then"]', editTarget: { kind: 'block', blockId: 'child' } });
    expect(named.get('check')?.parentNodeId).toBeNull();
  });

  it('projects groupAlways, stepFailure, onRunFailure and alwaysAtEnd list roles with stable parents and edit targets', () => {
    const wait = (id: string, extra: Record<string, unknown> = {}) => ({
      kind: 'wait' as const, id, document: { text: id, references: [], attachments: [] }, ...extra,
    });
    const definition: WorkflowDefinitionV1 = {
      version: 1, inputs: [], defaults: {},
      blocks: [{
        kind: 'group',
        id: 'release',
        body: [wait('publish', { onFailure: { then: 'stop', steps: [wait('rollback')] } })],
        always: [wait('release_report')],
      }],
      onRunFailure: [wait('open_incident')],
      alwaysAtEnd: [wait('audit')],
    };

    const nodes = projectWorkMapV1(definition, ENGLISH_WORK_MAP_LABELS_V1);
    expect(nodes.map(({ nodeId, kind, parentNodeId }) => [nodeId, kind, parentNodeId])).toEqual([
      ['release', 'group', null],
      ['publish', 'wait', 'release'],
      ['publish#onFailure', 'stepFailure', 'publish'],
      ['rollback', 'wait', 'publish#onFailure'],
      ['release#always', 'groupAlways', 'release'],
      ['release_report', 'wait', 'release#always'],
      ['#onRunFailure', 'onRunFailure', null],
      ['open_incident', 'wait', '#onRunFailure'],
      ['#alwaysAtEnd', 'alwaysAtEnd', null],
      ['audit', 'wait', '#alwaysAtEnd'],
    ]);

    const byId = new Map(nodes.map((node) => [node.nodeId, node]));
    expect(byId.get('publish#onFailure')).toMatchObject({ blockId: 'publish', editTarget: { kind: 'block', blockId: 'publish' }, label: 'If it fails' });
    expect(byId.get('release#always')).toMatchObject({ blockId: 'release', editTarget: { kind: 'block', blockId: 'release' }, label: 'Always' });
    expect(byId.get('#onRunFailure')).toMatchObject({ editTarget: { kind: 'block', blockId: 'open_incident' }, label: 'If the Workflow fails' });
    expect(byId.get('#alwaysAtEnd')).toMatchObject({ editTarget: { kind: 'block', blockId: 'audit' }, label: 'Always at the end' });
  });

  it('exposes insertion points for the first step and run handlers only in the editable definition', () => {
    const source: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [{
      kind: 'wait', id: 'release', document: { text: 'Release', references: [], attachments: [] },
      onFailure: { then: 'continue' },
    }, {
      kind: 'workflow', id: 'child', workflowRef: 'builtin:review-and-converge', input: {},
    }] };
    const child: WorkflowDefinitionV1 = { ...source, blocks: source.blocks.slice(0, 1) };
    const frozenChildren = { 'builtin:review-and-converge': child };
    const handlers = (options?: Parameters<typeof projectWorkMapV1>[2]) =>
      projectWorkMapV1(source, ENGLISH_WORK_MAP_LABELS_V1, { frozenChildren, ...options })
        .filter(node => node.kind === 'stepFailure' || node.kind === 'onRunFailure' || node.kind === 'alwaysAtEnd')
        .map(node => [node.nodeId, node.editTarget]);

    expect(handlers({ editableLists: true })).toEqual([
      ['release#onFailure', { kind: 'block', blockId: 'release' }],
      ['#onRunFailure', null],
      ['#alwaysAtEnd', null],
    ]);
    expect(handlers()).toEqual([]);
  });

  it('exposes an empty Always connection only for the editable workflow, including when a child workflow is shown', () => {
    const group: WorkflowDefinitionV1['blocks'][number] = { kind: 'group', id: 'release', body: [{
      kind: 'wait', id: 'publish', document: { text: 'Publish', references: [], attachments: [] },
    }] };
    const child: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [group] };
    const definition: WorkflowDefinitionV1 = { ...child, blocks: [group, {
      kind: 'workflow', id: 'child', workflowRef: 'builtin:review-and-converge', input: {},
    }] };
    const frozenChildren = { 'builtin:review-and-converge': child };
    const editable = projectWorkMapV1(definition, ENGLISH_WORK_MAP_LABELS_V1, { frozenChildren, editableLists: true });
    expect(editable.filter(node => node.kind === 'groupAlways').map(node => node.nodeId)).toEqual(['release#always']);
    const reading = projectWorkMapV1(definition, ENGLISH_WORK_MAP_LABELS_V1, { frozenChildren });
    expect(reading.some(node => node.kind === 'groupAlways')).toBe(false);
  });

  it('draws an If\'s empty Otherwise only on the editable workflow, so a step can be added there (LAB-PARITY D5)', () => {
    const wait = (id: string) => ({ kind: 'wait' as const, id, document: { text: id, references: [], attachments: [] } });
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [{
      kind: 'if', id: 'gate',
      when: { kind: 'exists', value: { kind: 'literal', value: true } },
      then: [wait('check')], otherwise: [],
    }] };
    const branches = (options?: Parameters<typeof projectWorkMapV1>[2]) =>
      projectWorkMapV1(definition, ENGLISH_WORK_MAP_LABELS_V1, options)
        .filter(node => node.kind === 'thenBranch' || node.kind === 'otherwiseBranch')
        .map(node => [node.nodeId, node.parentNodeId]);

    expect(branches({ editableLists: true })).toEqual([['gate#then', 'gate'], ['gate#otherwise', 'gate']]);
    expect(branches()).toEqual([['gate#then', 'gate']]);
  });

  it('says which Finish always ends the run', () => {
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [
      { kind: 'finish', id: 'maybe', outcome: 'no_work', onlyWhen: { kind: 'exists', value: { kind: 'literal', value: true } } },
      { kind: 'finish', id: 'always', outcome: 'no_work' },
    ] };
    expect(projectWorkMapV1(definition, ENGLISH_WORK_MAP_LABELS_V1).map(node => [node.nodeId, node.endsRun === true]))
      .toEqual([['maybe', false], ['always', true]]);
  });
});
