import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { withJsonOwnerFileLock } from '../proc/jsonOwnerFileLock.mjs';
import { parseDotenv } from './dotenv.mjs';

function envFileLockPath(envPath) {
  return `${envPath}.owner.lock`;
}

async function withEnvFileLock(envPath, fn) {
  return await withJsonOwnerFileLock(fn, {
    lockPath: envFileLockPath(envPath),
    timeoutMs: 30_000,
    pollIntervalMs: 50,
    staleAfterMs: 60_000,
    errorLabel: 'stack env file update',
  });
}

export async function ensureEnvFileUpdated({ envPath, updates, mode }) {
  if (!updates.length) {
    return;
  }
  const current = await readText(envPath);
  if (envContentsEqual(current, applyEnvUpdates(current, updates))) {
    return;
  }
  await withEnvFileLock(envPath, async () => {
    await mkdir(dirname(envPath), { recursive: true });
    const existing = await readText(envPath);
    const next = applyEnvUpdates(existing, updates);
    await writeFileIfChanged(existing, next, envPath, mode);
  });
}

export async function ensureEnvFileMutated({ envPath, updates = [], removeKeys = [], retainKeys = null }) {
  const keys = Array.from(new Set(removeKeys.map((key) => String(key).trim()).filter(Boolean)));
  const normalize = key => process.platform === 'win32' ? key.toUpperCase() : key;
  const retained = retainKeys === null ? null : new Set([...retainKeys, ...updates.map(({ key }) => key)].map(normalize));
  const prune = content => {
    const removed = retained === null ? keys
      : [...keys, ...[...parseDotenv(content).keys()].filter(key => !retained.has(normalize(key)))];
    return removed.length ? pruneEnvKeys(content, removed) : content;
  };
  if (!updates.length && !keys.length && retained === null) return;
  const current = await readText(envPath);
  const currentPruned = prune(current);
  const currentNext = updates.length ? applyEnvUpdates(currentPruned, updates) : currentPruned;
  if (envContentsEqual(current, currentNext)) {
    return;
  }
  await withEnvFileLock(envPath, async () => {
    await mkdir(dirname(envPath), { recursive: true });
    const existing = await readText(envPath);
    const pruned = prune(existing);
    const next = updates.length ? applyEnvUpdates(pruned, updates) : pruned;
    await writeFileIfChanged(existing, next, envPath);
  });
}

export async function ensureEnvFilePruned({ envPath, removeKeys }) {
  const keys = Array.from(new Set((removeKeys ?? []).map((k) => String(k).trim()).filter(Boolean)));
  if (!keys.length) {
    return;
  }
  const current = await readText(envPath);
  if (envContentsEqual(current, pruneEnvKeys(current, keys))) {
    return;
  }
  await withEnvFileLock(envPath, async () => {
    await mkdir(dirname(envPath), { recursive: true });
    const existing = await readText(envPath);
    const next = pruneEnvKeys(existing, keys);
    await writeFileIfChanged(existing, next, envPath);
  });
}

export async function createEnvFileExclusive({ envPath, content }) {
  return await withEnvFileLock(envPath, async () => {
    await mkdir(dirname(envPath), { recursive: true });
    try {
      await writeFile(envPath, normalizeNextEnvContent(content), { encoding: 'utf-8', flag: 'wx', mode: 0o600 });
      return true;
    } catch (error) {
      if (error?.code === 'EEXIST') return false;
      throw error;
    }
  });
}

async function readText(path) {
  try {
    return await readFile(path, 'utf-8');
  } catch (error) {
    if (error?.code === 'ENOENT') return '';
    throw error;
  }
}

function applyEnvUpdates(existing, updates) {
  const lines = existing ? existing.split('\n') : [];
  const next = [...lines];

  const upsert = (key, value) => {
    const line = `${key}=${value}`;
    const idx = next.findIndex((l) => l.trim().startsWith(`${key}=`));
    if (idx >= 0) {
      next[idx] = line;
    } else {
      if (next.length && next[next.length - 1].trim() !== '') {
        next.push('');
      }
      next.push(line);
    }
  };

  for (const { key, value } of updates) {
    upsert(key, value);
  }

  return next.join('\n');
}

function pruneEnvKeys(existing, removeKeys) {
  const keys = new Set(removeKeys);
  const lines = (existing ?? '').split('\n');
  const kept = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      kept.push(line);
      continue;
    }
    // Remove any "KEY=..." line for keys in removeKeys.
    const eq = trimmed.indexOf('=');
    if (eq <= 0) {
      kept.push(line);
      continue;
    }
    const key = trimmed.slice(0, eq).trim();
    if (keys.has(key)) {
      continue;
    }
    kept.push(line);
  }
  return kept.join('\n');
}

async function writeFileIfChanged(existingContent, nextContent, path, mode) {
  if (envContentsEqual(existingContent, nextContent)) {
    return;
  }
  const normalizedNext = normalizeNextEnvContent(nextContent);
  if (mode == null) {
    try {
      mode = (await stat(path)).mode & 0o777;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  const tmp = join(dirname(path), `.tmp.${Date.now()}.${Math.random().toString(16).slice(2)}.env`);
  await writeFile(tmp, normalizedNext, {
    encoding: 'utf-8',
    ...(mode == null ? {} : { mode }),
  });
  await rename(tmp, path);
}

function normalizeExistingEnvContent(content) {
  const value = String(content ?? '');
  return value.endsWith('\n') ? value : value + (value ? '\n' : '');
}

function normalizeNextEnvContent(content) {
  const value = String(content ?? '');
  return value.endsWith('\n') ? value : `${value}\n`;
}

function envContentsEqual(existingContent, nextContent) {
  return normalizeExistingEnvContent(existingContent) === normalizeNextEnvContent(nextContent);
}
