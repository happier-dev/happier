import axios from 'axios';
import nacl from 'tweetnacl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1 } from '@happier-dev/protocol/providers/providerActionIdsV1';
import {
  verifyExternalActionExecutionAuthorizationCurrent,
  withScopedExternalActionAuthorizationVerification,
} from './externalActionExecutionAuthorization';

afterEach(() => vi.restoreAllMocks());

function createVerifyInput(requestId = 'replay-witness-request') {
  const target = { kind: 'machine' as const, machineId: 'machine-1' };
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
    v: 1,
    token: 'replay-witness-proof',
    binding: {
      serverIdentityId: 'srv_replay_witness',
      accountId: 'requester-1',
      authentication: { kind: 'account', tokenEpoch: 1 },
      actionId: 'projects.compute.exec',
      requestId,
      target,
      machineId: 'machine-1',
      custodianAccountId: 'requester-1',
      installationId: 'installation-1',
      accountEncryptionMode: 'plain',
      requestEnvelopeDigest: 'A'.repeat(43),
    },
  });
  return {
    authorization,
    effectActionId: 'projects.compute.exec',
    target,
    privateKey: nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(7)).secretKey,
    installationId: 'installation-1',
    serverHttpBaseUrl: 'https://replay-witness.test',
  };
}

describe('withScopedExternalActionAuthorizationVerification', () => {
  it('retains the Home Settings version when the first Describe verifier has no receiver', async () => {
    const original = createVerifyInput('provider-describe-witness');
    const actionId = PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1;
    const input = {
      ...original,
      effectActionId: actionId,
      authorization: {
        ...ExternalActionExecutionAuthorizationV1Schema.parse({
          ...original.authorization,
          binding: { ...original.authorization.binding, actionId, accountEncryptionMode: 'e2ee', custodianAccountId: 'custodian-2' },
          requesterAccountContext: { kind: 'installation_sealed_v1', installationId: original.installationId, ciphertext: 'sealed' },
        }),
        providerDescribeCodec: true as const,
      },
    };
    const { providerDescribeCodec: _, ...legacyAuthorization } = input.authorization;
    const post = vi.spyOn(axios, 'post')
      .mockResolvedValueOnce({ status: 200, data: { ok: true } })
      .mockResolvedValueOnce({ status: 200, data: { ok: true, providerDescribeSettingsVersion: 7 } })
      .mockResolvedValueOnce({ status: 200, data: { ok: true, providerDescribeSettingsVersion: 8 } });
    const versions: number[] = [];
    const reader = { ...input, onProviderDescribeSettingsVersion: (version: number) => versions.push(version) };

    await withScopedExternalActionAuthorizationVerification(async () => {
      expect(await verifyExternalActionExecutionAuthorizationCurrent({ ...input, authorization: legacyAuthorization })).toBe(true);
      expect(post.mock.calls[0]?.[1]).not.toHaveProperty('providerDescribeSettingsVersion');
      expect(await verifyExternalActionExecutionAuthorizationCurrent(input)).toBe(true);
      expect(post.mock.calls[1]?.[1]).toMatchObject({ providerDescribeSettingsVersion: true });
      expect(await verifyExternalActionExecutionAuthorizationCurrent(reader)).toBe(true);
      expect(post).toHaveBeenCalledTimes(2);
      expect(versions).toEqual([7]);
      expect(await verifyExternalActionExecutionAuthorizationCurrent(reader)).toBe(true);
      expect(versions).toEqual([7, 8]);
    });
  });
  it('consumes a witness at most once, never re-arms on Call 3/4, and closes against post-settlement detached callbacks', async () => {
    const postSpy = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true } });
    const input = createVerifyInput('req-consume-once');
    const unconsumedInput = createVerifyInput('req-detached-after-settle');

    let releaseDetached!: () => void;
    let detachedPromise!: Promise<void>;

    await withScopedExternalActionAuthorizationVerification(async () => {
      // Call 1: performs live HTTP verification and arms witness once.
      expect(await verifyExternalActionExecutionAuthorizationCurrent(input)).toBe(true);
      expect(postSpy).toHaveBeenCalledTimes(1);

      // Call 2: consumes the single-use witness without issuing HTTP.
      expect(await verifyExternalActionExecutionAuthorizationCurrent(input)).toBe(true);
      expect(postSpy).toHaveBeenCalledTimes(1);

      // Call 3: witness was already consumed, so live HTTP runs and MUST NOT re-arm.
      expect(await verifyExternalActionExecutionAuthorizationCurrent(input)).toBe(true);
      expect(postSpy).toHaveBeenCalledTimes(2);

      // Call 4: MUST still perform live HTTP (proving Call 3 did not re-arm the key).
      expect(await verifyExternalActionExecutionAuthorizationCurrent(input)).toBe(true);
      expect(postSpy).toHaveBeenCalledTimes(3);

      // Arm a fresh key right before settling, and register a detached async continuation
      // inside this scope so it genuinely inherits the closed AsyncLocalStorage context.
      expect(await verifyExternalActionExecutionAuthorizationCurrent(unconsumedInput)).toBe(true);
      expect(postSpy).toHaveBeenCalledTimes(4);

      const gate = new Promise<void>((resolve) => { releaseDetached = resolve; });
      detachedPromise = gate.then(async () => {
        // After settlement, the closed store MUST NOT serve the previously armed key.
        expect(await verifyExternalActionExecutionAuthorizationCurrent(unconsumedInput)).toBe(true);
        expect(postSpy).toHaveBeenCalledTimes(5);
        // Nor may it re-populate the closed store for a subsequent detached call.
        expect(await verifyExternalActionExecutionAuthorizationCurrent(unconsumedInput)).toBe(true);
        expect(postSpy).toHaveBeenCalledTimes(6);
      });
    });

    releaseDetached();
    await detachedPromise;
    expect(postSpy).toHaveBeenCalledTimes(6);
  });
});
