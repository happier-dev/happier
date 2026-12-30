import { chmod, lstat, mkdir, readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { dirname, join } from 'node:path';

import { ProviderRuntimeStateFileV1Schema, createEmptyProviderRuntimeStateFileV1, normalizeProviderRuntimeStateFileForStartupV1, parseProviderRuntimeStateFileV1 } from '@happier-dev/protocol/providers/runtimeState/v1';
import type { ProviderConnectionId } from '@happier-dev/protocol/providers/ids';
import { ProviderMachineIdSchema } from '@happier-dev/protocol/providers/ids';
import type { ProviderRuntimeStateFileV1, ProviderRuntimeStateParseFailureReasonV1, ProviderEndpointRuntimeStateRecordV1 } from '@happier-dev/protocol';

import { withJsonOwnerFileLock } from '@/utils/fs/jsonOwnerFileLock';
import { writeJsonAtomic as canonicalWriteJsonAtomic } from '@/utils/fs/writeJsonAtomic';

import { serializeProviderRuntimeStateRecordKey } from './keys';

export type ProviderRuntimeStateStoreDiagnostic = Readonly<{
  code: 'provider_runtime_state_invalid';
  reason: ProviderRuntimeStateParseFailureReasonV1;
}>;

export type ProviderRuntimeStateStore = Readonly<{
  path: string;
  read(): Promise<ProviderRuntimeStateFileV1>;
  update(
    transform: (current: ProviderRuntimeStateFileV1) => ProviderRuntimeStateFileV1 | Promise<ProviderRuntimeStateFileV1>,
    /** Return the committed records for this source when the caller only presents this connection. */
    observationConnectionId?: ProviderConnectionId,
  ): Promise<ProviderRuntimeStateFileV1>;
  /**
   * Publishes the process-local endpoint activity overlay without rewriting
   * the durable catalog file. `refreshDurable` is reserved for retirement:
   * it merges a concurrently committed endpoint verdict before clearing this
   * process's transient activity, but still performs no durable write.
   */
  updateTransientEndpointHealth(
    transform: (
      current: readonly ProviderEndpointRuntimeStateRecordV1[],
    ) => readonly ProviderEndpointRuntimeStateRecordV1[] | Promise<readonly ProviderEndpointRuntimeStateRecordV1[]>,
    options?: Readonly<{ refreshDurable?: boolean }>,
  ): Promise<void>;
}>;

export function resolveProviderRuntimeStatePath(happyHomeDir: string): string {
  if (!happyHomeDir || happyHomeDir.trim() !== happyHomeDir) {
    throw new TypeError('Happier home directory must be a canonical non-empty path');
  }
  return join(happyHomeDir, 'providers', 'runtime-state-v1.json');
}

async function ensurePrivateParent(path: string): Promise<void> {
  const parent = dirname(path);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const metadata = await lstat(parent);
  if (metadata.isSymbolicLink()) {
    throw new Error('Provider runtime-state directory must not be a symbolic link');
  }
  if (!metadata.isDirectory()) {
    throw new Error('Provider runtime-state parent must be a directory');
  }
  if (process.platform !== 'win32') await chmod(parent, 0o700);
}

function cloneState(state: ProviderRuntimeStateFileV1): ProviderRuntimeStateFileV1 {
  return structuredClone(state);
}

/**
 * Endpoint `activity` is the only runtime-state field the durable file never
 * carries: `normalizeProviderRuntimeStateFileForStartupV1` writes every record
 * as `idle`, and the probing process keeps `checking` in memory to know which
 * transient record is still its own. Re-reading the file for a cross-process
 * merge must therefore restore this process's live activity over the records it
 * still holds; everything else comes from the file.
 */
function withLiveEndpointActivity(
  durable: ProviderRuntimeStateFileV1,
  live: ProviderRuntimeStateFileV1,
): ProviderRuntimeStateFileV1 {
  const liveByKey = new Map(live.endpointHealth.map((record) => [
    serializeProviderRuntimeStateRecordKey('endpointHealth', record),
    record,
  ] as const));
  const durableKeys = new Set(durable.endpointHealth.map((record) =>
    serializeProviderRuntimeStateRecordKey('endpointHealth', record)));
  return {
    ...durable,
    endpointHealth: [
      ...durable.endpointHealth.map((record) => {
        const liveRecord = liveByKey.get(
          serializeProviderRuntimeStateRecordKey('endpointHealth', record),
        );
        const activity = liveRecord?.state.activity;
        return activity === undefined || activity === record.state.activity
          ? record
          : { ...record, state: { ...record.state, activity } };
      }),
      // A newly admitted probe has no durable endpoint row yet. Preserve that
      // exact process-local overlay across unrelated locked commits while
      // still excluding it from the file written by commitUnlocked().
      ...live.endpointHealth.filter((record) =>
        record.state.activity === 'checking'
        && !durableKeys.has(
          serializeProviderRuntimeStateRecordKey('endpointHealth', record),
        )),
    ],
  };
}

export function createProviderRuntimeStateStore(input: Readonly<{
  happyHomeDir: string;
  machineId: string;
  onDiagnostic?: (diagnostic: ProviderRuntimeStateStoreDiagnostic) => void;
  writeJsonAtomic?: (path: string, value: unknown) => Promise<void>;
}>): ProviderRuntimeStateStore {
  const machineId = ProviderMachineIdSchema.parse(input.machineId);
  const path = resolveProviderRuntimeStatePath(input.happyHomeDir);
  const writeJsonAtomic = input.writeJsonAtomic ?? canonicalWriteJsonAtomic;
  let memory: ProviderRuntimeStateFileV1 | undefined;
  let durableMemory: ProviderRuntimeStateFileV1 | undefined;
  let durableVersion: string | undefined;
  let durableDiskClean = false;
  let tail: Promise<void> = Promise.resolve();

  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = tail.then(operation, operation);
    tail = result.then(() => undefined, () => undefined);
    return result;
  }

  /**
   * The daemon and a standalone CLI each hold their own store over this one
   * file, so in-process serialization alone would let a whole-file write
   * overwrite records the other process persisted. Mutations run under the
   * canonical owner-file lock and check the file identity inside it. A
   * changed identity reloads the durable records before merging local activity.
   */
  async function mutateLocked<T>(mutation: (current: ProviderRuntimeStateFileV1) => Promise<T>): Promise<T> {
    await ensurePrivateParent(path);
    return await withJsonOwnerFileLock({
      lockPath: `${path}.lock`,
      timeoutMs: 10_000,
      staleAfterMs: 30_000,
      errorCode: 'provider_runtime_state_lock_timeout',
    }, async () => {
      const live = memory;
      const version = await readDurableVersion();
      const durable = durableMemory && version !== undefined && version === durableVersion
        ? durableMemory
        : await readDurableState();
      durableMemory = durable;
      memory = live ? withLiveEndpointActivity(durable, live) : durable;
      durableVersion = version;
      return await mutation(memory);
    });
  }

  async function readDurableVersion(): Promise<string | undefined> {
    try {
      const file = await lstat(path, { bigint: true });
      if (!file.isFile()) return undefined;
      // Canonical writers replace the file atomically. Timestamps also
      // invalidate the snapshot when an operator edits the file in place.
      return `${file.dev}:${file.ino}:${file.mtimeNs}:${file.ctimeNs}:${file.size}:${file.mode & 0o777n}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
      throw error;
    }
  }

  function diagnostic(reason: ProviderRuntimeStateParseFailureReasonV1): void {
    try {
      input.onDiagnostic?.({ code: 'provider_runtime_state_invalid', reason });
    } catch {
      // Cache recovery remains authoritative; an observer cannot turn a
      // refetchable local-cache diagnostic into a daemon-start failure.
    }
  }

  async function readDurableState(): Promise<ProviderRuntimeStateFileV1> {
    let bytes: Buffer;
    try {
      bytes = await readFile(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      durableDiskClean = false;
      return createEmptyProviderRuntimeStateFileV1(machineId);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(bytes.toString('utf8')) as unknown;
    } catch {
      durableDiskClean = false;
      diagnostic('malformed');
      return createEmptyProviderRuntimeStateFileV1(machineId);
    }
    const parsed = parseProviderRuntimeStateFileV1(raw, {
      expectedMachineId: machineId,
    });
    if (!parsed.ok) {
      durableDiskClean = false;
      diagnostic(parsed.diagnostic.reason);
      return parsed.state;
    }
    durableDiskClean = true;
    return normalizeProviderRuntimeStateFileForStartupV1(parsed.state);
  }

  async function commitUnlocked(
    candidate: ProviderRuntimeStateFileV1,
  ): Promise<ProviderRuntimeStateFileV1> {
    if (candidate.machineId !== machineId) {
      throw new TypeError('Provider runtime-state mutation cannot change the store machine envelope');
    }
    const parsed = ProviderRuntimeStateFileV1Schema.parse(candidate);
    const durable = normalizeProviderRuntimeStateFileForStartupV1(parsed);
    if (
      durableDiskClean
      && durableVersion !== undefined
      && durableVersion !== 'missing'
      && durableMemory !== undefined
      && isDeepStrictEqual(durable, durableMemory)
      && (process.platform === 'win32' || durableVersion.endsWith(`:${0o600}`))
    ) {
      memory = parsed;
      return memory;
    }
    await writeJsonAtomic(path, durable);
    if (process.platform !== 'win32') await chmod(path, 0o600).catch(() => {});
    durableDiskClean = true;
    memory = parsed;
    durableMemory = durable;
    // The durable write already succeeded. An unavailable stat leaves the
    // next read on the ordinary refresh path.
    durableVersion = await readDurableVersion().catch(() => undefined);
    return memory;
  }

  return {
    path,
    read: () => enqueue(async () => {
      if (memory && durableVersion !== undefined) {
        const parent = await lstat(dirname(path)).catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return undefined;
          throw error;
        });
        if (parent?.isDirectory() && (process.platform === 'win32' || (parent.mode & 0o777) === 0o700)
          && await readDurableVersion() === durableVersion) {
          return cloneState(memory);
        }
      }
      return await mutateLocked(async (current) => cloneState(current));
    }),
    updateTransientEndpointHealth: (transform, options = {}) => enqueue(async () => {
      const apply = async (): Promise<void> => {
        const durable = durableMemory ??= await readDurableState();
        const current = memory ?? durable;
        const endpointHealth = ProviderRuntimeStateFileV1Schema.shape.endpointHealth.parse(
          await transform(structuredClone(current.endpointHealth)),
        );
        // Publish only local activity over the unchanged durable observation.
        memory = withLiveEndpointActivity(durable, { ...current, endpointHealth });
      };
      if (options.refreshDurable) {
        await mutateLocked(apply);
        return;
      }
      await apply();
    }),
    update: (transform, observationConnectionId) => enqueue(async () => await mutateLocked(async (current) => {
      const candidate = await transform(cloneState(current));
      const committed = await commitUnlocked(candidate);
      return cloneState(observationConnectionId === undefined ? committed : {
        ...committed,
        endpointHealth: committed.endpointHealth.filter(row => row.key.connectionId === observationConnectionId),
        catalogs: committed.catalogs.filter(row => row.key.connectionId === observationConnectionId),
        modelLoadStates: committed.modelLoadStates.filter(row => row.key.connectionId === observationConnectionId),
      });
    })),
  };
}
