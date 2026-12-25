import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { computePromptBundleDigestV1 } from '@happier-dev/protocol/prompts/library/promptLibraryDigests';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { pluginSkillIdV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';

const fsStats = vi.hoisted(() => ({
  realpathCalls: [] as string[],
  mkdirCalls: [] as string[],
  inFlightLstat: 0,
  maxConcurrentLstat: 0,
  delayLstatMs: 0,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    realpath: vi.fn(async (p: Parameters<typeof actual.realpath>[0], ...rest: unknown[]) => {
      fsStats.realpathCalls.push(String(p));
      return (actual.realpath as (...args: unknown[]) => Promise<string>)(p, ...rest);
    }),
    mkdir: vi.fn(async (p: Parameters<typeof actual.mkdir>[0], ...rest: unknown[]) => {
      fsStats.mkdirCalls.push(String(p));
      return (actual.mkdir as (...args: unknown[]) => Promise<string | undefined>)(p, ...rest);
    }),
    lstat: vi.fn(async (p: Parameters<typeof actual.lstat>[0], ...rest: unknown[]) => {
      fsStats.inFlightLstat += 1;
      if (fsStats.inFlightLstat > fsStats.maxConcurrentLstat) {
        fsStats.maxConcurrentLstat = fsStats.inFlightLstat;
      }
      try {
        if (fsStats.delayLstatMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, fsStats.delayLstatMs));
        }
        return await (actual.lstat as (...args: unknown[]) => Promise<Awaited<ReturnType<typeof actual.lstat>>>)(p, ...rest);
      } finally {
        fsStats.inFlightLstat -= 1;
      }
    }),
  };
});

const axiosPostMock = vi.hoisted(() => vi.fn());
const listCurrentAccountMachinesMock = vi.hoisted(() => vi.fn());
const callExactMachineRpcMock = vi.hoisted(() => vi.fn());

vi.mock('@/api/client/credentialAxios', () => ({
  default: { post: axiosPostMock },
}));

vi.mock('@/api/machine/resolveCurrentAccountMachineTarget', () => ({
  listCurrentAccountMachines: listCurrentAccountMachinesMock,
}));

vi.mock('@/session/transport/rpc/machineRpc', () => ({
  callExactMachineRpc: callExactMachineRpcMock,
}));

const skillIdCalls = vi.hoisted(() => ({ count: 0 }));

vi.mock('@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1')>();
  return {
    ...actual,
    pluginSkillIdV1: (...args: Parameters<typeof actual.pluginSkillIdV1>) => {
      skillIdCalls.count += 1;
      return actual.pluginSkillIdV1(...args);
    },
  };
});

import { readPluginSkills } from './library/readPluginSkills';
import { readAccountPluginSkills } from './library/readAccountPluginSkills';
import { createSkillStore } from './store/skillStore';

const tempDirs: string[] = [];
const activeStores: Array<ReturnType<typeof createSkillStore>> = [];

afterEach(async () => {
  fsStats.realpathCalls.length = 0;
  fsStats.mkdirCalls.length = 0;
  fsStats.inFlightLstat = 0;
  fsStats.maxConcurrentLstat = 0;
  fsStats.delayLstatMs = 0;
  skillIdCalls.count = 0;
  axiosPostMock.mockReset();
  listCurrentAccountMachinesMock.mockReset();
  callExactMachineRpcMock.mockReset();
  for (const store of activeStores.splice(0)) {
    await store.retire();
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('W31-X CLI Skills library & store cost contracts', () => {
  it('memoizes plugin root realpath per unique pluginRootPath while preserving package containment', async () => {
    const root = mkdtempSync(join(tmpdir(), 'happier-w31x-plugin-skills-'));
    const outside = mkdtempSync(join(tmpdir(), 'happier-w31x-outside-'));
    tempDirs.push(root, outside);

    const skillCount = 12;
    const declarations = Array.from({ length: skillCount }, (_, index) => {
      const dir = join(root, 'skills', `skill-${index}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'SKILL.md'), `---\nname: skill-${index}\ndescription: Skill ${index}\n---\nBody ${index}\n`, 'utf8');
      return {
        pluginId: 'plugin-alpha',
        pluginRootPath: root,
        identity: { pluginId: 'plugin-alpha', localId: `skill-${index}` },
        definition: { id: `skill-${index}`, directory: `skills/skill-${index}` },
      };
    });

    fsStats.realpathCalls.length = 0;
    const skills = await readPluginSkills(undefined, undefined, {
      skills: declarations as never,
      occurrenceIdsByPluginId: { 'plugin-alpha': createPluginRuntimeOccurrenceId('plugin-alpha') },
    });

    expect(skills).toHaveLength(skillCount);
    const rootRealpathCalls = fsStats.realpathCalls.filter((call) => call === root);
    expect(rootRealpathCalls.length).toBe(1);

    // Path escape containment must still reject symlinks escaping the plugin root.
    writeFileSync(join(outside, 'SKILL.md'), '---\nname: escaped\n---\nOutside\n', 'utf8');
    symlinkSync(outside, join(root, 'skills', 'escaped-link'));
    await expect(readPluginSkills(undefined, undefined, {
      skills: [{
        pluginId: 'plugin-alpha',
        pluginRootPath: root,
        identity: { pluginId: 'plugin-alpha', localId: 'escaped' },
        definition: { id: 'escaped', directory: 'skills/escaped-link' },
      }] as never,
      occurrenceIdsByPluginId: { 'plugin-alpha': createPluginRuntimeOccurrenceId('plugin-alpha') },
    })).rejects.toThrow(/escapes its package/i);
  });

  it('deduplicates materialize mkdir calls and parallelizes warm reuse lstat verification in createSkillStore', async () => {
    const happyHomeDir = mkdtempSync(join(tmpdir(), 'happier-w31x-skill-store-'));
    tempDirs.push(happyHomeDir);
    const store = createSkillStore({ happyHomeDir, platform: 'linux' });
    activeStores.push(store);

    const makeSkillItem = (index: number, extraFileCount: number) => {
      const files = [
        {
          path: 'SKILL.md',
          contentKind: 'utf8' as const,
          unixMode: 0o644,
          contentBase64: Buffer.from(`---\nname: skill-${index}\n---\nBody ${index}\n`, 'utf8').toString('base64'),
        },
        ...Array.from({ length: extraFileCount }, (_, fileIndex) => ({
          path: `refs/doc-${fileIndex}.md`,
          contentKind: 'utf8' as const,
          unixMode: 0o644,
          contentBase64: Buffer.from(`Reference ${index}-${fileIndex}`, 'utf8').toString('base64'),
        })),
      ];
      const digest = computePromptBundleDigestV1({ v: 1, entries: files, createdAtMs: 0, updatedAtMs: 0 });
      return { skillId: `skill-${index}`, name: `skill-${index}`, digest, files };
    };

    const items = Array.from({ length: 4 }, (_, index) => makeSkillItem(index, 12));
    fsStats.mkdirCalls.length = 0;

    const first = await store.ensureSkillSessionDir({
      ownerKey: 'sess-1',
      items,
      nativeDisables: [],
    });
    expect(first.failed).toEqual([]);
    expect(first.items).toHaveLength(4);

    // 4 skills x 12 files inside refs/ would make >= 52 staging mkdir calls without directory deduplication.
    const stagingRefsMkdirs = fsStats.mkdirCalls.filter((dir) => dir.includes('.staging-') && dir.endsWith('/refs'));
    expect(stagingRefsMkdirs.length).toBe(4);

    // Warm repeat call verifies reuse concurrently instead of strictly serial lstat one-by-one.
    fsStats.maxConcurrentLstat = 0;
    fsStats.delayLstatMs = 8;
    const second = await store.ensureSkillSessionDir({
      ownerKey: 'sess-1',
      items,
      nativeDisables: [],
    });
    expect(second.failed).toEqual([]);
    expect(second.items).toHaveLength(4);
    expect(fsStats.maxConcurrentLstat).toBeGreaterThan(1);
  });

  it('indexes releases, machines, projection entries, and plugin skills in O(N) inside readAccountPluginSkills', async () => {
    const pluginCount = 24;
    const skillsPerPlugin = 2;
    const machineCount = 8;

    const snapshots = Array.from({ length: machineCount }, (_, m) => ({
      serverIdentityId: 'srv_w31x',
      machineId: `mach-${m}`,
      materializations: Array.from({ length: pluginCount }, (_, p) => ({
        serverIdentityId: 'srv_w31x',
        machineId: `mach-${m}`,
        materializationId: `mat-${m}-${p}`,
        pluginId: `com.test.plugin-${p}`,
        version: '1.0.0',
        sourceClass: 'localPath',
        portableRelease: false,
        uiArtifacts: [],
        enabled: true,
        trustState: 'trusted',
        observedAt: 1,
      })),
    }));

    axiosPostMock.mockResolvedValue({
      data: {
        availabilityCursor: 1,
        inventoryComplete: true,
        snapshots,
        releases: [],
      },
    });

    let machineIdReads = 0;
    const now = Date.now();
    const machines = Array.from({ length: machineCount }, (_, m) => {
      const id = `mach-${m}`;
      return {
        get id() {
          machineIdReads += 1;
          return id;
        },
        kind: 'persistent',
        revokedAt: null,
        replacedByMachineId: null,
        active: true,
        activeAt: now,
        access: { accessState: 'ready' },
      };
    });
    listCurrentAccountMachinesMock.mockResolvedValue(machines);

    callExactMachineRpcMock.mockImplementation(async ({ machineId }: { machineId: string }) => {
      const entriesById: Record<string, unknown> = {};
      const pluginSkills: unknown[] = [];
      const mIndex = machineId.slice(5);
      for (let p = 0; p < pluginCount; p += 1) {
        const pluginId = `com.test.plugin-${p}`;
        for (let s = 0; s < skillsPerPlugin; s += 1) {
          const localId = `sk-${s}`;
          const skillId = `plugin:${pluginId}/${localId}`;
          entriesById[`${pluginId}/${localId}`] = {
            id: `${pluginId}/${localId}`,
            pluginId,
            pluginVersion: '1.0.0',
            occurrenceId: `occ-${p}`,
            definition: { id: localId, directory: `./skills/${localId}` },
            executionOrigin: {
              serverIdentityId: 'srv_w31x',
              materializationRef: { machineId, pluginId, materializationId: `mat-${mIndex}-${p}` },
            },
          };
          pluginSkills.push({
            skillId,
            provenance: { kind: 'plugin', pluginId, occurrenceId: `occ-${p}` },
            files: [{
              path: 'SKILL.md',
              contentKind: 'utf8',
              unixMode: 0o644,
              contentBase64: Buffer.from(`---\nname: p${p}-s${s}\n---\nBody`, 'utf8').toString('base64'),
            }],
          });
        }
      }
      return {
        protocolVersion: 1,
        projection: {
          v: 2,
          generation: 1,
          installedPackagesById: {},
          familiesById: { skills: { family: 'skills', entriesById } },
        },
        pluginSkills,
      };
    });

    skillIdCalls.count = 0;
    const skills = await readAccountPluginSkills({
      credentials: { token: 'tok', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
      serverHttpBaseUrl: 'https://example.test',
    });

    const totalSkillsPerMachine = pluginCount * skillsPerPlugin;
    expect(skills).toHaveLength(totalSkillsPerMachine);
    // Indexing entries once calls pluginSkillIdV1 O(M * E) (~384), never O(M * E^2) (~9,500+).
    expect(skillIdCalls.count).toBeLessThanOrEqual(machineCount * totalSkillsPerMachine * 2);
    // Indexing machines once reads id O(K) (~8), never O(K^2) (~36+).
    expect(machineIdReads).toBeLessThanOrEqual(machineCount * 2);
  });
});
