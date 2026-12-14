// @ts-check

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const writer = fileURLToPath(new URL('./write-keychain-bundle.swift', import.meta.url));

/**
 * Writes (creates or replaces) the Keychain bundle secret for the pipeline.
 *
 * The bundle is stored as a single Keychain generic password item:
 * - service = opts.service
 * - account = opts.account (optional)
 * - password = JSON string of { KEY: VALUE }
 *
 * @param {{ service: string; account?: string; bundle: Record<string, string> }} opts
 */
export function writeKeychainBundle({ service, account, bundle }) {
  const svc = String(service ?? '').trim();
  if (!svc) {
    throw new Error('--keychain-service is required');
  }

  /** @type {Record<string, string>} */
  const sanitized = {};
  for (const [k, v] of Object.entries(bundle ?? {})) {
    if (typeof v !== 'string') continue;
    sanitized[String(k)] = v;
  }

  // Replace through the security CLI, which the item's ACL trusts; modifying it from the Swift
  // process would raise a Keychain prompt. 44 = errSecItemNotFound (first import).
  const removed = spawnSync('security', ['delete-generic-password', '-s', svc, ...(account ? ['-a', account] : [])], {
    stdio: 'ignore',
  });
  if (removed.error || (removed.status !== 0 && removed.status !== 44)) {
    throw new Error(`[pipeline] Keychain bundle replace failed (${removed.error?.code ?? `exit ${removed.status}`}).`);
  }

  // Apple's security -i caps command lines at 4096 bytes. Real bundles can
  // exceed that before any JSON quoting, so pass the full bytes to Security.framework.
  const result = spawnSync('swift', [writer, svc, account ?? ''], {
    input: JSON.stringify(sanitized),
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  if (result.status !== 0 || result.error) {
    // Surface only structured status. Never attach the subprocess error or output.
    const osStatus = /^OSStatus=(-?\d+)$/.exec(result.stdout?.trim() ?? '')?.[1];
    const errorCode = result.error && 'code' in result.error ? result.error.code : undefined;
    const reason = osStatus
      ? `OSStatus ${osStatus}`
      : errorCode === 'ENOENT'
        ? 'Swift is unavailable (install Xcode Command Line Tools)'
        : errorCode ?? result.signal ?? `exit ${result.status}`;
    throw new Error(`[pipeline] Keychain bundle write failed (${reason}).`);
  }
}
