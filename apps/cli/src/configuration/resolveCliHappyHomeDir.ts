import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isAbsolute, join, resolve as resolvePath } from 'node:path';

import { getReleaseRingCatalogEntry, type PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';
import { readCliProcessReleaseRing } from '../cli/runtime/publicReleaseChannel';
import { expandHomeDirPath, readHappierHomeDirOverride } from '@happier-dev/cli-common/path/homeDirPath';
import { HAPPIER_RUNTIME_CONTEXT_ENV_KEYS } from '../utils/env/resolveHappierRuntimeContextEnv';

const SESSION_CONTEXT_ENV_KEYS = [
  'HAPPIER_SESSION_ID',
  'HAPPIER_SESSION_ATTACH_METADATA_IDENTITY_POLICY',
  'HAPPIER_SESSION_CONFIG_OPTION_OVERRIDES_JSON',
  'HAPPIER_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_V1_JSON',
  'HAPPIER_SESSION_CONNECTED_SERVICES_BINDINGS_JSON',
  'HAPPIER_SESSION_CONNECTED_SERVICES_UPDATED_AT',
  'HAPPIER_SESSION_MACHINE_WORKSPACE_PATH',
  'HAPPIER_SESSION_PROFILE_ID',
  'HAPPIER_SESSION_REQUESTED_DIRECTORY',
  'HAPPIER_SESSION_ATTACH_FILE',
  'HAPPIER_SESSION_CREDENTIAL_FILE',
  'HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE',
  'HAPPIER_SESSION_REQUESTER_SESSION_ID',
  'HAPPIER_SESSION_MCP_CONTEXT_FILE',
  'HAPPIER_SESSION_MCP_BEARER',
  'HAPPIER_SESSION_MCP_REGISTRATION_ID',
  'HAPPIER_SESSION_STARTUP_SPAWN_NONCE',
] as const;

/** A foreign Home and its ambient server and Session references form one context. */
export function discardForeignAlphaRuntimeContext(env: NodeJS.ProcessEnv, ring: PublicReleaseRingId): void {
  if (ring !== 'alpha' || !env.HAPPIER_HOME_DIR?.trim() || readHappierHomeDirOverride(env, ring)) return;
  for (const key of HAPPIER_RUNTIME_CONTEXT_ENV_KEYS) delete env[key];
  for (const key of SESSION_CONTEXT_ENV_KEYS) delete env[key];
}

function isWindowsShapedAbsolutePath(pathLike: string): boolean {
  const value = String(pathLike ?? '').trim();
  if (!value) return false;
  if (/^[a-zA-Z]:[\\/]/.test(value)) return true;
  if (value.startsWith('\\\\?\\')) return true;
  if (value.startsWith('\\\\')) return true;
  return false;
}

export function resolveCliHappyHomeDir(
  env: NodeJS.ProcessEnv,
  ring?: PublicReleaseRingId,
): string {
  const releaseRing = ring ?? readCliProcessReleaseRing(env);
  const override = readHappierHomeDirOverride(env, releaseRing);
  if (!override) {
    const sudoInvokerHomeDir = resolveSudoInvokerHomeDir(env);
    const baseHomeDir = sudoInvokerHomeDir ?? expandHomeDirPath('~', env);
    return join(baseHomeDir, getReleaseRingCatalogEntry(releaseRing).defaultHomeDirName ?? '.happier');
  }
  const expandedOverride = expandHomeDirPath(override, env);
  if (process.platform !== 'win32' && isWindowsShapedAbsolutePath(expandedOverride)) {
    throw new Error(`Windows-shaped HAPPIER_HOME_DIR overrides are not supported on ${process.platform}`);
  }
  return isAbsolute(expandedOverride) ? expandedOverride : resolvePath(expandedOverride);
}

export function resolveCliHappyHomeDirForLightweightRead(
  env: NodeJS.ProcessEnv,
  ring: PublicReleaseRingId,
): string | null {
  const override = readHappierHomeDirOverride(env, ring);
  if (override) {
    if (!isAbsolute(override)) return null;
  } else if (process.getuid?.() === 0 && (env.SUDO_USER?.trim() || env.SUDO_UID?.trim())) {
    return null;
  }
  return resolveCliHappyHomeDir(env, ring);
}

export function resolveSudoInvokerHomeDir(env: NodeJS.ProcessEnv): string | null {
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  if (uid !== 0) return null;
  const sudoUser = typeof env.SUDO_USER === 'string' ? env.SUDO_USER.trim() : '';
  const sudoUidRaw = typeof env.SUDO_UID === 'string' ? env.SUDO_UID.trim() : '';
  const sudoUid = sudoUidRaw ? Number.parseInt(sudoUidRaw, 10) : NaN;
  if (!sudoUser && !Number.isFinite(sudoUid)) return null;

  const parsePasswdHomeDir = (passwdDatabase: string, username?: string, uid?: number): string | null => {
    for (const line of String(passwdDatabase ?? '').split(/\r?\n/u)) {
      if (!line) continue;
      const parts = line.split(':');
      if (parts.length < 7) continue;
      const [name, _pw, uidText, _gid, _gecos, homeDir] = parts;
      const parsedUid = Number.parseInt(uidText, 10);
      const matchesUser = username && name === username;
      const matchesUid = uid != null && Number.isFinite(parsedUid) && parsedUid === uid;
      if (!matchesUser && !matchesUid) continue;
      const candidate = String(homeDir ?? '').trim();
      return candidate.startsWith('/') ? candidate : null;
    }
    return null;
  };

  if (process.platform === 'linux') {
    try {
      const candidateKey = sudoUser || (Number.isFinite(sudoUid) ? String(sudoUid) : '');
      if (candidateKey) {
        const result = spawnSync('getent', ['passwd', candidateKey], {
          stdio: ['ignore', 'pipe', 'pipe'],
          encoding: 'utf8',
          env: process.env,
        });
        if ((result.status ?? 1) === 0) {
          const homeDir = parsePasswdHomeDir(
            String(result.stdout ?? ''),
            sudoUser || undefined,
            Number.isFinite(sudoUid) ? sudoUid : undefined,
          );
          if (homeDir) return homeDir;
        }
      }
    } catch {
      // Fall back to /etc/passwd below.
    }
  }

  try {
    const homeDir = parsePasswdHomeDir(
      String(readFileSync('/etc/passwd', 'utf8')),
      sudoUser || undefined,
      Number.isFinite(sudoUid) ? sudoUid : undefined,
    );
    if (homeDir) return homeDir;
  } catch {
    // Ignore.
  }

  return null;
}
