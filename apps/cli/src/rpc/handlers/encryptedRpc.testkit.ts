import { decodeBase64, decrypt, encodeBase64, encrypt } from '@/api/encryption';
import { RpcHandlerManager, type RpcRequestSource } from '@/api/rpc/RpcHandlerManager';
import type { RpcHandlerContext, RpcRequest } from '@/api/rpc/types';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import {
  createFilesystemEffectAdmission,
  type FilesystemEffectAdmission,
} from './fileSystem/accessPolicy/filesystemEffectAdmission';
import { socketRpcCodec, type SocketRpcContent } from '@happier-dev/sync-client';

type EncryptionVariant = 'legacy';

interface CreateEncryptedRpcTestClientOptions {
  scopePrefix: string;
  manager?: RpcHandlerManager;
  source?: RpcRequestSource;
  /** Models the Home's authenticated ingress stamp, not encrypted caller input. */
  callerAuthority?: RpcRequest['callerAuthority'];
  /** The Home's Session receipt, stamped at ingress like `callerAuthority`. */
  authorization?: RpcRequest['authorization'];
  /** Authenticated Home transport facts, never part of the encrypted input. */
  machineAdmission?: RpcRequest['machineAdmission'];
  callerInputAuthorization?: RpcRequest['callerInputAuthorization'];
  registerHandlers: (manager: RpcHandlerManager) => void;
  encryptionKey?: Uint8Array;
  encryptionVariant?: EncryptionVariant;
  logger?: (message: string, ...args: unknown[]) => void;
}

export interface EncryptedRpcTestClient {
  manager: RpcHandlerManager;
  call<TResponse, TRequest>(method: string, request: TRequest): Promise<TResponse>;
}

export function createEncryptedRpcTestClient(
  options: Readonly<CreateEncryptedRpcTestClientOptions>,
): EncryptedRpcTestClient {
  const encryptionKey = options.encryptionKey ?? new Uint8Array(32).fill(7);
  const encryptionVariant = options.encryptionVariant ?? 'legacy';
  const logger = options.logger ?? (() => undefined);

  const manager = options.manager ?? new RpcHandlerManager({
    scopePrefix: options.scopePrefix,
    encryptionKey,
    encryptionVariant,
    logger,
  });
  options.registerHandlers(manager);
  let requestSequence = 0;
  const content = {
    mode: 'e2ee',
    cipher: {
      async encryptRaw(value: unknown) {
        return encodeBase64(encrypt(encryptionKey, encryptionVariant, value));
      },
      async decryptRaw(ciphertext: string) {
        return decrypt(encryptionKey, encryptionVariant, decodeBase64(ciphertext));
      },
    },
  } satisfies SocketRpcContent;

  const call = async <TResponse, TRequest>(method: string, request: TRequest): Promise<TResponse> => {
    const boundMethod = `${options.scopePrefix}:${method}`;
    const sequence = ++requestSequence;
    const callId = sequence.toString(16).padStart(32, '0');
    const encryptedParams = await socketRpcCodec.encodeParams(content, request, { method: boundMethod, callId });
    const rpcRequest: RpcRequest = {
      method: boundMethod,
      params: encryptedParams,
      requestId: `${options.scopePrefix}:test-request:${sequence}`,
      ...(options.callerAuthority ? { callerAuthority: options.callerAuthority } : {}),
      ...(options.authorization ? { authorization: options.authorization } : {}),
      ...(options.machineAdmission ? { machineAdmission: options.machineAdmission } : {}),
      ...(options.callerInputAuthorization ? { callerInputAuthorization: options.callerInputAuthorization } : {}),
    };
    const encryptedResponse = await manager.handleRequest(rpcRequest, undefined, options.source);
    return await socketRpcCodec.decodeResult(content, { ok: true, result: encryptedResponse }, callId) as TResponse;
  };

  return { manager, call };
}

const ownerHomeServerIdentityId = 'home';

function ownerMachineAdmission(machineId: string): NonNullable<RpcRequest['machineAdmission']> {
  return { actorAccountId: 'owner', custodianAccountId: 'owner', machineId,
    installationId: 'installation', role: 'manage', encryptionMode: 'plain' };
}

export const createOwnerFilesystemEffectAdmission = (): FilesystemEffectAdmission =>
  createFilesystemEffectAdmission({ resolveHomeServerIdentityId: async () => ownerHomeServerIdentityId });

/** What a handler registered without a manager receives when that person calls. */
export function createOwnerRpcHandlerContext(machineId: string): RpcHandlerContext {
  return { signal: new AbortController().signal, callerAuthority: 'present_user',
    machineAdmission: ownerMachineAdmission(machineId), verifyMachineAdmissionCurrent: async () => true };
}

/** The person who set this computer up, calling it through the Home: what a daemon's admission sees from its own App. */
export function createOwnerMachineRpcTestClient(options: Readonly<{
  machineId: string;
  encryptionKey?: Uint8Array;
  registerHandlers: (manager: RpcHandlerManager, filesystemEffectAdmission: FilesystemEffectAdmission) => void;
}>): EncryptedRpcTestClient {
  const encryptionKey = options.encryptionKey ?? new Uint8Array(32).fill(7);
  return createEncryptedRpcTestClient({
    scopePrefix: options.machineId,
    encryptionKey,
    callerAuthority: 'present_user',
    machineAdmission: ownerMachineAdmission(options.machineId),
    manager: new RpcHandlerManager({
      scopePrefix: options.machineId, encryptionKey, encryptionVariant: 'legacy',
      authorizeRequest: request => authorizeMachineRpcRequest(request, {
        machineId: options.machineId,
        resolveCustodianAccountId: async () => 'owner',
        resolveInstallationId: () => 'installation',
        resolveHomeServerIdentityId: async () => ownerHomeServerIdentityId,
        // The Home's authenticated ingress is the transport boundary.
        verifyMachineAdmission: async () => true,
      }),
    }),
    registerHandlers: manager => options.registerHandlers(manager, createOwnerFilesystemEffectAdmission()),
  });
}
