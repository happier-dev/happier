import { afterEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import * as fsSync from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { PromptLibraryArtifactStore, PromptLibraryStoredArtifact } from '@happier-dev/protocol/prompts/library/promptLibraryActionOperations';
import type { ArtifactFolderActionPortV1 } from '@happier-dev/protocol/prompts/library/promptFolderActionsV1';
import { createMachineSkillActions } from '../machineInstall/machineSkillActions';
import type { MachineSkillInstallAgent } from '../machineInstall/machineSkillInstall';
import { scanNativeSkillRoots } from './scanNativeSkillRoots';

const tempDirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeStoredSkillArtifact(id: string, name: string, bodyText: string): PromptLibraryStoredArtifact {
  const bundleBody = {
    v: 1 as const,
    createdAtMs: 1,
    updatedAtMs: 1,
    entries: [
      {
        path: 'SKILL.md',
        contentKind: 'utf8' as const,
        unixMode: 0o644,
        contentBase64: Buffer.from(`---\nname: ${name}\n---\n${bodyText}`, 'utf8').toString('base64'),
      },
    ],
  };
  return {
    id,
    revision: { headerVersion: 1, bodyVersion: 1 },
    header: { v: 1, kind: 'prompt_bundle.v2', title: name, bundleSchemaId: 'skills.skill_md_v1' },
    body: JSON.stringify(bundleBody),
  };
}

describe('W26-J CLI Found Skills & Native Discovery cost contracts', () => {
  it('batches machineSkillActions.found library hydration via store.readMany instead of N individual store.read calls', async () => {
    const home = mkdtempSync(join(tmpdir(), 'happier-w26j-found-batch-'));
    tempDirs.push(home);

    const libraryCount = 15;
    const artifacts = new Map<string, PromptLibraryStoredArtifact>();
    for (let i = 0; i < libraryCount; i += 1) {
      const id = `lib-skill-${i}`;
      artifacts.set(id, makeStoredSkillArtifact(id, `lib-skill-${i}`, `Body ${i}`));
    }

    // Seed one native skill on disk that matches lib-skill-3 and one new native skill.
    const matchingDir = join(home, '.agents', 'skills', 'lib-skill-3');
    mkdirSync(matchingDir, { recursive: true });
    writeFileSync(join(matchingDir, 'SKILL.md'), '---\nname: lib-skill-3\n---\nBody 3', 'utf8');
    chmodSync(join(matchingDir, 'SKILL.md'), 0o644);

    const novelDir = join(home, '.agents', 'skills', 'novel-skill');
    mkdirSync(novelDir, { recursive: true });
    writeFileSync(join(novelDir, 'SKILL.md'), '---\nname: novel-skill\n---\nNovel body', 'utf8');

    const readSpy = vi.fn(async (id: string) => artifacts.get(id) ?? null);
    const readManySpy = vi.fn(async (ids: readonly string[]) =>
      ids.map((id) => ({ status: 'fulfilled' as const, value: artifacts.get(id) ?? null })),
    );

    const organization: ArtifactFolderActionPortV1 = {
      serverId: 'srv-1',
      assertCurrent: () => {},
      readCatalog: async () => ({
        catalog: {
          status: 'ready' as const,
          diagnostics: [],
          tombstones: [],
          rows: [
            {
              revision: 1,
              record: { key: 'external-links' as const, value: { v: 1 as const, links: [] } },
            },
          ],
        },
      }),
      writeRecord: async () => ({ status: 'updated' as const, revision: 2, cursor: 1 }),
      readArtifactHeaders: async () => [],
    };

    const store: PromptLibraryArtifactStore = {
      organization,
      list: async () => ({
        coverage: 'complete' as const,
        items: [...artifacts.values()].map((artifact) => ({
          id: artifact.id,
          header: artifact.header,
          updatedAtMs: 1,
          revision: artifact.revision,
        })),
      }),
      read: readSpy,
      readMany: readManySpy,
      create: async () => { throw new Error('unused'); },
      update: async () => { throw new Error('unused'); },
      delete: async () => { throw new Error('unused'); },
    };

    const agents: readonly MachineSkillInstallAgent[] = [
      { agentId: 'codex', nativeRoots: { user: [['.agents', 'skills']] } },
    ];

    const actions = createMachineSkillActions({
      store,
      organization,
      target: { machineId: 'm-1', serverIdentityId: 'srv-1' },
      libraryServerIdentityId: 'srv-1',
      homeDirectory: home,
      happierHomeDirectory: join(home, '.happier'),
      agents,
      readPluginSkills: async () => [],
    });

    const result = await actions.found();
    expect(result.items).toHaveLength(2);
    const matched = result.items.find((item) => item.name === 'lib-skill-3');
    const novel = result.items.find((item) => item.name === 'novel-skill');
    expect(matched?.inLibrary).toBe('lib-skill-3');
    expect(matched?.masksLibrary).toBe(true);
    expect(novel?.inLibrary).toBeNull();
    expect(novel?.masksLibrary).toBe(false);

    // Old code issued 15 separate store.read(id) calls and 0 store.readMany calls.
    // Optimized code must batch all 15 library skill reads into 1 store.readMany call and 0 store.read calls.
    expect(readManySpy).toHaveBeenCalledTimes(1);
    expect(readManySpy.mock.calls[0]![0]).toHaveLength(libraryCount);
    expect(readSpy).toHaveBeenCalledTimes(0);
  });

  it('scans native skill roots asynchronously with 0 blocking sync fs reads during digest computation', async () => {
    const home = mkdtempSync(join(tmpdir(), 'happier-w26j-native-async-'));
    tempDirs.push(home);

    const skillCount = 8;
    for (let i = 0; i < skillCount; i += 1) {
      const dir = join(home, '.skills', `skill-${i}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'SKILL.md'), `---\nname: skill-${i}\ndescription: Desc ${i}\n---\nBody ${i}`, 'utf8');
      writeFileSync(join(dir, 'extra.txt'), `Helper ${i}`, 'utf8');
    }

    const readFileSyncSpy = vi.spyOn(fsSync, 'readFileSync');
    const readdirSyncSpy = vi.spyOn(fsSync, 'readdirSync');

    const scan = await scanNativeSkillRoots({
      purpose: 'found',
      home,
      agents: [{ agentId: 'claude', nativeRoots: { user: [['.skills']] } }],
    });

    expect(scan.items).toHaveLength(skillCount);
    for (const item of scan.items) {
      expect(item.digest).toMatch(/^sha256:[a-f0-9]{64}$/);
    }

    // Old code called synchronous buildPromptBundleBodyFromDirectory (readFileSync + readdirSync) for every skill.
    // Optimized code computes digests asynchronously with 0 blocking sync fs reads.
    expect(readFileSyncSpy).toHaveBeenCalledTimes(0);
    expect(readdirSyncSpy).toHaveBeenCalledTimes(0);
  });
});
