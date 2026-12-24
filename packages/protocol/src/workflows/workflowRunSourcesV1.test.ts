import { expect, it } from 'vitest';
import { WorkflowDefinitionV1Schema } from './workflowV1.js';
import { readWorkflowRunSavedSourcesV1 } from './workflowRunSourcesV1.js';

const id = (digit: number) => `0000000${digit}-0000-4000-8000-000000000000`;
const definition = (...refs: string[]) => ({ version: 1, inputs: [], defaults: {}, blocks: refs.length
  ? refs.map((workflowRef, index) => ({ kind: 'workflow', id: `child-${index}`, workflowRef }))
  : [{ kind: 'action', id: 'list', actionId: 'session.list', input: {} }] });

it('brings the started Workflow and each saved Workflow inside it once, and leaves out one it cannot read', async () => {
  const bodies = new Map([[id(1), definition(id(2), id(3))], [id(2), definition(id(3), id(1), 'builtin:unknown', id(4))], [id(3), definition()]]);
  const reads: string[] = [];
  const read = async (artifactId: string) => {
    reads.push(artifactId);
    const body = bodies.get(artifactId);
    return body ? { artifactId, revision: { headerVersion: 1, bodyVersion: 1 }, header: { kind: 'workflow-definition.v1' },
      body: JSON.stringify({ kind: 'workflow-definition.v1', definition: body }), access: 'owner' as const, othersCanWrite: true } : null;
  };
  const saved = await readWorkflowRunSavedSourcesV1({ kind: 'saved', definitionId: id(1), revision: { headerVersion: 1, bodyVersion: 1 } }, read);
  expect(saved.map(source => source.artifactId)).toEqual([id(1), id(2), id(3)]);
  expect(saved[0]).not.toHaveProperty('othersCanWrite');
  expect(reads).toEqual([id(1), id(2), id(3), id(4)]);
  const inline = await readWorkflowRunSavedSourcesV1({ kind: 'inline', definition: WorkflowDefinitionV1Schema.parse(definition(id(3))) }, read);
  expect(inline.map(source => source.artifactId)).toEqual([id(3)]);
});
