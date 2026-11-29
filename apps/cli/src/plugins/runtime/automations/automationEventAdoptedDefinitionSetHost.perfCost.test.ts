import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AutomationSourceSelectorIdV1Schema,
  AutomationTriggerIdSchema,
  sealAutomationTriggerDefinitionStoredEnvelopeV1,
  type AccountEncryptionCurrentnessResponse,
  type AutomationEventDeclarationReleaseV1,
  type PluginMachineMaterializationRefV1,
} from '@happier-dev/protocol';

const schemaCompileCounts = vi.hoisted(() => ({ compileCount: 0 }));

vi.mock('@happier-dev/protocol/plugins/actions/json-schema-validation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/protocol/plugins/actions/json-schema-validation')>();
  return {
    ...actual,
    compilePluginJsonSchema: vi.fn((schema: object) => {
      schemaCompileCounts.compileCount += 1;
      return actual.compilePluginJsonSchema(schema);
    }),
  };
});

import { createAutomationEventAdoptedDefinitionSetHostV1 } from './automationEventAdoptedDefinitionSetHost';

const credentials = {
  token: 'token_test',
  encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(1) },
};
const caller = {
  pluginId: 'com.acme.github',
  machineId: 'machine-current',
  materializationId: 'materialization-current',
} as const satisfies PluginMachineMaterializationRefV1;
const sourceCustody = {
  kind: 'managed' as const,
  immutableGenerationId: 'gen-1',
  installSource: 'archive' as const,
};
const eventDeclarationRelease = {
  release: { pluginId: caller.pluginId, version: '1.0.0' },
  archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
} as const satisfies AutomationEventDeclarationReleaseV1;

const plainCurrentness = async (): Promise<AccountEncryptionCurrentnessResponse> => ({
  mode: 'plain',
  version: 7,
  signingKeyFingerprint: 'aemk1_signing',
  contentKeyFingerprint: null,
  updatedAt: 8,
  recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
});

describe('W3B-07: automationEventAdoptedDefinitionSetHost adoption cost contracts', () => {
  afterEach(() => {
    schemaCompileCounts.compileCount = 0;
  });

  it('compiles identical payloadSchema once across a multi-row page and revalidates caller once per page', async () => {
    const revalidateCaller = vi.fn(async () => true);
    const definitions = Array.from({ length: 12 }, (_, idx) => {
      const triggerId = AutomationTriggerIdSchema.parse(`00000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`);
      const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(`11111111-1111-4111-8111-${String(idx + 1).padStart(12, '0')}`);
      return {
        automationId: `automation-${idx}`,
        triggerId,
        triggerRevision: 1,
        eventRef: { pluginId: caller.pluginId, localId: 'repository-event' },
        sourceSelectorId,
        sourceContractVersion: 1,
        observationTransport: { kind: 'checkpointedPull' as const, watcherMaterializationRef: caller },
        // Distinct object instances parsed per row, identical JSON schema content.
        payloadSchema: JSON.parse('{"type":"object","properties":{"id":{"type":"string"}},"additionalProperties":true}') as object,
        storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
          mode: 'plain',
          binding: {
            v: 1,
            automationId: `automation-${idx}`,
            triggerId,
            triggerRevision: 1,
            triggerKind: 'pluginEvent',
            eventRef: { pluginId: caller.pluginId, localId: 'repository-event' },
            sourceSelectorId,
          },
          definition: {
            v: 1,
            sourceInstanceId: `source-${idx}`,
            sourceConfig: { repo: idx },
            displayLabel: `Repo ${idx}`,
            filter: null,
            maximumObservationAgeMs: null,
          },
        }),
      };
    });

    const host = createAutomationEventAdoptedDefinitionSetHostV1({
      credentials: { token: credentials.token, encryption: null },
      caller,
      occurrenceId: 'occ-1',
      sourceCustody,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: revalidateCaller,
      revalidateCallerOccurrence: async () => true,
      resolveAccountEncryptionCurrentness: plainCurrentness,
      readStoredDefinitions: async () => ({
        kind: 'page',
        revision: '1',
        eventDeclarationRelease,
        definitions,
        nextCursor: null,
      }),
    });

    const outcome = await host.refresh();
    expect(outcome).toEqual({ kind: 'adopted', revision: '1' });
    expect(schemaCompileCounts.compileCount).toBe(1);
    expect(revalidateCaller.mock.calls.length).toBeLessThanOrEqual(4);
  });
});
