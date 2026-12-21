import { describe, expect, it } from 'vitest';

import { createWorkflowDefinitionActions } from './workflowDefinitions.js';
import { parseWorkflowDocumentJsonIngressV1 } from '../../workflows/workflowDocumentV1.js';

const definitionId = '11111111-1111-4111-8111-111111111111';
const definition = { version: 1 as const, inputs: [], defaults: {}, blocks: [{ kind: 'wait' as const, id: 'review',
  document: { text: 'Continue', references: [], attachments: [] } }] };
const document = { kind: 'happier.workflow' as const, version: 1 as const, definition };

function owner() {
  const unexpected = (): never => { throw new Error('document_interchange_has_no_effects'); };
  return createWorkflowDefinitionActions({ artifactStore: {
    // Artifact persistence is the boundary; document parsing and saved content opening remain real.
    read: async () => ({ artifactId: definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
      ownerAccountId: 'account', access: 'view', header: { kind: 'workflow-definition.v1', definitionId,
        revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Release checklist', description: 'Read the release notes.\nThen wait for review.' } },
      body: JSON.stringify({ kind: 'workflow-definition.v1', definition }) }),
    list: unexpected, create: unexpected, update: unexpected, delete: unexpected,
  }, assertDefinitionWriteAllowed: unexpected, encodeListCursor: unexpected });
}

describe('Workflow document Actions', () => {
  it('classifies imported documents as unsaved and preserves typed codec failures without saving or starting', async () => {
    const json = JSON.stringify(document);
    await expect(owner().importDocument({ json })).resolves.toEqual({ ...parseWorkflowDocumentJsonIngressV1(json),
      classification: 'unsaved_definition' });
    await expect(owner().importDocument({ json: '{' })).resolves.toEqual({ ok: false,
      code: 'workflow_document_invalid_json', issues: [] });
    await expect(owner().importDocument({ json: JSON.stringify({ ...document, version: 2 }) })).resolves.toMatchObject({
      ok: false, code: 'workflow_document_unsupported_version', version: 2 });
    await expect(owner().importDocument({ json: JSON.stringify({ ...document, credentials: 'excluded' }) })).resolves.toMatchObject({
      ok: false, code: 'workflow_document_invalid' });
  });

  it('reports the source location of invalid YAML through the Workflow import Action', async () => {
    await expect(owner().importDocument({ yaml: 'kind: happier.workflow\nversion: 1\nversion: 1\n' })).resolves.toMatchObject({
      ok: false,
      code: 'workflow_document_invalid_yaml',
      yamlLocation: { line: 3, column: 1 },
    });
  });

  it('round-trips the saved title and description through both portable formats', async () => {
    const actions = owner();
    const exported = await actions.exportDocument({ definitionId, format: 'yaml' });
    const details = { title: 'Release checklist', description: 'Read the release notes.\nThen wait for review.' };
    expect(exported).toMatchObject({ definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
      metadata: details, document: { ...document, ...details } });
    for (const input of [{ json: exported.json }, { yaml: exported.yaml! }]) {
      await expect(actions.importDocument(input)).resolves.toEqual({
        ok: true, classification: 'unsaved_definition', document: { ...document, ...details },
      });
    }
  });
});
