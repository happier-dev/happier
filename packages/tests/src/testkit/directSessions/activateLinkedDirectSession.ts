import { randomUUID } from 'node:crypto';

import { readNonAuthoritativeLinkedExternalSessionV1FromMetadata, type ExternalSessionTakeoverStartInputV1 } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { fetchSessionMetadataV2 } from '../sessionHandoffMetadata';
import type { DataKeyRpcResult } from '../syntheticAgent/rpcClient';
import { unwrapDataKeyRpcResult } from '../syntheticAgent/rpcClient';
import { waitFor } from '../timing';

type DataKeyRpcClientLike = Readonly<{
  call: (method: string, payload: unknown, timeoutMs?: number) => Promise<DataKeyRpcResult>;
}>;

type TakeoverAnswer = Readonly<{ ok?: unknown; progress?: Readonly<{ operationId: string; revision: number; status: string }> }>;

/** Takes over a linked conversation without an import, the way the App does, and waits until its Session runs. */
export async function activateLinkedDirectSession(params: Readonly<{
  machineRpc: DataKeyRpcClientLike;
  baseUrl: string;
  /** Sign-in of an Account without encryption. */
  token: string;
  machineId: string;
  sessionId: string;
  targetDirectory: string;
  context: string;
}>): Promise<void> {
  const { machineId, sessionId, context } = params;
  const readMetadata = () => fetchSessionMetadataV2({ baseUrl: params.baseUrl, token: params.token, sessionId,
    accountEncryptionMode: 'plain' });
  const call = async (step: string, method: string, payload: unknown): Promise<TakeoverAnswer> => {
    const answer = unwrapDataKeyRpcResult(await params.machineRpc.call(`${machineId}:${method}`, payload, 180_000),
      `${context} ${step}`) as TakeoverAnswer;
    if (answer?.ok !== true) throw new Error(`${context} ${step} was refused: ${JSON.stringify(answer)}`);
    return answer;
  };

  const linked = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(await readMetadata());
  if (!linked?.qualifiedIdentity) throw new Error(`${context}: the Session holds no readable link`);
  const request = {
    v: 1,
    idempotencyKey: `takeover-${randomUUID()}`,
    sessionId,
    source: { machineId, remoteSessionId: linked.remoteSessionId, qualifiedIdentity: linked.qualifiedIdentity,
      linkGeneration: String(linked.linkedAtMs) },
    plan: 'takeover',
    targetStorageMode: 'external-linked',
    targetDirectory: params.targetDirectory,
    targetRuntimeMode: 'terminal',
  } satisfies ExternalSessionTakeoverStartInputV1['request'];
  const started = await call('takeover', RPC_METHODS.DAEMON_EXTERNAL_SESSION_TAKEOVER_START, { request });
  if (!started.progress) throw new Error(`${context}: the takeover started without progress`);
  const { operationId } = started.progress;
  await waitFor(async () => {
    const { externalSessionOperationV1: current } = await readMetadata() as { externalSessionOperationV1?: { progress?: { operationId: string; status: string } } };
    if (current?.progress?.operationId !== operationId) return false;
    if (current.progress.status === 'failed') throw new Error(`${context} takeover failed: ${JSON.stringify(current.progress)}`);
    return current.progress.status === 'completed';
  }, { timeoutMs: 120_000, intervalMs: 500, failFast: true, context: `${context} takeover completes` });
}
