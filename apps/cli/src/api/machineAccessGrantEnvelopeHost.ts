import axios from '@/api/client/credentialAxios';
import { MachineAccessRecipientCensusResponseV1Schema, MachineAccessRefusalV1Schema, MachineRecipientKeyEnvelopeCommitInputV1Schema, MachineRecipientKeyEnvelopeCommitResponseV1Schema, type MachineAccessRecipientCensusResponseV1, type MachineKeyPreparationResultV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { MachineDataKeyPreparationErrorV1, prepareMachineDataKeyEnvelopesV1 } from '@happier-dev/protocol/machines/prepareMachineDataKeyEnvelopesV1';
import type { StoredCredentials } from '@/persistence';
import { configuration } from '@/configuration';
import { getRandomBytes } from '@/api/encryption';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import { readCliMachineOwnerShareMaterial } from '@/api/machine/machineOwnerShareMaterial';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { computeMachineOwnerEnvelopeFingerprintV1 } from '@happier-dev/protocol/machines/machineOwnerEnvelopeFingerprintV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { MachinePublishedRowV1Schema, type MachinePublishedRowV1 } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import type { Machine } from '@/api/types';
import { carryServerRetryAfter } from '@/api/client/classifyServerEndpointError';
import { createHttpStatusError, readHomeGatewayPageError, readServerRefusalCode } from '@/api/client/httpStatusError';

type MachineKeyRequest = Readonly<{ method: 'GET' | 'POST' | 'PATCH'; path: string; body?: unknown }>;

export type PrepareMachineAccessKeyEnvelopesParams = Readonly<{
  credentials: StoredCredentials | undefined;
  serverHttpBaseUrl: string;
  serverId: string;
  machineId: string;
  serverIdentityId?: string;
  signal?: AbortSignal;
  isCredentialCurrent?: () => boolean | Promise<boolean>;
  settleOnEmptyFirstPage?: true;
  /** A current row read by this pass using the same Home and holder credential. */
  initialMachineRow?: MachinePublishedRowV1;
  beforeRequest?: () => void;
  /** Feed consumption needs the transport cause even when content-key preparation maps it to a domain refusal. */
  onRequestFailure?: (error: unknown) => boolean;
  requestHeaders?: (request: MachineKeyRequest) => Readonly<Record<string, string>> | Promise<Readonly<Record<string, string>>>;
  /** The canonical Machine lifecycle supplies proven transferable material; never an Action input. */
  resolveTransferableMachineDataKey?: (page: MachineAccessRecipientCensusResponseV1) => Promise<Uint8Array | null>;
}>;

export async function prepareMachineAccessKeyEnvelopes(
  params: PrepareMachineAccessKeyEnvelopesParams,
): Promise<MachineKeyPreparationResultV1> {
  const credentials = params.credentials;
  const accountId = credentials ? readAccountIdFromToken(credentials.token) : null;
  let current = true;
  let custodianKey: Machine | null = null;
  let observedMachine = params.initialMachineRow;
  const assertCurrent = async () => {
    current = !params.signal?.aborted && (await params.isCredentialCurrent?.()) !== false;
    if (!current) throw new MachineDataKeyPreparationErrorV1('machine_key_changed');
  };
  const path = `/v1/machines/${encodeURIComponent(params.machineId)}/data-key-envelopes`;
  const options = async (request: MachineKeyRequest) => {
    await assertCurrent();
    const authorityHeaders = params.requestHeaders
      ? await params.requestHeaders(request)
      : params.credentials?.token ? { Authorization: `Bearer ${params.credentials.token}` } : {};
    if (params.requestHeaders) {
      await assertCurrent();
    }
    return { headers: { 'Content-Type': 'application/json', ...authorityHeaders },
      timeout: configuration.sessionControlHttpTimeoutMs, signal: params.signal, validateStatus: () => true };
  };
  const send = async (request: MachineKeyRequest, signal = params.signal) => {
    const requestOptions = { ...await options(request), signal };
    const url = `${params.serverHttpBaseUrl}${request.path}`;
    let response;
    try {
      params.beforeRequest?.();
      response = request.method === 'GET' ? await axios.get<unknown>(url, requestOptions)
        : request.method === 'POST' ? await axios.post<unknown>(url, request.body, requestOptions)
          : await axios.patch<unknown>(url, request.body, requestOptions);
    } catch (error) {
      params.onRequestFailure?.(error);
      throw error;
    }
    if (params.onRequestFailure) {
      const gateway = readHomeGatewayPageError(response.status, response.data);
      const error = gateway ?? (response.status === 429 || response.status === 503
        ? createHttpStatusError(response.status, 'Machine recipient key request refused', readServerRefusalCode(response.data) ?? undefined)
        : undefined);
      if (error && params.onRequestFailure(carryServerRetryAfter(error, response))) throw error;
    }
    return response;
  };
  const readResponse = async (response: Readonly<{ status: number; data: unknown }>) => {
    await assertCurrent();
    const refusal = MachineAccessRefusalV1Schema.safeParse(response.data);
    if (refusal.success) throw new MachineDataKeyPreparationErrorV1(refusal.data.code);
    if (response.status === 401 || response.status === 403) throw new MachineDataKeyPreparationErrorV1('access_denied');
    if (response.status === 404 || response.status === 405 || response.status === 501) throw new MachineDataKeyPreparationErrorV1('unsupported_operation');
    if (response.status !== 200) throw new MachineDataKeyPreparationErrorV1('machine_unavailable');
    return response.data;
  };
  return prepareMachineDataKeyEnvelopesV1({
    machineId: params.machineId, homeId: params.serverIdentityId,
    settleOnEmptyFirstPage: params.settleOnEmptyFirstPage,
    shareOwner: readCliMachineOwnerShareMaterial(credentials, params.serverHttpBaseUrl, params.signal),
    ...(!params.resolveTransferableMachineDataKey && credentials?.encryption && accountId ? {
      ownerPreparation: {
        accountId,
        observeMachine: async () => {
          await assertCurrent();
          if (observedMachine) return observedMachine;
          const machinePath = `/v1/machines/${encodeURIComponent(params.machineId)}`;
          const payload = await readResponse(await send({ method: 'GET', path: machinePath }));
          if (!payload || typeof payload !== 'object' || !('machine' in payload)) throw new MachineDataKeyPreparationErrorV1('machine_unavailable');
          observedMachine = MachinePublishedRowV1Schema.parse(payload.machine);
          return observedMachine;
        },
        prepareContentKey: async () => {
          const { ApiClient } = await import('@/api/api');
          await assertCurrent();
          const client = await ApiClient.create(credentials);
          custodianKey = await client.prepareMachineContentKey(params.machineId, {
            serverHttpBaseUrl: params.serverHttpBaseUrl,
            serverIdentityId: params.serverIdentityId,
            initialMachineRow: observedMachine,
            signal: params.signal, isCurrent: async () => { await assertCurrent(); return current; },
            request: async request => {
              const response = await send(request, request.signal);
              await assertCurrent();
              return response;
            },
          });
        },
      },
    } : {}),
    transport: {
      fetchPage: async cursor => {
        const query = new URLSearchParams({ state: 'action_required' });
        if (cursor) query.set('cursor', cursor);
        const pagePath = `${path}?${query.toString()}`;
        const response = await send({ method: 'GET', path: pagePath });
        return MachineAccessRecipientCensusResponseV1Schema.parse(await readResponse(response));
      },
      patchPage: async request => {
        const { machineId: _machineId, ...body } = MachineRecipientKeyEnvelopeCommitInputV1Schema.parse(request);
        const response = await send({ method: 'PATCH', path, body });
        return MachineRecipientKeyEnvelopeCommitResponseV1Schema.parse(await readResponse(response));
      },
    },
    resolveTransferableDataKey: async page => {
      await assertCurrent();
      let key = await params.resolveTransferableMachineDataKey?.(page) ?? null;
      if (custodianKey?.encryptionMode === 'e2ee' && custodianKey.encryptionVariant === 'dataKey') {
        const basis = custodianKey.keyBasis;
        if (!basis?.dataEncryptionKey || basis.dataEncryptionKey !== custodianKey.dataEncryptionKey
          || page.callerDataEncryptionKey !== basis.dataEncryptionKey
          || computeMachineOwnerEnvelopeFingerprintV1(decodeBase64(basis.dataEncryptionKey)) !== page.machineOwnerEnvelopeFingerprint) {
          throw new MachineDataKeyPreparationErrorV1('machine_key_changed');
        }
        key = custodianKey.encryptionKey;
      }
      if (params.resolveTransferableMachineDataKey) {
        await assertCurrent();
      }
      return key;
    },
    decodeStoredContent: async (key, content) => createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: key, encryptionVariant: 'dataKey' }).decodeStored(content),
    isScopeCurrent: () => current && !params.signal?.aborted,
    randomBytes: getRandomBytes,
  });
}
