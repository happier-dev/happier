import { installationRecipientAnswerFixture, installationXWingFixture } from '../../machines/identity/installationRecipientV1.testkit.js';
import { describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { computeExternalActionRequestEnvelopeDigestV1 } from '../externalActionExecutionAuthorization.js';
import { computeMachineInstallationKeyFingerprintV1 } from '../../machines/identity/installationKeySchemas.js';
import type { ExternalActionExecutionAuthorizationRequestV1 } from '../externalActionApi.js';
import { prepareExternalActionResponseV2 } from '../externalActionEncryption.js';
import { openManagedControllerActionCodecV1 } from '../../sessions/creation/sessionRequesterBootstrapV1.js';
import { executeRequesterActionOperationV1, readRequesterActionOperationV1, readRequesterOperationAddressV1, readRequesterOperationRequestV1 } from './requesterReadV1.js';
import { ACTION_OPERATION_CANCEL_ACTION_ID_V1, ACTION_OPERATION_GET_ACTION_ID_V1 } from './actionIdsV1.js';

const executor = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(51));
const substitute = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(52));

function mintResponse(actionId: string, body: ExternalActionExecutionAuthorizationRequestV1, delivered: typeof executor, mintedMode: 'plain' | 'e2ee' = 'e2ee', named = {}) {
  return {
    status: 200,
    value: {
      v: 1,
      token: 'operation-read',
      binding: {
        accountId: 'reader',
        custodianAccountId: 'reader',
        authentication: { kind: 'account', tokenEpoch: 1 },
        serverIdentityId: 'srv_home',
        machineId: 'executor',
        installationId: 'installation',
        accountEncryptionMode: mintedMode,
        actionId,
        requestId: 'read-1',
        target: { kind: 'machine', machineId: 'executor' },
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(
          body.envelope,
        ),
        requesterOperationRead: true,
      },
      installationRecipient: { ...installationRecipientAnswerFixture(delivered), ...named },
    },
  };
}

function sealFoundResponse(body: ExternalActionExecutionAuthorizationRequestV1 & { executionAuthorization?: unknown }, execution: unknown) {
  const opened = openManagedControllerActionCodecV1({
    authorization: body.executionAuthorization as Parameters<typeof openManagedControllerActionCodecV1>[0]['authorization'],
    machineId: 'executor',
    installationId: 'installation',
    serverIdentityId: 'srv_home',
    installationXWing: installationXWingFixture(executor.secretKey),
  });
  if (!opened || body.envelope.v !== 2) throw new Error('Failed to open test codec');
  return prepareExternalActionResponseV2({
    binding: {
      actionId: ACTION_OPERATION_GET_ACTION_ID_V1,
      target: { kind: 'machine', machineId: 'executor' },
      accountId: 'reader',
      requestId: 'read-1',
      serverIdentityId: 'srv_home',
      authentication: { kind: 'account', tokenEpoch: 1 },
    },
    request: body.envelope,
    material: opened,
    randomBytes: tweetnacl.randomBytes,
    executedMachineId: 'executor',
    execution,
  }).response;
}

// Home is the genuine boundary: it mints the signed root and delivers a key it chooses.
function readWith(delivered: typeof executor, pinnedKey: Uint8Array, mintedMode: 'plain' | 'e2ee' = 'e2ee', named = {}) {
  const requests: string[] = [];
  const result = readRequesterActionOperationV1({
    input: readRequesterOperationAddressV1(ACTION_OPERATION_GET_ACTION_ID_V1,
      { serverId: 'srv_home', machineId: 'executor', operationId: 'operation-1' })!,
    accountId: 'reader',
    accountEncryptionMode: 'e2ee',
    serverIdentityId: 'srv_home',
    tokenEpoch: 1,
    requestId: 'read-1',
    randomBytes: tweetnacl.randomBytes,
    request: async (
      path: string,
      body: ExternalActionExecutionAuthorizationRequestV1,
    ) => {
      requests.push(path);
      if (!path.endsWith('/execution-authorization'))
        return { status: 200, value: {} };
      return mintResponse(ACTION_OPERATION_GET_ACTION_ID_V1, body, delivered, mintedMode, named);
    },
    readExecutorKeyPin: async (machineId) => ({
      machineId,
      installationKeyFingerprint:
        computeMachineInstallationKeyFingerprintV1(pinnedKey),
    }),
  });
  return { result, requests };
}

describe('requester operation read executor key', () => {
  it('refuses a Home-substituted executor key before anything is sealed or sent', async () => {
    const { result, requests } = readWith(
      substitute,
      executor.publicKey,
    );
    await expect(result).resolves.toMatchObject({
      ok: false,
      errorCode: 'installation_key_mismatch',
    });
    expect(requests).toEqual([
      '/v1/actions/action.operations.get/execution-authorization',
    ]);
  });

  it('refuses another X-Wing key beside the right executor key before anything is sealed or sent', async () => {
    const { result, requests } = readWith(executor, executor.publicKey, 'e2ee',
      { installationXWingPublicKey: installationRecipientAnswerFixture(substitute).installationXWingPublicKey });
    await expect(result).resolves.toMatchObject({ ok: false, errorCode: 'installation_key_mismatch' });
    expect(requests).toEqual(['/v1/actions/action.operations.get/execution-authorization']);
  });

  it('sends the sealed read when the delivered key matches the executor content', async () => {
    const { result, requests } = readWith(
      executor,
      executor.publicKey,
    );
    await result;
    expect(requests).toEqual([
      '/v1/actions/action.operations.get/execution-authorization',
      '/v1/actions/action.operations.get',
    ]);
  });

  it('refuses a root Home minted in a mode other than the reader\'s own, so the executor pin cannot be skipped', async () => {
    const { result, requests } = readWith(substitute, executor.publicKey, 'plain');
    await expect(result).resolves.toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
    expect(requests).toEqual(['/v1/actions/action.operations.get/execution-authorization']);
  });
});

describe('requester operation HTTP failure projection and waitForTerminal gateway-timeout resumption', () => {
  it('re-mints and resumes action.operations.get(waitForTerminal: true) after a Cloudflare 524 origin timeout', async () => {
    const requests: string[] = [];
    let deliveries = 0;
    const terminalPayload = { kind: 'found', operation: { operationId: 'operation-1', state: 'succeeded' } };
    const result = await readRequesterActionOperationV1({
      input: readRequesterOperationAddressV1(ACTION_OPERATION_GET_ACTION_ID_V1,
        { serverId: 'srv_home', machineId: 'executor', operationId: 'operation-1', waitForTerminal: true })!,
      accountId: 'reader',
      accountEncryptionMode: 'e2ee',
      serverIdentityId: 'srv_home',
      tokenEpoch: 1,
      requestId: 'read-1',
      randomBytes: tweetnacl.randomBytes,
      request: async (path, body) => {
        requests.push(path);
        if (path.endsWith('/execution-authorization')) {
          return mintResponse(ACTION_OPERATION_GET_ACTION_ID_V1, body, executor);
        }
        deliveries += 1;
        if (deliveries === 1) {
          return { status: 524, value: '<html><title>524: A timeout occurred</title></html>' };
        }
        return { status: 200, value: sealFoundResponse(body, { ok: true, result: terminalPayload }) };
      },
      readExecutorKeyPin: async (machineId) => ({
        machineId,
        installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(executor.publicKey),
      }),
    });
    expect(result).toEqual({ ok: true, result: terminalPayload });
    expect(requests).toEqual([
      '/v1/actions/action.operations.get/execution-authorization',
      '/v1/actions/action.operations.get',
      '/v1/actions/action.operations.get/execution-authorization',
      '/v1/actions/action.operations.get',
    ]);
  });

  it('stops immediately on typed revocation refusal at re-mint after HTTP 524', async () => {
    const requests: string[] = [];
    let mints = 0;
    const result = await readRequesterActionOperationV1({
      input: readRequesterOperationAddressV1(ACTION_OPERATION_GET_ACTION_ID_V1,
        { serverId: 'srv_home', machineId: 'executor', operationId: 'operation-1', waitForTerminal: true })!,
      accountId: 'reader',
      accountEncryptionMode: 'e2ee',
      serverIdentityId: 'srv_home',
      tokenEpoch: 1,
      requestId: 'read-1',
      randomBytes: tweetnacl.randomBytes,
      request: async (path, body) => {
        requests.push(path);
        if (path.endsWith('/execution-authorization')) {
          mints += 1;
          if (mints === 1) return mintResponse(ACTION_OPERATION_GET_ACTION_ID_V1, body, executor);
          return { status: 401, value: { error: 'invalid_token' } };
        }
        return { status: 524, value: '<html>524</html>' };
      },
      readExecutorKeyPin: async (machineId) => ({
        machineId,
        installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(executor.publicKey),
      }),
    });
    expect(result).toMatchObject({ ok: false, errorCode: 'invalid_token' });
    expect(requests).toEqual([
      '/v1/actions/action.operations.get/execution-authorization',
      '/v1/actions/action.operations.get',
      '/v1/actions/action.operations.get/execution-authorization',
    ]);
  });

  it('preserves structured failureCause on non-waitForTerminal 524 instead of returning bare admission_unavailable', async () => {
    const requests: string[] = [];
    const result = await readRequesterActionOperationV1({
      input: readRequesterOperationAddressV1(ACTION_OPERATION_GET_ACTION_ID_V1,
        { serverId: 'srv_home', machineId: 'executor', operationId: 'operation-1' })!,
      accountId: 'reader',
      accountEncryptionMode: 'e2ee',
      serverIdentityId: 'srv_home',
      tokenEpoch: 1,
      requestId: 'read-1',
      randomBytes: tweetnacl.randomBytes,
      request: async (path, body) => {
        requests.push(path);
        if (path.endsWith('/execution-authorization')) {
          return mintResponse(ACTION_OPERATION_GET_ACTION_ID_V1, body, executor);
        }
        return { status: 524, value: '<html>524</html>' };
      },
      readExecutorKeyPin: async (machineId) => ({
        machineId,
        installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(executor.publicKey),
      }),
    });
    expect(result).toMatchObject({
      ok: false,
      errorCode: 'outcome_unknown',
      failureCause: {
        phase: 'dispatch.delivery',
        errorClass: 'HttpStatusError',
        errorCode: 'outcome_unknown',
        httpStatus: 524,
      },
    });
    expect(requests).toEqual([
      '/v1/actions/action.operations.get/execution-authorization',
      '/v1/actions/action.operations.get',
    ]);
  });

  it('never retries action.operations.cancel on HTTP 504 and preserves HttpStatusError failureCause', async () => {
    const requests: string[] = [];
    const operation = readRequesterOperationRequestV1(ACTION_OPERATION_CANCEL_ACTION_ID_V1,
      { serverId: 'srv_home', machineId: 'executor', operationId: 'operation-1' })!;
    const result = await executeRequesterActionOperationV1({
      ...operation,
      accountId: 'reader',
      accountEncryptionMode: 'e2ee',
      serverIdentityId: 'srv_home',
      tokenEpoch: 1,
      requestId: 'read-1',
      randomBytes: tweetnacl.randomBytes,
      request: async (path, body) => {
        requests.push(path);
        if (path.endsWith('/execution-authorization')) {
          return mintResponse(ACTION_OPERATION_CANCEL_ACTION_ID_V1, body, executor);
        }
        return { status: 504, value: '<html>504 Gateway Time-out</html>' };
      },
      readExecutorKeyPin: async (machineId) => ({
        machineId,
        installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(executor.publicKey),
      }),
    });
    expect(result).toMatchObject({
      ok: false,
      errorCode: 'outcome_unknown',
      failureCause: {
        phase: 'dispatch.delivery',
        errorClass: 'HttpStatusError',
        errorCode: 'outcome_unknown',
        httpStatus: 504,
      },
    });
    expect(requests).toEqual([
      '/v1/actions/action.operations.cancel/execution-authorization',
      '/v1/actions/action.operations.cancel',
    ]);
  });

  it.each([
    ['ECONNRESET', 'outcome_unknown'],
    ['ECONNREFUSED', 'not_dispatched'],
  ])('reports one Stop delivery that ends with %s as %s', async (code, expectedCode) => {
    const requests: string[] = [];
    const result = await executeRequesterActionOperationV1({
      actionId: ACTION_OPERATION_CANCEL_ACTION_ID_V1,
      input: { serverId: 'srv_home', machineId: 'executor', operationId: 'operation-1' },
      accountId: 'reader',
      accountEncryptionMode: 'plain',
      serverIdentityId: 'srv_home',
      tokenEpoch: 1,
      requestId: 'read-1',
      randomBytes: tweetnacl.randomBytes,
      request: async (path, body, onIssued) => {
        requests.push(path);
        if (path.endsWith('/execution-authorization')) {
          return mintResponse(ACTION_OPERATION_CANCEL_ACTION_ID_V1, body, executor, 'plain');
        }
        onIssued?.();
        throw new TypeError('Network request failed', { cause: Object.assign(new Error('Connection interrupted'), { code }) });
      },
    });
    expect(result).toMatchObject({
      ok: false,
      errorCode: expectedCode,
      ...(expectedCode === 'not_dispatched' ? { effectAttempted: false } : {}),
    });
    expect(requests).toEqual([
      '/v1/actions/action.operations.cancel/execution-authorization',
      '/v1/actions/action.operations.cancel',
    ]);
  });

  it('preserves structured failureCause on unrecognized non-timeout delivery HTTP status (503) and empty 502', async () => {
    for (const [status, value, expectedCode] of [
      [503, 'Service Unavailable', 'project_transport_unavailable'],
      [502, '', 'outcome_unknown'],
    ] as const) {
      const requests: string[] = [];
      const result = await readRequesterActionOperationV1({
        input: readRequesterOperationAddressV1(ACTION_OPERATION_GET_ACTION_ID_V1,
          { serverId: 'srv_home', machineId: 'executor', operationId: 'operation-1', waitForTerminal: true })!,
        accountId: 'reader',
        accountEncryptionMode: 'e2ee',
        serverIdentityId: 'srv_home',
        tokenEpoch: 1,
        requestId: 'read-1',
        randomBytes: tweetnacl.randomBytes,
        request: async (path, body) => {
          requests.push(path);
          if (path.endsWith('/execution-authorization')) {
            return mintResponse(ACTION_OPERATION_GET_ACTION_ID_V1, body, executor);
          }
          return { status, value };
        },
        readExecutorKeyPin: async (machineId) => ({
          machineId,
          installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(executor.publicKey),
        }),
      });
      expect(result).toMatchObject({
        ok: false,
        errorCode: expectedCode,
        failureCause: {
          phase: 'dispatch.delivery',
          errorClass: 'HttpStatusError',
          errorCode: expectedCode,
          httpStatus: status,
        },
      });
      expect(requests).toEqual([
        '/v1/actions/action.operations.get/execution-authorization',
        '/v1/actions/action.operations.get',
      ]);
    }
  });

  it('preserves mint_authorization HTTP status failureCause on unrecognized non-200 mint response', async () => {
    const result = await readRequesterActionOperationV1({
      input: readRequesterOperationAddressV1(ACTION_OPERATION_GET_ACTION_ID_V1,
        { serverId: 'srv_home', machineId: 'executor', operationId: 'operation-1', waitForTerminal: true })!,
      accountId: 'reader',
      accountEncryptionMode: 'e2ee',
      serverIdentityId: 'srv_home',
      tokenEpoch: 1,
      requestId: 'read-1',
      randomBytes: tweetnacl.randomBytes,
      request: async () => ({ status: 503, value: 'Service Unavailable' }),
      readExecutorKeyPin: async (machineId) => ({
        machineId,
        installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(executor.publicKey),
      }),
    });
    expect(result).toMatchObject({
      ok: false,
      errorCode: 'admission_unavailable',
      effectAttempted: false,
      failureCause: {
        phase: 'dispatch.mint_authorization',
        errorClass: 'HttpStatusError',
        errorCode: 'admission_unavailable',
        httpStatus: 503,
      },
    });
  });

  it('does not resume waitForTerminal after HTTP 524 when context.signal is already aborted', async () => {
    const requests: string[] = [];
    const controller = new AbortController();
    const result = await readRequesterActionOperationV1({
      input: readRequesterOperationAddressV1(ACTION_OPERATION_GET_ACTION_ID_V1,
        { serverId: 'srv_home', machineId: 'executor', operationId: 'operation-1', waitForTerminal: true })!,
      accountId: 'reader',
      accountEncryptionMode: 'e2ee',
      serverIdentityId: 'srv_home',
      tokenEpoch: 1,
      requestId: 'read-1',
      context: { signal: controller.signal },
      randomBytes: tweetnacl.randomBytes,
      request: async (path, body) => {
        requests.push(path);
        if (path.endsWith('/execution-authorization')) {
          return mintResponse(ACTION_OPERATION_GET_ACTION_ID_V1, body, executor);
        }
        controller.abort();
        return { status: 524, value: '<html>524</html>' };
      },
      readExecutorKeyPin: async (machineId) => ({
        machineId,
        installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(executor.publicKey),
      }),
    });
    expect(result).toMatchObject({
      ok: false,
      errorCode: 'outcome_unknown',
      failureCause: {
        phase: 'dispatch.delivery',
        errorClass: 'HttpStatusError',
        errorCode: 'outcome_unknown',
        httpStatus: 524,
      },
    });
    expect(requests).toEqual([
      '/v1/actions/action.operations.get/execution-authorization',
      '/v1/actions/action.operations.get',
    ]);
  });
});
