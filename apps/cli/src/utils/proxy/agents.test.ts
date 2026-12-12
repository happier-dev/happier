import { createRequire } from 'node:module';

import { expect, it, vi } from 'vitest';

import { getHttpsProxyAgent } from './agents';

it('keeps proxy credentials out of the agent construction diagnostics', () => {
  const require = createRequire(import.meta.url);
  const requireFromAgent = createRequire(require.resolve('https-proxy-agent'));
  const debug: { enable(namespaces: string): void; disable(): string } = requireFromAgent('debug');
  const previousNamespaces = debug.disable();
  debug.enable('https-proxy-agent');
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

  try {
    getHttpsProxyAgent('http://:test-proxy-password@proxy.local:3128');
    const output = stderr.mock.calls.map(([chunk]) => String(chunk)).join('');

    expect(output).toContain('proxy.local:3128');
    expect(output).not.toContain('test-proxy-password');
  } finally {
    stderr.mockRestore();
    debug.enable(previousNamespaces);
  }
});
