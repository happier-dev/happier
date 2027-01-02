import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PortableArchiveError, type PortableArchiveFile } from '../distribution/archive/types';
import { createPluginManifestV2Fixture } from '../testkit/manifestV2Fixture';

const ioMetrics = vi.hoisted(() => ({
  enabled: false,
  readDelayMs: 0,
  tarMaxReadSize: undefined as number | undefined,
  abortOnTarOpenCount: 0,
  abortController: null as AbortController | null,
  stagedPayloadReadFileCalls: 0,
  inFlightReadFiles: 0,
  peakConcurrentReadFiles: 0,
  stagedPayloadTarOpenCalls: 0,
  inFlightTarOpens: 0,
  peakConcurrentTarOpens: 0,
  inFlightTotalReads: 0,
  peakConcurrentTotalReads: 0,
  rejectedCauses: [] as unknown[],
  validatedInventories: [] as Array<readonly PortableArchiveFile[]>,
}));

function isStagedPayloadPath(filePath: unknown): boolean {
  const text = String(filePath).replaceAll('\\', '/');
  return text.includes('/.happier-plugin-pack-') && text.includes('/package/assets/');
}

function resetIoMetrics(): void {
  ioMetrics.enabled = false;
  ioMetrics.readDelayMs = 0;
  ioMetrics.tarMaxReadSize = undefined;
  ioMetrics.abortOnTarOpenCount = 0;
  ioMetrics.abortController = null;
  ioMetrics.stagedPayloadReadFileCalls = 0;
  ioMetrics.inFlightReadFiles = 0;
  ioMetrics.peakConcurrentReadFiles = 0;
  ioMetrics.stagedPayloadTarOpenCalls = 0;
  ioMetrics.inFlightTarOpens = 0;
  ioMetrics.peakConcurrentTarOpens = 0;
  ioMetrics.inFlightTotalReads = 0;
  ioMetrics.peakConcurrentTotalReads = 0;
  ioMetrics.rejectedCauses = [];
  ioMetrics.validatedInventories = [];
}

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: (async (...args: Parameters<typeof actual.readFile>) => {
      if (!ioMetrics.enabled || !isStagedPayloadPath(args[0])) {
        return await actual.readFile(...args);
      }
      ioMetrics.stagedPayloadReadFileCalls += 1;
      ioMetrics.inFlightReadFiles += 1;
      ioMetrics.inFlightTotalReads += 1;
      ioMetrics.peakConcurrentReadFiles = Math.max(ioMetrics.peakConcurrentReadFiles, ioMetrics.inFlightReadFiles);
      ioMetrics.peakConcurrentTotalReads = Math.max(ioMetrics.peakConcurrentTotalReads, ioMetrics.inFlightTotalReads);
      try {
        if (ioMetrics.readDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, ioMetrics.readDelayMs));
        }
        return await actual.readFile(...args);
      } finally {
        ioMetrics.inFlightReadFiles -= 1;
        ioMetrics.inFlightTotalReads -= 1;
      }
    }) as typeof actual.readFile,
  };
});

vi.mock('tar', async (importOriginal) => {
  const actual = await importOriginal<typeof import('tar')>();
  const actualFsPromises = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  const wrapCreate: typeof actual.c = ((options: Parameters<typeof actual.c>[0], files: Parameters<typeof actual.c>[1]) => {
    if (!ioMetrics.enabled) {
      return actual.c(options, files);
    }
    const baseFs = (options.fs ?? actualFsPromises) as typeof actualFsPromises;
    const instrumentedFs = {
      ...baseFs,
      open: (async (...args: Parameters<typeof actualFsPromises.open>) => {
        if (!isStagedPayloadPath(args[0])) {
          return await baseFs.open(...args);
        }
        ioMetrics.stagedPayloadTarOpenCalls += 1;
        if (
          ioMetrics.abortController
          && ioMetrics.abortOnTarOpenCount > 0
          && ioMetrics.stagedPayloadTarOpenCalls === ioMetrics.abortOnTarOpenCount
        ) {
          ioMetrics.abortController.abort(new Error('mid-tar-abort'));
        }
        ioMetrics.inFlightTarOpens += 1;
        ioMetrics.inFlightTotalReads += 1;
        ioMetrics.peakConcurrentTarOpens = Math.max(ioMetrics.peakConcurrentTarOpens, ioMetrics.inFlightTarOpens);
        ioMetrics.peakConcurrentTotalReads = Math.max(ioMetrics.peakConcurrentTotalReads, ioMetrics.inFlightTotalReads);
        let released = false;
        const release = () => {
          if (released) return;
          released = true;
          ioMetrics.inFlightTarOpens -= 1;
          ioMetrics.inFlightTotalReads -= 1;
        };
        try {
          if (ioMetrics.readDelayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, ioMetrics.readDelayMs));
          }
          const handle = await baseFs.open(...args);
          const originalClose = handle.close.bind(handle);
          handle.close = async () => {
            try {
              return await originalClose();
            } finally {
              release();
            }
          };
          return handle;
        } catch (error) {
          release();
          throw error;
        }
      }) as typeof actualFsPromises.open,
    };
    return actual.c({
      ...options,
      fs: instrumentedFs as typeof options.fs,
      ...(ioMetrics.tarMaxReadSize !== undefined ? { maxReadSize: ioMetrics.tarMaxReadSize } : {}),
    }, files);
  }) as typeof actual.c;
  return {
    ...actual,
    c: wrapCreate,
    create: wrapCreate,
  };
});

vi.mock('../distribution/archive/stage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../distribution/archive/stage')>();
  return {
    ...actual,
    rejectPortableArchiveCause: (cause: unknown, signal?: AbortSignal) => {
      if (ioMetrics.enabled) {
        ioMetrics.rejectedCauses.push(cause);
      }
      return actual.rejectPortableArchiveCause(cause, signal);
    },
    validateStagedNpmCompatiblePluginTree: async (params: Parameters<typeof actual.validateStagedNpmCompatiblePluginTree>[0]) => {
      if (ioMetrics.enabled) {
        ioMetrics.validatedInventories.push(params.inventory);
      }
      return await actual.validateStagedNpmCompatiblePluginTree(params);
    },
  };
});

import * as tar from 'tar';
import * as extractModule from '../distribution/archive/extract';
import * as fsPromises from 'node:fs/promises';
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

async function computeExpectedInventoryFromExtractedTree(packageRoot: string): Promise<PortableArchiveFile[]> {
  const results: PortableArchiveFile[] = [];
  async function walk(relDir: string, absDir: string): Promise<void> {
    const entries = await readdir(absDir, { withFileTypes: true });
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      const abs = join(absDir, entry.name);
      if (entry.isDirectory()) {
        await walk(rel, abs);
      } else if (entry.isFile()) {
        const bytes = await readFile(abs);
        results.push({
          path: rel,
          byteLength: bytes.byteLength,
          digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
        });
      }
    }
  }
  await walk('', packageRoot);
  results.sort((left, right) => left.path.localeCompare(right.path));
  return results;
}

beforeEach(() => {
  resetIoMetrics();
});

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
          code: 'plugin_package_build_failed',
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
      // (only constructible on case-sensitive filesystems; macOS APFS folds README.md and readme.md into one inode).
      const caseRoot = join(parent, 'case-plugin');
      await writeBenchPluginFixture(caseRoot, 1, 1);
      await writeFile(join(caseRoot, 'assets', 'README.md'), 'upper\n', 'utf8');
      await writeFile(join(caseRoot, 'assets', 'readme.md'), 'lower\n', 'utf8');
      const caseAssetNames = (await readdir(join(caseRoot, 'assets'))).filter(
        (name) => name.toLowerCase() === 'readme.md',
      );
      if (caseAssetNames.length === 2) {
        const caseArchive = join(parent, 'case.tgz');
        const caseResult = await packLocalPlugin({ locator: caseRoot, outPath: caseArchive });
        expect(caseResult).toMatchObject({
          ok: false,
          diagnostics: [expect.objectContaining({
            message: expect.stringContaining('Packed npm candidate rejected (archive_rejected): Archive path conflicts with'),
          })],
        });
        await expect(readFile(caseArchive)).rejects.toMatchObject({ code: 'ENOENT' });
      }
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });
});

describe('W96D-P3 packLocalPlugin single-pass stream-hashing during tar creation', () => {
  it('reads each staged payload file once during tar emission without unbounded Promise.all(readFile) and preserves byte-identical archive & inventory', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'happier-w96dp3-stream-hash-'));
    const pluginRoot = join(parent, 'plugin');
    const archivePath = join(parent, 'out.happier-plugin.tgz');
    const referenceArchivePath = join(parent, 'ref.happier-plugin.tgz');
    // 8 dirs x 5 files = 40 non-empty payload files + 1 empty file.
    await writeBenchPluginFixture(pluginRoot, 8, 5);
    await writeFile(join(pluginRoot, 'assets', 'empty.txt'), '', 'utf8');

    ioMetrics.enabled = true;
    ioMetrics.readDelayMs = 4;
    try {
      const result = await packLocalPlugin({
        locator: pluginRoot,
        outPath: archivePath,
        publication: { title: 'W96D-P3 Stream Hash Fixture' },
      });
      expect(result, result.ok ? '' : JSON.stringify(result.diagnostics)).toMatchObject({ ok: true });
      if (!result.ok) return;

      // Single-pass stream-hash cost contract:
      // - Zero pre-tar readFile calls across staged payload files (eliminates unbounded Promise.all RAM spike).
      // - Exact 1x disk read per non-empty staged payload file during tar emission (40 total, down from 80 = 2x).
      // - Peak concurrency bounded by tar's own pipeline (<= 4), never scaling to N = 40.
      const totalPayloadDiskReads = ioMetrics.stagedPayloadReadFileCalls + ioMetrics.stagedPayloadTarOpenCalls;
      const metricsSnapshot = JSON.stringify({
        stagedPayloadReadFileCalls: ioMetrics.stagedPayloadReadFileCalls,
        peakConcurrentReadFiles: ioMetrics.peakConcurrentReadFiles,
        stagedPayloadTarOpenCalls: ioMetrics.stagedPayloadTarOpenCalls,
        peakConcurrentTarOpens: ioMetrics.peakConcurrentTarOpens,
        totalPayloadDiskReads,
        peakConcurrentTotalReads: ioMetrics.peakConcurrentTotalReads,
      });
      expect(ioMetrics.stagedPayloadReadFileCalls, metricsSnapshot).toBe(0);
      expect(ioMetrics.peakConcurrentReadFiles, metricsSnapshot).toBe(0);
      expect(ioMetrics.stagedPayloadTarOpenCalls, metricsSnapshot).toBe(40);
      expect(totalPayloadDiskReads, metricsSnapshot).toBe(40);
      expect(ioMetrics.peakConcurrentTotalReads, metricsSnapshot).toBeLessThanOrEqual(4);

      ioMetrics.enabled = false;
      const extractedDir = join(parent, 'extracted');
      await mkdir(extractedDir, { recursive: true });
      await tar.x({ file: archivePath, cwd: extractedDir });

      // Inventory contract: exact byteLengths & sha256 digests (including 0-byte empty.txt), sorted by localeCompare.
      const expectedInventory = await computeExpectedInventoryFromExtractedTree(join(extractedDir, 'package'));
      expect(ioMetrics.validatedInventories).toHaveLength(1);
      expect(ioMetrics.validatedInventories[0]).toEqual(expectedInventory);
      expect(expectedInventory.find((file) => file.path === 'assets/empty.txt')).toEqual({
        path: 'assets/empty.txt',
        byteLength: 0,
        digest: `sha256:${createHash('sha256').digest('hex')}`,
      });

      // Archive byte-identity contract: re-packing extracted tree with tar.c yields 100% identical bytes.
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
      expect(result.archiveDigest).toBe(`sha256:${createHash('sha256').update(actualBytes).digest('hex')}`);
    } finally {
      resetIoMetrics();
      await rm(parent, { recursive: true, force: true });
    }
  });

  it('stream-hashes chunked AsyncIterable file bodies larger than tar maxReadSize in a single pass', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'happier-w96dp3-large-stream-'));
    const pluginRoot = join(parent, 'plugin');
    const archivePath = join(parent, 'large.happier-plugin.tgz');
    await writeBenchPluginFixture(pluginRoot, 0, 0);
    await mkdir(join(pluginRoot, 'assets'), { recursive: true });
    const largePayload = Buffer.alloc(16_384, 0x5a);
    for (let i = 0; i < largePayload.byteLength; i += 257) {
      largePayload[i] = i & 0xff;
    }
    await writeFile(join(pluginRoot, 'assets', 'large-stream.bin'), largePayload);

    ioMetrics.enabled = true;
    ioMetrics.tarMaxReadSize = 4096;
    try {
      const result = await packLocalPlugin({
        locator: pluginRoot,
        outPath: archivePath,
        publication: { title: 'W96D-P3 Large Stream Fixture' },
      });
      expect(result, result.ok ? '' : JSON.stringify(result.diagnostics)).toMatchObject({ ok: true });
      if (!result.ok) return;

      expect(ioMetrics.stagedPayloadReadFileCalls).toBe(0);
      expect(ioMetrics.stagedPayloadTarOpenCalls).toBe(1);
      expect(ioMetrics.validatedInventories).toHaveLength(1);
      expect(ioMetrics.validatedInventories[0]?.find((file) => file.path === 'assets/large-stream.bin')).toEqual({
        path: 'assets/large-stream.bin',
        byteLength: largePayload.byteLength,
        digest: `sha256:${createHash('sha256').update(largePayload).digest('hex')}`,
      });

      ioMetrics.enabled = false;
      const extractedDir = join(parent, 'extracted');
      await mkdir(extractedDir, { recursive: true });
      await tar.x({ file: archivePath, cwd: extractedDir });
      const extractedBytes = await readFile(join(extractedDir, 'package', 'assets', 'large-stream.bin'));
      expect(extractedBytes.equals(largePayload)).toBe(true);
    } finally {
      resetIoMetrics();
      await rm(parent, { recursive: true, force: true });
    }
  });

  it('enforces maxFiles, maxFileBytes, maxExpandedBytes with exact PortableArchiveError codes and cleans up on mid-tar AbortSignal', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'happier-w96dp3-limits-'));
    const pluginRoot = join(parent, 'plugin');
    await writeBenchPluginFixture(pluginRoot, 4, 4); // 16 payload files (~1 KiB each) + 3 core files = 19 files

    try {
      // 1. maxFiles -> archive_limit_files
      resetIoMetrics();
      ioMetrics.enabled = true;
      const maxFilesOut = join(parent, 'max-files.tgz');
      const maxFilesRes = await packLocalPlugin({
        locator: pluginRoot,
        outPath: maxFilesOut,
        archiveLimits: { maxFiles: 5 },
      });
      expect(maxFilesRes).toMatchObject({
        ok: false,
        diagnostics: [expect.objectContaining({
          message: expect.stringContaining('Archive contains too many files'),
        })],
      });
      expect(ioMetrics.rejectedCauses.some((cause) => cause instanceof PortableArchiveError && cause.code === 'archive_limit_files')).toBe(true);
      expect(ioMetrics.stagedPayloadTarOpenCalls).toBe(0);
      await expect(readFile(maxFilesOut)).rejects.toMatchObject({ code: 'ENOENT' });

      // 2. maxFileBytes -> archive_limit_file_bytes (rejected in tar filter before opening the oversized file)
      resetIoMetrics();
      ioMetrics.enabled = true;
      const maxFileBytesOut = join(parent, 'max-file-bytes.tgz');
      const maxFileBytesRes = await packLocalPlugin({
        locator: pluginRoot,
        outPath: maxFileBytesOut,
        archiveLimits: { maxFileBytes: 512 },
      });
      expect(maxFileBytesRes).toMatchObject({
        ok: false,
        diagnostics: [expect.objectContaining({
          message: expect.stringContaining('Archive file exceeds its byte limit:'),
        })],
      });
      expect(ioMetrics.rejectedCauses.some((cause) => cause instanceof PortableArchiveError && cause.code === 'archive_limit_file_bytes')).toBe(true);
      await expect(readFile(maxFileBytesOut)).rejects.toMatchObject({ code: 'ENOENT' });

      // 3. maxExpandedBytes -> archive_limit_expanded_bytes
      resetIoMetrics();
      ioMetrics.enabled = true;
      const maxExpandedOut = join(parent, 'max-expanded.tgz');
      const maxExpandedRes = await packLocalPlugin({
        locator: pluginRoot,
        outPath: maxExpandedOut,
        archiveLimits: { maxExpandedBytes: 4096 },
      });
      expect(maxExpandedRes).toMatchObject({
        ok: false,
        diagnostics: [expect.objectContaining({
          message: expect.stringContaining('Archive exceeds expanded-byte limit'),
        })],
      });
      expect(ioMetrics.rejectedCauses.some((cause) => cause instanceof PortableArchiveError && cause.code === 'archive_limit_expanded_bytes')).toBe(true);
      await expect(readFile(maxExpandedOut)).rejects.toMatchObject({ code: 'ENOENT' });

      // 4. Mid-tar AbortSignal -> clean staging_aborted rejection with no output archive left on disk
      resetIoMetrics();
      const abortController = new AbortController();
      ioMetrics.enabled = true;
      ioMetrics.readDelayMs = 2;
      ioMetrics.abortController = abortController;
      ioMetrics.abortOnTarOpenCount = 3;
      const abortOut = join(parent, 'aborted.tgz');
      const abortRes = await packLocalPlugin({
        locator: pluginRoot,
        outPath: abortOut,
        signal: abortController.signal,
      });
      expect(abortRes).toMatchObject({
        ok: false,
        diagnostics: [expect.objectContaining({
          message: expect.stringContaining('Packed npm candidate rejected (staging_aborted):'),
        })],
      });
      await expect(readFile(abortOut)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      resetIoMetrics();
      await rm(parent, { recursive: true, force: true });
    }
  });
});
