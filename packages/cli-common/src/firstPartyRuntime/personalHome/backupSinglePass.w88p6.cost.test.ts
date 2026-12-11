import * as fsPromises from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolvePersonalHomeRuntimeLayout } from './layout.js';
import { createPersonalHomeBackup } from './backup.js';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, cp: vi.fn(actual.cp) };
});

describe('Personal Home backup single-pass staging cost contract (W88-P6 W3)', () => {
  const tempDirs: string[] = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
  });

  it('hashes and copies each source file in a single read pass (0 fs.cp second-pass copies) while preserving deterministic manifest hashes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-home-backup-w88p6-'));
    tempDirs.push(root);
    const layout = resolvePersonalHomeRuntimeLayout({
      homeDir: root,
      platform: 'linux',
      mode: 'user',
    });
    await mkdir(layout.publicFilesDir, { recursive: true });
    await mkdir(layout.privateFilesDir, { recursive: true });
    await mkdir(layout.configDir, { recursive: true });
    await mkdir(layout.backupsDir, { recursive: true });
    await writeFile(layout.databasePath, Buffer.alloc(64 * 1024, 0x31));
    await writeFile(layout.masterSecretPath, Buffer.from('master-secret-value-for-test-only'));
    await writeFile(layout.storageKeyringPath, '{"keys":[]}');
    await writeFile(layout.authKeyringPath, '{"keys":[]}');

    const expectedHashes = new Map<string, string>();
    for (let i = 0; i < 16; i += 1) {
      const content = Buffer.alloc(32 * 1024, (i + 1) & 0xff);
      const name = `blob-${String(i).padStart(2, '0')}.bin`;
      await writeFile(join(layout.publicFilesDir, name), content);
      expectedHashes.set(`files/public/${name}`, createHash('sha256').update(content).digest('hex'));
    }

    vi.mocked(fsPromises.cp).mockClear();
    const result = await createPersonalHomeBackup({
      layout,
      outputPath: join(layout.backupsDir, 'snapshot.tar.gz'),
      stagingDir: join(root, 'staging'),
      homeServerIdentityId: 'home-srv-w88p6',
      schemaVersion: '1',
      happierVersion: '0.3.0-test',
      configuration: { host: '127.0.0.1' },
      sqlite: {
        checkpoint: async () => ({ busy: 0 }),
        quickCheck: async () => true,
        close: async () => {},
      },
    });

    // Zero redundant second-pass fs.cp() reads across all 20+ backed-up files
    expect(fsPromises.cp).toHaveBeenCalledTimes(0);
    for (const [archivePath, expectedSha] of expectedHashes) {
      const entry = result.manifest.entries.find(e => e.path === archivePath);
      expect(entry?.sha256).toBe(expectedSha);
    }
  });
});
