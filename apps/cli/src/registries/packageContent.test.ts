import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  RegistryFetchErrorV1,
  createPluginRegistrySourceDescriptorV1,
} from '@happier-dev/protocol/registries';
import type { PluginReloadController } from '@/plugins/runtime/reload/controller';
import { publishAccountRegistrySourcesFixture } from '@/plugins/testkit/accountRegistrySources';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createCliRegistryPackageContentV1 } from './packageContent';
import { readCliRegistrySourcesV1 } from './createCliRegistryHost';

type TestRegistryEntry = Readonly<{
  pluginId: string;
  pluginVersion: string;
  pluginRootPath: string;
  definition: Readonly<{
    id: string;
    title: string;
    format: 'happier-catalog';
    kinds: readonly ['app'];
    packageContent: Readonly<{ path: string }>;
  }>;
}>;

type FakeRuntimeRegistry = Readonly<{
  contributes: Readonly<{
    occurrenceIdsByPluginId: Readonly<Record<string, string>>;
    registrySources: readonly TestRegistryEntry[];
  }>;
}>;

const PLUGIN_ID = 'happier.deployment.templates';
const LOCAL_ID = 'data-services';
const PLUGIN_VERSION = '1.0.0';
const OCCURRENCE_ID = 'occ-1';
const RELATIVE_PATH = 'resources/apps.json';
const PAYLOAD_TEXT = JSON.stringify({ schemaVersion: 1, apps: [{ itemId: 'postgres' }] });

function makeRegistry(input: Readonly<{
  rootPath: string;
  occurrenceId?: string | null;
  pluginVersion?: string;
  path?: string;
  includePlugin?: boolean;
}>): FakeRuntimeRegistry {
  const includePlugin = input.includePlugin ?? true;
  if (!includePlugin) {
    return {
      contributes: {
        occurrenceIdsByPluginId: {},
        registrySources: [],
      },
    };
  }
  const occurrenceId = input.occurrenceId === undefined ? OCCURRENCE_ID : input.occurrenceId;
  return {
    contributes: {
      occurrenceIdsByPluginId: occurrenceId ? { [PLUGIN_ID]: occurrenceId } : {},
      registrySources: [{
        pluginId: PLUGIN_ID,
        pluginVersion: input.pluginVersion ?? PLUGIN_VERSION,
        pluginRootPath: input.rootPath,
        definition: {
          id: LOCAL_ID,
          title: 'Data Services',
          format: 'happier-catalog',
          kinds: ['app'],
          packageContent: { path: input.path ?? RELATIVE_PATH },
        },
      }],
    },
  };
}

function makeSource() {
  const source = createPluginRegistrySourceDescriptorV1({
    pluginId: PLUGIN_ID,
    pluginVersion: PLUGIN_VERSION,
    occurrenceId: OCCURRENCE_ID,
    definition: {
      id: LOCAL_ID,
      title: 'Data Services',
      format: 'happier-catalog',
      kinds: ['app'],
      packageContent: { path: RELATIVE_PATH },
    },
    suppliers: [],
  });
  if (!('packageContent' in source)) {
    throw new Error('Expected a packageContent registry source descriptor');
  }
  return source;
}

function createFakeController(input: Readonly<{
  initial: FakeRuntimeRegistry;
  staleFirstLeaseRegistry?: FakeRuntimeRegistry;
  onFirstCurrentCheck?: (state: { setActive: (next: FakeRuntimeRegistry | null) => void; setShutdown: () => void }) => void;
}>) {
  let active: FakeRuntimeRegistry | null = input.initial;
  let shutdown = false;
  let acquireCount = 0;
  let releaseCount = 0;
  let currentCheckCount = 0;
  const leasedObjects = new Set<object>();

  const controller = {
    tryAcquireRuntimeRegistry() {
      if (shutdown) return null;
      acquireCount += 1;
      const registry = acquireCount === 1 && input.staleFirstLeaseRegistry
        ? input.staleFirstLeaseRegistry
        : active;
      if (!registry) return null;
      const token = {};
      leasedObjects.add(token);
      let released = false;
      return {
        registry,
        async release() {
          if (released) {
            throw new Error('Lease released more than once');
          }
          released = true;
          releaseCount += 1;
          leasedObjects.delete(token);
        },
      };
    },
    isRuntimeRegistryCurrent(registry: FakeRuntimeRegistry) {
      currentCheckCount += 1;
      const current = !shutdown && active === registry;
      if (currentCheckCount === 1 && input.onFirstCurrentCheck) {
        input.onFirstCurrentCheck({
          setActive(next) { active = next; },
          setShutdown() { shutdown = true; },
        });
      }
      return current;
    },
  } as unknown as PluginReloadController;

  return {
    controller,
    stats: () => ({
      acquireCount,
      releaseCount,
      openLeases: leasedObjects.size,
    }),
  };
}

describe('createCliRegistryPackageContentV1 activeRegistry swap resilience', () => {
  const tempDirs: string[] = [];

  async function createFixtureRoot(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'happier-pkg-content-'));
    tempDirs.push(dir);
    await mkdir(join(dir, 'resources'), { recursive: true });
    await writeFile(join(dir, RELATIVE_PATH), PAYLOAD_TEXT, 'utf8');
    return dir;
  }

  afterEach(async () => {
    resetActiveAccountSettingsSnapshotForTests();
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('succeeds and releases all leases when activeRegistry swaps benignly mid-read with identical contribution', async () => {
    const rootPath = await createFixtureRoot();
    const initial = makeRegistry({ rootPath });
    const swapped = makeRegistry({ rootPath });
    const fake = createFakeController({
      initial,
      onFirstCurrentCheck: ({ setActive }) => { setActive(swapped); },
    });

    const reader = createCliRegistryPackageContentV1({ pluginRuntime: fake.controller });
    const result = await reader.read(makeSource());

    expect(result.text).toBe(PAYLOAD_TEXT);
    expect(fake.stats()).toEqual({ acquireCount: 2, releaseCount: 2, openLeases: 0 });
  });

  it('succeeds and releases all leases when the first lease is stale on acquire but current registry has identical contribution', async () => {
    const rootPath = await createFixtureRoot();
    const stale = makeRegistry({ rootPath });
    const current = makeRegistry({ rootPath });
    const fake = createFakeController({
      initial: current,
      staleFirstLeaseRegistry: stale,
    });

    const reader = createCliRegistryPackageContentV1({ pluginRuntime: fake.controller });
    const result = await reader.read(makeSource());

    expect(result.text).toBe(PAYLOAD_TEXT);
    expect(fake.stats()).toEqual({ acquireCount: 2, releaseCount: 2, openLeases: 0 });
  });

  it('fails closed with invalid_source and releases all leases when the plugin is retired mid-read', async () => {
    const rootPath = await createFixtureRoot();
    const initial = makeRegistry({ rootPath });
    const retired = makeRegistry({ rootPath, includePlugin: false });
    const fake = createFakeController({
      initial,
      onFirstCurrentCheck: ({ setActive }) => { setActive(retired); },
    });

    const reader = createCliRegistryPackageContentV1({ pluginRuntime: fake.controller });
    await expect(reader.read(makeSource())).rejects.toSatisfy(
      (error: unknown) => error instanceof RegistryFetchErrorV1 && error.code === 'invalid_source' && error.status.state === 'invalid_source',
    );
    expect(fake.stats()).toEqual({ acquireCount: 2, releaseCount: 2, openLeases: 0 });
  });

  it('fails closed with invalid_source and releases all leases when occurrenceId changes mid-read', async () => {
    const rootPath = await createFixtureRoot();
    const initial = makeRegistry({ rootPath });
    const changed = makeRegistry({ rootPath, occurrenceId: 'occ-2' });
    const fake = createFakeController({
      initial,
      onFirstCurrentCheck: ({ setActive }) => { setActive(changed); },
    });

    const reader = createCliRegistryPackageContentV1({ pluginRuntime: fake.controller });
    await expect(reader.read(makeSource())).rejects.toSatisfy(
      (error: unknown) => error instanceof RegistryFetchErrorV1 && error.code === 'invalid_source' && error.status.state === 'invalid_source',
    );
    expect(fake.stats()).toEqual({ acquireCount: 2, releaseCount: 2, openLeases: 0 });
  });

  it('fails closed with invalid_source and releases all leases when pluginVersion changes mid-read', async () => {
    const rootPath = await createFixtureRoot();
    const initial = makeRegistry({ rootPath });
    const changed = makeRegistry({ rootPath, pluginVersion: '1.1.0' });
    const fake = createFakeController({
      initial,
      onFirstCurrentCheck: ({ setActive }) => { setActive(changed); },
    });

    const reader = createCliRegistryPackageContentV1({ pluginRuntime: fake.controller });
    await expect(reader.read(makeSource())).rejects.toSatisfy(
      (error: unknown) => error instanceof RegistryFetchErrorV1 && error.code === 'invalid_source' && error.status.state === 'invalid_source',
    );
    expect(fake.stats()).toEqual({ acquireCount: 2, releaseCount: 2, openLeases: 0 });
  });

  it('fails closed with invalid_source and releases all leases when packageContent.path changes mid-read', async () => {
    const rootPath = await createFixtureRoot();
    const initial = makeRegistry({ rootPath });
    const changed = makeRegistry({ rootPath, path: 'resources/other.json' });
    const fake = createFakeController({
      initial,
      onFirstCurrentCheck: ({ setActive }) => { setActive(changed); },
    });

    const reader = createCliRegistryPackageContentV1({ pluginRuntime: fake.controller });
    await expect(reader.read(makeSource())).rejects.toSatisfy(
      (error: unknown) => error instanceof RegistryFetchErrorV1 && error.code === 'invalid_source' && error.status.state === 'invalid_source',
    );
    expect(fake.stats()).toEqual({ acquireCount: 2, releaseCount: 2, openLeases: 0 });
  });

  it('fails closed with invalid_source and releases the lease when runtime shuts down mid-read', async () => {
    const rootPath = await createFixtureRoot();
    const initial = makeRegistry({ rootPath });
    const fake = createFakeController({
      initial,
      onFirstCurrentCheck: ({ setShutdown }) => { setShutdown(); },
    });

    const reader = createCliRegistryPackageContentV1({ pluginRuntime: fake.controller });
    await expect(reader.read(makeSource())).rejects.toSatisfy(
      (error: unknown) => error instanceof RegistryFetchErrorV1 && error.code === 'invalid_source' && error.status.state === 'invalid_source',
    );
    expect(fake.stats()).toEqual({ acquireCount: 1, releaseCount: 1, openLeases: 0 });
  });

  it('readCliRegistrySourcesV1 retries once when Lease #1 is stale on acquire and still discovers packaged pluginSources', async () => {
    const rootPath = await createFixtureRoot();
    const stale = makeRegistry({ rootPath, includePlugin: false });
    const current = makeRegistry({ rootPath });
    const fake = createFakeController({
      initial: current,
      staleFirstLeaseRegistry: stale,
    });
    publishAccountRegistrySourcesFixture();

    const sources = await readCliRegistrySourcesV1({ pluginRuntime: fake.controller });

    expect(sources).toContainEqual(expect.objectContaining({
      id: `${PLUGIN_ID}/${LOCAL_ID}`,
      packageContent: expect.objectContaining({
        pluginId: PLUGIN_ID,
        pluginVersion: PLUGIN_VERSION,
        occurrenceId: OCCURRENCE_ID,
        path: RELATIVE_PATH,
      }),
    }));
    expect(fake.stats()).toEqual({ acquireCount: 2, releaseCount: 2, openLeases: 0 });
  });
});
