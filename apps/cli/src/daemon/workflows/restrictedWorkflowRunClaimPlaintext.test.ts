import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } from '@happier-dev/protocol';
import { getRandomBytes } from '@/api/encryption';
import { createAutomationAccountEncryptionMaterialSnapshotV1 } from '@/plugins/runtime/automations/automationAccountCurrentness';
import type { StoredCredentials } from '@/persistence';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { resolveWorkflowRunDataKeyV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import type { WorkflowRunRecipientCensusResponseV1 } from '@happier-dev/protocol/workflows/workflowRunKeyV1';

import { prepareRestrictedWorkflowRunClaimPlaintext } from './restrictedWorkflowRunClaimPlaintext';

describe('preparing the installed first Workflow Run', () => {
  it('carries only the admitted inputs, selected resource and independent owner-readable Run key', async () => {
    const secret = new Uint8Array(32).fill(7);
    const credentials: StoredCredentials = { token: 'controller-account-token', encryption: { type: 'legacy', secret } };
    const material = createAutomationAccountEncryptionMaterialSnapshotV1(credentials);
    if (!material) throw new Error('test_account_material_missing');
    const accountCurrentness = { mode: 'e2ee' as const, version: 3,
      contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) };
    const definition = { inlineDefinition: { version: 1, inputs: [], defaults: {}, blocks: [
      { kind: 'wait', id: 'approval', execution: {}, document: { text: 'Continue', references: [], attachments: [] } },
    ] }, workspace: { directory: '/workspace' }, executionTarget: { kind: 'session' } };
    const evidence = { selectedOccurrence: 'occ-1' };
    const firstSetting = { defaultApprovalProfileId: null };
    const seal = (kind: 'automation_template_payload' | 'automation_trigger_evidence' | 'automation_trigger_definition',
      payload: unknown) => JSON.stringify({ t: 'encrypted', c: sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind, material: material.material, payload, randomBytes: getRandomBytes,
      }) });
    const policy = { ...DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, allowEnvironmentVariables: false };
    const allowLists = { ...DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1, allowedRoleIds: ['worker-role'] };
    const launchSettings = { sessionAgentSpawnPolicyV1: policy, sessionAgentStartAllowListsV1: allowLists,
      workDepthLimit: 3 };
    const publicKey = await deriveAccountXWingDraft11PublicKey(deriveAccountContentRootV2(secret));
    const keyCensus: WorkflowRunRecipientCensusResponseV1 = {
      runId: 'run-a', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'e2ee', visibleTeamId: null,
      ownerAccountCurrentness: accountCurrentness, dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [],
      ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(publicKey),
        bindingFingerprint: computeContentPublicKeyFingerprint(new Uint8Array(32).fill(17)) },
    };
    const readRunKeyCensus = vi.fn(async () => keyCensus);
    const resource = { kind: 'savedSecret' as const, ownerAccountId: 'owner', resourceId: 'chosen', resourceRevision: 7 };
    const content = { kind: 'savedSecret', value: 'selected-content' };
    const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
    const input = {
      credentials, serverHttpBaseUrl: 'https://owner-home.test', readRunKeyCensus,
      grant: { v: 1 as const, homeId: 'home', accountId: 'owner', tokenEpoch: 0,
        automationId: 'automation-a', templateVersion: 3, armingGrantId: '49efc0c6-3226-4f4b-8bfa-b1242ec7c74d',
        recipientBindingDigest: 'A'.repeat(43), resources: [resource], sealedContent: 'opened-by-controller',
      },
      openedArm: encode({ v: 1, resources: [{ resource, content }] }),
      frozenInputs: { runId: 'run-a', automationRunId: 'run-a', accountCurrentness,
        definitionEnvelope: seal('automation_template_payload', definition),
        triggerEvidenceEnvelope: seal('automation_trigger_evidence', evidence),
        triggerDefinitionEnvelope: seal('automation_trigger_definition', firstSetting),
      },
      readLaunchSettings: async () => ({ ...launchSettings, unrelatedAccountSetting: 'do-not-export' }),
      randomBytes: getRandomBytes,
    };
    const open = async () => {
      const bytes = await prepareRestrictedWorkflowRunClaimPlaintext(input);
      const serialized = new TextDecoder().decode(bytes);
      expect(serialized).not.toContain(credentials.token);
      expect(serialized).not.toContain(encodeBase64(secret));
      expect(serialized).not.toContain('do-not-export');
      return JSON.parse(serialized);
    };
    const plaintext = await open();
    expect(plaintext).toMatchObject({
      runId: 'run-a', automationRunId: 'run-a', automationId: 'automation-a', templateVersion: 3,
      armingGrantId: input.grant.armingGrantId, accountCurrentness,
      definition, triggerEvidence: evidence, triggerDefinition: firstSetting,
      launchFacts: { policy, workDepthLimit: 3, allowLists },
      resources: [{ resource, content }],
      recipientKeyEnvelopes: [{ recipientAccountId: 'owner',
        recipientContentPublicKeyFingerprint: keyCensus.ownerWriteRecipient?.kind === 'other'
          ? keyCensus.ownerWriteRecipient.bindingFingerprint : undefined }],
    });
    expect(plaintext.runDataKey).not.toEqual((await open()).runDataKey);
    const ownerEnvelope = plaintext.recipientKeyEnvelopes[0].encryptedDataKey;
    const openedKey = await resolveWorkflowRunDataKeyV1({ encryption: { witness: accountCurrentness, material },
      census: { ...keyCensus, dataEncryptionKey: ownerEnvelope, callerDataEncryptionKey: ownerEnvelope } });
    expect(openedKey.kind).toBe('available');
    if (openedKey.kind !== 'available' || openedKey.encryption.runCrypto.mode !== 'e2ee') throw new Error('test_run_key_missing');
    expect(encodeBase64(openedKey.encryption.runCrypto.runDataKey)).toEqual(plaintext.runDataKey);
    await expect(prepareRestrictedWorkflowRunClaimPlaintext({ ...input,
      readRunKeyCensus: async () => ({ ...keyCensus, runId: 'sibling-run' }),
    })).rejects.toThrow('automation_rearm_required');

    await expect(prepareRestrictedWorkflowRunClaimPlaintext({ ...input, openedArm: encode({ v: 1,
      resources: [{ resource: { ...resource, resourceRevision: 8 }, content }],
    }) })).rejects.toThrow('automation_rearm_required');
    await expect(prepareRestrictedWorkflowRunClaimPlaintext({ ...input,
      frozenInputs: { ...input.frozenInputs, automationRunId: 'different-run' },
    })).rejects.toThrow('automation_rearm_required');
  });
});
