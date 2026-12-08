import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { computePromptBundleDigestV1 } from '@happier-dev/protocol/prompts/library/promptLibraryDigests';
import type { PromptLibraryArtifactStore, PromptLibraryStoredArtifact } from '@happier-dev/protocol/prompts/library/promptLibraryActionOperations';
import type { PromptLibraryStackActionPortV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import type { PromptExternalLinkEntryV1 } from '@happier-dev/protocol/prompts/library/promptExternalLinksV1';
import * as promptBundleDirectory from '@/prompts/assets/shared/promptBundleDirectory';
import { readFoundSkillBundle } from './resolveFoundSkillDownloadSource';
import { createMachineSkillActions } from '../machineInstall/machineSkillActions';
import { isMachineSkillReceiptCurrent, type MachineSkillInstallAgent } from '../machineInstall/machineSkillInstall';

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

describe('W18-C CLI Found Skills & Machine Skill Actions cost contracts', () => {
  it('avoids 2x full-machine sync skill scan and hashing when downloading a single project found skill', async () => {
    const home = mkdtempSync(join(tmpdir(), 'happier-w18c-found-'));
    tempDirs.push(home);

    for (let i = 0; i < 30; i += 1) {
      const userSkillDir = join(home, '.skills', `user-skill-${i}`);
      mkdirSync(userSkillDir, { recursive: true });
      writeFileSync(join(userSkillDir, 'SKILL.md'), `---\nname: user-skill-${i}\n---\nUser body ${i}`);
      writeFileSync(join(userSkillDir, 'helper.txt'), `Extra payload ${i}`);
    }

    const repo = join(home, 'repo');
    mkdirSync(join(repo, '.git'), { recursive: true });
    const projectSkillDir = join(repo, '.project-skills', 'target-skill');
    mkdirSync(projectSkillDir, { recursive: true });
    writeFileSync(join(projectSkillDir, 'SKILL.md'), '---\nname: target-skill\n---\nTarget body');

    const agents = [
      { agentId: 'reader', nativeRoots: { user: [['.skills']], project: [['.project-skills']] } },
    ];

    const buildSpy = vi.spyOn(promptBundleDirectory, 'buildPromptBundleBodyFromDirectory');
    const bundle = await readFoundSkillBundle({
      home,
      agents,
      request: { path: projectSkillDir },
    });

    expect(bundle.name).toBe('target-skill');
    expect(bundle.path).toBe(projectSkillDir);
    expect(bundle.files.map((f) => f.path)).toEqual(['SKILL.md']);
    // Old code scanned+hashed all 30 user skills twice + target twice = 62 calls.
    // Optimized code must only build the bundle for the single requested target skill (1 call).
    expect(buildSpy).toHaveBeenCalledTimes(1);
  });

  it('classifies utf8 and binary files in promptBundleDirectory via zero-alloc isUtf8 without Buffer.equals round-trip', () => {
    const root = mkdtempSync(join(tmpdir(), 'happier-w18c-bundle-'));
    tempDirs.push(root);

    writeFileSync(join(root, 'SKILL.md'), '---\nname: utf8-skill\n---\nHello UTF-8 café 🚀\n', 'utf8');
    for (let i = 0; i < 10; i += 1) {
      writeFileSync(join(root, `doc-${i}.txt`), `Line ${i} with unicode — Ω\n`, 'utf8');
    }
    writeFileSync(join(root, 'icon.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, 0x00, 0x80]));

    const equalsSpy = vi.spyOn(Buffer.prototype, 'equals');
    const body = promptBundleDirectory.buildPromptBundleBodyFromDirectory({
      rootDirectory: root,
      preferredFirstPath: 'SKILL.md',
    });

    expect(body.entries[0]?.path).toBe('SKILL.md');
    expect(body.entries[0]?.contentKind).toBe('utf8');
    const binEntry = body.entries.find((e) => e.path === 'icon.bin');
    expect(binEntry?.contentKind).toBe('binary');
    // Zero Buffer.from(buffer.toString('utf8')).equals(buffer) round-trips.
    expect(equalsSpy).toHaveBeenCalledTimes(0);
  });

  it('batches machineSkillActions.refresh via store.readMany and skips readPluginSkills for non-plugin artifact ids', async () => {
    const home = mkdtempSync(join(tmpdir(), 'happier-w18c-refresh-'));
    tempDirs.push(home);

    const count = 12;
    const artifacts = new Map<string, PromptLibraryStoredArtifact>();
    const receipts: PromptExternalLinkEntryV1[] = [];
    const agents: readonly MachineSkillInstallAgent[] = [
      { agentId: 'codex', nativeRoots: { user: [['.agents', 'skills']] } },
    ];

    for (let i = 0; i < count; i += 1) {
      const skillId = `skill-${i}`;
      const name = `skill-${i}`;
      const skillDir = join(home, '.agents', 'skills', name);
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(join(skillDir, 'SKILL.md'), `---\nname: ${name}\n---\nv1 body ${i}`, 'utf8');
      const diskBody = promptBundleDirectory.buildPromptBundleBodyFromDirectory({
        rootDirectory: skillDir,
        preferredFirstPath: 'SKILL.md',
      });
      const v1Digest = computePromptBundleDigestV1(diskBody);

      artifacts.set(skillId, makeStoredSkillArtifact(skillId, name, `v2 updated body ${i}`));
      receipts.push({
        id: `receipt-${i}`,
        artifactId: skillId,
        assetTypeId: 'skills.user:.agents/skills',
        machineId: 'machine-1',
        serverIdentityId: 'srv-1',
        scope: 'user',
        externalRef: { skillName: name },
        lastLibraryDigest: v1Digest,
        lastExternalDigest: v1Digest,
        lastSyncAtMs: 1,
      });
    }

    const readSpy = vi.fn(async (id: string) => artifacts.get(id) ?? null);
    const readManySpy = vi.fn(async (ids: readonly string[]) =>
      ids.map((id) => ({ status: 'fulfilled' as const, value: artifacts.get(id) ?? null })),
    );
    const readPluginSkillsSpy = vi.fn(async () => []);

    const organization: PromptLibraryStackActionPortV1 = {
      serverId: 'srv-1',
      assertCurrent: () => {},
      readCatalog: async () => ({
        catalog: {
          status: 'ready' as const,
          rows: [
            {
              revision: 1,
              record: { key: 'external-links' as const, value: { v: 1 as const, links: receipts } },
            },
          ],
          tombstones: [],
          diagnostics: [],
        },
        rawSettings: {},
      }),
      writeRecord: async () => ({ status: 'updated' as const, revision: 2, cursor: 1 }),
    };

    const store: PromptLibraryArtifactStore = {
      read: readSpy,
      readMany: readManySpy,
      update: async () => {},
    };

    const actions = createMachineSkillActions({
      store,
      organization,
      target: { machineId: 'machine-1', serverIdentityId: 'srv-1' },
      libraryServerIdentityId: 'srv-1',
      homeDirectory: home,
      happierHomeDirectory: join(home, '.happier'),
      agents,
      readPluginSkills: readPluginSkillsSpy,
      nowMs: () => 100,
    });

    const result = await actions.refresh();
    expect(result.results).toHaveLength(count);
    expect(result.results.every((r) => r.status === 'refreshed')).toBe(true);
    expect(readFileSync(join(home, '.agents', 'skills', 'skill-0', 'SKILL.md'), 'utf8')).toContain('v2 updated body 0');

    // Must batch all 12 artifact reads into 1 readMany call with 0 single reads and 0 plugin reads.
    expect(readManySpy).toHaveBeenCalledTimes(1);
    expect(readSpy).toHaveBeenCalledTimes(0);
    expect(readPluginSkillsSpy).toHaveBeenCalledTimes(0);
  });

  it('short-circuits isMachineSkillReceiptCurrent before touching declaredRoots/filesystem on digest mismatch', () => {
    const home = mkdtempSync(join(tmpdir(), 'happier-w18c-receipt-'));
    tempDirs.push(home);
    let agentReads = 0;
    const agent: MachineSkillInstallAgent = {
      agentId: 'codex',
      get nativeRoots() {
        agentReads += 1;
        return { user: [['.agents', 'skills']] };
      },
    };
    const receipt: PromptExternalLinkEntryV1 = {
      id: 'r-1',
      artifactId: 'skill-1',
      assetTypeId: 'skills.user:.agents/skills',
      machineId: 'm-1',
      serverIdentityId: 's-1',
      scope: 'user',
      externalRef: { skillName: 'skill-1' },
      lastLibraryDigest: 'digest-a',
      lastExternalDigest: 'digest-a',
    };

    for (let i = 0; i < 50; i += 1) {
      expect(
        isMachineSkillReceiptCurrent(
          {
            homeDirectory: home,
            happierHomeDirectory: join(home, '.happier'),
            machineId: 'm-1',
            serverIdentityId: 's-1',
            agents: [agent],
            receipts: [receipt],
          },
          receipt,
          { path: join(home, '.agents', 'skills', `other-${i}`), digest: `different-digest-${i}` },
        ),
      ).toBe(false);
    }

    // Digest mismatch must return false before resolving roots or lstatSyncing disk.
    expect(agentReads).toBe(0);
  });
});
