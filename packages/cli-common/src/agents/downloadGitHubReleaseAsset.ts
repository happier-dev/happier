import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { dirname } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { AgentInstallProgressCallback } from './installProgress.js';

const MAX_REDIRECTS = 5;

export class AgentCliDownloadError extends Error {
  readonly errorCode: 'download-failed' | 'verification-failed' | 'rate-limited';

  constructor(errorCode: AgentCliDownloadError['errorCode'], message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'AgentCliDownloadError';
    this.errorCode = errorCode;
  }
}

export function normalizeExpectedSha256(digest: unknown, required: true): string;
export function normalizeExpectedSha256(digest: unknown, required: boolean): string | null;
export function normalizeExpectedSha256(digest: unknown, required: boolean): string | null {
  if (digest === null || digest === undefined) {
    if (required) throw new AgentCliDownloadError('verification-failed', '[github-release] asset is missing a required SHA-256 digest');
    return null;
  }

  const raw = typeof digest === 'string' ? digest.trim() : '';
  const normalized = raw.replace(/^sha256:/i, '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalized)) {
    throw new AgentCliDownloadError('verification-failed', '[github-release] asset has an invalid SHA-256 digest');
  }
  return normalized;
}

function isRedirect(statusCode: number): boolean {
  return statusCode === 301 || statusCode === 302 || statusCode === 303 || statusCode === 307 || statusCode === 308;
}

async function openGitHubReleaseAssetResponse(
  url: string,
  headers: Readonly<Record<string, string>>,
  redirectCount = 0,
  signal?: AbortSignal,
  officialHosts?: readonly string[],
): Promise<IncomingMessage> {
  if (redirectCount > MAX_REDIRECTS) {
    throw new AgentCliDownloadError('download-failed', '[github-release] too many redirects while downloading asset');
  }

  const target = new URL(url);
  if (officialHosts && (target.protocol !== 'https:' || target.port || target.username || target.password
    || !officialHosts.includes(target.hostname))) {
    throw new AgentCliDownloadError('download-failed', '[github-release] asset URL is outside the official HTTPS hosts');
  }
  const requestImpl = target.protocol === 'https:' ? httpsRequest : httpRequest;

  return await new Promise<IncomingMessage>((resolve, reject) => {
    const req = requestImpl(target, { headers, signal }, (response) => {
      const statusCode = Number(response.statusCode ?? 0);
      const location = typeof response.headers.location === 'string' ? response.headers.location.trim() : '';
      if (isRedirect(statusCode) && location) {
        response.destroy();
        try {
          const nextUrl = new URL(location, target).toString();
          void openGitHubReleaseAssetResponse(nextUrl, headers, redirectCount + 1, signal, officialHosts).then(resolve, reject);
        } catch (error) {
          reject(error);
        }
        return;
      }
      if (statusCode < 200 || statusCode >= 300) {
        response.destroy();
        reject(new AgentCliDownloadError('download-failed', `[github-release] failed to download asset (${statusCode || 'unknown'})`));
        return;
      }
      resolve(response);
    });
    req.on('error', reject);
    req.end();
  });
}

export async function downloadGitHubReleaseAsset(params: Readonly<{
  url: string;
  destinationPath: string;
  digest?: unknown;
  requireDigest?: boolean;
  officialHosts?: readonly string[];
  verifyGoogleStorageChecksum?: boolean;
  onArchiveSha256?: (digest: string) => void;
  userAgent?: string;
  signal?: AbortSignal;
  onProgress?: AgentInstallProgressCallback;
}>): Promise<void> {
  params.signal?.throwIfAborted();
  const url = String(params.url ?? '').trim();
  const destinationPath = String(params.destinationPath ?? '').trim();
  const userAgent = String(params.userAgent ?? '').trim() || 'happier-cli';
  if (!url) throw new Error('[github-release] url is required');
  if (!destinationPath) throw new Error('[github-release] destinationPath is required');

  const headers = {
    'user-agent': userAgent,
    accept: 'application/octet-stream',
  };
  const expectedSha256 = normalizeExpectedSha256(params.digest, params.requireDigest === true);

  await mkdir(dirname(destinationPath), { recursive: true });
  const tempPath = `${destinationPath}.download`;

  try {
    const response = await openGitHubReleaseAssetResponse(url, headers, 0, params.signal, params.officialHosts);
    const hash = createHash('sha256');
    const googleChecksums = params.verifyGoogleStorageChecksum ? response.headers['x-goog-hash'] : undefined;
    const checksumHeader = Array.isArray(googleChecksums) ? googleChecksums.join(',') : googleChecksums;
    const expectedMd5 = checksumHeader?.split(',').map(value => value.trim())
      .find(value => value.startsWith('md5='))?.slice('md5='.length);
    if (googleChecksums !== undefined && (!expectedMd5 || !/^[A-Za-z0-9+/]{22}==$/.test(expectedMd5))) {
      response.destroy();
      throw new AgentCliDownloadError('verification-failed', '[github-release] invalid Google Storage MD5 checksum');
    }
    const md5 = expectedMd5 ? createHash('md5') : null;
    const rawTotal = response.headers['content-length'];
    const parsedTotal = rawTotal === undefined ? NaN : Number(rawTotal);
    const bytesTotal = Number.isSafeInteger(parsedTotal) && parsedTotal >= 0 ? parsedTotal : null;
    let bytesDone = 0;
    params.onProgress?.({ t: 'progress', bytesDone, bytesTotal });
    const hashTap = new Transform({
      transform(chunk, _encoding, callback) {
        hash.update(chunk);
        md5?.update(chunk);
        bytesDone += chunk.length;
        params.onProgress?.({ t: 'progress', bytesDone, bytesTotal });
        callback(null, chunk);
      },
    });
    await pipeline(response, hashTap, createWriteStream(tempPath), { signal: params.signal });
    const actualSha256 = hash.digest('hex');
    if ((expectedSha256 && actualSha256 !== expectedSha256)
      || (md5 && md5.digest('base64') !== expectedMd5)) {
      throw new AgentCliDownloadError('verification-failed', '[github-release] checksum verification failed');
    }
    params.signal?.throwIfAborted();
    await rename(tempPath, destinationPath);
    params.onArchiveSha256?.(`sha256:${actualSha256}`);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    params.signal?.throwIfAborted();
    if (error instanceof AgentCliDownloadError) throw error;
    throw new AgentCliDownloadError('download-failed', error instanceof Error ? error.message : String(error), { cause: error });
  }
}
