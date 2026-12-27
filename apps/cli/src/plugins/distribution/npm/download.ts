import { createHash } from 'node:crypto';
import { mkdir, open, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { addAbortSignal, Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { verifyNpmRegistrySignatures } from './signatures';
import type { DownloadedNpmArtifactCandidate, NpmRegistrySigningKey, ResolvedNpmArtifact } from './types';

export type NpmArtifactBodyClient = Readonly<{
  getBody(input: Readonly<{ url: string; maxBytes?: number | null; headers: Readonly<Record<string, string>>; deadlineAtMonotonicMs?: number; signal?: AbortSignal }>): Promise<Readonly<{
    body: Readable;
    contentLength?: number;
  }>>;
}>;

export async function downloadResolvedNpmArtifact(params: Readonly<{
  resolved: ResolvedNpmArtifact;
  destinationPath: string;
  maxBytes?: number | null;
  client: NpmArtifactBodyClient;
  registryKeys?: readonly NpmRegistrySigningKey[];
  deadlineAtMonotonicMs?: number;
  signal?: AbortSignal;
}>): Promise<DownloadedNpmArtifactCandidate> {
  if (params.maxBytes != null && (!Number.isSafeInteger(params.maxBytes) || params.maxBytes < 1)) throw new Error('Invalid npm artifact size limit');
  params.signal?.throwIfAborted();
  const response = await params.client.getBody({
    url: params.resolved.tarballUrl,
    maxBytes: params.maxBytes,
    headers: { accept: 'application/octet-stream' },
    deadlineAtMonotonicMs: params.deadlineAtMonotonicMs,
    signal: params.signal,
  });
  if (params.signal) addAbortSignal(params.signal, response.body);
  if (params.maxBytes != null && response.contentLength !== undefined && response.contentLength > params.maxBytes) {
    response.body.destroy();
    throw new Error(`Npm artifact exceeds the configured size limit (${params.maxBytes} bytes)`);
  }

  const file = await mkdir(dirname(params.destinationPath), { recursive: true })
    .then(() => open(params.destinationPath, 'wx'))
    .catch((error: unknown) => {
      response.body.destroy();
      throw error;
    });
  const archiveSha256 = createHash('sha256');
  let byteLength = 0;
  const countAndHash = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      byteLength += chunk.byteLength;
      if (params.maxBytes != null && byteLength > params.maxBytes) {
        callback(new Error(`Npm artifact exceeds the configured size limit (${params.maxBytes} bytes)`));
        return;
      }
      archiveSha256.update(chunk);
      callback(null, chunk);
    },
  });
  try {
    await pipeline(response.body, countAndHash, file.createWriteStream(), { signal: params.signal });
    params.signal?.throwIfAborted();
    const archiveDigestSha256 = `sha256:${archiveSha256.digest('hex')}` as const;
    const registrySignature = verifyNpmRegistrySignatures({
      packageName: params.resolved.packageName,
      version: params.resolved.version,
      integrity: params.resolved.integrity,
      signatures: params.resolved.signatures,
      keys: params.registryKeys ?? [],
    });
    return {
      source: {
        kind: 'npm', registryOrigin: params.resolved.registryOrigin, packageName: params.resolved.packageName,
        version: params.resolved.version, integrity: params.resolved.integrity, tarballUrl: params.resolved.tarballUrl,
      },
      artifactPath: params.destinationPath,
      byteLength,
      archiveDigestSha256,
      registrySignature,
      provenance: params.resolved.provenance?.status === 'declared'
        ? { ...params.resolved.provenance, verified: false }
        : params.resolved.provenance?.status === 'unavailable'
          ? { ...params.resolved.provenance, verified: false }
          : { status: 'absent' },
    };
  } catch (error) {
    await rm(params.destinationPath, { force: true }).catch(() => undefined);
    params.signal?.throwIfAborted();
    throw error;
  }
}
