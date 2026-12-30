import { describe, expect, it, vi } from 'vitest';

import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, sealAccountScopedBlobCiphertext } from '../../crypto/accountScopedCipher.js';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '../../account/encryptionKeyFingerprintV1.js';
import { resolveValidatedAutomationAccountEncryptionV1, type AdmittedAutomationAccountEncryptionV1 } from '../../automations/automationAccountCurrentnessV1.js';
import { AutomationDefinitionDetailSchema } from '../../automations/automationApiV3.js';
import type { RecoverySelectedResealHistory } from '../../auth/recoveryHistoryV1.js';
import { createAccountWorkflowTriggerActions } from './workflowTriggerAccountHost.js';

const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });
const accountKey = (byte: number) => createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
  material: { type: 'legacy', secret: new Uint8Array(32).fill(byte) } });
const fingerprint = (key: ReturnType<typeof accountKey>) =>
  convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(key.contentPublicKeyFingerprint!);

/** One Workflow signed for the Broker, sealed with `sealedWith`, at a Home that names `homeKey` as the Account's current key. */
function device({ held, homeKey = held, sealedWith, history }: Readonly<{
  held: ReturnType<typeof accountKey>; homeKey?: ReturnType<typeof accountKey>; sealedWith: ReturnType<typeof accountKey>;
  /** Set once the Account's key was changed: what reading the earlier keys gives this device. */
  history?: RecoverySelectedResealHistory | null;
}>) {
  const ciphertext = sealAccountScopedBlobCiphertext({ kind: 'automation_template_payload', material: sealedWith.material, writePolicy,
    payload: { workspace: { directory: '/private/repo' }, executionTarget: { kind: 'detached_run' } }, randomBytes: length => new Uint8Array(length).fill(3) });
  const row = AutomationDefinitionDetailSchema.parse({ id: 'signed', name: 'Private Automation', description: null, enabled: false,
    workflowDefinitionId: null, scopeSessionId: null, targetType: null, existingSessionId: null, templateVersion: 1, lastRunAt: null,
    createdAt: 1, updatedAt: 1, assignments: [], triggers: [], executionRecipe: { v: 2, templateVersion: 1,
      workflow: { t: 'encrypted', c: ciphertext }, triggerEvidence: null, presetTarget: { homeId: 'home', presetId: 'preset' }, privateProvisionArm: true } });
  const { executionRecipe: _recipe, ...summary } = row;
  const unsigned = AutomationDefinitionDetailSchema.parse({ ...summary, id: 'unsigned',
    executionRecipe: { v: 2, templateVersion: 1, workflow: { t: 'encrypted', c: ciphertext }, triggerEvidence: null } });
  const healthy = AutomationDefinitionDetailSchema.parse({ ...summary, id: 'healthy', name: 'Release watcher',
    observationOnly: { kind: 'observationOnly', templateVersion: 1 } });
  const remove = vi.fn(async () => ({ ok: true as const }));
  const refuse = async () => { throw new Error('Not part of this'); };
  const resolveEncryption = async (): Promise<AdmittedAutomationAccountEncryptionV1> => {
    const resolved = await resolveValidatedAutomationAccountEncryptionV1({ signal: new AbortController().signal,
      resolveAccountEncryptionCurrentness: async () => ({ mode: 'e2ee', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: fingerprint(homeKey), updatedAt: 1 }),
      resolveAccountEncryptionMaterial: async () => held });
    if (resolved.kind !== 'available') throw Object.assign(new Error('content_unavailable'), { code: 'content_unavailable' });
    return history === undefined || resolved.witness.mode === 'plain' ? resolved
      : { ...resolved, rotatedContentKeyFingerprint: 'changed', readPredecessorHistory: async () => history } as AdmittedAutomationAccountEncryptionV1;
  };
  const actions = createAccountWorkflowTriggerActions({ resolveEncryption, randomBytes: length => new Uint8Array(length).fill(3), newId: () => 'unused',
    resolveWorkflow: refuse, automations: { get: async () => row, list: async () => ({ automations: [row], nextCursor: null }),
      listDetails: async () => ({ automations: [unsigned, row, healthy], nextCursor: null }), create: refuse, reconcile: refuse, patch: refuse, delete: remove } as never });
  const caller = { surface: 'ui_button' as const, presentUserConsent: true };
  return { remove, list: () => actions.list({ automationId: 'signed' }),
    listAccount: () => actions.list({ scope: 'account_all' }), press: () => actions.remove({ automationId: 'signed', mayStillStart: true }, caller as never) };
}

describe('a signed Workflow that this device cannot open', () => {
  const [current, earlier, unknown] = [accountKey(1), accountKey(2), accountKey(3)];
  const earlierKeys = { legacyContentKey: new Uint8Array(32).fill(9), predecessorContentRoots: [] } as unknown as RecoverySelectedResealHistory;

  it('is still listed by a device that could not read the earlier Account keys, which does not call it lost or delete it', async () => {
    const own = device({ held: current, sealedWith: earlier, history: null });
    const [listed] = (await own.list()).sets;
    expect(listed).toMatchObject({ turnOffPending: true, health: 'source_unavailable' });
    expect(listed).not.toHaveProperty('contentLost');
    await expect(own.press()).rejects.toMatchObject({ code: 'content_unavailable' });
    expect(own.remove).not.toHaveBeenCalled();
  });

  it('keeps healthy and unreadable siblings visible on the Account page, with existing Broker recovery', async () => {
    const own = device({ held: current, sealedWith: unknown });
    expect((await own.listAccount()).sets).toMatchObject([
      { automationId: 'unsigned', health: 'source_unavailable' },
      { automationId: 'signed', health: 'source_unavailable', contentLost: true, turnOffPending: true },
      { automationId: 'healthy', name: 'Release watcher', health: 'available' },
    ]);
    await own.press();
    expect(own.remove).toHaveBeenCalledOnce();
  });

  it('is not shown or deleted by a device that still has an earlier Account key', async () => {
    const own = device({ held: earlier, homeKey: current, sealedWith: current });
    await expect(own.list()).rejects.toMatchObject({ code: 'content_unavailable' });
    await expect(own.press()).rejects.toMatchObject({ code: 'content_unavailable' });
    expect(own.remove).not.toHaveBeenCalled();
  });

  it.each([
    ['the current key', { held: current, sealedWith: unknown }],
    ['the current and all earlier keys', { held: current, sealedWith: unknown, history: earlierKeys }],
  ] as const)('is lost and can be deleted where %s did not open it', async (_name, input) => {
    const own = device(input);
    expect((await own.list()).sets).toMatchObject([{ contentLost: true, turnOffPending: true }]);
    await own.press();
    expect(own.remove).toHaveBeenCalledOnce();
  });
});
