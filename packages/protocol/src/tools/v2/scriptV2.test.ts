import { describe, expect, it } from 'vitest';
import { getToolInputSchemaV2, getToolResultSchemaV2, KnownCanonicalToolNameV2Schema } from './index.js';
import { resolveToolMutationClassification } from '../toolMutationClassification.js';

describe('Script tool contract', () => {
  it('admits script cells and attributed results through the canonical tool catalog', () => {
    const name = KnownCanonicalToolNameV2Schema.parse('Script');
    const input = { code: 'return 2;', language: 'javascript', origin: 'native', cellId: 'cell-1' };
    const result = { output: 2, calls: [{ tool: 'lookup', status: 'denied', refusalCause: { code: 'permission_denied' } }] };
    expect(getToolInputSchemaV2(name).parse(input)).toEqual(input);
    expect(getToolResultSchemaV2(name).parse(result)).toEqual(result);
    expect(getToolResultSchemaV2(name).safeParse({ ...result, calls: [{ tool: 'lookup', status: 'guessed' }] }).success).toBe(false);
    expect(resolveToolMutationClassification(name)).toBe(resolveToolMutationClassification('Bash'));
  });

  it('reads transcript-enveloped script inputs and results while validating nested calls', () => {
    const meta = { v: 2, protocol: 'codex', provider: 'codex', rawToolName: 'Script', canonicalToolName: 'Script' };
    const envelope = { _happier: meta, _acp: {} };
    const input = { code: 'return 2;', title: 'Calculate', language: 'typescript', ...envelope, locations: [] };
    const result = { output: 2, stdout: 'running', calls: [{ tool: 'lookup', status: 'completed' }], ...envelope };
    expect.soft(getToolInputSchemaV2('Script').parse(input)).toMatchObject(input);
    expect.soft(getToolResultSchemaV2('Script').parse(result)).toMatchObject(result);
    expect(getToolResultSchemaV2('Script').safeParse({ ...result, calls: [{ tool: 'lookup', status: 'guessed' }] }).success).toBe(false);
  });
});
