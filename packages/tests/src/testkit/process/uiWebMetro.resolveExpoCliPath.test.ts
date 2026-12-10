import { describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { __testables } from './uiWebMetro';

describe('uiWebMetro resolveExpoCliPath', () => {
  it('launches Expo from the UI workspace when both installations exist', async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'happier-uiwebmetro-'));
    const uiWorkspaceDir = resolve(rootDir, 'apps', 'ui');
    const rootExpoCli = resolve(rootDir, 'node_modules', 'expo', 'bin', 'cli');
    const workspaceExpoCli = resolve(uiWorkspaceDir, 'node_modules', 'expo', 'bin', 'cli');

    for (const cliPath of [rootExpoCli, workspaceExpoCli]) {
      await mkdir(resolve(cliPath, '..'), { recursive: true });
      await writeFile(cliPath, '');
    }

    expect(__testables.resolveExpoCliPath({ rootDir, uiWorkspaceDir })).toBe(workspaceExpoCli);
  });

  it('retains the root CLI for installations without a UI-local CLI', async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'happier-uiwebmetro-'));
    const uiWorkspaceDir = resolve(rootDir, 'apps', 'ui');
    const rootExpoCli = resolve(rootDir, 'node_modules', 'expo', 'bin', 'cli');

    await mkdir(resolve(rootExpoCli, '..'), { recursive: true });
    await writeFile(rootExpoCli, '');

    expect(__testables.resolveExpoCliPath({ rootDir, uiWorkspaceDir })).toBe(rootExpoCli);
  });
});
