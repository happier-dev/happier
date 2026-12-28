// @ts-check

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, openSync } from 'node:fs';
import { text } from 'node:stream/consumers';

/** @typedef {{ retries: number; retryDelayMs: number; maxRetryDelayMs?: number; timeoutMs: number }} ReleaseAssetTransferPolicy */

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
/** @returns {ReleaseAssetTransferPolicy} */
export function resolveReleaseAssetTransferPolicy() {
  return {
    retries: readPositiveIntegerEnv('HAPPIER_PIPELINE_GH_RELEASE_UPLOAD_RETRIES', 3),
    retryDelayMs: readPositiveIntegerEnv('HAPPIER_PIPELINE_GH_RELEASE_UPLOAD_RETRY_DELAY_MS', 2_000),
    timeoutMs: readPositiveIntegerEnv('HAPPIER_PIPELINE_GH_RELEASE_TRANSFER_TIMEOUT_MS', 10 * 60_000),
  };
}

// Rolling promotion re-uploads every asset of a verified candidate; GitHub's upload host had
// connectivity outages longer than the publish budget (0.2 fb8f941bea9), so it backs off further.
/** @returns {Required<ReleaseAssetTransferPolicy>} */
export function resolveRollingUploadRetryPolicy() {
  return {
    retries: readPositiveIntegerEnv('HAPPIER_PIPELINE_GH_ROLLING_UPLOAD_ATTEMPTS', 8),
    retryDelayMs: readPositiveIntegerEnv('HAPPIER_PIPELINE_GH_ROLLING_UPLOAD_RETRY_DELAY_MS', 5_000),
    maxRetryDelayMs: readPositiveIntegerEnv('HAPPIER_PIPELINE_GH_ROLLING_UPLOAD_MAX_RETRY_DELAY_MS', 60_000),
    timeoutMs: resolveReleaseAssetTransferPolicy().timeoutMs,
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
export function isTransientReleaseTransportError(error) {
  const raw = formatExecError(error);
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
 * @param {{ name: string; policy?: ReleaseAssetTransferPolicy; download: (timeoutMs: number) => T | Promise<T> }} input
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
      const delayMs = policy.maxRetryDelayMs === undefined
        ? policy.retryDelayMs
        : Math.min(policy.retryDelayMs * (2 ** (attempt - 1)), policy.maxRetryDelayMs);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

/** A retried upload whose earlier timed-out attempt already reached GitHub. */
/** @param {unknown} error */
export function isAlreadyUploadedReleaseAssetError(error) {
  return /already exists/i.test(formatExecError(error));
}

/**
 * Run one gh transfer without blocking the others. With a destination, its output replaces that file.
 * @param {string[]} args
 * @param {{ env?: Record<string, string>; timeoutMs: number; destination?: string }} options
 */
export async function runReleaseAssetTransfer(args, { env, timeoutMs, destination }) {
  const output = destination === undefined ? 'ignore' : openSync(destination, 'w');
  try {
    const child = spawn('gh', args, { env: { ...process.env, ...env }, stdio: ['ignore', output, 'pipe'], timeout: timeoutMs });
    const [stderr, [code, signal]] = await Promise.all([
      text(/** @type {import('node:stream').Readable} */ (child.stderr)),
      once(child, 'close'),
    ]);
    if (code !== 0) {
      // The timeout ends the child with SIGTERM; the retry owner knows a timeout as ETIMEDOUT.
      const reason = signal === 'SIGTERM' ? 'ETIMEDOUT' : 'failed';
      throw new Error(`gh ${args.join(' ')} ${reason}\n${stderr}`);
    }
  } finally {
    if (typeof output === 'number') closeSync(output);
  }
}

/**
 * Transfer up to four assets at once. Started transfers settle before a failure
 * ends the batch, so nothing still writes while the caller cleans up.
 * @template T
 * @param {Iterable<T>} assets
 * @param {(asset: T) => Promise<void>} transfer
 */
export async function transferReleaseAssets(assets, transfer) {
  const pending = [...assets];
  while (pending.length > 0) {
    const results = await Promise.allSettled(pending.splice(0, 4).map((asset) => transfer(asset)));
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason;
    }
  }
}
