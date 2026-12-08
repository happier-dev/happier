import { copyFileSync, linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CliUpdateFactsSchema } from '@happier-dev/protocol';

import { readCliUpdateFacts } from './cliUpdateFacts';

describe('readCliUpdateFacts (K5)', () => {
  let homeDir = '';
  beforeEach(() => {
    homeDir = mkdtempSync(join(tmpdir(), 'happier-cli-update-facts-'));
  });
  afterEach(() => {
    rmSync(homeDir, { recursive: true, force: true });
  });

  function installManaged(root: string, versionId: string, binaryName = 'happier'): string {
    const versionDir = join(homeDir, root, 'versions', versionId);
    mkdirSync(versionDir, { recursive: true });
    writeFileSync(join(versionDir, binaryName), 'binary');
    writeFileSync(join(homeDir, root, 'current.version'), `${versionId}\n`);
    return join(versionDir, binaryName);
  }

  it('reports a managed install with its ring-filtered latest, update command and last outcome', () => {
    const execPath = installManaged('cli-preview', '0.2.13-preview.1');
    mkdirSync(join(homeDir, 'cache'), { recursive: true });
    writeFileSync(join(homeDir, 'cache', 'update.preview.json'), JSON.stringify({ checkedAt: 1, latest: '0.2.14-preview.3' }));
    writeFileSync(join(homeDir, 'cli-preview', 'last-update.json'), JSON.stringify({
      targetVersion: '0.2.13-preview.1', outcome: 'pendingReconnect', at: 5, message: null,
    }));

    const facts = readCliUpdateFacts({
      homeDir,
      publicReleaseRing: 'preview',
      currentVersion: '0.2.13-preview.1',
      execPath,
      invokedPath: execPath,
      platform: 'linux',
      npmPackageName: '@happier-dev/cli',
    });

    expect(CliUpdateFactsSchema.parse(facts)).toEqual({
      currentVersion: '0.2.13-preview.1',
      latestVersion: '0.2.14-preview.3',
      channel: 'preview',
      installSource: 'managed',
      updateCommand: 'hprev self update',
      canUpdateRemotely: true,
      lastUpdate: { targetVersion: '0.2.13-preview.1', outcome: 'pendingReconnect', at: 5, message: null },
    });
  });

  it('keeps remote updates unavailable for a managed Windows install', () => {
    const execPath = installManaged('cli', '0.2.13', 'happier.exe');
    expect(readCliUpdateFacts({
      homeDir, publicReleaseRing: 'stable', currentVersion: '0.2.13', execPath, invokedPath: execPath, platform: 'win32', npmPackageName: '@happier-dev/cli',
    })).toMatchObject({ installSource: 'managed', canUpdateRemotely: false, updateCommand: 'happier self update' });
  });

  it('reports the verified installed update while the previous daemon runs, and clears it when it starts', () => {
    const previous = '0.2.24';
    const target = '0.2.25';
    const previousBinary = installManaged('cli', previous);
    const targetBinary = installManaged('cli', target);
    const updateRecord = { targetVersion: target, outcome: 'succeeded', at: 5, message: null };
    const writeUpdateRecord = (record: unknown) => writeFileSync(join(homeDir, 'cli', 'last-update.json'), JSON.stringify(record));
    const read = (currentVersion: string, execPath: string) => CliUpdateFactsSchema.parse(readCliUpdateFacts({
      homeDir, publicReleaseRing: 'stable', currentVersion, execPath, invokedPath: execPath, platform: 'linux', npmPackageName: '@happier-dev/cli',
    }));

    writeUpdateRecord(updateRecord);
    expect(read(previous, previousBinary).restartRequiredVersion).toBe(target);
    expect(read(target, targetBinary).restartRequiredVersion).toBeUndefined();

    // A restore outside self update can change the active install without writing this record.
    installManaged('cli', previous);
    expect(read(previous, previousBinary).restartRequiredVersion).toBeUndefined();

    installManaged('cli', target);
    writeUpdateRecord({ ...updateRecord, outcome: 'pendingReconnect' });
    expect(read(previous, previousBinary).restartRequiredVersion).toBeUndefined();
  });

  it.each(['hardlink', 'copy'] as const)('recognizes a managed home bin %s without enabling Windows remote updates', (shortcut) => {
    const versionDir = join(homeDir, 'cli', 'versions', '0.2.13');
    mkdirSync(versionDir, { recursive: true });
    const payload = join(versionDir, 'happier.exe');
    writeFileSync(payload, 'binary');
    writeFileSync(join(homeDir, 'cli', 'current.version'), '0.2.13\n');
    const shim = join(homeDir, 'bin', 'happier.exe');
    mkdirSync(join(homeDir, 'bin'), { recursive: true });
    if (shortcut === 'hardlink') linkSync(payload, shim);
    else copyFileSync(payload, shim);

    expect(readCliUpdateFacts({
      homeDir, publicReleaseRing: 'stable', currentVersion: '0.2.13', execPath: shim, invokedPath: shim, platform: 'win32', npmPackageName: '@happier-dev/cli',
    })).toMatchObject({ installSource: 'managed', canUpdateRemotely: false, updateCommand: 'happier self update' });
  });

  it('follows the default and channel shortcut owners without attributing them to another ring', () => {
    installManaged('cli', '0.2.13', 'happier.exe');
    const payload = installManaged('cli-preview', '0.2.14-preview.1', 'happier.exe');
    writeFileSync(join(homeDir, 'default-cli-release-channel.json'), JSON.stringify({ releaseChannel: 'preview' }));
    mkdirSync(join(homeDir, 'bin'), { recursive: true });

    for (const name of ['happier.exe', 'hprev.exe']) {
      const shim = join(homeDir, 'bin', name);
      copyFileSync(payload, shim);
      const params = { homeDir, currentVersion: '0.2.14-preview.1', execPath: shim, invokedPath: shim, platform: 'win32' as const, npmPackageName: '@happier-dev/cli' };
      expect(readCliUpdateFacts({ ...params, publicReleaseRing: 'preview' })).toMatchObject({
        installSource: 'managed', updateCommand: 'hprev self update', canUpdateRemotely: false,
      });
      expect(readCliUpdateFacts({ ...params, publicReleaseRing: 'stable' })).toMatchObject({
        installSource: 'other', updateCommand: null, canUpdateRemotely: false,
      });
    }
  });

  it('does not attribute a hardlink outside this install to its managed payload', () => {
    const payload = installManaged('cli', '0.2.13', 'happier.exe');
    for (const destination of ['other-home/bin', 'somewhere']) {
      const directory = join(homeDir, destination);
      mkdirSync(directory, { recursive: true });
      const shim = join(directory, 'happier.exe');
      linkSync(payload, shim);
      expect(readCliUpdateFacts({
        homeDir, publicReleaseRing: 'stable', currentVersion: '0.2.13', execPath: shim, invokedPath: shim, platform: 'win32', npmPackageName: '@happier-dev/cli',
      })).toMatchObject({ installSource: 'other', updateCommand: null, canUpdateRemotely: false });
    }
  });

  it('requires the install version marker even for a managed home bin shortcut', () => {
    const shim = join(homeDir, 'bin', 'happier.exe');
    mkdirSync(join(homeDir, 'bin'), { recursive: true });
    writeFileSync(shim, 'binary');
    expect(readCliUpdateFacts({
      homeDir, publicReleaseRing: 'stable', currentVersion: '0.2.13', execPath: shim, invokedPath: shim, platform: 'win32', npmPackageName: '@happier-dev/cli',
    })).toMatchObject({ installSource: 'other', updateCommand: null, canUpdateRemotely: false });
  });

  it('names the package manager\'s command for an npm install and never offers a remote update', () => {
    const packageRoot = join(homeDir, 'global', 'node_modules', '@happier-dev', 'cli');
    mkdirSync(join(packageRoot, 'bin'), { recursive: true });
    writeFileSync(join(packageRoot, 'package.json'), JSON.stringify({ name: '@happier-dev/cli' }));
    writeFileSync(join(packageRoot, 'bin', 'happier.mjs'), '');

    expect(readCliUpdateFacts({
      homeDir,
      publicReleaseRing: 'stable',
      currentVersion: '0.2.12',
      execPath: '/usr/bin/node',
      invokedPath: join(packageRoot, 'bin', 'happier.mjs'),
      platform: 'linux',
      npmPackageName: '@happier-dev/cli',
    })).toMatchObject({
      installSource: 'npm',
      updateCommand: 'npm install -g @happier-dev/cli@latest',
      canUpdateRemotely: false,
      lastUpdate: null,
      latestVersion: null,
    });
  });

  it.skipIf(process.platform === 'win32')('never names Homebrew for a CLI that only runs on a Homebrew Node', () => {
    // Homebrew's Node resolves into its own keg (`Cellar/node/<version>/bin/node`); that keg is
    // Node's, not this CLI's, so it neither names `brew upgrade node` nor hides the npm install.
    const nodeKeg = join(homeDir, 'homebrew', 'Cellar', 'node', '22.9.0', 'bin', 'node');
    mkdirSync(join(nodeKeg, '..'), { recursive: true });
    writeFileSync(nodeKeg, 'binary');
    mkdirSync(join(homeDir, 'homebrew', 'opt'), { recursive: true });
    symlinkSync(join('..', 'Cellar', 'node', '22.9.0'), join(homeDir, 'homebrew', 'opt', 'node'));
    const packageRoot = join(homeDir, 'homebrew', 'lib', 'node_modules', '@happier-dev', 'cli');
    mkdirSync(join(packageRoot, 'bin'), { recursive: true });
    writeFileSync(join(packageRoot, 'package.json'), JSON.stringify({ name: '@happier-dev/cli' }));
    writeFileSync(join(packageRoot, 'bin', 'happier.mjs'), '');
    const checkout = join(homeDir, 'src', 'happier', 'apps', 'cli', 'dist', 'index.mjs');
    mkdirSync(join(checkout, '..'), { recursive: true });
    writeFileSync(checkout, '');

    const read = (invokedPath: string) => readCliUpdateFacts({
      homeDir, publicReleaseRing: 'stable', currentVersion: '1.0.0', execPath: nodeKeg, invokedPath, platform: 'darwin', npmPackageName: '@happier-dev/cli',
    });
    expect(read(join(packageRoot, 'bin', 'happier.mjs'))).toMatchObject({
      installSource: 'npm',
      updateCommand: 'npm install -g @happier-dev/cli@latest',
    });
    expect(read(checkout)).toMatchObject({ installSource: 'other', updateCommand: null });
  });

  it('treats a binary outside the managed layout as other, with no command', () => {
    const stray = join(homeDir, 'somewhere', 'happier');
    mkdirSync(join(homeDir, 'somewhere'), { recursive: true });
    writeFileSync(stray, 'binary');
    installManaged('cli', '0.2.13');
    expect(readCliUpdateFacts({
      homeDir, publicReleaseRing: 'stable', currentVersion: '0.2.13', execPath: stray, invokedPath: stray, platform: 'linux', npmPackageName: '@happier-dev/cli',
    })).toMatchObject({ installSource: 'other', updateCommand: null, canUpdateRemotely: false });
  });
});
