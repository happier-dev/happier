import { copyFileSync, linkSync, mkdirSync, rmSync } from 'node:fs';
import { symlink, writeFile } from 'node:fs/promises';
import { dirname, relative } from 'node:path';

import { publishRuntimeFile } from './publishRuntimeFile.js';
import { resolveDesiredShimTargets } from './resolveDesiredShimTargets.js';

export interface SyncInstalledFirstPartyShimsResult {
  shimPaths: string[];
}

export async function syncInstalledFirstPartyShims(
  params: Parameters<typeof resolveDesiredShimTargets>[0],
): Promise<SyncInstalledFirstPartyShimsResult> {
  const targets = await resolveDesiredShimTargets(params);

  if (params.sourceLaunch) {
    for (const { shimPath, binaryPath, args = [] } of targets) {
      const quote = process.platform === 'win32'
        ? (value: string) => `"${value.replaceAll('%', '%%')}"`
        : (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
      const invocation = [binaryPath, ...args].map(quote).join(' ');
      const script = process.platform === 'win32'
        ? `@echo off\r\nsetlocal DisableDelayedExpansion\r\n${invocation} %*\r\nexit /b %errorlevel%\r\n`
        : `#!/bin/sh\nexec ${invocation} "$@"\n`;
      // A Session can invoke the stable command while its daemon reloads.
      await publishRuntimeFile(shimPath, path => writeFile(path, script, { mode: 0o755, flag: 'wx' }));
    }
    return { shimPaths: targets.map(target => target.shimPath) };
  }

  if (process.platform === 'win32') {
    for (const { shimPath, binaryPath } of targets) {
      mkdirSync(dirname(shimPath), { recursive: true });
      rmSync(shimPath, { force: true, recursive: true });
      try {
        linkSync(binaryPath, shimPath);
      } catch {
        copyFileSync(binaryPath, shimPath);
      }
    }
    return {
      shimPaths: targets.map((target) => target.shimPath),
    };
  }

  for (const { shimPath, binaryPath } of targets) {
    await publishRuntimeFile(shimPath, path => symlink(relative(dirname(shimPath), binaryPath), path));
  }

  return {
    shimPaths: targets.map((target) => target.shimPath),
  };
}
