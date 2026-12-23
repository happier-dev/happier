import { describe, expect, it, vi } from 'vitest';
import { ActionDefinitionV1Schema } from '@happier-dev/protocol';
import {
  createCommittedContributedActionSchemaReader,
  projectDaemonContributedActionDefinition,
} from './createCommittedContributedActionDeps';

describe('createCommittedContributedActionSchemaReader', () => {
  it('reuses schemas directly from owner-projected ActionDefinitionV1 without re-running ActionDefinitionV1Schema.safeParse', async () => {
    const manifest = {
      schemaVersion: 2 as const,
      id: 'acme.design',
      version: '1.0.0',
      displayName: 'Design',
      contributes: {
        actions: [{
          id: 'panel/run',
          title: 'Run panel',
          description: 'Run panel',
          dangerLevel: 'safe' as const,
          readOnly: true,
          execution: { target: 'daemon' as const },
          surfaces: ['ui', 'agent', 'mcp', 'cli', 'api'] as const,
          inputSchema: { type: 'object', properties: { brief: { type: 'string' } }, required: ['brief'], additionalProperties: false },
          resultSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false },
        }],
        subjectKinds: [],
      },
    } as never;
    const projected = projectDaemonContributedActionDefinition(manifest, (manifest as { contributes: { actions: readonly unknown[] } }).contributes.actions[0] as never);
    const listDefinitions = Object.assign(
      vi.fn(() => [projected]),
      { resolveExact: vi.fn((id: string) => id === projected.id ? { status: 'available' as const, definition: projected } : { status: 'unknown' as const }) },
    );

    const safeParseSpy = vi.spyOn(ActionDefinitionV1Schema, 'safeParse');
    try {
      const readSchemas = createCommittedContributedActionSchemaReader(listDefinitions);
      const schemas = await readSchemas(projected.id);
      expect(schemas).toEqual({
        inputSchema: projected.inputSchema,
        outputSchema: projected.outputSchema,
      });
      expect(safeParseSpy).not.toHaveBeenCalled();
    } finally {
      safeParseSpy.mockRestore();
    }
  });

  it('still validates untrusted listDefinitions entries through ActionDefinitionV1Schema.safeParse', async () => {
    const invalidCandidate = { id: 'acme.design/actions/panel/run', inputSchema: 'not-a-schema' } as never;
    const readSchemas = createCommittedContributedActionSchemaReader(() => [invalidCandidate]);
    await expect(readSchemas('acme.design/actions/panel/run')).resolves.toBeNull();
  });
});
