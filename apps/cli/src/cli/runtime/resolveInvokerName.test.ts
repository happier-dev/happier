import { afterEach, describe, expect, it, vi } from 'vitest';

import { resolveInvokerName } from './resolveInvokerName';

function invoke(argv0: string, argv: readonly string[]): string | null {
  vi.stubEnv('HAPPIER_CLI_INVOKER_NAME', undefined);
  vi.stubGlobal('process', Object.create(process, { argv0: { value: argv0 }, argv: { value: argv } }));
  return resolveInvokerName();
}

describe('resolveInvokerName', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it('names the command the person typed for an installed binary, never its internal entry file', () => {
    const installed = '/home/ada/.happier/cli-dev/versions/1/happier';
    const entry = '/home/ada/.happier/cli-dev/versions/1/package-dist/index.mjs';
    expect(invoke('hdev', [installed, entry, 'setup'])).toBe('hdev');
    expect(invoke('/home/ada/.happier/bin/happier', [installed, entry])).toBe('happier');
    expect(invoke('C:\\Users\\ada\\.happier\\bin\\hprev.exe', [installed, entry])).toBe('hprev');
  });

  it('has no name for a source entry run by Node, so callers say happier', () => {
    expect(invoke('node', ['/usr/bin/node', '/repo/apps/cli/src/index.mjs'])).toBeNull();
  });

  it('keeps the name of a package shim', () => {
    expect(invoke('node', ['/usr/bin/node', '/usr/lib/node_modules/@happier-dev/cli/bin/happier.mjs'])).toBe('happier');
  });
});
