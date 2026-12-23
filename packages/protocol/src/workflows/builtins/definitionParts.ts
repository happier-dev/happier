import type { BuiltInRoleIdV1 } from '../../prompts/roles/builtInRolesV1.js';
import { SECOND_OPINION_RESULT_SCHEMA_V1 } from '../../prompts/roles/builtInRolesV1.js';
import type { JsonValue } from '../../json/strictJsonValue.js';
import type { WorkflowAuthoredResultReference, WorkflowReferenceScope, WorkflowValueReference } from '../workflowReferenceV1.js';
import type { WorkflowStep } from '../workflowV1.js';
import { PluginJsonSchemaV2Schema } from '../../plugins/contributions/jsonSchema.js';

// Each factory declares only the arm it builds, so authored declarations (and the SDK re-export) stay narrow.
export const literal = (value: JsonValue): Extract<WorkflowValueReference, { kind: 'literal' }> => ({ kind: 'literal', value });
export const input = (name: string, path?: (string | number)[]): Extract<WorkflowValueReference, { kind: 'input' }> => ({
  kind: 'input', name,
  ...(path === undefined ? {} : { path }) });
export const result = (blockId: string, path: (string | number)[] = [],
  scope: WorkflowReferenceScope = { kind: 'current' }): WorkflowAuthoredResultReference => ({
  kind: 'result', producer: { blockId, scope }, path,
});
export const document = (text: string): WorkflowStep['document'] => ({ text, references: [], attachments: [] });

export function agent(id: string, name: string, role: BuiltInRoleIdV1, text: string,
  values: WorkflowValueReference[] = [], readOnly = false): WorkflowStep {
  return {
    kind: 'step', id, name, document: document(text), input: values, result: { kind: 'text' },
    execution: { roleId: role, ...(readOnly ? { permissionMode: 'read-only' as const } : {}) },
  };
}

// Normalize the readonly authored schema through its independent structural
// owner; evaluating the enclosing Workflow schema here creates a catalog cycle.
export const SECOND_OPINION_RESULT_V1 = {
  kind: 'json',
  schema: PluginJsonSchemaV2Schema.parse(SECOND_OPINION_RESULT_SCHEMA_V1),
} satisfies WorkflowStep['result'];
