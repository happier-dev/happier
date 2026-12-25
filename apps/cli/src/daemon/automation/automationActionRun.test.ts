import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { computeAccountEncryptionMigrateKeyFingerprintV1, convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1, computeAccountRecoveryHistoryDigestV1,
  createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { sealAccountRecoveryHistoryV1 } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { openAutomationRunFailureDetailStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationRunFailureDetailStoredContent';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createPluginActionExecutor } from '@/session/actions/createDaemonPluginActionExecutor';
import { getRandomBytes } from '@/api/encryption';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveAutomationWorkerAccountEncryption } from '@/plugins/runtime/automations/automationAccountCurrentness';
import { executeClaimedRun } from './automationRunExecutor';
import type { AutomationV3ClaimedRunPayload } from './automationTypes';

const witness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
const action = { pluginId: 'com.example.jobs', localId: 'refresh' };
afterEach(() => vi.restoreAllMocks());
function claim(): Extract<AutomationV3ClaimedRunPayload, { automation: { id: string } }> {
  return { protocol: 'v3', accountCurrentness: witness, automation: { id: 'automation-1', name: 'Refresh', enabled: true },
    run: { id: 'run-1', automationId: 'automation-1', attempt: 1, revision: 1, recipeKind: 'action-v1',
      leaseExpiresAt: Date.now() + 120_000, triggerId: null, cause: { kind: 'manual', invokedAt: 100 },
      resultDelivery: { kind: 'none' }, executionInputEnvelope: JSON.stringify({
        v: 1, templateVersion: 1, assignmentMachineIds: ['machine-1'], triggerEvidence: null,
        target: { kind: 'contributedAction', action },
        template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'literal', value: { project: 'demo' } } } },
      }) } };
}

describe('claimed Automation Action execution', () => {
  it('does not report an approval request as a completed Action effect', async () => {
    const daemon = vi.fn(async () => ({ matched: true as const, result: { ok: true as const,
      result: { kind: 'approval_request_created', artifactId: 'approval-1', actionId: 'action.invoke' } } }));
    const succeedRun = vi.fn(async () => {});
    const failRun = vi.fn(async () => {});
    await executeClaimedRun({ machineId: 'machine-1', claimed: claim(), heartbeatMs: 60_000, leaseDurationMs: 120_000,
      actionExecutor: createPluginActionExecutor({ base: createActionExecutor({}), requestPluginActionExecution: daemon }),
      claimClient: { heartbeatRun: vi.fn(), startRun: async () => witness, succeedRun, failRun },
      resolveAutomationAccountEncryption: async () => ({ kind: 'available', witness }) });
    expect(succeedRun).not.toHaveBeenCalled();
    expect(failRun).toHaveBeenCalledWith(expect.objectContaining({ errorCode: 'approval_required' }));
  });
  it('opens an E2EE Action template only on its assigned Machine', async () => {
    const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret: new Uint8Array(32).fill(7) } });
    const encryptedWitness = { mode: 'e2ee' as const, version: 1,
      contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) };
    const base = claim();
    const claimed = { ...base, accountCurrentness: encryptedWitness, run: { ...base.run,
      executionInputEnvelope: JSON.stringify({ v: 1, templateVersion: 1,
      assignmentMachineIds: ['machine-1'], triggerEvidence: null, target: { kind: 'contributedAction', action },
      template: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'automation_template_payload',
        material: material.material, payload: { v: 1, prompt: '', actionInput: { kind: 'literal', value: { private: 'input' } } },
        randomBytes: length => new Uint8Array(length).fill(3) }) } }) } };
    const daemon = vi.fn(async () => ({ matched: true as const, result: { ok: true as const, result: null } }));
    const succeedRun = vi.fn(async () => {});
    await executeClaimedRun({ machineId: 'machine-1', claimed, heartbeatMs: 60_000, leaseDurationMs: 120_000,
      actionExecutor: createPluginActionExecutor({ base: createActionExecutor({}), requestPluginActionExecution: daemon }),
      claimClient: { heartbeatRun: vi.fn(), startRun: async () => encryptedWitness, succeedRun, failRun: vi.fn() },
      resolveAutomationAccountEncryption: async () => ({ kind: 'available', witness: encryptedWitness, material,
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) }) });
    expect(daemon).toHaveBeenCalledWith(expect.objectContaining({ input: { action, input: { private: 'input' } } }),
      expect.anything(), expect.anything());
    expect(succeedRun).toHaveBeenCalledOnce();
    expect(claimed.run.executionInputEnvelope).not.toContain('private');
  });
  it('runs an Action with a retained template after re-pairing with only the rotated root', async () => {
    const home = 'https://retained-automation.test';
    const scope = { homeId: 'srv_retained_automation', accountId: 'owner', locator: new Uint8Array(32).fill(7) };
    const token = `e30.${Buffer.from(JSON.stringify({ sub: scope.accountId, sid: 'paired-machine' })).toString('base64url')}.sig`;
    const recoverySecret = new Uint8Array(32).fill(8);
    const contentRoot = deriveAccountContentRootV2(recoverySecret);
    const predecessorRoot = new Uint8Array(32).fill(5);
    const recipient = await deriveAccountXWingDraft11PublicKey(contentRoot);
    const encoding = (value: Uint8Array) => encodeBase64(value, 'base64url');
    const history = sealAccountRecoveryHistoryV1({ scope, recoverySecret, legacyContentKey: new Uint8Array(32).fill(6),
      legacySecretboxKey: new Uint8Array(32).fill(4), predecessorContentRoots: [predecessorRoot], randomBytes: getRandomBytes });
    const signingSeed = deriveAccountSigningSeedV2(recoverySecret);
    const binding = { v: 2 as const, homeId: scope.homeId, accountId: scope.accountId, ed25519Pk: encoding(scope.locator),
      xWingDraft11Pk: encoding(recipient), mlDsa65Pk: encoding(await deriveAccountMlDsa65PublicKey(signingSeed)),
      previousBindingDigest: encoding(new Uint8Array(32).fill(9)), historyDigest: computeAccountRecoveryHistoryDigestV1(history),
      expectedPasswordRevision: null, passwordEnvelopeDigest: null };
    const possessionSignature = encoding(await signAccountMlDsa65(createAccountRecoveryRotationPossessionSigningInputV1(binding),
      signingSeed, getRandomBytes));
    const accountCurrentness = { mode: 'e2ee' as const, version: 3, contentKeyFingerprint: 'original-key' };
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      expect(url).toBe(`${home}/v1/account/encryption/currentness`);
      return { status: 200, data: { ...accountCurrentness, updatedAt: 1, accountScopedWriteV2At: 12,
        rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(recipient),
        signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(scope.locator) } };
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      expect(String(url)).toBe(`${home}/v1/features/authenticated`);
      return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: scope.homeId } } });
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      expect(url).toBe(`${home}${ACCOUNT_RECOVERY_HISTORY_PATH_V1}`);
      expect(body).toEqual({ homeId: scope.homeId, accountId: scope.accountId, locator: encoding(scope.locator) });
      return { status: 200, data: { binding, possessionSignature, historyCapsule: encoding(history) } };
    });
    const base = claim();
    const claimed = { ...base, accountCurrentness, run: { ...base.run,
      executionInputEnvelope: JSON.stringify({ v: 1, templateVersion: 1, assignmentMachineIds: ['machine-1'],
        triggerEvidence: null, target: { kind: 'contributedAction', action },
        template: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ kind: 'automation_template_payload',
          material: { type: 'contentRoot', contentRoot: predecessorRoot },
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
          payload: { v: 1, prompt: '', actionInput: { kind: 'literal', value: { private: 'retained input' } } },
          randomBytes: getRandomBytes }) } }) } };
    const daemon = vi.fn(async () => ({ matched: true as const, result: { ok: true as const, result: null } }));
    const succeedRun = vi.fn(async () => {});
    const failRun = vi.fn(async () => {});
    await runWithServerHttpBaseUrl(home, async () => await executeClaimedRun({ machineId: 'machine-1', claimed,
      heartbeatMs: 60_000, leaseDurationMs: 120_000,
      actionExecutor: createPluginActionExecutor({ base: createActionExecutor({}), requestPluginActionExecution: daemon }),
      claimClient: { heartbeatRun: vi.fn(), startRun: async () => accountCurrentness, succeedRun, failRun },
      resolveAutomationAccountEncryption: signal => resolveAutomationWorkerAccountEncryption({ token, signal,
        credentials: { token, encryption: { type: 'rotatedContent', contentRoot, recoveryLocator: scope.locator } } }) }));
    expect(daemon).toHaveBeenCalledWith(expect.objectContaining({ input: { action, input: { private: 'retained input' } } }),
      expect.anything(), expect.anything());
    expect(succeedRun).toHaveBeenCalledOnce();
    expect(failRun).not.toHaveBeenCalled();
  });
  it('propagates cancellation to the admitted Action and does not settle its late result', async () => {
    const controller = new AbortController();
    let actionSignal: AbortSignal | undefined;
    const daemon = vi.fn(async (_request: unknown, options?: Readonly<{ signal?: AbortSignal }>) => {
      actionSignal = options?.signal;
      controller.abort();
      return { matched: true as const, result: { ok: true as const, result: null } };
    });
    const executor = createPluginActionExecutor({ base: createActionExecutor({}), requestPluginActionExecution: daemon });
    const succeedRun = vi.fn(async () => {});
    const failRun = vi.fn(async () => {});
    await executeClaimedRun({ machineId: 'machine-1', claimed: claim(), heartbeatMs: 60_000, leaseDurationMs: 120_000,
      signal: controller.signal, actionExecutor: executor,
      claimClient: { heartbeatRun: vi.fn(), startRun: async () => witness, succeedRun, failRun },
      resolveAutomationAccountEncryption: async () => ({ kind: 'available', witness }) });
    expect(actionSignal?.aborted).toBe(true);
    expect(succeedRun).not.toHaveBeenCalled();
    expect(failRun).not.toHaveBeenCalled();
  });
  // Owner decision Q7 (2026-11-15): automations identify as 'agent', like workflows, so agent
  // approval routing and the Machine Isolation automation origin read one trusted stamp.
  it.each([true, false])('settles the Run with the daemon Action outcome (available=%s)', async available => {
    // The daemon process transport is the boundary; Action routing and recipe materialization stay real.
    const failureCause = { phase: 'action.invoke', errorClass: 'Error', errorCode: 'target_unavailable',
      httpStatus: null, diagnostic: { reason: 'action_unavailable' } } satisfies ActionFailureCauseV1;
    const daemon = vi.fn(async () => ({ matched: true as const, result: available
      ? { ok: true as const, result: { refreshed: true } }
      : { ok: false as const, errorCode: 'target_unavailable', error: 'Unavailable', failureCause } }));
    const executor = createPluginActionExecutor({ base: createActionExecutor({}), requestPluginActionExecution: daemon });
    const startRun = vi.fn(async () => witness);
    const succeedRun = vi.fn(async () => {});
    const failRun = vi.fn<Parameters<typeof executeClaimedRun>[0]['claimClient']['failRun']>(async () => {});
    await executeClaimedRun({ machineId: 'machine-1', claimed: claim(), heartbeatMs: 60_000, leaseDurationMs: 120_000,
      claimClient: { heartbeatRun: vi.fn(), startRun, succeedRun, failRun }, actionExecutor: executor,
      resolveAutomationAccountEncryption: async () => ({ kind: 'available', witness }) });
    expect(daemon).toHaveBeenCalledWith(expect.objectContaining({ actionId: 'action.invoke', input: { action, input: { project: 'demo' } } }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }), expect.objectContaining({
        context: expect.objectContaining({ surface: 'agent', authority: 'account_automation',
          actionCaller: expect.objectContaining({ kind: 'automationRun', runId: 'run-1' }) }),
      }));
    expect(startRun).toHaveBeenCalledOnce();
    if (available) {
      expect(succeedRun).toHaveBeenCalledWith(expect.objectContaining({ runId: 'run-1' }));
      expect(failRun).not.toHaveBeenCalled();
    } else {
      const failure = failRun.mock.calls[0]?.[0];
      expect(failure).toMatchObject({ runId: 'run-1', errorCode: 'target_unavailable' });
      expect(openAutomationRunFailureDetailStoredEnvelopeV1({ mode: 'plain',
        envelope: JSON.parse(failure!.errorDetailEnvelope!) })).toMatchObject({ kind: 'available', failureCause });
      expect(succeedRun).not.toHaveBeenCalled();
    }
  });
});
