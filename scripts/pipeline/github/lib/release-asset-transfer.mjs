// @ts-check

import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, createReadStream, openSync } from 'node:fs';
import { once } from 'node:events';
import { text } from 'node:stream/consumers';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export async function fileSha256(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

/** @param {string[]} args @param {{env: Record<string, string>; timeoutMs: number}} options */
export async function runReleaseAssetUpload(args, { env, timeoutMs }) {
  try {
    await exec('gh', args, { env: { ...process.env, ...env }, encoding: 'utf8', timeout: timeoutMs });
  } catch (error) {
    // execFile reports its own timeout as a killed child, while execFileSync uses ETIMEDOUT.
    const failure = /** @type {NodeJS.ErrnoException & { killed?: boolean; signal?: string }} */ (error);
    if (failure.killed && failure.signal === 'SIGTERM' && failure.code === null) {
      failure.code = 'ETIMEDOUT';
    }
    throw failure;
  }
}

/**
 * Drain all started transfers before failing the batch. An interrupted upload leaves a resumable draft.
 * @template T
 * @param {readonly T[]} assets
 * @param {(asset: T) => Promise<void>} transfer
 */
export async function transferReleaseAssets(assets, transfer) {
  const concurrency = 4;
  for (let offset = 0; offset < assets.length; offset += concurrency) {
    const results = await Promise.allSettled(assets.slice(offset, offset + concurrency).map((asset) => transfer(asset)));
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason;
    }
  }
}

/** @param {string} name @param {number} defaultValue */
function readPositiveIntegerEnv(name, defaultValue) {
  const raw = String(process.env[name] ?? '').trim();
  if (!raw) return defaultValue;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer (got: ${raw || '<empty>'})`);
  }
  return parsed;
}

// Preserve the established publish-release transfer budget. Its legacy UPLOAD
// variable names already govern both uploads and immutable audit downloads.
export function resolveReleaseAssetTransferPolicy() {
  return {
    retries: readPositiveIntegerEnv('HAPPIER_PIPELINE_GH_RELEASE_UPLOAD_RETRIES', 3),
    retryDelayMs: readPositiveIntegerEnv('HAPPIER_PIPELINE_GH_RELEASE_UPLOAD_RETRY_DELAY_MS', 2_000),
    timeoutMs: readPositiveIntegerEnv('HAPPIER_PIPELINE_GH_RELEASE_TRANSFER_TIMEOUT_MS', 10 * 60_000),
  };
}

/** @param {unknown} error */
export function formatExecError(error) {
  if (error instanceof Error) {
    const stderr = 'stderr' in error ? String(error.stderr ?? '') : '';
    const stdout = 'stdout' in error ? String(error.stdout ?? '') : '';
    return `${stderr}\n${stdout}\n${error.message}`;
  }
  return String(error);
}

/** @param {unknown} error */
export function readReleaseHttpStatus(error) {
  // Read gh's response diagnostic, since the command in error.message can include release notes.
  const stderr = error instanceof Error && 'stderr' in error ? String(error.stderr ?? '') : '';
  const status = stderr.match(/\bHTTP(?:\/\S+)?[\s:]+([1-5]\d{2})\b/i)?.[1];
  return status ? Number(status) : undefined;
}

/** @param {unknown} error */
export function isTransientReleaseTransportError(error) {
  if (error instanceof Error && 'code' in error && error.code === 'ETIMEDOUT') return true;
  const raw = formatExecError(error);
  const status = readReleaseHttpStatus(error);
  if (status === 502 || status === 503 || status === 504) return true;
  return /error connecting to (?:api\.)?uploads\.github\.com|REFUSED_STREAM|ETIMEDOUT|ECONNRESET|connection reset by peer|socket hang up|Service Unavailable|\bHTTP(?:\/\S+)?[\s:]+50[234]\b/i.test(raw);
}

/** @param {unknown} error */
export function isTransientReleaseTransferError(error) {
  // Preserve upload/resume handling; a read does not retry missing releases.
  return /release not found|404|\b50[234]\b/i.test(formatExecError(error)) || isTransientReleaseTransportError(error);
}

/**
 * Retry only read commands, never their caller's upload/publish mutations or
 * integrity checks. Each invocation must replace any incomplete destination.
 * @template T
 * @param {{ name: string; policy?: ReturnType<typeof resolveReleaseAssetTransferPolicy>; download: (timeoutMs: number) => T | Promise<T> }} input
 */
export async function downloadReleaseAssetWithRetry({ name, policy = resolveReleaseAssetTransferPolicy(), download }) {
  for (let attempt = 1; attempt <= policy.retries; attempt += 1) {
    try {
      return await download(policy.timeoutMs);
    } catch (error) {
      const detail = formatExecError(error);
      // A malformed gh response is safe to re-read, not proof of a corrupt
      // artifact or permission to retry an ambiguous release mutation.
      const terminalReadFailure = /\bHTTP(?:\/\S+)?[\s:]+(?:401|403|404)\b|release not found/i.test(detail);
      const retryable = !terminalReadFailure && (
        isTransientReleaseTransportError(error) || error instanceof SyntaxError || /unexpected end of JSON input/i.test(detail)
      );
      if (!retryable) throw error;
      if (attempt === policy.retries) {
        throw new Error(`GitHub asset download failed after ${attempt} attempts for ${name}.\n${detail}`, { cause: error });
      }
      console.warn(`[pipeline] GitHub asset download failed; retrying ${name} (${attempt + 1}/${policy.retries}).\n${detail}`);
      await new Promise((resolve) => setTimeout(resolve, policy.retryDelayMs));
    }
  }
}

/** A retried upload whose earlier timed-out attempt already reached GitHub. */
/** @param {unknown} error */
export function isAlreadyUploadedReleaseAssetError(error) {
  return /already exists/i.test(formatExecError(error));
}

/** @param {{ repo: string; asset: { id: string | number; name: string }; destination: string; env?: Record<string, string>; dryRun?: boolean; policy?: ReturnType<typeof resolveReleaseAssetTransferPolicy> }} input */
export async function downloadReleaseAssetById({ repo, asset, destination, env, dryRun, policy }) {
  const args = ['api', `repos/${repo}/releases/assets/${asset.id}`, '-H', 'Accept: application/octet-stream'];
  if (dryRun) {
    console.log(`[dry-run] gh ${args.join(' ')}`);
    return;
  }
  await downloadReleaseAssetWithRetry({
    name: `${asset.name} (asset ${asset.id})`,
    policy,
    download: async (timeoutMs) => {
      const output = openSync(destination, 'w');
      try {
        const child = spawn('gh', args, { env: { ...process.env, ...env }, stdio: ['ignore', output, 'pipe'], timeout: timeoutMs });
        const [stderr, [code, signal]] = await Promise.all([text(child.stderr), once(child, 'close')]);
        if (code !== 0) {
          throw Object.assign(new Error(`Command failed: gh ${args.join(' ')}\n${stderr}`), {
            stderr, ...(signal === 'SIGTERM' ? { code: 'ETIMEDOUT' } : {}),
          });
        }
      } finally {
        closeSync(output);
      }
    },
  });
}
