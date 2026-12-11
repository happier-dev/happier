import { Buffer } from 'node:buffer';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

import type { AccountScopedCryptoMaterial } from '@happier-dev/protocol';

export type CliAccessKey =
  | Readonly<{
      token: string;
      secret: string;
    }>
  | Readonly<{
      token: string;
      encryption: Readonly<{
        publicKey: string;
        machineKey: string;
        contentRoot?: string;
      }>;
    }>;

export function accountScopedCryptoMaterialFromCliAccessKey(
  accessKey: CliAccessKey,
): AccountScopedCryptoMaterial {
  return 'secret' in accessKey
    ? { type: 'legacy', secret: Uint8Array.from(Buffer.from(accessKey.secret, 'base64')) }
    : {
        type: 'dataKey',
        machineKey: Uint8Array.from(Buffer.from(accessKey.encryption.machineKey, 'base64')),
      };
}

function parseAccessKey(raw: string): CliAccessKey | null {
  try {
    const parsed = JSON.parse(raw) as {
      token?: unknown;
      secret?: unknown;
      encryption?: unknown;
    } | null;
    const token = typeof parsed?.token === 'string' ? parsed.token.trim() : '';
    if (!token) return null;

    const secret = typeof parsed?.secret === 'string' ? parsed.secret.trim() : '';
    if (secret) return { token, secret };

    if (parsed?.encryption && typeof parsed.encryption === 'object') {
      const enc = parsed.encryption as Record<string, unknown>;
      const publicKey = typeof enc.publicKey === 'string' ? enc.publicKey.trim() : '';
      const machineKey = typeof enc.machineKey === 'string' ? enc.machineKey.trim() : '';
      const contentRoot = typeof enc.contentRoot === 'string' ? enc.contentRoot : undefined;
      if (publicKey && machineKey) {
        return { token, encryption: { publicKey, machineKey, ...(contentRoot ? { contentRoot } : {}) } };
      }
    }

    return null;
  } catch {
    return null;
  }
}

async function readAccessKeyFromPath(path: string): Promise<CliAccessKey | null> {
  try {
    const raw = await readFile(path, 'utf8');
    return parseAccessKey(raw);
  } catch {
    return null;
  }
}

/** Reads only the credentials owned by one already-selected server profile. */
export async function readCliAccessKeyForServerId(
  happierHomeDir: string,
  serverId: string,
): Promise<CliAccessKey | null> {
  const normalizedServerId = serverId.trim();
  if (!normalizedServerId || normalizedServerId.includes('/') || normalizedServerId.includes('\\')) return null;
  return await readAccessKeyFromPath(perServerAccessKeyPath(happierHomeDir, normalizedServerId));
}

async function resolveActiveServerIdFromSettings(happyHomeDir: string): Promise<string | null> {
  try {
    const raw = await readFile(join(happyHomeDir, 'settings.json'), 'utf8');
    const parsed = JSON.parse(raw) as { schemaVersion?: number; activeServerId?: unknown } | null;
    if (!parsed || typeof parsed.schemaVersion !== 'number') return null;
    if (parsed.schemaVersion < 5) return null;
    if (typeof parsed.activeServerId !== 'string' || !parsed.activeServerId) return null;
    return parsed.activeServerId;
  } catch {
    return null;
  }
}

function perServerAccessKeyPath(happyHomeDir: string, serverId: string): string {
  return join(happyHomeDir, 'servers', serverId, 'access.key');
}

async function listPerServerAccessKeyCandidates(happyHomeDir: string): Promise<Array<{ path: string; mtimeMs: number }>> {
  const serversDir = join(happyHomeDir, 'servers');
  try {
    const entries = await readdir(serversDir, { withFileTypes: true });
    const candidates: Array<{ path: string; mtimeMs: number }> = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const candidatePath = join(serversDir, entry.name, 'access.key');
      try {
        const s = await stat(candidatePath);
        candidates.push({ path: candidatePath, mtimeMs: s.mtimeMs });
      } catch {
        // ignore missing / unreadable
      }
    }
    return candidates;
  } catch {
    return [];
  }
}

export async function readCliAccessKey(happyHomeDir: string): Promise<CliAccessKey | null> {
  const activeServerId = await resolveActiveServerIdFromSettings(happyHomeDir);
  const candidates: string[] = [];
  if (activeServerId) candidates.push(perServerAccessKeyPath(happyHomeDir, activeServerId));
  candidates.push(join(happyHomeDir, 'access.key'));

  for (const candidate of candidates) {
    const key = await readAccessKeyFromPath(candidate);
    if (key) return key;
  }

  // Fallback: find the newest per-server access key (settings.json may be stale/mismatched during e2e).
  const perServerKeys = await listPerServerAccessKeyCandidates(happyHomeDir);
  if (perServerKeys.length === 0) return null;
  perServerKeys.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const candidate of perServerKeys) {
    const key = await readAccessKeyFromPath(candidate.path);
    if (key) return key;
  }

  return null;
}
