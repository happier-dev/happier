import { chmod, mkdir, mkdtemp, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  ProviderEndpointRuntimeStateRecordV1Schema,
  ProviderModelLoadRuntimeStateRecordV1Schema,
  ProviderRuntimeStateFileV1Schema,
  type ProviderRuntimeStateFileV1,
} from '@happier-dev/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { writeJsonAtomic } from '@/utils/fs/writeJsonAtomic';

import {
  createProviderRuntimeStateStore,
  resolveProviderRuntimeStatePath,
} from './store';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, readFile: vi.fn(actual.readFile) };
});

const tempDirs: string[] = [];

async function tempHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'happier-provider-runtime-state-'));
  tempDirs.push(home);
  return home;
}

afterEach(async () => {
  const { rm } = await import('node:fs/promises');
  await Promise.all(tempDirs.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

const endpointRecord = (id: string, lastAccessedAt: number, activity: 'idle' | 'checking' = 'idle') => ProviderEndpointRuntimeStateRecordV1Schema.parse({
  key: {
    machineId: 'machine_a', connectionId: 'pc_a', endpointTemplateId: id,
    endpointFingerprint: `endpoint-observation:v1:${id}`,
    observationAuthorizationFingerprint: 'observation-authorization:v1:a',
  },
  state: { status: 'available' as const, activity, observedAt: 1 },
  lastAccessedAt,
});

function fileWithEndpoint(record = endpointRecord('responses', 1)): ProviderRuntimeStateFileV1 {
  return ProviderRuntimeStateFileV1Schema.parse({
    v: 1, machineId: 'machine_a', endpointHealth: [record], catalogs: [],
    modelLoadStates: [],
  });
}

describe('provider runtime-state store', () => {
  it('retains observations beyond the former endpoint cap across an independent store reopen', async () => {
    const happyHomeDir = await tempHome();
    const store = createProviderRuntimeStateStore({ happyHomeDir, machineId: 'machine_a' });
    const endpointHealth = Array.from({ length: 8_193 }, (_unused, index) =>
      endpointRecord(`endpoint-${index}`, index + 1));
    const written = await store.update((state) => ({ ...state, endpointHealth }));
    expect(written.endpointHealth).toHaveLength(endpointHealth.length);
    const reopened = createProviderRuntimeStateStore({ happyHomeDir, machineId: 'machine_a' });
    expect((await reopened.read()).endpointHealth).toEqual(endpointHealth);
  });

  it('reads another store’s committed changes and deletions while retaining its own transient activity', async () => {
    const happyHomeDir = await tempHome();
    const reader = createProviderRuntimeStateStore({ happyHomeDir, machineId: 'machine_a' });
    const writer = createProviderRuntimeStateStore({ happyHomeDir, machineId: 'machine_a' });
    await reader.read();
    await writer.update(() => fileWithEndpoint());
    await expect(reader.read()).resolves.toEqual(fileWithEndpoint());
    const settledReadStart = vi.mocked(readFile).mock.calls.length;
    await expect(reader.read()).resolves.toEqual(fileWithEndpoint());
    await expect(reader.read()).resolves.toEqual(fileWithEndpoint());
    expect(vi.mocked(readFile).mock.calls.slice(settledReadStart)
      .filter(([path]) => path === reader.path)).toHaveLength(0);
    await reader.updateTransientEndpointHealth((records) => records.map((record) => ({
      ...record, lastAccessedAt: 99, state: { ...record.state, activity: 'checking' as const },
    })));
    const checkingReadStart = vi.mocked(readFile).mock.calls.length;
    await expect(reader.read()).resolves.toEqual(fileWithEndpoint(endpointRecord('responses', 1, 'checking')));
    expect(vi.mocked(readFile).mock.calls.slice(checkingReadStart)
      .filter(([path]) => path === reader.path)).toHaveLength(0);
    const changed = fileWithEndpoint({
      ...endpointRecord('responses', 2), state: { status: 'available', activity: 'idle', observedAt: 2 },
    });
    await writer.update(() => changed);
    await expect(reader.read()).resolves.toEqual({
      ...changed, endpointHealth: [{ ...changed.endpointHealth[0], state: {
        ...changed.endpointHealth[0]!.state, activity: 'checking',
      } }],
    });
    const retirementReadStart = vi.mocked(readFile).mock.calls.length;
    await reader.updateTransientEndpointHealth((records) => records.map((record) => ({
      ...record, state: { ...record.state, activity: 'idle' as const },
    })), { refreshDurable: true });
    await expect(reader.read()).resolves.toEqual(changed);
    expect(vi.mocked(readFile).mock.calls.slice(retirementReadStart)
      .filter(([path]) => path === reader.path)).toHaveLength(0);
    await writer.update((state) => ({ ...state, endpointHealth: [] }));
    await expect(reader.read()).resolves.toMatchObject({ endpointHealth: [] });
  });

  it('uses the fixed private path, creates missing state, and persists mode 0600', async () => {
    const happyHomeDir = await tempHome();
    const diagnostics: unknown[] = [];
    const store = createProviderRuntimeStateStore({
      happyHomeDir, machineId: 'machine_a', onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    });
    await expect(store.read()).resolves.toEqual({
      v: 1, machineId: 'machine_a', endpointHealth: [], catalogs: [],
      modelLoadStates: [],
    });
    await store.update(() => fileWithEndpoint());
    expect(store.path).toBe(join(happyHomeDir, 'providers', 'runtime-state-v1.json'));
    expect(resolveProviderRuntimeStatePath(happyHomeDir)).toBe(store.path);
    const persisted = JSON.parse(await readFile(store.path, 'utf8'));
    expect(persisted).toEqual(fileWithEndpoint());
    if (process.platform !== 'win32') {
      expect((await stat(join(happyHomeDir, 'providers'))).mode & 0o077).toBe(0);
      expect((await stat(store.path)).mode & 0o777).toBe(0o600);
    }
    expect(diagnostics).toEqual([]);
  });

  it.each([
    ['empty file', '', 'malformed'],
    ['malformed JSON', '{', 'malformed'],
    ['future schema', JSON.stringify({ ...fileWithEndpoint(), v: 2 }), 'future_version'],
    ['cross-machine state', JSON.stringify({ ...fileWithEndpoint(), machineId: 'machine_b' }), 'machine_mismatch'],
    ['semantic duplicates', JSON.stringify({
      ...fileWithEndpoint(), endpointHealth: [endpointRecord('responses', 1), endpointRecord('responses', 2)],
    }), 'duplicate_key'],
  ])('loads %s as diagnostic empty state that a later valid write replaces', async (_label, raw, reason) => {
    const happyHomeDir = await tempHome();
    const path = resolveProviderRuntimeStatePath(happyHomeDir);
    await mkdir(join(happyHomeDir, 'providers'), { recursive: true });
    await writeFile(path, raw, 'utf8');
    const diagnostics: Array<{ reason: string }> = [];
    const store = createProviderRuntimeStateStore({
      happyHomeDir, machineId: 'machine_a',
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    });
    await expect(store.read()).resolves.toMatchObject({ endpointHealth: [] });
    expect(diagnostics).toEqual([expect.objectContaining({ reason })]);
    await store.update(() => fileWithEndpoint());
    await expect(store.read()).resolves.toEqual(fileWithEndpoint());
  });

  it('keeps invalid-cache recovery authoritative when a diagnostic observer throws', async () => {
    const happyHomeDir = await tempHome();
    const path = resolveProviderRuntimeStatePath(happyHomeDir);
    await mkdir(join(happyHomeDir, 'providers'), { recursive: true });
    await writeFile(path, '{', 'utf8');
    const store = createProviderRuntimeStateStore({
      happyHomeDir,
      machineId: 'machine_a',
      onDiagnostic: () => {
        throw new Error('observer failed');
      },
    });

    await expect(store.read()).resolves.toEqual({
      v: 1,
      machineId: 'machine_a',
      endpointHealth: [],
      catalogs: [],
      modelLoadStates: [],
    });
  });

  it('reads valid observations beyond the former encoded file cutoff', async () => {
    const happyHomeDir = await tempHome();
    const path = resolveProviderRuntimeStatePath(happyHomeDir);
    await mkdir(join(happyHomeDir, 'providers'), { recursive: true });
    await writeFile(path, JSON.stringify(fileWithEndpoint()) + ' '.repeat(64 * 1024 * 1024), 'utf8');
    const diagnostics: Array<{ reason: string }> = [];
    const store = createProviderRuntimeStateStore({
      happyHomeDir, machineId: 'machine_a',
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    });
    await expect(store.read()).resolves.toEqual(fileWithEndpoint());
    expect(diagnostics).toEqual([]);
  });

  it('reports malformed rows honestly even beyond the former endpoint count', async () => {
    const happyHomeDir = await tempHome();
    const path = resolveProviderRuntimeStatePath(happyHomeDir);
    await mkdir(join(happyHomeDir, 'providers'), { recursive: true });
    await writeFile(path, JSON.stringify({
      v: 1,
      machineId: 'machine_a',
      endpointHealth: Array.from(
        { length: 8_193 },
        () => ({ malformed: true }),
      ),
      catalogs: [],
      modelLoadStates: [],
    }), 'utf8');
    const diagnostics: Array<{ reason: string }> = [];
    const store = createProviderRuntimeStateStore({
      happyHomeDir, machineId: 'machine_a',
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    });
    await expect(store.read()).resolves.toMatchObject({ endpointHealth: [] });
    expect(diagnostics).toEqual([expect.objectContaining({ reason: 'malformed' })]);
  });

  it('resets checking activity on restart without discarding settled health', async () => {
    const happyHomeDir = await tempHome();
    const path = resolveProviderRuntimeStatePath(happyHomeDir);
    await mkdir(join(happyHomeDir, 'providers'), { recursive: true });
    await writeFile(path, JSON.stringify(fileWithEndpoint(endpointRecord('responses', 1, 'checking'))), 'utf8');
    const store = createProviderRuntimeStateStore({ happyHomeDir, machineId: 'machine_a' });
    await expect(store.read()).resolves.toMatchObject({
      endpointHealth: [{ state: { status: 'available', activity: 'idle', observedAt: 1 } }],
    });
  });

  it('keeps checking activity live in memory but never persists it', async () => {
    const happyHomeDir = await tempHome();
    const store = createProviderRuntimeStateStore({ happyHomeDir, machineId: 'machine_a' });
    const checking = fileWithEndpoint(endpointRecord('responses', 1, 'checking'));
    await expect(store.update(() => checking)).resolves.toEqual(checking);
    await expect(store.read()).resolves.toEqual(checking);
    const persisted = ProviderRuntimeStateFileV1Schema.parse(JSON.parse(await readFile(store.path, 'utf8')));
    expect(persisted.endpointHealth[0]?.state.activity).toBe('idle');
    expect(persisted.endpointHealth[0]?.state).toMatchObject({ status: 'available', observedAt: 1 });
  });

  it('publishes transient activity without taking the durable write path', async () => {
    const happyHomeDir = await tempHome();
    const writeJsonAtomicSpy = vi.fn(writeJsonAtomic);
    const store = createProviderRuntimeStateStore({
      happyHomeDir,
      machineId: 'machine_a',
      writeJsonAtomic: writeJsonAtomicSpy,
    });
    const checking = fileWithEndpoint(endpointRecord('responses', 1, 'checking'));

    await expect(store.updateTransientEndpointHealth(
      () => checking.endpointHealth,
    )).resolves.toBeUndefined();
    await expect(store.read()).resolves.toEqual(checking);
    expect(writeJsonAtomicSpy).not.toHaveBeenCalled();
    await expect(readFile(store.path, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

    await store.update((state) => ({
      ...state,
      endpointHealth: state.endpointHealth.map((record) => ({
        ...record,
        state: { ...record.state, activity: 'idle' as const },
      })),
    }));
    expect(writeJsonAtomicSpy).toHaveBeenCalledOnce();
  });

  it('keeps its own live checking activity across a mutation that merges another process store', async () => {
    const happyHomeDir = await tempHome();
    const probingStore = createProviderRuntimeStateStore({ happyHomeDir, machineId: 'machine_a' });
    const otherStore = createProviderRuntimeStateStore({ happyHomeDir, machineId: 'machine_a' });
    await probingStore.updateTransientEndpointHealth(() => [
      endpointRecord('responses', 1, 'checking'),
    ]);
    await otherStore.update((state) => ({
      ...state,
      endpointHealth: [...state.endpointHealth, endpointRecord('completions', 2)],
    }));

    // The probing store must still see its own transient activity, which the
    // durable file deliberately never carries, or it can no longer retire the
    // record it created.
    const observedByTransform: Array<'idle' | 'checking'> = [];
    await probingStore.update((state) => {
      for (const record of state.endpointHealth) observedByTransform.push(record.state.activity);
      return {
        ...state,
        endpointHealth: state.endpointHealth.filter((record) =>
          record.state.activity !== 'checking'),
      };
    });

    expect(observedByTransform.sort()).toEqual(['checking', 'idle']);
    const persisted = await createProviderRuntimeStateStore({ happyHomeDir, machineId: 'machine_a' }).read();
    expect(persisted.endpointHealth.map((record) => record.key.endpointTemplateId))
      .toEqual(['completions']);
  });

  it('serializes concurrent mutations without losing either update', async () => {
    const happyHomeDir = await tempHome();
    const store = createProviderRuntimeStateStore({ happyHomeDir, machineId: 'machine_a' });
    await Promise.all([
      store.update(async (state) => {
        await new Promise((resolve) => setTimeout(resolve, 25));
        return { ...state, endpointHealth: [...state.endpointHealth, endpointRecord('a', 1)] };
      }),
      store.update((state) => ({
        ...state, endpointHealth: [...state.endpointHealth, endpointRecord('b', 2)],
      })),
    ]);
    expect((await store.read()).endpointHealth.map((record) => record.key.endpointTemplateId))
      .toEqual(['a', 'b']);
  });

  it('rejects an in-memory mutation that changes the store machine envelope', async () => {
    const happyHomeDir = await tempHome();
    const store = createProviderRuntimeStateStore({ happyHomeDir, machineId: 'machine_a' });
    await expect(store.update((state) => ({ ...state, machineId: 'machine_b' })))
      .rejects.toThrow(/machine/u);
    await expect(store.read()).resolves.toMatchObject({ machineId: 'machine_a' });
  });

  it('rejects duplicate, foreign-Machine and orphan-load mutations without replacing valid observations', async () => {
    const happyHomeDir = await tempHome();
    const store = createProviderRuntimeStateStore({ happyHomeDir, machineId: 'machine_a' });
    const original = fileWithEndpoint();
    await store.update(() => original);
    const endpoint = original.endpointHealth[0]!;
    const invalidStates: ProviderRuntimeStateFileV1[] = [
      { ...original, endpointHealth: [endpoint, endpoint] },
      { ...original, endpointHealth: [{ ...endpoint, key: { ...endpoint.key, machineId: 'machine_b' } }] },
      { ...original, modelLoadStates: [ProviderModelLoadRuntimeStateRecordV1Schema.parse({
        key: { machineId: 'machine_a', connectionId: 'pc_a', catalogObservationId: 'missing', modelId: 'model-a' },
        loadState: 'loaded', observedAt: 1, lastAccessedAt: 1,
      })] },
    ];
    for (const invalid of invalidStates) {
      await expect(store.update(() => invalid)).rejects.toThrow();
      await expect(store.read()).resolves.toEqual(original);
    }
    expect(JSON.parse(await readFile(store.path, 'utf8'))).toEqual(original);
  });

  it('retains the previous in-memory and disk state when an atomic write fails', async () => {
    const happyHomeDir = await tempHome();
    let writes = 0;
    const store = createProviderRuntimeStateStore({
      happyHomeDir, machineId: 'machine_a',
      writeJsonAtomic: async (path, value) => {
        writes += 1;
        if (writes === 2) throw new Error('injected write failure');
        await writeJsonAtomic(path, value);
      },
    });
    await store.update(() => fileWithEndpoint(endpointRecord('first', 1)));
    await expect(store.update((state) => ({
      ...state, endpointHealth: [endpointRecord('second', 2)],
    }))).rejects.toThrow(/injected write failure/u);
    expect(await store.read()).toEqual(fileWithEndpoint(endpointRecord('first', 1)));
    expect(JSON.parse(await readFile(store.path, 'utf8'))).toEqual(fileWithEndpoint(endpointRecord('first', 1)));
  });





  it('repairs permissive existing directory/file modes on write', async () => {
    if (process.platform === 'win32') return;
    const happyHomeDir = await tempHome();
    const path = resolveProviderRuntimeStatePath(happyHomeDir);
    await mkdir(join(happyHomeDir, 'providers'), { recursive: true });
    await chmod(join(happyHomeDir, 'providers'), 0o777);
    await writeFile(path, JSON.stringify(fileWithEndpoint()), { mode: 0o666 });
    await chmod(path, 0o666);
    const store = createProviderRuntimeStateStore({ happyHomeDir, machineId: 'machine_a' });
    await store.update((state) => state);
    expect((await stat(join(happyHomeDir, 'providers'))).mode & 0o777).toBe(0o700);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it('refuses a symlinked provider-state directory instead of writing outside the Happier home', async () => {
    if (process.platform === 'win32') return;
    const happyHomeDir = await tempHome();
    const externalDir = await tempHome();
    await symlink(externalDir, join(happyHomeDir, 'providers'));
    const store = createProviderRuntimeStateStore({ happyHomeDir, machineId: 'machine_a' });

    await expect(store.update(() => fileWithEndpoint())).rejects.toThrow(/symbolic link/u);
    await expect(readFile(join(externalDir, 'runtime-state-v1.json'), 'utf8'))
      .rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('preserves another process store\'s record instead of overwriting it from stale memory', async () => {
    const happyHomeDir = await tempHome();
    // The daemon and a standalone CLI each construct their own store over the
    // one file; neither can see the other's private memory.
    const daemonStore = createProviderRuntimeStateStore({ happyHomeDir, machineId: 'machine_a' });
    const foregroundStore = createProviderRuntimeStateStore({ happyHomeDir, machineId: 'machine_a' });
    await daemonStore.read();
    await foregroundStore.read();

    await daemonStore.update((state) => ({
      ...state,
      endpointHealth: [endpointRecord('responses', 1)],
    }));
    await foregroundStore.update((state) => ({
      ...state,
      endpointHealth: [...state.endpointHealth, endpointRecord('completions', 2)],
    }));

    const observer = createProviderRuntimeStateStore({ happyHomeDir, machineId: 'machine_a' });
    const persisted = await observer.read();
    expect(persisted.endpointHealth.map((record) => record.key.endpointTemplateId).sort())
      .toEqual(['completions', 'responses']);
  });

});
