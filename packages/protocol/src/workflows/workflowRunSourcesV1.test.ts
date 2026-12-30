import { expect, it } from 'vitest';
import { WorkflowDefinitionV1Schema } from './workflowV1.js';
import { readWorkflowRunNamedSessionIdsV1, readWorkflowRunSavedSourcesV1 } from './workflowRunSourcesV1.js';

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
  const saved = await readWorkflowRunSavedSourcesV1({ kind: 'saved', definitionId: id(1), revision: { headerVersion: 1, bodyVersion: 1 } }, read, 'person');
  expect(saved.map(source => source.artifactId)).toEqual([id(1), id(2), id(3)]);
  expect(saved[0]).not.toHaveProperty('othersCanWrite');
  expect(reads).toEqual([id(1), id(2), id(3), id(4)]);
  const inline = await readWorkflowRunSavedSourcesV1({ kind: 'inline', definition: WorkflowDefinitionV1Schema.parse(definition(id(3))) }, read, 'person');
  expect(inline.map(source => source.artifactId)).toEqual([id(3)]);
});

it.each([false, true])('reads only the edited draft and its current children for Session targets (original used: %s)', async (usesOriginal) => {
  const withSession = (sessionId: string, ...refs: string[]) => ({ ...definition(...refs), blocks: [
    ...definition(...refs).blocks,
    { kind: 'action', id: 'send', actionId: 'session.message.send', input: { sessionId: { kind: 'literal', value: sessionId } } },
  ] });
  const bodies = new Map([
    [id(1), withSession('original-session', id(2))],
    [id(2), withSession('old-child-session')],
    [id(3), withSession('current-child-session', ...(usesOriginal ? [id(1)] : []))],
  ]);
  const reads: string[] = [];
  const source = { kind: 'inline' as const, sourceArtifactId: id(1),
    definition: WorkflowDefinitionV1Schema.parse(withSession('draft-session', id(3))) };
  const savedSources = await readWorkflowRunSavedSourcesV1(source, async artifactId => {
    reads.push(artifactId);
    return { artifactId, revision: { headerVersion: 1, bodyVersion: 1 }, header: { kind: 'workflow-definition.v1' },
      body: JSON.stringify({ kind: 'workflow-definition.v1', definition: bodies.get(artifactId) }), access: 'owner' as const };
  }, 'person');
  expect(reads.sort()).toEqual(usesOriginal ? [id(1), id(2), id(3)] : [id(1), id(3)]);
  expect(savedSources.map(item => item.artifactId).sort()).toEqual(reads);
  expect(readWorkflowRunNamedSessionIdsV1({ request: { source }, savedSources }).sort()).toEqual(usesOriginal
    ? ['current-child-session', 'draft-session', 'old-child-session', 'original-session']
    : ['current-child-session', 'draft-session']);
});

it("brings the person's name along only for a Workflow and a child that they alone wrote", async () => {
  const bodies = new Map([[id(1), definition(id(2), id(3))], [id(2), definition()], [id(3), definition()]]);
  const own = { readerAccountMode: 'e2ee' as const, authoredBy: 'account' as const, bodyWrittenBy: 'person' };
  const saved = await readWorkflowRunSavedSourcesV1({ kind: 'saved', definitionId: id(1), revision: { headerVersion: 1, bodyVersion: 1 } },
    async artifactId => ({ artifactId, revision: { headerVersion: 1, bodyVersion: 1 }, header: { kind: 'workflow-definition.v1' },
      body: JSON.stringify({ kind: 'workflow-definition.v1', definition: bodies.get(artifactId) }), access: 'owner' as const,
      provenance: { savedBy: { kind: 'person' as const, accountId: artifactId === id(3) ? 'editor' : 'person' } },
      ...(artifactId === id(1) ? own : { ...own, bodyWrittenBy: undefined }) }), 'person');
  expect(saved.map(source => source.provenance?.savedBy.accountId)).toEqual(['person', undefined, 'editor']);
});

it("leaves the person's name behind when an encrypted Account has only the Home's word for it", async () => {
  const saved = await readWorkflowRunSavedSourcesV1({ kind: 'saved', definitionId: id(1), revision: { headerVersion: 1, bodyVersion: 1 } },
    async artifactId => ({ artifactId, revision: { headerVersion: 1, bodyVersion: 1 }, header: { kind: 'workflow-definition.v1' },
      body: JSON.stringify({ kind: 'workflow-definition.v1', definition: definition(...(artifactId === id(1) ? [id(2)] : [])) }), access: 'edit' as const,
      provenance: { savedBy: { kind: 'person' as const, accountId: 'person' } }, bodyWrittenBy: 'person',
      storageMode: 'plain' as const, readerAccountMode: 'e2ee' as const }), 'person');
  expect(saved.map(source => source.provenance)).toEqual([undefined, undefined]);
});

it('finds each Session a start names, and takes no other text for one', () => {
  const send = (blockId: string, sessionId: unknown) => ({ kind: 'action', id: blockId, actionId: 'session.message.send',
    input: { sessionId, message: { kind: 'input', name: 'note' } } });
  const authored = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, inputs: [
    { name: 'chat', valueType: 'string', required: true }, { name: 'note', valueType: 'string', required: true }],
    blocks: [send('fixed', { kind: 'literal', value: 'fixed-session' }), send('chosen', { kind: 'input', name: 'chat' }),
      { kind: 'step', id: 'continue', document: { text: 'Go' }, input: [],
        execution: { conversation: { kind: 'existing_session', sessionId: 'continued-session', machineId: 'machine' } } }] });
  const saved = { artifactId: id(1), revision: { headerVersion: 1, bodyVersion: 1 }, header: {}, access: 'owner' as const,
    body: JSON.stringify({ definition: { blocks: [send('saved', { kind: 'literal', value: 'saved-session' })] } }) };
  expect(readWorkflowRunNamedSessionIdsV1({ request: { source: { kind: 'inline', definition: authored }, inputs: {
    chat: 'chosen-session', note: 'private text', target: { serverId: 'home', sessionId: 'target-session' } } }, savedSources: [saved] }).sort())
    .toEqual(['chosen-session', 'continued-session', 'fixed-session', 'saved-session', 'target-session']);
});
