import { describe, expect, expectTypeOf, it } from 'vitest';

import {
  WorkflowRepositoryDefinitionUpdateRequestV1Schema,
  WorkflowRunStartRequestV1Schema,
  type WorkflowRepositoryDefinitionGetResultV1,
  type WorkflowRepositoryDefinitionUpdateRequestV1,
  type WorkflowRunStartRequestV1,
} from './actionsV1.js';
import type { BuiltinWorkflowCatalogEntryV1 } from './builtins/catalog.js';
import type { WorkflowPluginSourceV1 } from './workflowPluginSourceContractV1.js';
import { WorkflowDefinitionV1Schema, type WorkflowDefinitionV1 } from './workflowV1.js';

describe('the canonical Workflow definition through Run start and repository Save', () => {
  it('accepts definitions from built-in, plugin, and repository sources without mutable copies', () => {
    type Inline = Extract<WorkflowRunStartRequestV1['source'], { kind: 'inline' }>;
    type RepositorySave = Extract<WorkflowRepositoryDefinitionUpdateRequestV1, { definition: unknown }>;
    type RepositoryDefinition = WorkflowRepositoryDefinitionGetResultV1['document']['definition'];
    expectTypeOf<BuiltinWorkflowCatalogEntryV1['definition']>().toEqualTypeOf<WorkflowDefinitionV1>();
    expectTypeOf<WorkflowPluginSourceV1['definition']>().toEqualTypeOf<WorkflowDefinitionV1>();
    expectTypeOf<RepositoryDefinition>().toEqualTypeOf<WorkflowDefinitionV1>();
    expectTypeOf<WorkflowDefinitionV1>().toMatchTypeOf<Inline['definition']>();
    expectTypeOf<RepositoryDefinition>().toMatchTypeOf<RepositorySave['definition']>();
  });

  it('carries test metadata and preserves its absence on older definitions', () => {
    const ordinary = WorkflowDefinitionV1Schema.parse({
      version: 1,
      blocks: [{ kind: 'wait', id: 'check', document: { text: 'Check', references: [], attachments: [] } }],
    });
    const test = { ...ordinary, purpose: 'test', pathPatterns: ['src/**'] } satisfies WorkflowDefinitionV1;
    for (const definition of [ordinary, test]) {
      const start = WorkflowRunStartRequestV1Schema.parse({ runId: '5df9ef44-2e71-4b70-9332-2c20db33feeb', source: { kind: 'inline', definition } });
      expect(start.source).toStrictEqual({ kind: 'inline', definition });
      const request = { workflow: 'repo:.happier/workflows/test.yaml', expectedHash: null, definition };
      expect(WorkflowRepositoryDefinitionUpdateRequestV1Schema.parse(request)).toStrictEqual(request);
    }
  });
});
