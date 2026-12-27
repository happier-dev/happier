import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { createRequire } from 'node:module';

import { ZipArchive } from 'archiver';
import * as tar from 'tar';
import { describe, expect, it } from 'vitest';

import { resolveProcessCustodyTargetExecutable } from '@happier-dev/cli-common/process';

const require = createRequire(import.meta.url);

type ToolArchiveManifestEntry = Readonly<{
  tool: string;
  platformDir: string;
  archiveName: string;
  archiveType: 'tar.gz' | 'zip';
  binaryName: string;
  version: string;
  licenseName?: string;
  extraBinaries?: readonly string[];
}>;

type CliRuntimeAssetArchiveManifestEntry = Readonly<{
  asset: string;
  platformDir: string;
  archiveName: string;
  archiveType: 'tar.gz' | 'zip';
  binaryName: string;
  version: string;
  licenseNames: readonly string[];
  runtimeAssetRelativePath: string;
}>;

type CliDistBuildManifestModule = Readonly<{
  writeCliDistBuildManifest: (entrypoint: string) => unknown;
  readCliRuntimeAssetIntegrity: (params: Readonly<{
    runtimeRoot: string;
    relativePath: string;
    entrypoint?: string;
  }>) => Readonly<{ ok: boolean; reason?: string; assetPath?: string | null }>;
}>;

type UnpackToolsModule = Readonly<{
  getPlatformDir: () => string;
  getToolsDir: () => string;
  getToolArchiveManifest: () => readonly ToolArchiveManifestEntry[];
  getCliRuntimeAssetArchiveManifest: () => readonly CliRuntimeAssetArchiveManifestEntry[];
  areToolsUnpacked: (toolsDir: string, platformDir?: string, tools?: readonly string[]) => boolean;
  unpackArchive: (archivePath: string, destDir: string) => Promise<void>;
  unpackTools: (options?: { platformDir?: string; toolsDir?: string; tools?: readonly string[] }) => Promise<{ success: boolean; alreadyUnpacked: boolean }>;
  readChecksumManifest: (manifestPath: string) => Map<string, string>;
  readArchiveChecksums: (archivesDir: string) => Map<string, string>;
  verifyArchiveChecksum: (archivePath: string, manifestPath?: string) => void;
}>;

async function sha256(path: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

async function createTarGz(sourceDir: string, archivePath: string, entries: readonly string[]): Promise<void> {
  const tarPath = `${archivePath}.tar`;
  await tar.create({ cwd: sourceDir, file: tarPath }, [...entries]);
  await pipeline(createReadStream(tarPath), createGzip(), createWriteStream(archivePath));
}

async function createZip(sourceDir: string, archivePath: string, entries: readonly string[]): Promise<void> {
  const archive = new ZipArchive();
  const output = createWriteStream(archivePath);
  const done = new Promise<void>((resolve, reject) => {
    output.on('close', () => resolve());
    archive.on('error', reject);
  });
  archive.pipe(output);
  for (const entry of entries) {
    archive.file(join(sourceDir, entry), { name: entry });
  }
  await archive.finalize();
  await done;
}

async function writeManifestChecksums(archivesDir: string, checksums: Record<string, string>): Promise<void> {
  await writeFile(join(archivesDir, 'checksums.sha256'), Object.entries(checksums).map(([name, sum]) => `${sum}  ${name}`).join('\n'));
}

async function writeRuntimeAssetChecksums(archivesDir: string, checksums: Record<string, string>): Promise<void> {
  await writeFile(
    join(archivesDir, 'checksums.runtime-assets.sha256'),
    `${Object.entries(checksums).map(([name, sum]) => `${sum}  ${name}`).join('\n')}\n`,
  );
}

describe('unpack-tools script', () => {
  it('extracts and reuses only the selected optional tool without contaminating its caller’s JSON stdout', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-optional-tool-'));
    const archives = join(root, 'archives');
    const staging = join(root, 'staging');
    await mkdir(archives, { recursive: true });
    await mkdir(staging);
    await writeFile(join(staging, 'difft'), 'difft');
    await writeFile(join(archives, 'difftastic-LICENSE'), 'license');
    const archive = join(archives, 'difftastic-x64-linux.tar.gz');
    await createTarGz(staging, archive, ['difft']);
    await writeManifestChecksums(archives, { 'difftastic-x64-linux.tar.gz': await sha256(archive) });
    const unpacker = require('../unpack-tools.cjs') as UnpackToolsModule;
    const options = { toolsDir: root, platformDir: 'x64-linux', tools: ['difftastic'] };
    // Source-bundle construction imports this tool in its JSON-producing
    // worker. Keep the real extraction and process stdout boundary together.
    const unpackInWorker = () => {
      const result = spawnSync(process.execPath, ['-e', `
        require(${JSON.stringify(require.resolve('../unpack-tools.cjs'))}).unpackTools(JSON.parse(process.argv[1]))
          .then(result => process.stdout.write(JSON.stringify(result)))
          .catch(error => { console.error(error); process.exitCode = 1; });
      `, JSON.stringify(options)], { encoding: 'utf8' });
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(0);
      const parsed = JSON.parse(result.stdout);
      expect(result.stderr.trim()).not.toBe('');
      return parsed;
    };
    expect(unpackInWorker()).toEqual({ success: true, alreadyUnpacked: false });
    expect(await readFile(join(root, 'unpacked/difft'), 'utf8')).toBe('difft');
    expect(unpacker.areToolsUnpacked(root, 'x64-linux')).toBe(false);
    expect(unpackInWorker()).toEqual({ success: true, alreadyUnpacked: true });
    await expect(unpacker.unpackTools({ ...options, tools: ['unknown'] })).rejects.toThrow('Unsupported tool');
  });
  it('manifest treats rg as the ripgrep runtime and retains zellij on every supported target', () => {
    const unpackTools = require('../unpack-tools.cjs') as UnpackToolsModule;
    const manifest = unpackTools.getToolArchiveManifest();
    expect(manifest).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tool: 'zellij',
          platformDir: 'x64-win32',
          archiveName: 'zellij-no-web-x86_64-pc-windows-msvc.zip',
          archiveType: 'zip',
          binaryName: 'zellij.exe',
          licenseName: 'zellij-LICENSE',
          version: '0.44.3',
        }),
        expect.objectContaining({
          tool: 'zellij',
          platformDir: 'arm64-darwin',
          archiveName: 'zellij-no-web-aarch64-apple-darwin.tar.gz',
          archiveType: 'tar.gz',
          binaryName: 'zellij',
          licenseName: 'zellij-LICENSE',
          version: '0.44.3',
        }),
      ]),
    );
    expect(manifest.filter((entry) => entry.tool === 'ripgrep')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ platformDir: 'x64-win32', binaryName: 'rg.exe' }),
        expect.objectContaining({ platformDir: 'arm64-darwin', binaryName: 'rg' }),
        expect.objectContaining({ platformDir: 'x64-linux', binaryName: 'rg' }),
      ]),
    );
    expect(manifest.filter((entry) => entry.tool === 'ripgrep'))
      .toEqual(expect.not.arrayContaining([expect.objectContaining({ extraBinaries: ['ripgrep.node'] })]));
  });

  it('does not treat rg and difftastic alone as fully unpacked for zellij platforms', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-unpack-tools-'));
    const unpacked = join(root, 'unpacked');
    await mkdir(unpacked, { recursive: true });
    await writeFile(join(unpacked, 'rg'), 'rg');
    await writeFile(join(unpacked, 'ripgrep.node'), 'node');
    await writeFile(join(unpacked, 'difft'), 'difft');

    const unpackTools = require('../unpack-tools.cjs') as UnpackToolsModule;
    expect(unpackTools.areToolsUnpacked(root, 'x64-linux')).toBe(false);
  });

  it('uses the requested platform when checking whether tools are already unpacked', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-unpack-tools-'));
    const unpacked = join(root, 'unpacked');
    await mkdir(unpacked, { recursive: true });
    await writeFile(join(unpacked, 'difft.exe'), 'difft');
    await writeFile(join(unpacked, 'rg.exe'), 'rg');
    await writeFile(join(unpacked, 'ripgrep.node'), 'node');
    await writeFile(join(unpacked, 'zellij.exe'), 'zellij');
    await writeFile(join(unpacked, 'difftastic-LICENSE'), 'difft license');
    await writeFile(join(unpacked, 'ripgrep-LICENSE'), 'rg license');
    await writeFile(join(unpacked, 'zellij-LICENSE'), 'zellij license');
    await writeFile(join(unpacked, '.happier-tools-manifest.json'), `${JSON.stringify({
      platformDir: 'x64-win32',
      tools: {
        difftastic: {
          version: '0',
          archiveName: 'difftastic-x64-win32.tar.gz',
        },
        ripgrep: {
          version: '0',
          archiveName: 'ripgrep-x64-win32.tar.gz',
        },
        zellij: {
          version: '0.44.3',
          archiveName: 'zellij-no-web-x86_64-pc-windows-msvc.zip',
        },
      },
    }, null, 2)}\n`);

    const unpackTools = require('../unpack-tools.cjs') as UnpackToolsModule;
    await expect(unpackTools.unpackTools({ platformDir: 'x64-win32', toolsDir: root })).resolves.toEqual({
      success: true,
      alreadyUnpacked: true,
    });
  });

  it('extracts tar.gz and zip archives, verifies checksums, copies licenses, and writes version markers', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-unpack-tools-'));
    const archives = join(root, 'archives');
    const staging = join(root, 'staging');
    await mkdir(archives, { recursive: true });
    await mkdir(staging, { recursive: true });

    await writeFile(join(staging, 'difft.exe'), 'difft');
    await writeFile(join(staging, 'rg.exe'), 'rg');
    await writeFile(join(staging, 'ripgrep.node'), 'node');
    await writeFile(join(staging, 'zellij.exe'), 'zellij');
    await writeFile(join(archives, 'difftastic-LICENSE'), 'difft license');
    await writeFile(join(archives, 'ripgrep-LICENSE'), 'rg license');
    await writeFile(join(archives, 'zellij-LICENSE'), 'zellij license');

    const difftArchive = join(archives, 'difftastic-x64-win32.tar.gz');
    const rgArchive = join(archives, 'ripgrep-x64-win32.tar.gz');
    const zellijArchive = join(archives, 'zellij-no-web-x86_64-pc-windows-msvc.zip');
    await createTarGz(staging, difftArchive, ['difft.exe']);
    await createTarGz(staging, rgArchive, ['rg.exe', 'ripgrep.node']);
    await createZip(staging, zellijArchive, ['zellij.exe']);
    await writeManifestChecksums(archives, {
      'difftastic-x64-win32.tar.gz': await sha256(difftArchive),
      'ripgrep-x64-win32.tar.gz': await sha256(rgArchive),
      'zellij-no-web-x86_64-pc-windows-msvc.zip': await sha256(zellijArchive),
    });

    const unpackTools = require('../unpack-tools.cjs') as UnpackToolsModule;
    await expect(unpackTools.unpackTools({ platformDir: 'x64-win32', toolsDir: root })).resolves.toEqual({
      success: true,
      alreadyUnpacked: false,
    });

    await expect(readFile(join(root, 'unpacked', 'zellij.exe'), 'utf8')).resolves.toBe('zellij');
    await expect(readFile(join(root, 'unpacked', 'zellij-LICENSE'), 'utf8')).resolves.toBe('zellij license');
    await expect(readFile(join(root, 'unpacked', '.happier-tools-manifest.json'), 'utf8')).resolves.toContain('"zellij"');
    await expect(stat(join(root, 'unpacked', 'zellij.exe'))).resolves.toMatchObject({ isFile: expect.any(Function) });
  });

  it('fails closed on checksum mismatch', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-unpack-tools-'));
    const archives = join(root, 'archives');
    const staging = join(root, 'staging');
    await mkdir(archives, { recursive: true });
    await mkdir(staging, { recursive: true });
    await writeFile(join(staging, 'difft'), 'difft');
    await writeFile(join(archives, 'difftastic-LICENSE'), 'difft license');
    const difftArchive = join(archives, 'difftastic-x64-linux.tar.gz');
    await createTarGz(staging, difftArchive, ['difft']);
    await writeManifestChecksums(archives, { 'difftastic-x64-linux.tar.gz': '0'.repeat(64) });

    const unpackTools = require('../unpack-tools.cjs') as UnpackToolsModule;
    await expect(unpackTools.unpackTools({ platformDir: 'x64-linux', toolsDir: root })).rejects.toThrow(/checksum/i);
  });

  it('fails closed when a manifest archive has no checksum entry', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-unpack-tools-'));
    const archives = join(root, 'archives');
    const staging = join(root, 'staging');
    await mkdir(archives, { recursive: true });
    await mkdir(staging, { recursive: true });
    await writeFile(join(staging, 'difft.exe'), 'difft');
    await writeFile(join(staging, 'rg.exe'), 'rg');
    await writeFile(join(staging, 'ripgrep.node'), 'node');
    await writeFile(join(staging, 'zellij.exe'), 'zellij');
    await writeFile(join(archives, 'difftastic-LICENSE'), 'difft license');
    await writeFile(join(archives, 'ripgrep-LICENSE'), 'rg license');
    await writeFile(join(archives, 'zellij-LICENSE'), 'zellij license');

    const difftArchive = join(archives, 'difftastic-x64-win32.tar.gz');
    const rgArchive = join(archives, 'ripgrep-x64-win32.tar.gz');
    const zellijArchive = join(archives, 'zellij-no-web-x86_64-pc-windows-msvc.zip');
    await createTarGz(staging, difftArchive, ['difft.exe']);
    await createTarGz(staging, rgArchive, ['rg.exe', 'ripgrep.node']);
    await createZip(staging, zellijArchive, ['zellij.exe']);
    await writeManifestChecksums(archives, {
      'difftastic-x64-win32.tar.gz': await sha256(difftArchive),
      'zellij-no-web-x86_64-pc-windows-msvc.zip': await sha256(zellijArchive),
    });

    const unpackTools = require('../unpack-tools.cjs') as UnpackToolsModule;
    await expect(unpackTools.unpackTools({ platformDir: 'x64-win32', toolsDir: root })).rejects.toThrow(/missing checksum/i);
  });

  it('shipped checksum file covers every manifest archive and matches archive bytes', async () => {
    const unpackTools = require('../unpack-tools.cjs') as UnpackToolsModule;
    const archivesDir = join(unpackTools.getToolsDir(), 'archives');
    const manifest = unpackTools.readChecksumManifest(join(archivesDir, 'checksums.sha256'));

    for (const entry of unpackTools.getToolArchiveManifest()) {
      expect(manifest.get(entry.archiveName), `${entry.archiveName} is missing from checksums.sha256`).toBeDefined();
      await expect(sha256(join(archivesDir, entry.archiveName))).resolves.toBe(manifest.get(entry.archiveName));
    }
  });

  it('covers, verifies, and smoke-unpacks every shipped tar.gz tool archive through the public helper', async () => {
    const unpackTools = require('../unpack-tools.cjs') as UnpackToolsModule;
    const archivesDir = join(unpackTools.getToolsDir(), 'archives');
    const manifestPath = join(archivesDir, 'checksums.sha256');
    const tempDir = await mkdtemp(join(tmpdir(), 'happier-unpack-tools-'));

    for (const entry of unpackTools.getToolArchiveManifest().filter((candidate) => candidate.archiveType === 'tar.gz')) {
      const archivePath = join(archivesDir, entry.archiveName);
      const unpackedDir = join(tempDir, entry.archiveName.replace(/\.tar\.gz$/, ''));

      expect(() => unpackTools.verifyArchiveChecksum(archivePath, manifestPath)).not.toThrow();
      await expect(unpackTools.unpackArchive(archivePath, unpackedDir)).resolves.toBeUndefined();
    }
  });

  it('smoke-unpacks the real shipped archives for the current platform', async () => {
    const unpackTools = require('../unpack-tools.cjs') as UnpackToolsModule;
    const platformDir = unpackTools.getPlatformDir();
    const root = await mkdtemp(join(tmpdir(), 'happier-unpack-tools-real-'));
    const sourceArchives = join(unpackTools.getToolsDir(), 'archives');
    const targetArchives = join(root, 'archives');
    await mkdir(targetArchives, { recursive: true });

    for (const entry of unpackTools.getToolArchiveManifest().filter((candidate) => candidate.platformDir === platformDir)) {
      await copyFile(join(sourceArchives, entry.archiveName), join(targetArchives, entry.archiveName));
      if (entry.licenseName) {
        await mkdir(dirname(join(targetArchives, entry.licenseName)), { recursive: true });
        await copyFile(join(sourceArchives, entry.licenseName), join(targetArchives, entry.licenseName));
      }
    }
    await copyFile(join(sourceArchives, 'checksums.sha256'), join(targetArchives, 'checksums.sha256'));

    await expect(unpackTools.unpackTools({ platformDir, toolsDir: root })).resolves.toEqual({
      success: true,
      alreadyUnpacked: false,
    });
  });
});

describe('unpack-tools CLI entry', () => {
  it.each(['source-only', 'missing archive', 'altered archive', 'archive without inventory'])(
    'handles a %s package at postinstall',
    async (layout) => {
      const root = await mkdtemp(join(tmpdir(), 'happier-unpack-tools-entry-'));
      try {
        const script = require.resolve('../unpack-tools.cjs');
        const scripts = join(root, 'scripts');
        const archives = join(root, 'tools', 'archives');
        await mkdir(scripts);
        await copyFile(script, join(scripts, 'unpack-tools.cjs'));
        const unpacker = require(script) as UnpackToolsModule;
        const archive = unpacker.getCliRuntimeAssetArchiveManifest().find(
          (entry) => entry.asset === 'process-custody' && entry.platformDir === unpacker.getPlatformDir(),
        )!;
        if (layout !== 'source-only') {
          await mkdir(archives, { recursive: true });
          if (layout !== 'archive without inventory') {
            await writeRuntimeAssetChecksums(archives, { [archive.archiveName]: '0'.repeat(64) });
          }
          if (layout !== 'missing archive') {
            await writeFile(join(archives, archive.archiveName), 'altered archive bytes');
          }
        }

        const result = spawnSync(process.execPath, [join(scripts, 'unpack-tools.cjs')], {
          cwd: root,
          encoding: 'utf8',
        });
        expect(result.status, result.stderr).toBe(layout === 'source-only' ? 0 : 1);
        if (layout === 'missing archive') expect(result.stderr).toContain(`Archive not found: ${join(archives, archive.archiveName)}`);
        if (layout === 'altered archive') expect(result.stderr).toContain(`Archive checksum mismatch for ${archive.archiveName}`);
        expect(existsSync(join(root, 'tools', 'unpacked', '.happier-tools-manifest.json'))).toBe(false);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it('finishes a successful postinstall unpack through natural exit, never process.exit()', async () => {
    // process.exit() can wedge Node 24 in NodePlatform::Shutdown (nodejs/node#54918);
    // the CI install hung right after this script printed its success line.
    const cliRoot = resolve(dirname(require.resolve('../unpack-tools.cjs')), '..');
    const root = await mkdtemp(join(tmpdir(), 'happier-unpack-tools-entry-'));
    await mkdir(join(root, 'scripts'), { recursive: true });
    await copyFile(join(cliRoot, 'scripts', 'unpack-tools.cjs'), join(root, 'scripts', 'unpack-tools.cjs'));
    await cp(join(cliRoot, 'tools', 'archives'), join(root, 'tools', 'archives'), { recursive: true });
    const exitLog = join(root, 'process-exit.log');
    const preload = join(root, 'record-process-exit.cjs');
    await writeFile(preload, [
      "const fs = require('node:fs');",
      'const exit = process.exit;',
      'process.exit = function recordedExit(code) {',
      "  fs.writeFileSync(process.env.HAPPIER_TEST_EXIT_LOG, String(code));",
      '  return exit.call(process, code);',
      '};',
    ].join('\n'));

    const result = spawnSync(process.execPath, ['--require', preload, join(root, 'scripts', 'unpack-tools.cjs')], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        HAPPIER_TEST_EXIT_LOG: exitLog,
        NODE_PATH: [join(cliRoot, 'node_modules'), join(cliRoot, '..', '..', 'node_modules')].join(delimiter),
      },
    });

    expect(result.stdout).toBe('');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain('Tools unpacked successfully');
    expect(existsSync(exitLog)).toBe(false);
  });
});

describe('unpack-tools managed runtime asset', () => {
  const NPM_PLATFORM_DIRS = ['arm64-darwin', 'x64-darwin', 'arm64-linux', 'x64-linux', 'x64-win32'] as const;

  it('declares one CLIProxyAPI managed wrapper archive for every npm-supported platform', () => {
    const unpackTools = require('../unpack-tools.cjs') as UnpackToolsModule;
    const manifest = unpackTools.getCliRuntimeAssetArchiveManifest().filter((entry) => entry.asset === 'cliproxyapi-managed');
    expect(manifest.map((entry) => entry.platformDir).sort())
      .toEqual([...NPM_PLATFORM_DIRS].sort());
    for (const entry of manifest) {
      expect(entry.asset).toBe('cliproxyapi-managed');
      expect(entry.binaryName).toBe(
        entry.platformDir === 'x64-win32'
          ? 'happier-cliproxyapi-managed.exe'
          : 'happier-cliproxyapi-managed',
      );
      // The declared launch path is the plugin's own contract; the postinstall
      // owner must materialize exactly `tools/unpacked/<binary>`.
      expect(entry.runtimeAssetRelativePath).toBe(`tools/unpacked/${entry.binaryName}`);
    }
  });

  it('installs a distribution containing only the process custody archive', async () => {
    const toolsDir = await mkdtemp(join(tmpdir(), 'happier-custody-archive-'));
    const archives = join(toolsDir, 'archives');
    const staging = join(toolsDir, 'staging');
    await mkdir(archives);
    await mkdir(staging);
    await writeFile(join(staging, 'happier-process-custody'), 'custody-bytes');
    const archiveName = 'happier-process-custody-arm64-linux.tar.gz';
    const archive = join(archives, archiveName);
    await createTarGz(staging, archive, ['happier-process-custody']);
    await writeRuntimeAssetChecksums(archives, { [archiveName]: await sha256(archive) });

    const unpacker = require('../unpack-tools.cjs') as UnpackToolsModule;
    const options = { platformDir: 'arm64-linux', toolsDir };
    await expect(unpacker.unpackTools(options)).resolves.toEqual({ success: true, alreadyUnpacked: false });
    await expect(readFile(join(toolsDir, 'unpacked', 'happier-process-custody'), 'utf8')).resolves.toBe('custody-bytes');
    await expect(unpacker.unpackTools(options)).resolves.toEqual({ success: true, alreadyUnpacked: true });
  });

  it.each(['x64-win32', 'arm64-linux'])('installs the Linux helpers for containers on %s, also over an older install', async (platformDir) => {
    const toolsDir = await mkdtemp(join(tmpdir(), 'happier-custody-targets-'));
    const archives = join(toolsDir, 'archives');
    await mkdir(archives);
    const checksums: Record<string, string> = {};
    const stage = async (platform: string) => {
      const binary = platform === 'x64-win32' ? 'happier-process-custody.exe' : 'happier-process-custody';
      const staging = await mkdtemp(join(toolsDir, 'staging-'));
      await writeFile(join(staging, binary), `custody ${platform}`);
      const archiveName = `happier-process-custody-${platform}.tar.gz`;
      await createTarGz(staging, join(archives, archiveName), [binary]);
      checksums[archiveName] = await sha256(join(archives, archiveName));
      await writeRuntimeAssetChecksums(archives, checksums);
      return binary;
    };
    const unpacker = require('../unpack-tools.cjs') as UnpackToolsModule;
    const hostBinary = await stage(platformDir);
    await unpacker.unpackTools({ platformDir, toolsDir });
    for (const platform of ['x64-linux', 'arm64-linux']) await stage(platform);

    await expect(unpacker.unpackTools({ platformDir, toolsDir })).resolves.toEqual({ success: true, alreadyUnpacked: false });
    for (const arch of ['x64', 'arm64'] as const) {
      const helper = resolveProcessCustodyTargetExecutable(arch, 'linux', (...segments) => join(toolsDir, '..', ...segments.map(segment => segment === 'tools' ? basename(toolsDir) : segment)));
      expect(helper, arch).not.toBeNull();
      await expect(readFile(helper!, 'utf8')).resolves.toBe(`custody ${arch}-linux`);
      if (process.platform !== 'win32') expect((await stat(helper!)).mode & 0o111).not.toBe(0);
    }
    await expect(readFile(join(toolsDir, 'unpacked', hostBinary), 'utf8')).resolves.toBe(`custody ${platformDir}`);
    await expect(unpacker.unpackTools({ platformDir, toolsDir })).resolves.toEqual({ success: true, alreadyUnpacked: true });
  });

  it('unpacks separate custody and managed wrapper archives and records wrapper integrity', async () => {
    const cliDistBuildManifest = require('@happier-dev/cli-common/cliDistBuildManifest') as CliDistBuildManifestModule;
    const runtimeRoot = await mkdtemp(join(tmpdir(), 'happier-runtime-asset-'));
    const toolsRoot = join(runtimeRoot, 'tools');
    const archives = join(toolsRoot, 'archives');
    const staging = join(runtimeRoot, 'staging');
    const packageDist = join(runtimeRoot, 'package-dist');
    await mkdir(archives, { recursive: true });
    await mkdir(staging, { recursive: true });
    await mkdir(packageDist, { recursive: true });
    await writeFile(join(packageDist, 'index.mjs'), 'export default 1;\n');
    cliDistBuildManifest.writeCliDistBuildManifest(join(packageDist, 'index.mjs'));

    await writeFile(join(staging, 'difft'), 'difft');
    await writeFile(join(staging, 'rg'), 'rg');
    await writeFile(join(staging, 'ripgrep.node'), 'node');
    await writeFile(join(staging, 'zellij'), 'zellij');
    await writeFile(join(staging, 'happier-cliproxyapi-managed'), 'wrapper-bytes');
    await writeFile(join(staging, 'happier-process-custody'), 'custody-bytes');
    await writeFile(join(staging, 'CLIProxyAPI-LICENSE'), 'cpx license');
    await writeFile(join(staging, 'CLIProxyAPI-THIRD-PARTY-NOTICES'), 'cpx notices');
    await writeFile(join(archives, 'difftastic-LICENSE'), 'difft license');
    await writeFile(join(archives, 'ripgrep-LICENSE'), 'rg license');
    await writeFile(join(archives, 'zellij-LICENSE'), 'zellij license');

    const difftArchive = join(archives, 'difftastic-arm64-linux.tar.gz');
    const rgArchive = join(archives, 'ripgrep-arm64-linux.tar.gz');
    const zellijArchive = join(archives, 'zellij-no-web-aarch64-unknown-linux-musl.tar.gz');
    const wrapperArchive = join(archives, 'happier-cliproxyapi-managed-arm64-linux.tar.gz');
    const custodyArchive = join(archives, 'happier-process-custody-arm64-linux.tar.gz');
    await createTarGz(staging, custodyArchive, ['happier-process-custody']);
    await createTarGz(staging, difftArchive, ['difft']);
    await createTarGz(staging, rgArchive, ['rg', 'ripgrep.node']);
    await createTarGz(staging, zellijArchive, ['zellij']);
    await createTarGz(staging, wrapperArchive, [
      'happier-cliproxyapi-managed',
      'CLIProxyAPI-LICENSE',
      'CLIProxyAPI-THIRD-PARTY-NOTICES',
    ]);
    await writeManifestChecksums(archives, {
      'difftastic-arm64-linux.tar.gz': await sha256(difftArchive),
      'ripgrep-arm64-linux.tar.gz': await sha256(rgArchive),
      'zellij-no-web-aarch64-unknown-linux-musl.tar.gz': await sha256(zellijArchive),
    });
    // The publication pipeline records built runtime assets in their own
    // generated inventory; the postinstall owner reads both as one.
    await writeRuntimeAssetChecksums(archives, {
      'happier-cliproxyapi-managed-arm64-linux.tar.gz': await sha256(wrapperArchive),
      'happier-process-custody-arm64-linux.tar.gz': await sha256(custodyArchive),
    });

    const unpackTools = require('../unpack-tools.cjs') as UnpackToolsModule;
    await expect(unpackTools.unpackTools({ platformDir: 'arm64-linux', toolsDir: toolsRoot }))
      .resolves.toEqual({ success: true, alreadyUnpacked: false });

    const wrapperPath = join(toolsRoot, 'unpacked', 'happier-cliproxyapi-managed');
    await expect(readFile(wrapperPath, 'utf8')).resolves.toBe('wrapper-bytes');
    await expect(readFile(
      join(toolsRoot, 'unpacked', 'happier-process-custody'),
      'utf8',
    )).resolves.toBe('custody-bytes');

    const integrity = cliDistBuildManifest.readCliRuntimeAssetIntegrity({
      runtimeRoot,
      relativePath: 'tools/unpacked/happier-cliproxyapi-managed',
    });
    expect(integrity).toMatchObject({ ok: true, assetPath: wrapperPath });
  });

  it('fails closed when a staged wrapper archive has no checksum entry', async () => {
    const runtimeRoot = await mkdtemp(join(tmpdir(), 'happier-runtime-asset-'));
    const toolsRoot = join(runtimeRoot, 'tools');
    const archives = join(toolsRoot, 'archives');
    const staging = join(runtimeRoot, 'staging');
    await mkdir(archives, { recursive: true });
    await mkdir(staging, { recursive: true });
    await writeFile(join(staging, 'difft'), 'difft');
    await writeFile(join(staging, 'rg'), 'rg');
    await writeFile(join(staging, 'ripgrep.node'), 'node');
    await writeFile(join(staging, 'zellij'), 'zellij');
    await writeFile(join(staging, 'happier-cliproxyapi-managed'), 'wrapper-bytes');
    await writeFile(join(archives, 'difftastic-LICENSE'), 'difft license');
    await writeFile(join(archives, 'ripgrep-LICENSE'), 'rg license');
    await writeFile(join(archives, 'zellij-LICENSE'), 'zellij license');
    const difftArchive = join(archives, 'difftastic-arm64-linux.tar.gz');
    const rgArchive = join(archives, 'ripgrep-arm64-linux.tar.gz');
    const zellijArchive = join(archives, 'zellij-no-web-aarch64-unknown-linux-musl.tar.gz');
    const wrapperArchive = join(archives, 'happier-cliproxyapi-managed-arm64-linux.tar.gz');
    await createTarGz(staging, difftArchive, ['difft']);
    await createTarGz(staging, rgArchive, ['rg', 'ripgrep.node']);
    await createTarGz(staging, zellijArchive, ['zellij']);
    await createTarGz(staging, wrapperArchive, ['happier-cliproxyapi-managed']);
    await writeManifestChecksums(archives, {
      'difftastic-arm64-linux.tar.gz': await sha256(difftArchive),
      'ripgrep-arm64-linux.tar.gz': await sha256(rgArchive),
      'zellij-no-web-aarch64-unknown-linux-musl.tar.gz': await sha256(zellijArchive),
    });

    const unpackTools = require('../unpack-tools.cjs') as UnpackToolsModule;
    await expect(unpackTools.unpackTools({ platformDir: 'arm64-linux', toolsDir: toolsRoot }))
      .rejects.toThrow(/missing checksum/i);
  });

  it('does not report tools unpacked while a staged wrapper is still missing', async () => {
    const runtimeRoot = await mkdtemp(join(tmpdir(), 'happier-runtime-asset-'));
    const toolsRoot = join(runtimeRoot, 'tools');
    const archives = join(toolsRoot, 'archives');
    const unpacked = join(toolsRoot, 'unpacked');
    await mkdir(archives, { recursive: true });
    await mkdir(unpacked, { recursive: true });
    for (const name of [
      'difft', 'rg', 'ripgrep.node', 'zellij',
      'difftastic-LICENSE', 'ripgrep-LICENSE', 'zellij-LICENSE',
      'CLIProxyAPI-LICENSE', 'CLIProxyAPI-THIRD-PARTY-NOTICES',
    ]) {
      await writeFile(join(unpacked, name), name);
    }
    await writeFile(join(unpacked, '.happier-tools-manifest.json'), `${JSON.stringify({
      platformDir: 'arm64-linux',
      tools: { difftastic: { version: '0' }, ripgrep: { version: '0' }, zellij: { version: '0.44.3' } },
    })}\n`);
    await writeFile(join(archives, 'happier-cliproxyapi-managed-arm64-linux.tar.gz'), 'archive');
    await writeManifestChecksums(archives, { 'happier-cliproxyapi-managed-arm64-linux.tar.gz': '0'.repeat(64) });

    const unpackTools = require('../unpack-tools.cjs') as UnpackToolsModule;
    expect(unpackTools.areToolsUnpacked(toolsRoot, 'arm64-linux')).toBe(false);
  });

  it('fails closed when the two archive inventories disagree about one archive', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-runtime-asset-'));
    const archives = join(root, 'archives');
    await mkdir(archives, { recursive: true });
    await writeManifestChecksums(archives, { 'happier-cliproxyapi-managed-arm64-linux.tar.gz': '0'.repeat(64) });
    await writeRuntimeAssetChecksums(archives, { 'happier-cliproxyapi-managed-arm64-linux.tar.gz': '1'.repeat(64) });

    const unpackTools = require('../unpack-tools.cjs') as UnpackToolsModule;
    expect(() => unpackTools.readArchiveChecksums(archives)).toThrow(/duplicate checksum entry/i);
  });
});
