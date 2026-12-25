import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import * as fsPromises from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import type { Socket } from 'node:net';
import type { LiveWorkProducerV1, LiveWorkInventoryV1, LiveWorkItemV1 } from '@/daemon/lifecycle/managedActivity';
import type { TransferPayloadFileResult } from './transferPayloadFileSink';

import fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from 'fastify-type-provider-zod';
import { DIRECT_TRANSFER_SESSION_EXPIRES_AT_HEADER, isSafeDirectTransferEndpointCandidate } from '@happier-dev/protocol/machines/transfer/directPeerUrls';
import { TransferChunkEnvelopeSchema } from '@happier-dev/protocol/machines/transfer/transferStream';
import { PreparedTransferRpcRequestV1Schema, type PreparedTransferRpcRequestV1, type PreparedTransferRpcResponseV1 } from '@happier-dev/protocol/machines/transfer/preparedTransferRpcV1';
import type { TransferEndpointCandidate } from '@happier-dev/protocol';
import { z } from 'zod/mini';
import {
  createEncryptedTransferChunkEnvelope,
  createTransferManifestHash,
  parseTransferRecipientPublicKeyBase64,
  resolveEncryptedTransferChunkJsonBodyMaxBytes,
  startFiniteTransfer,
} from '@happier-dev/transfers/node';
import { bindTransferEnvelope, FINITE_TRANSFER_KEY_ENVELOPE_BASE64_LENGTH, isFiniteTransferRecipientPublicKeyBase64,
  selectTransferEnvelopeFormat, type FiniteCarrierAdmission, type TransferEnvelope, type TransferEnvelopeFormat } from '@happier-dev/transfers';
import {
  DIRECT_PEER_LOOPBACK_HOST,
  resolveDirectPeerTransferBindPort,
  resolveDirectPeerTransferChunkBytes,
  resolveDirectPeerTransferOpenBodyMaxBytes,
  resolveDirectPeerTransferPublishedTransferRegistryMaxEntries,
  resolveDirectPeerTransferTtlMs,
} from './transferRuntimeConfig';
import {
  createBufferTransferPayloadSource,
  readTransferPayloadChunk,
  resolveTransferPayloadManifestHash,
  resolveTransferPayloadSizeBytes,
  disposeTransferPayloadSource,
  type TransferPayloadSource,
} from './transferPayloadSource';
import { IN_MEMORY_TRANSFER_SIZE_LIMIT_ERROR, resolveInMemoryTransferMaxBytes } from './inMemoryTransferSizeLimit';
import { clampTransferChunkBytes } from '@happier-dev/transfers/node';
import {
  DirectPeerTransferResponseSchema,
  decodeDirectPeerTransferPathKey,
  DIRECT_PEER_AUTH_TOKEN_HARD_MAX_CHARS,
  DIRECT_PEER_RECIPIENT_PUBLIC_KEY_BASE64_HARD_MAX_CHARS,
  DIRECT_PEER_RECIPIENT_PUBLIC_KEY_HEADER,
  encodeDirectPeerTransferPathKey,
  formatCandidateHost,
  hashTransferToken,
  readDirectPeerAuthorizationToken,
} from './directPeerTransport/protocol';
export {
  isDirectPeerTransferProtocolError,
  requestDirectPeerTransferToFile,
} from './directPeerTransport/requestTransfer';

import {
  createDirectTransferImportSessionManager,
  type DirectTransferImportOpenRequest,
  type DirectTransferImportSessionManager,
  type PreparedImportTransferSettlement,
} from './directTransferImportSession';
import type { FilesystemAccessPolicy } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { DirectTransferImportOpenRequestSchema } from './directTransferImportOpenRequest';
import type { ComposerMediaStageUploadTargetDeps } from '@/transfers/targets/resolveComposerMediaStageUploadTarget';
import type { TransferUploadInitAttachmentDeps } from '@/transfers/targets/resolveTransferUploadInitTarget';
import type { WorkspaceFinalizeFileOperationsFactory } from '@/transfers/targets/resolveWorkspaceFileUploadTarget';
import { TRANSFER_FINALIZE_RECOVERY_REQUIRED_ERROR_CODE } from '@happier-dev/transfers/node';
import { assertPreparedFilesystemTransferScope, readFilesystemTransferErrorCode, type PreparedFilesystemTransferScope } from './preparedFilesystemTransferScope';

// Direct-peer transfers are used for session handoff and finite workspace transfers, which can take
// significantly longer than 30s on large repos/slow disks/VMs (host <-> Lima). Keep the default
// TTL long enough that long-running transfers don't fail mid-flight. Still configurable via env.
const DIRECT_PEER_PUBLISHED_TRANSFER_REGISTRY_FULL_ERROR = 'Direct peer published transfer registry is full';
// /open responses should be tiny (transferId + sha256 + totalChunks). Hard-cap to keep JSON buffering
// bounded even if a hostile peer sends a huge body with a misleading content-length.
const DIRECT_TRANSFER_CORS_ALLOW_METHODS = 'GET,POST,PUT,OPTIONS';
const DIRECT_TRANSFER_CORS_ALLOW_HEADERS = [
  'authorization',
  'content-type',
  DIRECT_PEER_RECIPIENT_PUBLIC_KEY_HEADER,
].join(',');

function readDirectPeerTtlMs(): number {
  return resolveDirectPeerTransferTtlMs();
}

function readDirectPeerBindPort(): number {
  return resolveDirectPeerTransferBindPort();
}

function readDirectPeerChunkBytes(): number {
  return resolveDirectPeerTransferChunkBytes();
}

function readDirectPeerOpenBodyMaxBytes(): number {
  return resolveDirectPeerTransferOpenBodyMaxBytes();
}

function readDirectPeerPublishedTransferRegistryMaxEntries(): number {
  return resolveDirectPeerTransferPublishedTransferRegistryMaxEntries();
}

export type PublishedDirectPeerTransfer = Readonly<{
  transferId: string;
  transferToken: string;
  endpointCandidates: Readonly<ReturnType<typeof filterDirectTransferEndpointCandidatesForAdvertisement>>;
  expiresAt: number;
}>;

export type PublishDirectPeerTransferInput = Readonly<{
  transferId: string;
  payload?: Buffer;
  payloadSource?: TransferPayloadSource;
  onDemandScope?: DirectPeerOnDemandTransferScope;
  filesystemScope?: PreparedFilesystemTransferScope;
  /** Private export belongs to the Account already admitted by its producing operation. */
  requesterAccountId?: string;
  finiteCarrierGrantId?: string;
}>;

type FiniteDownload = Readonly<{
  admission: FiniteCarrierAdmission;
  recipientPublicKeyBase64: string;
  chunkBytes: number;
  start: ReturnType<typeof startFiniteTransfer>;
}>;

/** The list and the files of one copy share one end; every fetch moves it on, so it only comes when nobody fetches. */
type TransferLifetime = { expiresAt: number };

type StoredPublishedTransfer = Readonly<{
  requiredEnvelopeFormat: TransferEnvelopeFormat;
  transferToken: string;
  transferTokenDigest: Buffer;
  lifetime: TransferLifetime;
  /** Part of a copy: when its connection broke, the same Account may fetch it again with a new permission. */
  ofCopy?: true;
  payloadSource: TransferPayloadSource;
  filesystemScope?: PreparedFilesystemTransferScope;
  requesterAccountId?: string;
  finiteCarrierGrantId?: string;
  filesystemSettlement?: Readonly<{
    result: Promise<PreparedFilesystemExportSettlement>;
    settle: (result: PreparedFilesystemExportSettlement) => void;
  }>;
}> & { finiteDownload?: FiniteDownload };

export type PreparedFilesystemExportSettlement = Readonly<
  | { success: true; sizeBytes: number; manifestHash: string }
  | { success: false; error: string; errorCode?: string }
>;

export type PreparedFilesystemExportOutcome = Readonly<{ destinationId: string }> & Readonly<
  | { success: true; sizeBytes: number; manifestHash: string }
  | { success: false; error: string; errorCode?: string }
>;

export type DirectPeerOnDemandTransferScope = Readonly<{
  allowTransferId: (transferId: string) => boolean;
  resolvePayloadSourceOnOpen: (input: Readonly<{
    transferId: string;
    requestBody: unknown;
  }>) => Promise<TransferPayloadSource>;
  maxResolvedTransfers?: number;
}>;

export function filterDirectTransferEndpointCandidatesForAdvertisement(
  endpointCandidates: readonly TransferEndpointCandidate[],
) {
  return endpointCandidates.filter(isSafeDirectTransferEndpointCandidate);
}

export function buildDirectPeerTransferEndpointPath(transferId: string): string {
  return `/machine-transfers/direct/${encodeDirectPeerTransferPathKey(transferId)}`;
}

export function buildDirectTransferImportSessionEndpointPath(uploadId: string): string {
  return `/machine-transfers/direct/imports/${encodeURIComponent(uploadId)}`;
}

export function buildDirectTransferImportOpenEndpointCandidates(params: Readonly<{
  advertisedPort: number;
  authorizationToken: string;
  expiresAt: number;
  advertisedHosts?: readonly string[];
}>): readonly TransferEndpointCandidate[] {
  const resolvedHosts = params.advertisedHosts && params.advertisedHosts.length > 0
    ? [...params.advertisedHosts]
    : [DIRECT_PEER_LOOPBACK_HOST];

  return filterDirectTransferEndpointCandidatesForAdvertisement(resolvedHosts
    .map((host) => ({
      kind: 'http' as const,
      url: `http://${formatCandidateHost(host)}:${params.advertisedPort}/machine-transfers/direct/imports/open`,
      authorizationToken: params.authorizationToken,
      expiresAt: params.expiresAt,
    }))
    .filter(
      (candidate, index, all) =>
        all.findIndex(
          (entry) =>
            entry.url === candidate.url
            && entry.authorizationToken === candidate.authorizationToken,
        ) === index,
    ));
}

export function buildDirectTransferImportSessionEndpointCandidates(params: Readonly<{
  advertisedPort: number;
  uploadId: string;
  expiresAt: number;
  advertisedHosts?: readonly string[];
}>): readonly TransferEndpointCandidate[] {
  const resolvedHosts = params.advertisedHosts && params.advertisedHosts.length > 0
    ? [...params.advertisedHosts]
    : [DIRECT_PEER_LOOPBACK_HOST];
  const endpointPath = buildDirectTransferImportSessionEndpointPath(params.uploadId);

  return filterDirectTransferEndpointCandidatesForAdvertisement(resolvedHosts
    .map((host) => ({
      kind: 'http' as const,
      url: `http://${formatCandidateHost(host)}:${params.advertisedPort}${endpointPath}`,
      expiresAt: params.expiresAt,
    }))
    .filter(
      (candidate, index, all) =>
        all.findIndex((entry) => entry.url === candidate.url) === index,
    ));
}

type StoredOnDemandScope = Readonly<{
  requiredEnvelopeFormat: TransferEnvelopeFormat;
  finiteCarrierGrantId?: string;
  lifetime: TransferLifetime;
  allowTransferId: (transferId: string) => boolean;
  resolvePayloadSourceOnOpen: DirectPeerOnDemandTransferScope['resolvePayloadSourceOnOpen'];
  maxResolvedTransfers: number;
  /** The files of this copy fetched so far. They live and end with it and take no place of their own. */
  resolved: Map<string, StoredPublishedTransfer>;
  filesystemScope?: PreparedFilesystemTransferScope;
}>;

function retainFilesystemSourceAuthority(source: TransferPayloadSource, scope?: PreparedFilesystemTransferScope): TransferPayloadSource {
  if (!scope?.assertCurrentAuthority) return source;
  return { ...source, assertCurrentAuthority: async () => {
    await scope.assertCurrentAuthority?.();
    await source.assertCurrentAuthority?.();
  } };
}

export function createDirectPeerTransferRegistry(params: Readonly<{
  advertisedPort: number;
  now?: () => number;
  onPublishedTransfersChanged?: () => void;
  beforeDisposePayloadSource?: (transferToken: string) => Promise<void>;
}>) {
  const now = params.now ?? Date.now;
  const publishedTransfers = new Map<string, StoredPublishedTransfer>();
  const onDemandScopesByToken = new Map<string, StoredOnDemandScope>();
  const inFlightOnDemandTransfers = new Map<string | Promise<TransferPayloadFileResult>,
    Readonly<{ kind: 'source'; request: Promise<TransferPayloadSource | null> }>
    | Readonly<{ kind: 'download'; request: Promise<TransferPayloadFileResult> }>>();
  const activityListeners = new Set<() => void>();
  const disposedPayloadSources = new WeakSet<object>();
  const pendingPayloadDisposals = new Set<Promise<void>>();
  const finiteCarrierPublications = new Map<string, { count: number; format: TransferEnvelopeFormat }>();
  let disposed = false;
  let disposePromise: Promise<void> | null = null;

  const disposePayloadSourceOnce = (source: TransferPayloadSource, transferToken?: string): Promise<void> => {
    if (disposedPayloadSources.has(source)) {
      return Promise.resolve();
    }
    disposedPayloadSources.add(source);
    const disposal = (async () => {
      if (transferToken) await params.beforeDisposePayloadSource?.(transferToken);
      await disposeTransferPayloadSource(source);
    })()
      .catch(() => undefined)
      .finally(() => {
        pendingPayloadDisposals.delete(disposal);
        emitPublishedTransfersChanged();
      });
    pendingPayloadDisposals.add(disposal);
    emitPublishedTransfersChanged();
    return disposal;
  };

  const disposePayloadSourceBestEffort = (source: TransferPayloadSource, transferToken?: string): void => {
    void disposePayloadSourceOnce(source, transferToken);
  };

  const emitPublishedTransfersChanged = (): void => {
    for (const listener of activityListeners) {
      try { listener(); } catch { /* Observation cannot alter transfer custody. */ }
    }
    try {
      params.onPublishedTransfersChanged?.();
    } catch {
      // Registry cleanup must not be disrupted by lifecycle observers.
    }
  };

  const clearPublishedTransfersForToken = (token: string): boolean => {
    const scope = onDemandScopesByToken.get(token);
    let changed = onDemandScopesByToken.delete(token);
    for (const entry of scope?.resolved.values() ?? []) disposePayloadSourceBestEffort(entry.payloadSource, token);

    for (const [candidateId, entry] of publishedTransfers.entries()) {
      if (entry.transferToken !== token) {
        continue;
      }
      publishedTransfers.delete(candidateId);
      if (entry.finiteCarrierGrantId !== undefined) {
        const bound = finiteCarrierPublications.get(entry.finiteCarrierGrantId);
        if (bound && --bound.count === 0) finiteCarrierPublications.delete(entry.finiteCarrierGrantId);
      }
      entry.filesystemSettlement?.settle({ success: false, error: 'Prepared filesystem export ended without destination completion', errorCode: 'indeterminate' });
      changed = true;
      disposePayloadSourceBestEffort(entry.payloadSource, token);
    }
    return changed;
  };

  const storePublication = (transferId: string, entry: StoredPublishedTransfer): void => {
    publishedTransfers.set(transferId, entry);
    if (entry.finiteCarrierGrantId !== undefined) {
      const bound = finiteCarrierPublications.get(entry.finiteCarrierGrantId);
      if (bound) bound.count += 1;
      else finiteCarrierPublications.set(entry.finiteCarrierGrantId, { count: 1, format: entry.requiredEnvelopeFormat });
    }
  };

  function getNextPublishedTransferExpiryAt(): number | null {
    if (disposed) return null;

    let nextExpiryAt: number | null = null;
    for (const scope of onDemandScopesByToken.values()) {
      nextExpiryAt = nextExpiryAt === null ? scope.lifetime.expiresAt : Math.min(nextExpiryAt, scope.lifetime.expiresAt);
    }
    for (const entry of publishedTransfers.values()) {
      nextExpiryAt = nextExpiryAt === null ? entry.lifetime.expiresAt : Math.min(nextExpiryAt, entry.lifetime.expiresAt);
    }
    return nextExpiryAt;
  }

  function cleanupExpiredPublishedTransfers(nowMs = now()): void {
    if (disposed) {
      return;
    }
    let changed = false;

    const expiredTokens: string[] = [];
    for (const [token, scope] of onDemandScopesByToken.entries()) {
      if (scope.lifetime.expiresAt <= nowMs) {
        expiredTokens.push(token);
      }
    }
    for (const token of expiredTokens) {
      changed = clearPublishedTransfersForToken(token) || changed;
    }

    const expiredPublishedTokens: string[] = [];
    for (const entry of publishedTransfers.values()) {
      if (entry.lifetime.expiresAt <= nowMs) {
        expiredPublishedTokens.push(entry.transferToken);
      }
    }
    for (const token of new Set(expiredPublishedTokens)) {
      changed = clearPublishedTransfersForToken(token) || changed;
    }
    if (changed) {
      emitPublishedTransfersChanged();
    }
  }

  const assertRegistryHasCapacityForTransferId = (transferId: string): void => {
    if (publishedTransfers.has(transferId)) {
      return;
    }
    const maxEntries = readDirectPeerPublishedTransferRegistryMaxEntries();
    if (publishedTransfers.size >= maxEntries) {
      throw new Error(DIRECT_PEER_PUBLISHED_TRANSFER_REGISTRY_FULL_ERROR);
    }
  };

  function publishTransfer(input: PublishDirectPeerTransferInput): PublishedDirectPeerTransfer {
    if (disposed) {
      throw new Error('Direct peer transfer registry is disposed');
    }
    cleanupExpiredPublishedTransfers();
    assertRegistryHasCapacityForTransferId(input.transferId);

    // Re-publishing should clean up any prior payload sources/scope to avoid leaks and drift.
    clearPublishedTransfer(input.transferId, undefined, input.requesterAccountId);

    const payloadSource = input.payloadSource ?? (input.payload ? createBufferTransferPayloadSource(input.payload) : null);
    if (!payloadSource) {
      throw new Error(`Direct peer transfer ${input.transferId} is missing a payload source`);
    }
    const inMemoryMaxBytes = resolveInMemoryTransferMaxBytes();
    if (payloadSource.kind === 'buffer' && payloadSource.payload.length > inMemoryMaxBytes) {
      throw new Error(`${IN_MEMORY_TRANSFER_SIZE_LIMIT_ERROR}:${inMemoryMaxBytes}`);
    }
    const transferToken = randomBytes(24).toString('base64url');
    const expiresAt = now() + readDirectPeerTtlMs();
    const endpointPath = buildDirectPeerTransferEndpointPath(input.transferId);
    const endpoint = {
      kind: 'http',
      url: `http://${DIRECT_PEER_LOOPBACK_HOST}:${params.advertisedPort}${endpointPath}`,
      authorizationToken: transferToken,
      expiresAt,
    } satisfies TransferEndpointCandidate;
    const endpointCandidates = input.finiteCarrierGrantId === undefined
      ? [endpoint].filter(isSafeDirectTransferEndpointCandidate)
      : [endpoint];

    let settleFilesystemExport!: (result: PreparedFilesystemExportSettlement) => void;
    const filesystemSettlement = input.filesystemScope
      ? new Promise<PreparedFilesystemExportSettlement>((resolve) => { settleFilesystemExport = resolve; })
      : null;
    const carrierFormat = input.finiteCarrierGrantId === undefined
      ? undefined : finiteCarrierPublications.get(input.finiteCarrierGrantId)?.format;
    const lifetime: TransferLifetime = { expiresAt };
    const requiredEnvelopeFormat = selectTransferEnvelopeFormat(carrierFormat === 'finite_manifest_v1');
    storePublication(input.transferId, {
      requiredEnvelopeFormat,
      transferToken,
      transferTokenDigest: hashTransferToken(transferToken),
      lifetime,
      ...(input.onDemandScope ? { ofCopy: true as const } : {}),
      payloadSource: retainFilesystemSourceAuthority(payloadSource, input.filesystemScope),
      ...(input.filesystemScope ? { filesystemScope: input.filesystemScope } : {}),
      ...(input.requesterAccountId === undefined ? {} : { requesterAccountId: input.requesterAccountId }),
      ...(input.finiteCarrierGrantId !== undefined ? { finiteCarrierGrantId: input.finiteCarrierGrantId } : {}),
      ...(filesystemSettlement ? { filesystemSettlement: { result: filesystemSettlement, settle: settleFilesystemExport } } : {}),
    });

    if (input.onDemandScope) {
      onDemandScopesByToken.set(transferToken, {
        requiredEnvelopeFormat,
        lifetime,
        allowTransferId: input.onDemandScope.allowTransferId,
        resolvePayloadSourceOnOpen: input.onDemandScope.resolvePayloadSourceOnOpen,
        maxResolvedTransfers: input.onDemandScope.maxResolvedTransfers ?? 10_000,
        resolved: new Map<string, StoredPublishedTransfer>(),
        ...(input.filesystemScope ? { filesystemScope: input.filesystemScope } : {}),
        ...(input.finiteCarrierGrantId !== undefined ? { finiteCarrierGrantId: input.finiteCarrierGrantId } : {}),
      });
    }

    emitPublishedTransfersChanged();

    return {
      transferId: input.transferId,
      transferToken,
      endpointCandidates,
      expiresAt,
    };
  }

  function readPublishedTransfer(input: Readonly<{
    transferId: string;
    transferToken: string;
    transferTokenDigest?: Buffer;
    finiteCarrierGrantId?: string;
    requesterAccountId?: string;
  }>): StoredPublishedTransfer | null {
    const copy = onDemandScopesByToken.get(input.transferToken);
    const stored = copy?.resolved.get(input.transferId)
      ?? publishedTransfers.get(input.transferId);
    if (!stored || stored.finiteCarrierGrantId !== undefined && stored.finiteCarrierGrantId !== input.finiteCarrierGrantId) return null;
    if (stored.requesterAccountId !== undefined && input.requesterAccountId !== stored.requesterAccountId) return null;
    if (input.requesterAccountId && stored.filesystemScope && stored.filesystemScope.requesterAccountId !== input.requesterAccountId) return null;
    // `expiresAt` is generated locally; do not apply requester clock-skew tolerance to auth TTL.
    if (stored.lifetime.expiresAt <= now()) {
      const changed = clearPublishedTransfersForToken(stored.transferToken);
      if (changed) emitPublishedTransfersChanged();
      return null;
    }
    // Hash only the untrusted inbound token. Stored tokens are already pre-hashed at publish time
    // so repeated auth failures can't force 2x hashing work per request.
    const inboundDigest = input.transferTokenDigest ?? hashTransferToken(input.transferToken);
    if (!timingSafeEqual(inboundDigest, stored.transferTokenDigest)) {
      return null;
    }
    if (copy) copy.lifetime.expiresAt = now() + readDirectPeerTtlMs();
    return stored;
  }

  async function resolveOnDemandTransferOnOpen(input: Readonly<{
    transferId: string;
    transferToken: string;
    requestBody: unknown;
    finiteCarrierGrantId?: string;
    requesterAccountId?: string;
  }>): Promise<TransferPayloadSource | null> {
    if (disposed) {
      return null;
    }
    cleanupExpiredPublishedTransfers();
    const scope = onDemandScopesByToken.get(input.transferToken);
    if (!scope || scope.finiteCarrierGrantId !== undefined && scope.finiteCarrierGrantId !== input.finiteCarrierGrantId) {
      return null;
    }
    if (input.requesterAccountId && scope.filesystemScope && scope.filesystemScope.requesterAccountId !== input.requesterAccountId) return null;
    if (scope.lifetime.expiresAt < now()) {
      onDemandScopesByToken.delete(input.transferToken);
      return null;
    }
    if (!scope.allowTransferId(input.transferId)) {
      return null;
    }

    const existing = scope.resolved.get(input.transferId) ?? publishedTransfers.get(input.transferId);
    if (existing?.transferToken === input.transferToken) {
      return existing.payloadSource;
    }
    if (scope.resolved.size >= scope.maxResolvedTransfers) {
      throw new Error('Direct peer on-demand transfer scope exceeded max resolved transfers');
    }
    const inFlightKey = `${input.transferToken}\0${input.transferId}`;
    const existingResolution = inFlightOnDemandTransfers.get(inFlightKey);
    if (existingResolution?.kind === 'source') {
      return await existingResolution.request;
    }

    const resolution = (async (): Promise<TransferPayloadSource | null> => {
      await scope.filesystemScope?.assertCurrentAuthority?.();
      const payloadSource = retainFilesystemSourceAuthority(await scope.resolvePayloadSourceOnOpen({
        transferId: input.transferId,
        requestBody: input.requestBody,
      }), scope.filesystemScope);
      try { await payloadSource.assertCurrentAuthority?.(); }
      catch (error) { disposePayloadSourceBestEffort(payloadSource); throw error; }
      const currentScope = onDemandScopesByToken.get(input.transferToken);
      if (currentScope !== scope || scope.lifetime.expiresAt <= now()) {
        disposePayloadSourceBestEffort(payloadSource);
        return null;
      }
      const inMemoryMaxBytes = resolveInMemoryTransferMaxBytes();
      if (payloadSource.kind === 'buffer' && payloadSource.payload.length > inMemoryMaxBytes) {
        disposePayloadSourceBestEffort(payloadSource);
        throw new Error(`${IN_MEMORY_TRANSFER_SIZE_LIMIT_ERROR}:${inMemoryMaxBytes}`);
      }

      if (!scope.resolved.has(input.transferId) && scope.resolved.size >= scope.maxResolvedTransfers) {
        disposePayloadSourceBestEffort(payloadSource);
        throw new Error('Direct peer on-demand transfer scope exceeded max resolved transfers');
      }

      // Another phase may already own the same retained export ID. Its token and
      // carrier binding must be settled through the existing publication owner.
      const currentPublication = publishedTransfers.get(input.transferId);
      if (currentPublication && (scope.finiteCarrierGrantId !== undefined || currentPublication.finiteCarrierGrantId !== undefined)) {
        disposePayloadSourceBestEffort(payloadSource);
        return null;
      }
      scope.resolved.set(input.transferId, {
        requiredEnvelopeFormat: scope.requiredEnvelopeFormat,
        transferToken: input.transferToken,
        transferTokenDigest: hashTransferToken(input.transferToken),
        lifetime: scope.lifetime,
        ofCopy: true,
        payloadSource,
        ...(scope.filesystemScope ? { filesystemScope: scope.filesystemScope } : {}),
        ...(scope.finiteCarrierGrantId !== undefined ? { finiteCarrierGrantId: scope.finiteCarrierGrantId } : {}),
      });
      emitPublishedTransfersChanged();
      return payloadSource;
    })();
    const retained = { kind: 'source' as const, request: resolution };
    inFlightOnDemandTransfers.set(inFlightKey, retained);
    emitPublishedTransfersChanged();
    try {
      return await resolution;
    } finally {
      if (inFlightOnDemandTransfers.get(inFlightKey) === retained) {
        inFlightOnDemandTransfers.delete(inFlightKey);
        emitPublishedTransfersChanged();
      }
    }
  }

  function clearPublishedTransfer(transferId: string, filesystemScope?: PreparedFilesystemTransferScope | null, requesterAccountId?: string): boolean {
    const stored = publishedTransfers.get(transferId);
    if (!stored) {
      return false;
    }
    if (stored.requesterAccountId !== undefined && stored.requesterAccountId !== requesterAccountId) return false;
    assertPreparedFilesystemTransferScope(stored.filesystemScope, filesystemScope);
    if (filesystemScope) stored.filesystemSettlement?.settle({ success: false, error: 'Download cancelled', errorCode: 'cancelled' });

    // Clearing a token carrier should also clear any on-demand transfers resolved under the same token.
    const changed = clearPublishedTransfersForToken(stored.transferToken);
    if (changed) emitPublishedTransfersChanged();
    return changed;
  }

  function dispose(): Promise<void> {
    if (disposePromise) {
      return disposePromise;
    }

    disposed = true;
    for (const entry of publishedTransfers.values()) {
      entry.filesystemSettlement?.settle({ success: false, error: 'Prepared filesystem export owner stopped', errorCode: 'indeterminate' });
    }
    const retainedPayloadSources = [...publishedTransfers.values(),
      ...[...onDemandScopesByToken.values()].flatMap(scope => [...scope.resolved.values()])];
    onDemandScopesByToken.clear();
    const inFlightResolutions = [...inFlightOnDemandTransfers.values()].map(entry => entry.request);
    publishedTransfers.clear();
    finiteCarrierPublications.clear();
    // Transfer the source's real lifetime into existing disposal custody
    // before publishing removal; readers must not observe an idle gap.
    const payloadDisposals = retainedPayloadSources.map(entry => disposePayloadSourceOnce(entry.payloadSource, entry.transferToken));
    emitPublishedTransfersChanged();

    disposePromise = (async () => {
      await Promise.allSettled(payloadDisposals);
      await Promise.allSettled(inFlightResolutions);
      await Promise.allSettled([...pendingPayloadDisposals]);
    })();
    return disposePromise;
  }

  const activity: LiveWorkProducerV1 = Object.freeze({
    read(): Omit<LiveWorkInventoryV1, 'idleSince'> {
      const references: unknown[] = [...publishedTransfers.keys(), ...onDemandScopesByToken.values(),
        ...[...inFlightOnDemandTransfers.values()].map(entry => entry.request), ...pendingPayloadDisposals];
      const items: LiveWorkItemV1[] = references.map(ownerRef => ({
        category: 'transfer', ownerRef, attribution: { kind: 'unknown' }, state: 'active',
      }));
      return { items, coverage: 'complete' };
    },
    subscribe(listener: () => void): () => void {
      activityListeners.add(listener);
      return () => { activityListeners.delete(listener); };
    },
  });
  return {
    activity,
    async retainPayloadFileRequest(request: Promise<TransferPayloadFileResult>): Promise<TransferPayloadFileResult> {
      if (disposed) throw new Error('Direct peer transfer registry is disposed');
      const retained = { kind: 'download' as const, request };
      inFlightOnDemandTransfers.set(request, retained);
      emitPublishedTransfersChanged();
      try { return await request; }
      finally { if (inFlightOnDemandTransfers.get(request) === retained) inFlightOnDemandTransfers.delete(request); emitPublishedTransfersChanged(); }
    },
    publishTransfer,
    readPublishedTransfer,
    readCarrierPublicationEnvelopeFormat: (grantId: string) => finiteCarrierPublications.get(grantId)?.format,
    resolveOnDemandTransferOnOpen,
    clearPublishedTransfer,
    async completeFilesystemExport(input: Readonly<{
      transferId: string;
      transferToken: string;
      outcome: PreparedFilesystemExportOutcome;
      admission?: FiniteCarrierAdmission;
    }>): Promise<Readonly<{ success: true } | { success: false; error: string; errorCode?: string }>> {
      const stored = publishedTransfers.get(input.transferId);
      if (!stored?.filesystemScope?.destinationId || !stored.filesystemSettlement
        || stored.filesystemScope.destinationId !== input.outcome.destinationId
        || !readPublishedTransfer({ ...input, finiteCarrierGrantId: input.admission?.grantId,
          requesterAccountId: input.admission?.accountId })) return { success: false, error: 'Prepared filesystem export is unavailable' };
      if (input.outcome.success) {
        try { await stored.payloadSource.assertCurrentAuthority?.(); }
        catch (error) { return { success: false, error: 'Prepared filesystem export is unavailable',
          errorCode: readFilesystemTransferErrorCode(error) }; }
        const [sizeBytes, manifestHash] = await Promise.all([
          resolveTransferPayloadSizeBytes(stored.payloadSource),
          resolveTransferPayloadManifestHash(stored.payloadSource),
        ]);
        if (input.outcome.sizeBytes !== sizeBytes || input.outcome.manifestHash !== manifestHash) {
          return { success: false, error: 'Prepared filesystem destination bytes do not match the source' };
        }
        if (publishedTransfers.get(input.transferId) !== stored) return { success: false, error: 'Prepared filesystem export is unavailable' };
        stored.filesystemSettlement.settle({ success: true, sizeBytes, manifestHash });
      } else {
        stored.filesystemSettlement.settle({ success: false, error: input.outcome.error,
          ...(input.outcome.errorCode ? { errorCode: input.outcome.errorCode } : {}) });
      }
      clearPublishedTransfer(input.transferId);
      return { success: true };
    },
    async waitForFilesystemExportSettlement(transferId: string, filesystemScope: PreparedFilesystemTransferScope): Promise<PreparedFilesystemExportSettlement> {
      const stored = publishedTransfers.get(transferId);
      if (!stored?.filesystemSettlement) return { success: false, error: 'Prepared filesystem export is unavailable', errorCode: 'indeterminate' };
      assertPreparedFilesystemTransferScope(stored.filesystemScope, filesystemScope);
      return await stored.filesystemSettlement.result;
    },
    cleanupExpiredPublishedTransfers,
    getNextPublishedTransferExpiryAt,
    dispose,
    hasPublishedTransfers: () => {
      cleanupExpiredPublishedTransfers();
      return publishedTransfers.size > 0;
    },
    countPublishedTransfers: () => {
      cleanupExpiredPublishedTransfers();
      return publishedTransfers.size;
    },
  };
}


const DirectPeerTransferFailureSchema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(false), error: z.string(), errorCode: z.optional(z.string()),
}));

const DirectTransferImportOpenResponseSchema = lazyZodSchema(() => z.strictObject({
    uploadId: z.string().check(z.minLength(1)),
    destDisplayPath: z.string().check(z.minLength(1)),
    expectedSizeBytes: z.number().check(z.int(), z.nonnegative()),
    chunkSizeBytes: z.number().check(z.int(), z.positive()),
    recipientPublicKeyBase64: z.string().check(z.minLength(1)),
    expiresAt: z.number().check(z.int(), z.positive()),
  }));

const DirectTransferImportChunkRequestSchema = lazyZodSchema(() => z.strictObject({
    contentBase64: z.optional(z.string().check(z.minLength(1))),
    payloadBase64: z.optional(z.string().check(z.minLength(1))),
    encryptedDataKeyEnvelopeBase64: z.optional(z.string().check(z.minLength(1))),
  }));

const DirectTransferImportChunkResponseSchema = lazyZodSchema(() => z.union([z.strictObject({
    success: z.literal(true),
  }), z.strictObject({ success: z.literal(false), error: z.string(), errorCode: z.optional(z.string()) })]));

const DirectTransferImportFinalizeOrdinaryFailureResponseSchema = lazyZodSchema(() => z.strictObject({
    success: z.literal(false),
    error: z.string(),
    errorCode: z.optional(z.string()),
    keepSession: z.optional(z.boolean()),
  }));

const DirectTransferImportFinalizeRecoveryFailureResponseSchema = lazyZodSchema(() => z.strictObject({
    success: z.literal(false),
    error: z.string(),
    errorCode: z.literal(TRANSFER_FINALIZE_RECOVERY_REQUIRED_ERROR_CODE),
    keepSession: z.literal(true),
  }));

const DirectTransferImportFinalizeResponseSchema = lazyZodSchema(() => z.union([z.union([z.strictObject({
    success: z.literal(true),
    finalized: z.strictObject({
      success: z.literal(true),
      path: z.string().check(z.minLength(1)),
      sizeBytes: z.number().check(z.int(), z.nonnegative()),
      result: z.optional(z.unknown()),
    }),
    sha256: z.string().check(z.minLength(1)),
  }), DirectTransferImportFinalizeOrdinaryFailureResponseSchema]), DirectTransferImportFinalizeRecoveryFailureResponseSchema]));

const DirectTransferImportAbortResponseSchema = lazyZodSchema(() => z.union([z.strictObject({ success: z.literal(true) }), z.strictObject({ success: z.literal(false), error: z.string() })]));

function isDirectTransferRoutePath(url: string | undefined): boolean {
  const normalizedUrl = String(url ?? '').trim();
  if (!normalizedUrl) {
    return false;
  }
  return normalizedUrl === '/machine-transfers/direct'
    || normalizedUrl.startsWith('/machine-transfers/direct/');
}

function applyDirectTransferCorsHeaders(params: Readonly<{
  reply: FastifyReply;
  origin: string;
}>): void {
  params.reply.header('access-control-allow-origin', params.origin);
  params.reply.header('access-control-allow-methods', DIRECT_TRANSFER_CORS_ALLOW_METHODS);
  params.reply.header('access-control-allow-headers', DIRECT_TRANSFER_CORS_ALLOW_HEADERS);
  params.reply.header('vary', 'Origin');
}

export function createDirectPeerTransferApp(params: Readonly<{
  admissionDrain?: NonNullable<Parameters<typeof createDirectTransferImportSessionManager>[0]>['admissionDrain'];
  readFiniteCarrierGrantId?: (connection: Pick<Socket, 'remoteAddress' | 'remotePort'>) => string | undefined;
  readTransferEnvelope?: (connection: Pick<Socket, 'remoteAddress' | 'remotePort'>) => TransferEnvelope | undefined;
  readPublishedTransfer: (input: Readonly<{
    transferId: string;
    transferToken: string;
    transferTokenDigest?: Buffer;
    finiteCarrierGrantId?: string;
    requesterAccountId?: string;
  }>) => StoredPublishedTransfer | null;
  resolveOnDemandTransfer?: (input: Readonly<{
    transferId: string;
    transferToken: string;
    requestBody: unknown;
    finiteCarrierGrantId?: string;
    requesterAccountId?: string;
  }>) => Promise<TransferPayloadSource | null>;
  importSessionManager?: DirectTransferImportSessionManager;
  completeFilesystemExport?: (input: Readonly<{ transferId: string; transferToken: string;
    outcome: PreparedFilesystemExportOutcome; admission: FiniteCarrierAdmission }>) => Promise<Readonly<{ success: true } | { success: false; error: string; errorCode?: string }>>;
  onPublishedTransferCacheReady?: (releaseHandles: (transferToken: string) => Promise<void>) => void;
}>): FastifyInstance {
  const OPEN_METADATA_CACHE_MAX_ENTRIES = 256;
  const OPEN_FILE_HANDLE_CACHE_MAX_ENTRIES = 64;
  const openSizeBytesCache = new Map<string, Promise<number>>();
  const openManifestHashCache = new Map<string, Promise<string>>();
  const openFileHandleCache = new Map<string, Promise<FileHandle>>();
  const importSessionManager = params.importSessionManager ?? createDirectTransferImportSessionManager({ admissionDrain: params.admissionDrain });

  const readOpenCacheKeyFromDigest = (transferId: string, transferTokenDigest: Buffer): string =>
    `${transferId}:${transferTokenDigest.toString('base64url')}`;

  const cachePromise = <TValue>(
    cache: Map<string, Promise<TValue>>,
    key: string,
    factory: () => Promise<TValue>,
  ): Promise<TValue> => {
    const cached = cache.get(key);
    if (cached) {
      return cached;
    }
    const created = factory();
    cache.set(key, created);

    // If the work fails, don't pin a rejected promise indefinitely.
    created.catch(() => {
      if (cache.get(key) === created) {
        cache.delete(key);
      }
    });

    while (cache.size > OPEN_METADATA_CACHE_MAX_ENTRIES) {
      const oldestKey = cache.keys().next().value as string | undefined;
      if (!oldestKey) break;
      cache.delete(oldestKey);
    }

    return created;
  };

  const validateRecipientPublicKey = (recipientPublicKeyBase64: string): void => {
    if (recipientPublicKeyBase64.length > DIRECT_PEER_RECIPIENT_PUBLIC_KEY_BASE64_HARD_MAX_CHARS) {
      throw new Error('Oversized recipient public key');
    }
    parseTransferRecipientPublicKeyBase64(recipientPublicKeyBase64);
  };

  const readTransferEnvelope = (connection: Pick<Socket, 'remoteAddress' | 'remotePort'>) =>
    params.readTransferEnvelope?.(connection) ?? bindTransferEnvelope(undefined);
  const readAdmission = (connection: Pick<Socket, 'remoteAddress' | 'remotePort'>) => {
    const envelope = readTransferEnvelope(connection);
    return envelope.format === 'finite_manifest_v1' ? envelope.admission : undefined;
  };
  const canReadPublication = (publication: StoredPublishedTransfer, envelope: TransferEnvelope): boolean => {
    if (publication.requiredEnvelopeFormat === 'finite_manifest_v1' && envelope.format !== 'finite_manifest_v1') return false;
    const pinned = publication.finiteDownload?.admission;
    if (pinned && (envelope.format !== 'finite_manifest_v1' || envelope.admission.homeId !== pinned.homeId
      || envelope.admission.accountId !== pinned.accountId || envelope.admission.grantId !== pinned.grantId)) return false;
    return true;
  };

  const closeCachedFileHandle = async (key: string, handlePromise: Promise<FileHandle>): Promise<void> => {
    let handle: FileHandle;
    try { handle = await handlePromise; }
    catch {
      if (openFileHandleCache.get(key) === handlePromise) openFileHandleCache.delete(key);
      return; // Failed opens own no OS handle.
    }
    await handle.close();
    if (openFileHandleCache.get(key) === handlePromise) openFileHandleCache.delete(key);
  };

  const releasePublishedTransferHandles = async (transferToken: string): Promise<void> => {
    const suffix = `:${hashTransferToken(transferToken).toString('base64url')}`;
    await Promise.all([...openFileHandleCache.entries()]
      .filter(([key]) => key.endsWith(suffix))
      .map(([key, handle]) => closeCachedFileHandle(key, handle)));
    for (const cache of [openSizeBytesCache, openManifestHashCache]) {
      for (const key of cache.keys()) if (key.endsWith(suffix)) cache.delete(key);
    }
  };
  params.onPublishedTransferCacheReady?.(releasePublishedTransferHandles);

  const cacheFileHandle = (key: string, filePath: string): Promise<FileHandle> => {
    const cached = openFileHandleCache.get(key);
    if (cached) {
      return cached;
    }

    // Keep an evicted handle in the same cache until close completes. Publication
    // disposal can then await it, including while its replacement is still opening.
    const created = (async () => {
      while (openFileHandleCache.size >= OPEN_FILE_HANDLE_CACHE_MAX_ENTRIES) {
        const oldestKey = openFileHandleCache.keys().next().value;
        if (!oldestKey || oldestKey === key) break;
        const evicted = openFileHandleCache.get(oldestKey);
        if (!evicted) continue;
        await closeCachedFileHandle(oldestKey, evicted);
      }
      return await fsPromises.open(filePath, 'r');
    })();
    openFileHandleCache.set(key, created);

    // If open fails, don't pin a rejected promise indefinitely.
    created.catch(() => {
      if (openFileHandleCache.get(key) === created) {
        openFileHandleCache.delete(key);
      }
    });

    return created;
  };

  const readTransferPayloadChunkForRequest = async (input: Readonly<{
    payloadSource: TransferPayloadSource;
    cacheKey: string;
    offset: number;
    length: number;
  }>): Promise<Buffer> => {
    if (input.payloadSource.kind !== 'file') {
      return await readTransferPayloadChunk({
        source: input.payloadSource,
        offset: input.offset,
        length: input.length,
      });
    }

    const handle = await cacheFileHandle(input.cacheKey, input.payloadSource.filePath);
    await input.payloadSource.assertCurrentAuthority?.();
    const chunkBuffer = Buffer.allocUnsafe(input.length);
    const { bytesRead } = await handle.read(chunkBuffer, 0, input.length, input.offset);
    return chunkBuffer.subarray(0, bytesRead);
  };

  const app = fastify({
    logger: false,
    bodyLimit: readDirectPeerOpenBodyMaxBytes(),
    routerOptions: {
      maxParamLength: 4 * 1024,
    },
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  const typed = app.withTypeProvider<ZodTypeProvider>();

  app.addHook('onClose', async () => {
    try {
      await Promise.all([...openFileHandleCache.entries()].map(([key, handle]) => closeCachedFileHandle(key, handle)));
    } finally {
      await importSessionManager.close();
    }
  });

  app.addHook('onRequest', async (request, reply) => {
    const origin = typeof request.headers.origin === 'string' ? request.headers.origin.trim() : '';
    if (!origin || !isDirectTransferRoutePath(request.url)) {
      return;
    }

    applyDirectTransferCorsHeaders({ reply, origin });
    if (request.method === 'OPTIONS') {
      reply.code(204).send();
    }
  });

  app.addHook('onSend', async (request, reply, payload) => {
    const origin = typeof request.headers.origin === 'string' ? request.headers.origin.trim() : '';
    if (origin && isDirectTransferRoutePath(request.url)) {
      applyDirectTransferCorsHeaders({ reply, origin });
    }
    return payload;
  });

  typed.post('/machine-transfers/direct/imports/open', {
    schema: {
      body: DirectTransferImportOpenRequestSchema,
      headers: z.looseObject({
        authorization: z.optional(z.string().check(z.minLength(1))),
      }),
      response: {
        200: DirectTransferImportOpenResponseSchema,
        400: z.strictObject({ ok: z.literal(false), error: z.string() }),
        401: z.strictObject({ ok: z.literal(false), error: z.string() }),
      },
    },
  }, async (request, reply) => {
    const authorizationToken = (readDirectPeerAuthorizationToken(request.headers.authorization) ?? '').trim();
    if (authorizationToken.length === 0 || authorizationToken.length > DIRECT_PEER_AUTH_TOKEN_HARD_MAX_CHARS) {
      reply.code(401);
      return { ok: false as const, error: 'Import session open authorization required' };
    }
    const opened = await importSessionManager.openImportSession({
      ...request.body,
      authorizationToken,
    });
    if (!opened.success) {
      reply.code(opened.error === 'Import session open authorization required' ? 401 : 400);
      return { ok: false as const, error: opened.error };
    }
    return opened.response;
  });

  typed.put('/machine-transfers/direct/imports/:uploadId/chunks/:sequence', {
    bodyLimit: resolveEncryptedTransferChunkJsonBodyMaxBytes(),
    schema: {
      params: z.object({
        uploadId: z.string().check(z.minLength(1)),
        sequence: z.coerce.number().check(z.int(), z.nonnegative()),
      }),
      body: DirectTransferImportChunkRequestSchema,
      response: {
        200: DirectTransferImportChunkResponseSchema,
        400: DirectTransferImportChunkResponseSchema,
        404: DirectTransferImportChunkResponseSchema,
      },
    },
  }, async (request, reply) => {
    const admission = readAdmission(request.raw.socket);
    const result = await importSessionManager.writeImportTransferChunk({
      uploadId: request.params.uploadId,
      index: request.params.sequence,
      contentBase64: request.body.contentBase64,
      payloadBase64: request.body.payloadBase64,
      encryptedDataKeyEnvelopeBase64: request.body.encryptedDataKeyEnvelopeBase64,
      ...(admission ? { admission } : {}),
    });
    if (!result.success) {
      reply.code(result.error === 'Upload session not found' ? 404 : 400);
      return result;
    }
    return result;
  });

  typed.post('/machine-transfers/direct/imports/:uploadId/finalize', {
    schema: {
      params: z.object({ uploadId: z.string().check(z.minLength(1)) }),
      body: z.nullish(z.strictObject({
        encryptedDataKeyEnvelopeBase64: z.string().check(z.length(FINITE_TRANSFER_KEY_ENVELOPE_BASE64_LENGTH)),
      })),
      response: {
        200: DirectTransferImportFinalizeResponseSchema,
        400: DirectTransferImportFinalizeOrdinaryFailureResponseSchema,
        404: DirectTransferImportFinalizeOrdinaryFailureResponseSchema,
        409: DirectTransferImportFinalizeOrdinaryFailureResponseSchema,
        500: DirectTransferImportFinalizeRecoveryFailureResponseSchema,
      },
    },
  }, async (request, reply) => {
    const admission = readAdmission(request.raw.socket);
    const result = await importSessionManager.finalizeImportTransferSession({
      uploadId: request.params.uploadId,
      ...(admission ? { admission } : {}),
      ...(request.body ? { encryptedDataKeyEnvelopeBase64: request.body.encryptedDataKeyEnvelopeBase64 } : {}),
    });
    if (!result.success) {
      const { expiresAt, ...response } = result;
      const error = result.error;
      if (result.errorCode === TRANSFER_FINALIZE_RECOVERY_REQUIRED_ERROR_CODE) {
        reply.code(500);
        if (typeof expiresAt === 'number' && Number.isSafeInteger(expiresAt) && expiresAt > 0) {
          reply.header(DIRECT_TRANSFER_SESSION_EXPIRES_AT_HEADER, String(expiresAt));
          reply.header('access-control-expose-headers', DIRECT_TRANSFER_SESSION_EXPIRES_AT_HEADER);
        }
      } else if (error === 'Upload session not found') {
        reply.code(404);
      } else if (error === 'Upload is incomplete' || error === 'Upload hash mismatch') {
        reply.code(409);
      } else {
        reply.code(400);
      }
      return response;
    }
    return result;
  });

  typed.post('/machine-transfers/direct/imports/:uploadId/abort', {
    schema: {
      params: z.object({ uploadId: z.string().check(z.minLength(1)) }),
      response: {
        200: DirectTransferImportAbortResponseSchema,
        400: z.strictObject({ success: z.literal(false), error: z.string() }),
      },
    },
  }, async (request, reply) => {
    const admission = readAdmission(request.raw.socket);
    if (!admission) {
      reply.code(400);
      return { success: false as const, error: 'Upload transfer admission is unavailable' };
    }
    try {
      await importSessionManager.abortImportTransferSession({ uploadId: request.params.uploadId, admission });
    } catch (error) {
      if (readFilesystemTransferErrorCode(error) !== 'FILESYSTEM_TRANSFER_SCOPE_MISMATCH') throw error;
      reply.code(400);
      return { success: false as const, error: 'Upload transfer admission does not match' };
    }
    return { success: true as const };
  });

  typed.post('/machine-transfers/direct/:transferId/open', {
    schema: {
      params: z.object({ transferId: z.string().check(z.minLength(1)) }),
      querystring: z.looseObject({}),
      headers: z.looseObject({
        authorization: z.optional(z.string().check(z.minLength(1))),
        [DIRECT_PEER_RECIPIENT_PUBLIC_KEY_HEADER]: z.string().check(z.minLength(1)),
      }),
      body: z.optional(z.unknown()),
      response: {
        200: DirectPeerTransferResponseSchema,
        400: DirectPeerTransferFailureSchema,
        401: DirectPeerTransferFailureSchema,
        503: DirectPeerTransferFailureSchema,
        404: DirectPeerTransferFailureSchema,
      },
    },
  }, async (request, reply) => {
    const transferId = decodeDirectPeerTransferPathKey(request.params.transferId);
    if (!transferId) {
      reply.code(404);
      return { ok: false as const, error: 'Direct peer transfer not available' };
    }
    const transferToken = (readDirectPeerAuthorizationToken(request.headers.authorization) ?? '').trim();
    if (transferToken.length === 0) {
      reply.code(404);
      return { ok: false as const, error: 'Direct peer transfer not available' };
    }
    if (transferToken.length > DIRECT_PEER_AUTH_TOKEN_HARD_MAX_CHARS) {
      reply.code(401);
      return { ok: false as const, error: 'Direct peer transfer not available' };
    }
    const envelope = readTransferEnvelope(request.raw.socket);
    if (envelope.format === 'unavailable') {
      reply.code(401);
      return { ok: false as const, error: 'Direct peer transfer not available', errorCode: envelope.errorCode };
    }
    const admission = envelope.format === 'finite_manifest_v1' ? envelope.admission : undefined;
    const recipientPublicKeyBase64 = request.headers[DIRECT_PEER_RECIPIENT_PUBLIC_KEY_HEADER];
    try {
      if (envelope.format === 'finite_manifest_v1') {
        if (!isFiniteTransferRecipientPublicKeyBase64(recipientPublicKeyBase64)) throw new Error('Invalid finite transfer recipient');
      } else {
        validateRecipientPublicKey(recipientPublicKeyBase64);
      }
    } catch {
      reply.code(400);
      return { ok: false as const, error: 'Invalid direct peer transfer request' };
    }
    const transferTokenDigest = hashTransferToken(transferToken);
    const finiteCarrierGrantId = admission?.grantId ?? params.readFiniteCarrierGrantId?.(request.raw.socket);
    const lookup = {
      transferId,
      transferToken,
      transferTokenDigest,
      ...(finiteCarrierGrantId === undefined ? {} : { finiteCarrierGrantId }),
      ...(admission ? { requesterAccountId: admission.accountId } : {}),
    };
    let publication = params.readPublishedTransfer(lookup);
    if (!publication && params.resolveOnDemandTransfer) {
      try {
        await params.resolveOnDemandTransfer({
          transferId,
          transferToken,
          requestBody: request.body,
          ...(finiteCarrierGrantId === undefined ? {} : { finiteCarrierGrantId }),
          ...(admission ? { requesterAccountId: admission.accountId } : {}),
        });
        publication = params.readPublishedTransfer(lookup);
      } catch (error) {
        if (error instanceof Error && error.message === 'Direct peer transfer not ready') {
          reply.code(503);
          return { ok: false as const, error: error.message };
        }
        reply.code(400);
        return { ok: false as const, error: 'Invalid direct peer transfer request',
          ...(error && typeof error === 'object' && ('errorCode' in error || 'code' in error)
            ? { errorCode: readFilesystemTransferErrorCode(error) } : {}) };
      }
    }
    const pinned = publication?.ofCopy ? publication.finiteDownload?.admission : undefined;
    if (publication && pinned && admission && pinned.grantId !== admission.grantId
      && pinned.homeId === admission.homeId && pinned.accountId === admission.accountId) delete publication.finiteDownload;
    if (!publication || !canReadPublication(publication, envelope)) {
      reply.code(401);
      return { ok: false as const, error: 'Direct peer transfer not available' };
    }
    const { payloadSource } = publication;
    try { await payloadSource.assertCurrentAuthority?.(); }
    catch (error) { reply.code(401); return { ok: false as const, error: 'Direct peer transfer not available',
      errorCode: readFilesystemTransferErrorCode(error) }; }
    const cacheKey = readOpenCacheKeyFromDigest(transferId, transferTokenDigest);
    const sizeBytes = await cachePromise(
      openSizeBytesCache,
      cacheKey,
      async () => await resolveTransferPayloadSizeBytes(payloadSource),
    );
    const manifestHash = await cachePromise(
      openManifestHashCache,
      cacheKey,
      async () => await resolveTransferPayloadManifestHash(payloadSource),
    );
    const chunkBytes = publication.finiteDownload?.chunkBytes ?? readDirectPeerChunkBytes();
    const manifest = {
      transferId,
      manifestHash,
      totalChunks: Math.max(1, Math.ceil(sizeBytes / chunkBytes)),
      sizeBytes,
      ...(typeof payloadSource.name === 'string' && payloadSource.name.length > 0
        ? { name: payloadSource.name }
        : {}),
    };
    // Metadata calculation can yield while another open claims this publication.
    if (!canReadPublication(publication, envelope)
      || (publication.finiteDownload && publication.finiteDownload.recipientPublicKeyBase64 !== recipientPublicKeyBase64)) {
      reply.code(401);
      return { ok: false as const, error: 'Direct peer transfer not available' };
    }
    if (envelope.format === 'chunk_envelope_v1') return manifest;
    const finiteDownload = publication.finiteDownload ??= {
      admission: envelope.admission, recipientPublicKeyBase64, chunkBytes,
      start: startFiniteTransfer({
        context: { ...envelope.admission, transferId, direction: 'download' }, manifest, recipientPublicKeyBase64,
      }),
    };
    try {
      return { ...manifest, encryptedDataKeyEnvelopeBase64: (await finiteDownload.start).manifest.encryptedDataKeyEnvelopeBase64 };
    } catch {
      if (publication.finiteDownload === finiteDownload) delete publication.finiteDownload;
      reply.code(400);
      return { ok: false as const, error: 'Invalid direct peer transfer request' };
    }
  });

  typed.post('/machine-transfers/direct/:transferId/complete', {
    schema: {
      params: z.strictObject({ transferId: z.string().check(z.minLength(1)) }),
      headers: z.looseObject({ authorization: z.string().check(z.minLength(1)) }),
      body: z.union([
        z.strictObject({ destinationId: z.string().check(z.minLength(1)), success: z.literal(true), sizeBytes: z.number().check(z.int(), z.nonnegative()),
          manifestHash: z.string().check(z.regex(/^sha256:[a-f0-9]{64}$/i)) }),
        z.strictObject({ destinationId: z.string().check(z.minLength(1)), success: z.literal(false), error: z.string(), errorCode: z.optional(z.string()) }),
      ]),
      response: { 200: DirectTransferImportAbortResponseSchema, 400: z.strictObject({ success: z.literal(false), error: z.string(), errorCode: z.optional(z.string()) }) },
    },
  }, async (request, reply) => {
    const transferId = decodeDirectPeerTransferPathKey(request.params.transferId);
    const transferToken = readDirectPeerAuthorizationToken(request.headers.authorization);
    const admission = readAdmission(request.raw.socket);
    if (!admission || !transferId || !transferToken || transferToken.length > DIRECT_PEER_AUTH_TOKEN_HARD_MAX_CHARS
      || !params.completeFilesystemExport) {
      reply.code(400);
      return { success: false as const, error: 'Prepared filesystem export is unavailable' };
    }
    const result = await params.completeFilesystemExport({ transferId, transferToken, outcome: request.body, admission });
    if (!result.success) reply.code(400);
    return result;
  });

  typed.get('/machine-transfers/direct/:transferId/chunks/:sequence', {
    schema: {
      params: z.object({
        transferId: z.string().check(z.minLength(1)),
        sequence: z.coerce.number().check(z.int(), z.nonnegative()),
      }),
      querystring: z.looseObject({}),
      headers: z.looseObject({
        authorization: z.optional(z.string().check(z.minLength(1))),
        [DIRECT_PEER_RECIPIENT_PUBLIC_KEY_HEADER]: z.optional(z.string().check(z.minLength(1))),
      }),
      response: {
        200: TransferChunkEnvelopeSchema,
        400: DirectPeerTransferFailureSchema,
        401: DirectPeerTransferFailureSchema,
        404: DirectPeerTransferFailureSchema,
      },
    },
  }, async (request, reply) => {
    const transferId = decodeDirectPeerTransferPathKey(request.params.transferId);
    if (!transferId) {
      reply.code(404);
      return { ok: false as const, error: 'Direct peer transfer not available' };
    }
    const transferToken = (readDirectPeerAuthorizationToken(request.headers.authorization) ?? '').trim();
    if (transferToken.length === 0) {
      reply.code(404);
      return { ok: false as const, error: 'Direct peer transfer not available' };
    }
    if (transferToken.length > DIRECT_PEER_AUTH_TOKEN_HARD_MAX_CHARS) {
      reply.code(401);
      return { ok: false as const, error: 'Direct peer transfer not available' };
    }
    const envelope = readTransferEnvelope(request.raw.socket);
    if (envelope.format === 'unavailable') {
      reply.code(401);
      return { ok: false as const, error: 'Direct peer transfer not available', errorCode: envelope.errorCode };
    }
    const admission = envelope.format === 'finite_manifest_v1' ? envelope.admission : undefined;
    const recipientPublicKeyBase64 = request.headers[DIRECT_PEER_RECIPIENT_PUBLIC_KEY_HEADER];
    try {
      if (envelope.format === 'chunk_envelope_v1') validateRecipientPublicKey(recipientPublicKeyBase64 ?? '');
    } catch {
      reply.code(400);
      return { ok: false as const, error: 'Invalid direct peer transfer request' };
    }
    const transferTokenDigest = hashTransferToken(transferToken);
    const finiteCarrierGrantId = admission?.grantId ?? params.readFiniteCarrierGrantId?.(request.raw.socket);
    const publication = params.readPublishedTransfer({
      transferId,
      transferToken,
      transferTokenDigest,
      ...(finiteCarrierGrantId === undefined ? {} : { finiteCarrierGrantId }),
      ...(admission ? { requesterAccountId: admission.accountId } : {}),
    });
    if (!publication || !canReadPublication(publication, envelope)
      || (envelope.format === 'finite_manifest_v1' && (!publication.finiteDownload || (recipientPublicKeyBase64 !== undefined
        && recipientPublicKeyBase64 !== publication.finiteDownload.recipientPublicKeyBase64)))) {
      reply.code(401);
      return { ok: false as const, error: 'Direct peer transfer not available' };
    }
    const { payloadSource, finiteDownload } = publication;
    try { await payloadSource.assertCurrentAuthority?.(); }
    catch (error) { reply.code(401); return { ok: false as const, error: 'Direct peer transfer not available',
      errorCode: readFilesystemTransferErrorCode(error) }; }
    const chunkBytes = finiteDownload?.chunkBytes ?? readDirectPeerChunkBytes();
    const cacheKey = readOpenCacheKeyFromDigest(transferId, transferTokenDigest);
    const sizeBytes = await cachePromise(
      openSizeBytesCache,
      cacheKey,
      async () => await resolveTransferPayloadSizeBytes(payloadSource),
    );
    const totalChunks = Math.max(1, Math.ceil(sizeBytes / chunkBytes));
    if (request.params.sequence >= totalChunks) {
      reply.code(404);
      return { ok: false as const, error: 'Direct peer transfer chunk not available' };
    }

    try {
      const offset = request.params.sequence * chunkBytes;
      const payload = await readTransferPayloadChunkForRequest({ payloadSource, cacheKey, offset, length: chunkBytes });
      if (!canReadPublication(publication, envelope)) {
        reply.code(401);
        return { ok: false as const, error: 'Direct peer transfer not available' };
      }
      const sequence = request.params.sequence;
      const encryptedChunk = finiteDownload
        ? { payloadBase64: await (await finiteDownload.start).sealChunk(sequence, payload) }
        : createEncryptedTransferChunkEnvelope({ transferId, sequence, payload, recipientPublicKeyBase64: recipientPublicKeyBase64 ?? '' });
      return {
        transferId,
        kind: 'chunk' as const,
        sequence: request.params.sequence,
        ...encryptedChunk,
      };
    } catch (error) {
      if (error && typeof error === 'object' && ('errorCode' in error || 'code' in error)
        && readFilesystemTransferErrorCode(error) === 'filesystem_identity_custody_unavailable') {
        reply.code(401);
        return { ok: false as const, error: 'Direct peer transfer not available',
          errorCode: readFilesystemTransferErrorCode(error) };
      }
      reply.code(400);
      return { ok: false as const, error: 'Invalid direct peer transfer request' };
    }
  });

  return app;
}

export async function startDirectPeerTransferServer(params: Readonly<{
  admissionDrain?: NonNullable<Parameters<typeof createDirectTransferImportSessionManager>[0]>['admissionDrain'];
  attachmentUpload?: TransferUploadInitAttachmentDeps;
  readFiniteCarrierGrantId?: Parameters<typeof createDirectPeerTransferApp>[0]['readFiniteCarrierGrantId'];
  readTransferEnvelope?: Parameters<typeof createDirectPeerTransferApp>[0]['readTransferEnvelope'];
  readPublishedTransfer: Parameters<typeof createDirectPeerTransferApp>[0]['readPublishedTransfer'];
  resolveOnDemandTransfer?: Parameters<typeof createDirectPeerTransferApp>[0]['resolveOnDemandTransfer'];
  completeFilesystemExport?: Parameters<typeof createDirectPeerTransferApp>[0]['completeFilesystemExport'];
  accessPolicy?: FilesystemAccessPolicy;
  bindPort?: number;
  onImportSessionCountChanged?: (count: number) => void;
  onImportSessionActivity?: () => void;
  composerMediaStage?: ComposerMediaStageUploadTargetDeps;
  finalizeFileOperations?: WorkspaceFinalizeFileOperationsFactory;
}>): Promise<Readonly<{
  activity: LiveWorkProducerV1;
  port: number;
  requestPreparedTransfer: (input: PreparedTransferRpcRequestV1, admission?: FiniteCarrierAdmission) => Promise<PreparedTransferRpcResponseV1>;
  stop: () => Promise<void>;
  releasePublishedTransferHandles: (transferToken: string) => Promise<void>;
  issueImportOpenAuthorizationToken: (input: DirectTransferImportOpenRequest) => Readonly<{
    authorizationToken: string;
    expiresAt: number;
  }>;
  openTrustedImportSession: ReturnType<typeof createDirectTransferImportSessionManager>['openTrustedImportSession'];
  abortImportTransferSession: (
    input: Readonly<{ uploadId: string }>,
    filesystemScope?: PreparedFilesystemTransferScope | null,
  ) => Promise<void | Readonly<{ aborted: boolean }>>;
  waitForImportTransferSettlement: (uploadId: string, filesystemScope: PreparedFilesystemTransferScope) => Promise<PreparedImportTransferSettlement>;
  cleanupExpiredImportSessions: (now?: number) => void;
  getNextImportSessionExpiryAt: () => number | null;
}>> {
  const importSessionManager = createDirectTransferImportSessionManager({
    admissionDrain: params.admissionDrain,
    ...(params.attachmentUpload ? { attachmentUpload: params.attachmentUpload } : {}),
    onActiveSessionCountChanged: params.onImportSessionCountChanged,
    onActivity: params.onImportSessionActivity,
    accessPolicy: params.accessPolicy,
    ...(params.composerMediaStage ? { composerMediaStage: params.composerMediaStage } : {}),
    ...(params.finalizeFileOperations
      ? { finalizeFileOperations: params.finalizeFileOperations }
      : {}),
  });
  let releasePublishedTransferHandles!: (transferToken: string) => Promise<void>;
  const routedEnvelope = new AsyncLocalStorage<TransferEnvelope>();
  const app = createDirectPeerTransferApp({
    ...params,
    importSessionManager,
    readTransferEnvelope: socket => routedEnvelope.getStore() ?? params.readTransferEnvelope?.(socket),
    onPublishedTransferCacheReady: release => { releasePublishedTransferHandles = release; },
  });
  await app.ready();
  const address = await app.listen({
    port: typeof params.bindPort === 'number' && params.bindPort >= 0 ? Math.floor(params.bindPort) : readDirectPeerBindPort(),
    host: DIRECT_PEER_LOOPBACK_HOST,
  });
  const port = Number.parseInt(String(address).split(':').pop() ?? '', 10);
  if (!Number.isFinite(port) || port <= 0) {
    await app.close();
    throw new Error('Failed to resolve direct peer transfer port');
  }
  return {
    port,
    activity: importSessionManager.activity,
    requestPreparedTransfer: async (input, admission) => {
      const request = PreparedTransferRpcRequestV1Schema.parse(input);
      const envelope = bindTransferEnvelope(admission);
      if (envelope.format === 'unavailable') return { status: 401, body: JSON.stringify({ success: false, errorCode: envelope.errorCode }) };
      const response = await routedEnvelope.run(envelope, async () => await app.inject({
        method: request.httpMethod,
        url: request.path,
        headers: {
          ...(request.authorizationToken ? { authorization: `Bearer ${request.authorizationToken}` } : {}),
          ...(request.recipientPublicKeyBase64 ? { [DIRECT_PEER_RECIPIENT_PUBLIC_KEY_HEADER]: request.recipientPublicKeyBase64 } : {}),
          ...(request.body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(request.body === undefined ? {} : { payload: JSON.stringify(request.body) }),
      }));
      const contentType = response.headers['content-type'];
      const sessionExpiresAt = response.headers[DIRECT_TRANSFER_SESSION_EXPIRES_AT_HEADER];
      return { status: response.statusCode, body: response.body,
        ...(typeof contentType === 'string' ? { contentType } : {}),
        ...(typeof sessionExpiresAt === 'string' ? { sessionExpiresAt } : {}) };
    },
    releasePublishedTransferHandles,
    issueImportOpenAuthorizationToken: (input) => importSessionManager.issueImportOpenAuthorizationToken(input),
    openTrustedImportSession: importSessionManager.openTrustedImportSession,
    abortImportTransferSession: async (input, filesystemScope) =>
      await importSessionManager.abortImportTransferSession(input, filesystemScope),
    waitForImportTransferSettlement: (uploadId, filesystemScope) => importSessionManager.waitForImportTransferSettlement(uploadId, filesystemScope),
    cleanupExpiredImportSessions: (now) => importSessionManager.cleanupExpiredImportSessions(now),
    getNextImportSessionExpiryAt: () => importSessionManager.getNextImportSessionExpiryAt(),
    stop: async () => {
      await app.close();
    },
  };
}
