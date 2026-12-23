import { describe, expect, it, vi } from 'vitest';
import { resolve } from 'node:path';

describe('metro.config.js (kokoro)', () => {
  it('blocks removed browser Kokoro packages on web before fallback resolution', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const config = require('../../metro.config.js');
    const resolveRequest = vi.fn(() => {
      throw new Error('fallback resolver should not be reached for removed web Kokoro packages');
    });

    expect(config?.resolver?.resolveRequest).toEqual(expect.any(Function));

    const res = config.resolver.resolveRequest(
      {
        resolveRequest,
      },
      'kokoro-js',
      'web',
    );

    expect(res).toEqual({ type: 'empty' });

    const resDeep = config.resolver.resolveRequest(
      {
        resolveRequest,
      },
      'kokoro-js/dist/kokoro.web.js',
      'web',
    );
    expect(resDeep).toEqual({ type: 'empty' });

    const ortRes = config.resolver.resolveRequest(
      {
        resolveRequest,
      },
      'onnxruntime-web',
      'web',
    );
    expect(ortRes).toEqual({ type: 'empty' });
  });

  it('shims Node builtins used by kokoro/transformers for native bundling', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const config = require('../../metro.config.js');

    const thirdPartyImport = {
      originModulePath: resolve(process.cwd(), 'node_modules/@huggingface/transformers/dist/transformers.js'),
      resolveRequest: () => ({ type: 'empty' }),
    };

    const resPath = config.resolver.resolveRequest(
      thirdPartyImport,
      'node:path',
      'ios',
    );
    expect(resPath?.type).toBe('sourceFile');
    expect(String(resPath?.filePath)).toBe(resolve(process.cwd(), 'sources/platform/nodeShims/nodePathShim.ts'));

    const resFs = config.resolver.resolveRequest(
      thirdPartyImport,
      'node:fs',
      'android',
    );
    expect(resFs?.type).toBe('sourceFile');
    expect(String(resFs?.filePath)).toBe(resolve(process.cwd(), 'sources/platform/nodeShims/nodeFsShim.ts'));

    const resFsPromises = config.resolver.resolveRequest(
      thirdPartyImport,
      'node:fs/promises',
      'ios',
    );
    expect(resFsPromises?.type).toBe('sourceFile');
    expect(String(resFsPromises?.filePath)).toBe(
      resolve(process.cwd(), 'sources/platform/nodeShims/nodeFsPromisesShim.ts'),
    );

    const resOs = config.resolver.resolveRequest(
      thirdPartyImport,
      'node:os',
      'ios',
    );
    expect(resOs?.type).toBe('sourceFile');
    expect(String(resOs?.filePath)).toBe(resolve(process.cwd(), 'sources/platform/nodeShims/nodeOsShim.ts'));

    const resBareOs = config.resolver.resolveRequest(
      thirdPartyImport,
      'os',
      'android',
    );
    expect(resBareOs?.type).toBe('sourceFile');
    expect(String(resBareOs?.filePath)).toBe(resolve(process.cwd(), 'sources/platform/nodeShims/nodeOsShim.ts'));

    const resChildProcess = config.resolver.resolveRequest(
      thirdPartyImport,
      'node:child_process',
      'ios',
    );
    expect(resChildProcess?.type).toBe('sourceFile');
    expect(String(resChildProcess?.filePath)).toBe(
      resolve(process.cwd(), 'sources/platform/nodeShims/nodeEmptyBuiltinShim.ts'),
    );

    // Happier's own code gets no stub: an empty builtin only fails once the App runs.
    expect(() => config.resolver.resolveRequest(
      { ...thirdPartyImport, originModulePath: resolve(process.cwd(), 'sources/index.ts') },
      'node:path',
      'ios',
    )).toThrow(expect.objectContaining({ type: 'NotFoundError' }));
  });

  it('normalizes the monorepo web entry request back to the UI workspace entry file', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const config = require('../../metro.config.js');

    const res = config.resolver.resolveRequest(
      {
        originModulePath: resolve(process.cwd(), '..'),
        resolveRequest: () => ({ type: 'empty' }),
      },
      './apps/ui/index.ts',
      'web',
    );

    expect(res?.type).toBe('sourceFile');
    expect(String(res?.filePath)).toBe(resolve(process.cwd(), 'index.ts'));
  });

  it('does not inject the monorepo root into watchFolders when the workspace entry file already lives under projectRoot', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const config = require('../../metro.config.js');
    const repoRoot = resolve(process.cwd(), '../..');

    expect(config.projectRoot).toBe(resolve(process.cwd()));
    expect(config.watchFolders).not.toContain(repoRoot);
  });
});
