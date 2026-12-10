import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { configuration } from '../../configuration';
import { resolveHappyHomeDirFromEnvironment } from '@happier-dev/cli-common/agents';

type RuntimeInstallableUpdateState = Readonly<{
  lastCheckAtMsByInstallableKey: Record<string, number>;
}>;

function runtimeInstallableUpdateStatePath(env?: NodeJS.ProcessEnv): string {
  return join(env ? resolveHappyHomeDirFromEnvironment(env) : configuration.happyHomeDir, 'installables', 'runtime-auto-update-state.json');
}

async function readRuntimeInstallableUpdateState(env?: NodeJS.ProcessEnv): Promise<RuntimeInstallableUpdateState> {
  try {
    const raw = await readFile(runtimeInstallableUpdateStatePath(env), 'utf8');
    const parsed = JSON.parse(raw) as { lastCheckAtMsByInstallableKey?: Record<string, unknown> };
    const rawMap = parsed?.lastCheckAtMsByInstallableKey;
    if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) {
      return { lastCheckAtMsByInstallableKey: {} };
    }

    const lastCheckAtMsByInstallableKey = Object.fromEntries(
      Object.entries(rawMap).flatMap(([key, value]) =>
        typeof value === 'number' && Number.isFinite(value) ? [[key, Math.floor(value)]] : [],
      ),
    );
    return { lastCheckAtMsByInstallableKey };
  } catch {
    return { lastCheckAtMsByInstallableKey: {} };
  }
}

async function writeRuntimeInstallableUpdateState(next: RuntimeInstallableUpdateState): Promise<void> {
  const path = runtimeInstallableUpdateStatePath();
  const dir = dirname(path);
  const tempPath = `${path}.tmp-${process.pid}-${randomUUID()}`;
  await mkdir(dir, { recursive: true });
  try {
    await writeFile(tempPath, JSON.stringify(next), 'utf8');
    await rename(tempPath, path);
  } finally {
    await unlink(tempPath).catch(() => {});
  }
}

export async function readRuntimeInstallableLastCheckAtMs(installableKey: string, env?: NodeJS.ProcessEnv): Promise<number | null> {
  const state = await readRuntimeInstallableUpdateState(env);
  const value = state.lastCheckAtMsByInstallableKey[installableKey];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export async function writeRuntimeInstallableLastCheckAtMs(
  installableKey: string,
  lastCheckAtMs: number,
): Promise<void> {
  const normalizedAtMs = Math.floor(lastCheckAtMs);
  const state = await readRuntimeInstallableUpdateState();
  if (state.lastCheckAtMsByInstallableKey[installableKey] === normalizedAtMs) {
    return;
  }
  await writeRuntimeInstallableUpdateState({
    lastCheckAtMsByInstallableKey: {
      ...state.lastCheckAtMsByInstallableKey,
      [installableKey]: normalizedAtMs,
    },
  });
}
