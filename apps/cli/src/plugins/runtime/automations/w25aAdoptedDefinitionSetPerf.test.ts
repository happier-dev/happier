import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { describe, expect, it, vi } from 'vitest';
import {
  AutomationSourceSelectorIdV1Schema,
  AutomationTriggerIdSchema,
  type AutomationEventDeclarationReleaseV1,
  type AutomationEventSourceDefinitionV1,
  type AutomationEventStoredDefinitionProjectionV1,
  type PluginJsonSchemaValidator,
  type PluginMachineMaterializationRefV1,
} from '@happier-dev/protocol';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';

import type { AdmittedAutomationAccountEncryptionV1 } from './automationAccountCurrentness';
import { createAutomationEventAdoptedDefinitionSetV1 } from './automationEventAdoptedDefinitionSet';

const caller = {
  pluginId: 'happier.channel.slack',
  machineId: 'machine-current',
  materializationId: 'materialization-current',
} as const satisfies PluginMachineMaterializationRefV1;

const release: AutomationEventDeclarationReleaseV1 = {
  release: { pluginId: caller.pluginId, version: '1.0.0' },
  archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
};

function makeSelectorId(index: number) {
  return AutomationSourceSelectorIdV1Schema.parse(
    `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  );
}

describe('W25-A AdoptedDefinitionSet E2EE admission sealing & validation cost contracts', () => {
  it('seals each matched E2EE definition once (not twice) and validates shared payloadSchema once per prepareAdmission', async () => {
    const count = 10;
    const rawSecret = new Uint8Array(32).fill(7);
    const snapshot = createAccountScopedCryptoMaterialSnapshotV1({
      accountEncryptionMode: 'e2ee',
      material: {
        type: 'legacy',
        secret: rawSecret,
        contentRoot: deriveAccountContentRootV2(rawSecret),
      },
    });
    const accountEncryption: AdmittedAutomationAccountEncryptionV1 = {
      kind: 'available',
      witness: {
        mode: 'e2ee',
        version: 3,
        contentKeyFingerprint: 'fp-test-key-1',
      },
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: snapshot,
    };

    const validateCalls = vi.fn((_value: unknown) => true);
    const sharedValidator = validateCalls as unknown as PluginJsonSchemaValidator;

    const storedDefs: AutomationEventStoredDefinitionProjectionV1[] = Array.from({ length: count }, (_, i) => {
      const idx = i + 1;
      return {
        automationId: `automation-${String(idx).padStart(4, '0')}`,
        triggerId: AutomationTriggerIdSchema.parse(`trigger-${String(idx).padStart(4, '0')}`),
        triggerRevision: 1,
        eventRef: { pluginId: caller.pluginId, localId: 'message-v1' },
        sourceSelectorId: makeSelectorId(idx),
        sourceContractVersion: 1,
        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: caller },
        storedDefinitionEnvelope: { t: 'encrypted', c: Buffer.from('sealed').toString('base64') },
        payloadSchema: { type: 'object' },
      };
    });

    const adoptedSet = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => accountEncryption,
      readStoredDefinitions: async () => ({
        kind: 'page',
        revision: '1',
        eventDeclarationRelease: release,
        definitions: storedDefs,
        nextCursor: null,
      }),
      projectStoredDefinition: async ({ storedDefinition, eventDeclarationRelease }) => {
        const definition: AutomationEventSourceDefinitionV1 = {
          automationId: storedDefinition.automationId,
          triggerId: storedDefinition.triggerId,
          triggerRevision: storedDefinition.triggerRevision,
          eventRef: storedDefinition.eventRef,
          sourceInstanceId: 'slack:T1:A1:channel:C1',
          sourceSelectorId: storedDefinition.sourceSelectorId,
          sourceContractVersion: storedDefinition.sourceContractVersion,
          sourceConfig: { channelId: 'C1' },
          observationTransport: storedDefinition.observationTransport,
          filter: null,
          maximumObservationAgeMs: null,
        };
        return {
          definition,
          payloadValidator: sharedValidator,
          eventDeclarationRelease,
        };
      },
    });

    const refreshed = await adoptedSet.refresh();
    expect(refreshed).toEqual({ kind: 'adopted', revision: '1' });

    const randomBytesCalls = vi.fn((length: number) => new Uint8Array(length).fill(9));
    const seq = await adoptedSet.prepareAdmission({
      accountId: 'account-1',
      caller: {
        pluginId: caller.pluginId,
        materialization: caller,
        occurrenceId: 'occ-caller-1',
        sourceCustody: {
          kind: 'managed',
          immutableGenerationId: 'generation-caller',
          installSource: 'archive',
        },
      },
      input: {
        eventRef: { pluginId: caller.pluginId, localId: 'message-v1' },
        occurrenceId: 'occ-1',
        occurredAt: 1_000,
        observationReceivedAt: 1_100,
        payload: { text: 'hello' },
        definitions: storedDefs.map((d) => ({
          automationId: d.automationId,
          triggerId: d.triggerId,
          triggerRevision: d.triggerRevision,
          sourceSelectorId: d.sourceSelectorId,
        })),
      },
      randomBytes: randomBytesCalls,
    });
    expect(seq).not.toBeNull();

    const yielded = [];
    for await (const req of seq!) yielded.push(req);
    expect(yielded.length).toBeGreaterThanOrEqual(1);
    const allSealed = yielded.flatMap((req) => ('hostEvidence' in req && req.hostEvidence.t === 'encrypted' ? req.hostEvidence.definitions : []));
    expect(allSealed).toHaveLength(count);
    expect(allSealed.every((item) => item.outcome.kind === 'matched')).toBe(true);

    // Before: 2 seals per matched definition -> 20 randomBytes calls.
    // After: 1 seal per matched definition -> 10 randomBytes calls.
    expect(randomBytesCalls).toHaveBeenCalledTimes(count);
    // Before: 10 redundant payloadValidator.validate calls for identical payload + validator.
    // After: 1 validation call.
    expect(validateCalls).toHaveBeenCalledTimes(1);
  });
});
