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
});
