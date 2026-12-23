import { describe, expect, it, vi } from 'vitest';
import * as actionInputJsonSchema from '../actions/actionInputJsonSchema.js';
import * as actionSpecDefinition from '../actions/specs/definition.js';
import { validateWorkflowDefinition } from './workflowValidationV1.js';

describe('validateWorkflowDefinition optionsSourceId validation cost', () => {
  it('validates registered optionsSourceId without projecting catalog Action JSON Schemas', () => {
    const schemaSpy = vi.spyOn(actionInputJsonSchema, 'zodSchemaToJsonSchemaObject');
    const defineSpy = vi.spyOn(actionSpecDefinition, 'defineActionSpecs');
    try {
      const valid = validateWorkflowDefinition({
        version: 1,
        defaults: {},
        inputs: [
          { name: 'engines', valueType: 'json', required: true, optionsSourceId: 'execution.backends.enabled' },
          { name: 'session', valueType: 'string', required: false, optionsSourceId: 'sessions.ids' },
        ],
        blocks: [
          { kind: 'finish', id: 'done', name: 'Done' },
        ],
      });
      expect(valid.valid).toBe(true);
      expect(schemaSpy).toHaveBeenCalledTimes(0);
      expect(defineSpy).toHaveBeenCalledTimes(0);

      const invalid = validateWorkflowDefinition({
        version: 1,
        defaults: {},
        inputs: [
          { name: 'bad', valueType: 'string', required: false, optionsSourceId: 'unregistered.pdh2.options.source' },
        ],
        blocks: [
          { kind: 'finish', id: 'done', name: 'Done' },
        ],
      });
      expect(invalid.valid).toBe(false);
      expect(invalid.issues.some((issue) => issue.path === '/inputs/0/optionsSourceId')).toBe(true);
      expect(schemaSpy).toHaveBeenCalledTimes(0);
      expect(defineSpy).toHaveBeenCalledTimes(0);
    } finally {
      schemaSpy.mockRestore();
      defineSpy.mockRestore();
    }
  });
});
