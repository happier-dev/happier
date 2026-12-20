import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { win32 } from 'node:path';
import {
  decodeOrganizationPolicySource,
  MACOS_ORGANIZATION_POLICY_DOMAIN,
  MACOS_ORGANIZATION_POLICY_KEY,
  resolveInstalledOrganizationPolicy,
  type OrganizationPolicyLoadResult,
  type OrganizationPolicySourceContent,
} from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import type { RuntimeAssetPath } from '../process/processCustodySupportExecutable.js';
import { resolveWindowsProgramFiles } from './windowsProgramFiles.js';

export function resolveOrganizationPolicyFilePath(platform: NodeJS.Platform, resolveProgramFiles: () => string = resolveWindowsProgramFiles): string {
  switch (platform) {
    case 'darwin': return '/Library/Application Support/Happier/policy.json';
    case 'linux': return '/etc/happier/policy.json';
    case 'win32': return win32.join(resolveProgramFiles(), 'Happier', 'policy.json');
    default: throw new Error('policy_platform_unavailable');
  }
}

type OrganizationPolicyReadDeps = Readonly<{
  platform: NodeJS.Platform;
  readFile: (path: string) => Uint8Array;
  resolveProgramFiles: () => string;
  readManagedPreference?: () => OrganizationPolicySourceContent;
}>;

/** An absent file permits fallback; unreadable bytes represent a present invalid source. */
function readPolicySource(path: string, readFile: OrganizationPolicyReadDeps['readFile'], diagnosticPath: string): OrganizationPolicySourceContent<Uint8Array> {
  try { return { status: 'present', raw: readFile(path), path: diagnosticPath }; }
  catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return { status: 'absent' };
    return { status: 'unreadable', path: diagnosticPath };
  }
}

export function readMacosManagedPreference(
  path = `/Library/Managed Preferences/${MACOS_ORGANIZATION_POLICY_DOMAIN}.plist`,
): OrganizationPolicySourceContent {
  // The device-wide managed store is distinct from ordinary and per-user preferences.
  const file = readPolicySource(path, readFileSync, '$');
  if (file.status !== 'present') return file;
  const converted = spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', '-'], {
    input: file.raw,
    encoding: 'utf8',
    maxBuffer: Infinity,
  });
  const invalid = (code: string) => ({ status: 'invalid' as const, error: { path: '$', code } });
  if (converted.status !== 0 || converted.error) return invalid('managed_preferences_unreadable');
  let preferences: unknown;
  try { preferences = JSON.parse(converted.stdout); }
  catch { return invalid('managed_preferences_invalid'); }
  if (!preferences || typeof preferences !== 'object' || Array.isArray(preferences)) return invalid('managed_preferences_invalid');
  if (!(MACOS_ORGANIZATION_POLICY_KEY in preferences)) return { status: 'absent' };
  const raw = preferences[MACOS_ORGANIZATION_POLICY_KEY];
  return typeof raw === 'string'
    ? { status: 'present', raw }
    : invalid('managed_payload_type_invalid');
}

export function loadOrganizationPolicy(options: OrganizationPolicyReadDeps | Readonly<{
  resolveRuntimeAssetPath?: RuntimeAssetPath;
}> = {}): OrganizationPolicyLoadResult {
  const deps = 'platform' in options ? options : {
    platform: process.platform,
    readFile: readFileSync,
    resolveProgramFiles: () => resolveWindowsProgramFiles(options.resolveRuntimeAssetPath),
    readManagedPreference: readMacosManagedPreference,
  };
  let file: OrganizationPolicySourceContent<Uint8Array>;
  try {
    const path = resolveOrganizationPolicyFilePath(deps.platform, deps.resolveProgramFiles);
    file = readPolicySource(path, deps.readFile, path);
  } catch { file = { status: 'path_unavailable' }; }
  return resolveInstalledOrganizationPolicy({
    file,
    ...(deps.platform === 'darwin' && deps.readManagedPreference ? { macosManaged: deps.readManagedPreference() } : {}),
  });
}

/** Explicit operator input has no installed-policy fallback. */
export function loadOrganizationPolicyDraft(path: string): OrganizationPolicyLoadResult {
  const source = readPolicySource(path, readFileSync, '$');
  return source.status === 'absent'
    ? { status: 'invalid', error: { path: '$', code: 'file_not_found' } }
    : decodeOrganizationPolicySource(source);
}
