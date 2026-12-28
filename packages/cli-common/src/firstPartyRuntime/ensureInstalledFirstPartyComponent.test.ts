import { describe, expect, it, vi } from 'vitest';
import { accessSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type { InstalledFirstPartyComponentPaths } from './resolveInstalledComponentPaths.js';
import { ensureInstalledFirstPartyComponent } from './ensureInstalledFirstPartyComponent.js';
import { installVersionedPayload } from './installVersionedPayload.js';
import { resolveFirstPartyVersionInstallPath } from './installLayout.js';

function createPaths(payloadRoot: string): InstalledFirstPartyComponentPaths {
  return {
    installRoot: '/managed/mutagen-engine',
    currentPath: payloadRoot,
    previousPath: '/managed/mutagen-engine/previous',
    versionsDir: '/managed/mutagen-engine/versions',
    binaryPath: `${payloadRoot}/mutagen`,
    nodeEntrypointPath: null,
    shimPaths: [],
    resolvedCurrentPath: payloadRoot,
    resolvedBinaryPath: `${payloadRoot}/mutagen`,
    resolvedNodeEntrypointPath: null,
  };
}

describe('ensureInstalledFirstPartyComponent', () => {
  it('reuses an exact installed version without following or changing a newer current runtime', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-exact-optional-runtime-'));
    const processEnv = { HAPPIER_HOME_DIR: home };
    const componentId = 'happier-memory-runtime' as const;
    const entry = 'node_modules/@huggingface/transformers/dist/transformers.node.mjs';
    try {
      for (const versionId of ['1.0.0', '2.0.0']) {
        const payloadRoot = join(home, 'fixture', versionId);
        await mkdir(dirname(join(payloadRoot, entry)), { recursive: true });
        await writeFile(join(payloadRoot, entry), `export const version = '${versionId}';\n`);
        await installVersionedPayload({ componentId, versionId, channel: 'stable', payloadRoot, processEnv });
      }
      const validationRoots: string[] = [];
      const result = await ensureInstalledFirstPartyComponent({
        componentId,
        versionId: '1.0.0',
        channel: 'stable',
        processEnv,
        exactVersion: true,
        validatePayload: (root) => {
          validationRoots.push(root);
          accessSync(join(root, entry));
          return 'verified exact runtime';
        },
      });
      const expectedVersionRoot = resolveFirstPartyVersionInstallPath({
        componentId, versionId: '1.0.0', channel: 'stable', processEnv,
      });
      expect(validationRoots).toEqual([expectedVersionRoot]);
      expect(result.validatedPayload).toEqual({ root: expectedVersionRoot, result: 'verified exact runtime' });
      expect(result.resolvedCurrentPath).toBe(resolveFirstPartyVersionInstallPath({
        componentId, versionId: '2.0.0', channel: 'stable', processEnv,
      }));
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('deduplicates concurrent acquisition and validates the installed immutable version', async () => {
    let installed = false;
    const cleanup = vi.fn(async () => undefined);
    const preparePayload = vi.fn(async () => ({
      componentId: 'mutagen-engine' as const,
      channel: 'stable' as const,
      versionId: '0.18.1',
      payloadRoot: '/prepared/0.18.1',
      source: 'test',
      cleanup,
    }));
    const installPayload = vi.fn(async () => {
      installed = true;
      return {
        currentVersionId: '0.18.1',
        previousVersionId: null,
        hadLegacyCurrentInstallWithoutVersionMarkers: false,
        versionPath: '/managed/mutagen-engine/versions/0.18.1',
      };
    });
    const resolveInstalled = vi.fn(() => createPaths(
      installed ? '/managed/mutagen-engine/versions/0.18.1' : '/managed/mutagen-engine/current',
    ));
    const validatePayload = vi.fn((payloadRoot: string) => {
      if (!payloadRoot.endsWith('/0.18.1')) throw new Error('missing desired version');
      return { payloadRoot, verifiedBy: 'first caller' };
    });
    const validateSecondPayload = vi.fn(async (payloadRoot: string) => {
      if (!payloadRoot.endsWith('/0.18.1')) throw new Error('missing desired version');
      return { payloadRoot, verifiedBy: 'second caller' };
    });
    const params = {
      componentId: 'mutagen-engine' as const,
      channel: 'stable' as const,
      versionId: '0.18.1',
      validatePayload,
    };
    const deps = { preparePayload, installPayload, resolveInstalled };

    const [first, second] = await Promise.all([
      ensureInstalledFirstPartyComponent(params, deps),
      ensureInstalledFirstPartyComponent({ ...params, validatePayload: validateSecondPayload }, deps),
    ]);

    const winner = '/managed/mutagen-engine/versions/0.18.1';
    expect(first.resolvedCurrentPath).toBe(winner);
    expect(second.resolvedCurrentPath).toBe(winner);
    expect(first.validatedPayload).toEqual({ root: winner, result: { payloadRoot: winner, verifiedBy: 'first caller' } });
    expect(second.validatedPayload).toEqual({ root: winner, result: { payloadRoot: winner, verifiedBy: 'second caller' } });
    expect(validatePayload.mock.calls).toEqual([['/managed/mutagen-engine/current'], ['/prepared/0.18.1'], [winner]]);
    expect(validateSecondPayload.mock.calls).toEqual([['/managed/mutagen-engine/current'], [winner]]);
    expect(preparePayload).toHaveBeenCalledTimes(1);
    expect(installPayload).toHaveBeenCalledTimes(1);
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('returns the installed local component when prepared payload cleanup fails', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-optional-runtime-cleanup-'));
    const processEnv = { HAPPIER_HOME_DIR: home };
    const componentId = 'happier-memory-runtime' as const;
    const versionId = '1.0.0';
    const payloadRoot = join(home, 'prepared');
    const entry = 'node_modules/@huggingface/transformers/dist/transformers.node.mjs';
    const warning = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      await mkdir(dirname(join(payloadRoot, entry)), { recursive: true });
      await writeFile(join(payloadRoot, entry), 'export const version = "1.0.0";\n');
      await expect(ensureInstalledFirstPartyComponent({
        componentId, versionId, channel: 'stable', processEnv, exactVersion: true,
        validatePayload: root => accessSync(join(root, entry)),
      }, {
        preparePayload: async () => ({
          componentId, channel: 'stable', versionId, payloadRoot, source: null,
          cleanup: async () => { throw Object.assign(new Error('private cleanup path'), { code: 'EACCES' }); },
        }),
      })).resolves.toMatchObject({
        validatedPayload: { root: resolveFirstPartyVersionInstallPath({ componentId, versionId, channel: 'stable', processEnv }) },
      });
      expect(warning).toHaveBeenCalledWith(expect.stringMatching(/cleanup failed.*EACCES/i));
    } finally {
      warning.mockRestore();
      await rm(home, { recursive: true, force: true });
    }
  });

  it('refuses a prepared payload whose version differs from policy', async () => {
    const cleanup = vi.fn(async () => undefined);
    const installPayload = vi.fn();

    await expect(ensureInstalledFirstPartyComponent({
      componentId: 'mutagen-engine',
      channel: 'stable',
      versionId: '0.18.1',
      validatePayload: () => {
        throw new Error('not installed');
      },
    }, {
      resolveInstalled: () => createPaths('/managed/mutagen-engine/current'),
      preparePayload: async () => ({
        componentId: 'mutagen-engine',
        channel: 'stable',
        versionId: '0.18.2',
        payloadRoot: '/prepared/mutagen-engine',
        source: 'test',
        cleanup,
      }),
      installPayload,
    })).rejects.toThrow(/does not match requested immutable version/);

    expect(installPayload).not.toHaveBeenCalled();
    expect(cleanup).toHaveBeenCalledTimes(1);
  });
});
