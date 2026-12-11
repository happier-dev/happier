import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as tar from 'tar';
import { describe, expect, it, vi } from 'vitest';

import * as extractModule from '../distribution/archive/extract';
import * as fsPromises from 'node:fs/promises';
import { createPluginManifestV2Fixture } from '../testkit/manifestV2Fixture';
import { packLocalPlugin } from './pack';

async function writeBenchPluginFixture(root: string, dirCount = 12, filesPerDir = 6): Promise<void> {
  await mkdir(join(root, '.happier-plugin'), { recursive: true });
  const manifest = createPluginManifestV2Fixture({
    id: 'acme.w86-pack-cost',
    version: '1.0.0',
    displayName: 'W86 Pack Cost Fixture',
    entrypoints: { daemon: './daemon.mjs' },
  });
  await writeFile(join(root, '.happier-plugin', 'plugin.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  await writeFile(join(root, 'daemon.mjs'), 'export function activate() {}\n', 'utf8');
  await writeFile(join(root, 'package.json'), JSON.stringify({
    name: 'happier-plugin-w86-pack-cost',
    version: '1.0.0',
    keywords: ['happier-plugin'],
    happier: { manifest: '.happier-plugin/plugin.json' },
    files: ['.happier-plugin', 'daemon.mjs', 'assets'],
  }, null, 2), 'utf8');
  const payload = 'x'.repeat(1024);
  for (let d = 0; d < dirCount; d += 1) {
    const dir = join(root, 'assets', `dir-${String(d).padStart(2, '0')}`);
    await mkdir(dir, { recursive: true });
    for (let f = 0; f < filesPerDir; f += 1) {
      await writeFile(join(dir, `file-${f}.txt`), `${payload}-${d}-${f}\n`, 'utf8');
    }
  }
}

describe('DX-2 packLocalPlugin direct staged validation & streaming tar digest', () => {
  it('avoids redundant tar re-extraction and post-tar archive re-reads while emitting byte-identical deterministic .tgz & digest', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'happier-w86-dx2-cost-'));
    const pluginRoot = join(parent, 'plugin');
    const archivePath = join(parent, 'out.happier-plugin.tgz');
    const referenceArchivePath = join(parent, 'ref.happier-plugin.tgz');
    await writeBenchPluginFixture(pluginRoot);

    const extractSpy = vi.spyOn(extractModule, 'extractPortableTarGzipArchive');
    const readFileSpy = vi.spyOn(fsPromises, 'readFile');
    try {
      const result = await packLocalPlugin({
        locator: pluginRoot,
        outPath: archivePath,
        publication: { title: 'W86 Pack Cost Fixture' },
      });
      expect(result, result.ok ? '' : JSON.stringify(result.diagnostics)).toMatchObject({ ok: true });
      if (!result.ok) return;

      // Cost contract: zero redundant tar->extract roundtrip & zero post-tar archive re-read.
      expect(extractSpy).not.toHaveBeenCalled();
      const archiveReads = readFileSpy.mock.calls.filter(([filePath]) => String(filePath) === archivePath);
      expect(archiveReads).toHaveLength(0);

      // Byte-identity contract: re-packing extracted contents with tar.c({ file, mtime: 0 }) yields 100% identical bytes.
      const extractedDir = join(parent, 'extracted');
      await mkdir(extractedDir, { recursive: true });
      await tar.x({ file: archivePath, cwd: extractedDir });
      const entries: string[] = [];
      await tar.t({
        file: archivePath,
        onentry(entry) {
          entries.push(entry.path.replace(/\/$/u, ''));
        },
      });
      await tar.c({
        gzip: true,
        file: referenceArchivePath,
        cwd: extractedDir,
        portable: true,
        noDirRecurse: true,
        mtime: new Date(0),
      }, entries);

      const actualBytes = await readFile(archivePath);
      const referenceBytes = await readFile(referenceArchivePath);
      expect(actualBytes.equals(referenceBytes)).toBe(true);
      const expectedDigest = `sha256:${createHash('sha256').update(actualBytes).digest('hex')}`;
      expect(result.archiveDigest).toBe(expectedDigest);
      expect(result.archiveSizeBytes).toBe(actualBytes.byteLength);
      expect(await readFile(result.digestPath, 'utf8')).toBe(`${expectedDigest}  out.happier-plugin.tgz\n`);
    } finally {
      extractSpy.mockRestore();
      readFileSpy.mockRestore();
      await rm(parent, { recursive: true, force: true });
    }
  });

  it('preserves exact symlink, confinement, case-collision, and missing-entrypoint rejections without creating an archive', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'happier-w86-dx2-sec-'));
    try {
      // 1. Symlink in source tree rejected with exact diagnostic
      const symRoot = join(parent, 'sym-plugin');
      await writeBenchPluginFixture(symRoot, 1, 1);
      await symlink(join(symRoot, 'daemon.mjs'), join(symRoot, 'assets', 'link.mjs'));
      const symArchive = join(parent, 'sym.tgz');
      const symResult = await packLocalPlugin({ locator: symRoot, outPath: symArchive });
      expect(symResult).toMatchObject({
        ok: false,
        diagnostics: [expect.objectContaining({
          code: 'plugin_manifest_invalid',
          message: expect.stringContaining('unsupported symbolic link'),
        })],
      });
      await expect(readFile(symArchive)).rejects.toMatchObject({ code: 'ENOENT' });

      // 2. Output path inside plugin root rejected
      const confRoot = join(parent, 'conf-plugin');
      await writeBenchPluginFixture(confRoot, 1, 1);
      const confResult = await packLocalPlugin({ locator: confRoot, outPath: join(confRoot, 'inside.tgz') });
      expect(confResult).toMatchObject({
        ok: false,
        diagnostics: [expect.objectContaining({
          message: 'Plugin pack output must be outside the plugin package root',
        })],
      });

      // 3. Missing declared daemon entrypoint rejected with exact candidate code
      const missingEpRoot = join(parent, 'missing-ep');
      await writeBenchPluginFixture(missingEpRoot, 1, 1);
      await writeFile(join(missingEpRoot, 'package.json'), JSON.stringify({
        name: 'happier-plugin-w86-pack-cost',
        version: '1.0.0',
        keywords: ['happier-plugin'],
        happier: { manifest: '.happier-plugin/plugin.json' },
        files: ['.happier-plugin', 'assets'],
      }, null, 2), 'utf8');
      const epArchive = join(parent, 'missing-ep.tgz');
      const epResult = await packLocalPlugin({ locator: missingEpRoot, outPath: epArchive });
      expect(epResult).toMatchObject({
        ok: false,
        diagnostics: [expect.objectContaining({
          message: expect.stringContaining('Packed npm candidate rejected (declared_file_missing):'),
        })],
      });
      await expect(readFile(epArchive)).rejects.toMatchObject({ code: 'ENOENT' });

      // 4. Case-insensitive path collision rejected with exact archive_rejected code
      const caseRoot = join(parent, 'case-plugin');
      await writeBenchPluginFixture(caseRoot, 1, 1);
      await writeFile(join(caseRoot, 'assets', 'README.md'), 'upper\n', 'utf8');
      await writeFile(join(caseRoot, 'assets', 'readme.md'), 'lower\n', 'utf8');
      const caseArchive = join(parent, 'case.tgz');
      const caseResult = await packLocalPlugin({ locator: caseRoot, outPath: caseArchive });
      expect(caseResult).toMatchObject({
        ok: false,
        diagnostics: [expect.objectContaining({
          message: expect.stringContaining('Packed npm candidate rejected (archive_rejected): Archive path conflicts with'),
        })],
      });
      await expect(readFile(caseArchive)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });
});
