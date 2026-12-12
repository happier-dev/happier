import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { computeMachineInstallationKeyFingerprintV1 } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import {
  sealSessionRequesterHandoffBootstrapRpcRequestV1,
  sealSessionRequesterHandoffPreflightBootstrapRpcRequestV1,
  sealSessionRequesterHandoffWorkspaceCaptureRpcRequestV1,
} from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';

import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { decodeBase64, encodeBase64, getRandomBytes } from '@/api/encryption';
import { readExternalActionInstalledMachine, readOwnInstalledExecutorKeyPin } from '@/api/externalActionExecutionAuthorization';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { fetchServerFeaturesSnapshot, readAuthenticatedServerIdentityIdFromFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { encodeRequesterCredentials, readAccountE2eeCustody, type StoredCredentials } from '@/persistence';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';

type HandoffBootstrapRequest =
  | Omit<Parameters<typeof sealSessionRequesterHandoffBootstrapRpcRequestV1>[0]['request'], 'requesterBootstrap'>
  | Omit<Parameters<typeof sealSessionRequesterHandoffPreflightBootstrapRpcRequestV1>[0]['request'], 'requesterBootstrap'>
  | Omit<Parameters<typeof sealSessionRequesterHandoffWorkspaceCaptureRpcRequestV1>[0]['request'], 'requesterBootstrap'>;

type BootstrapInput = Readonly<{
  request: HandoffBootstrapRequest;
  credentials: StoredCredentials;
  context?: RpcActionExecutorContext;
  signal?: AbortSignal;
  serverHttpBaseUrl?: string;
}>;

const bootstrap = { v: 1, disposition: 'ordinary_requester' } as const;

/** Rotated material travels only in a box for the verified same-Account installation. */
export function prepareSessionHandoffRequesterBootstrap(input: BootstrapInput) {
  const { request, credentials } = input;
  if (credentials.encryption?.type === 'rotatedContent' && readAccountE2eeCustody(credentials) === 'active') {
    return sealRotatedRequesterBootstrap(input);
  }
  return { ...request, requesterBootstrap: { ...bootstrap, credentials: encodeRequesterCredentials(credentials) } };
}

async function sealRotatedRequesterBootstrap(input: BootstrapInput) {
  const { request, credentials, context, signal } = input;
  const machineId = request.input.targetMachineId;
  const binding = context?.externalActionExecutionAuthorization?.binding;
  const requester = context?.requesterSessionBootstrap;
  const requesterAccountId = binding?.accountId ?? requester?.attribution.accountId ?? readAccountIdFromToken(credentials.token) ?? '';
  const serverUrl = requester?.serverHttpBaseUrl ?? input.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
  const installed = await readExternalActionInstalledMachine({ serverHttpBaseUrl: serverUrl, machineId,
    headers: { Authorization: `Bearer ${credentials.token}` }, signal });
  const requesterBootstrap = { ...bootstrap, credentials: encodeRequesterCredentials(credentials, {
    requesterAccountId, targetOwnerAccountId: installed?.access?.custodian.accountId,
  }) };
  const refuseKey = (errorCode: 'installation_key_unbound' | 'installation_key_mismatch') =>
    createActionExecuteFailureError({ ok: false, errorCode, error: errorCode, effectAttempted: false,
      details: { machineId, recovery: 'restart_daemon' } });
  if (!installed?.installationPublicKey) throw refuseKey('installation_key_unbound');
  if (binding && (binding.handoffAdmission?.targetMachineId !== machineId
    || binding.handoffAdmission.targetInstallationId !== installed.installationId)) throw refuseKey('installation_key_mismatch');
  const installationPublicKey = decodeBase64(installed.installationPublicKey, 'base64');
  if (encodeBase64(installationPublicKey, 'base64') !== installed.installationPublicKey) throw refuseKey('installation_key_mismatch');
  const homeId = binding?.serverIdentityId ?? readAuthenticatedServerIdentityIdFromFeaturesSnapshot(
    await fetchServerFeaturesSnapshot({ serverUrl, token: credentials.token, signal }));
  if (!homeId) throw refuseKey('installation_key_unbound');
  const pin = await readOwnInstalledExecutorKeyPin(installed, credentials, 'e2ee', {
    homeId, accountId: requesterAccountId, machineId, installationId: installed.installationId, installationPublicKey,
  });
  if (!pin) throw refuseKey('installation_key_unbound');
  if (pin.installationKeyFingerprint !== computeMachineInstallationKeyFingerprintV1(installationPublicKey)) {
    throw refuseKey('installation_key_mismatch');
  }
  signal?.throwIfAborted();
  const sealing = { installationId: installed.installationId, installationPublicKey, randomBytes: getRandomBytes };
  switch (request.kind) {
    case 'requester_session_handoff_bootstrap_v1':
      return sealSessionRequesterHandoffBootstrapRpcRequestV1({ ...sealing, request: { ...request, requesterBootstrap } });
    case 'requester_session_handoff_preflight_bootstrap_v1':
      return sealSessionRequesterHandoffPreflightBootstrapRpcRequestV1({ ...sealing, request: { ...request, requesterBootstrap } });
    case 'requester_session_handoff_workspace_capture_v1':
      return sealSessionRequesterHandoffWorkspaceCaptureRpcRequestV1({ ...sealing, request: { ...request, requesterBootstrap } });
  }
}
