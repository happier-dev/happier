import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { reloadConfiguration } from '@/configuration';
import { handleSelfCliCommand } from './self';

it('self check gives preview switch commands even when preview is already current, while stable stays quiet', async () => {
  const homeDir = mkdtempSync(join(tmpdir(), 'self-check-retirement-'));
  const argv = process.argv;
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_FIRST_PARTY_RELEASE_API_BASE_URL', 'NODE_ENV',
    'HAPPIER_PUBLIC_RELEASE_CHANNEL', 'HAPPIER_RELEASE_RING', 'HAPPIER_RELEASE_CHANNEL']);
  const requests: string[] = [];
  // GitHub is the external boundary. Exercise the real channel lookup, asset parser and cache writer.
  const server = createServer((request, response) => {
    requests.push(request.url ?? '');
    const version = request.url?.endsWith('cli-preview') ? '0.2.26-preview.1' : '0.2.26';
    const os = process.platform === 'win32' ? 'windows' : process.platform;
    const assets = [`checksums-happier-v${version}.txt`, `checksums-happier-v${version}.txt.minisig`,
      `happier-v${version}-${os}-${process.arch}.tar.gz`]
      .map((name) => ({ name, browser_download_url: `https://example.test/${name}` }));
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ assets }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected local HTTP port');
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    env.patch({ HAPPIER_HOME_DIR: homeDir, NODE_ENV: 'development',
      HAPPIER_FIRST_PARTY_RELEASE_API_BASE_URL: `http://127.0.0.1:${address.port}`,
      HAPPIER_PUBLIC_RELEASE_CHANNEL: undefined, HAPPIER_RELEASE_RING: undefined, HAPPIER_RELEASE_CHANNEL: undefined });
    for (const tool of ['happier', 'hprev']) {
      process.argv = [process.execPath, `/opt/happier/bin/${tool}`];
      reloadConfiguration();
      log.mockClear();
      await handleSelfCliCommand({ args: ['self', 'check'], rawArgv: [...process.argv, 'self', 'check'], terminalRuntime: null });
      const output = log.mock.calls.flat().join('\n');
      if (tool === 'hprev') {
        expect(output).toContain('no longer receives updates');
        expect(output).toContain('hprev self update --channel=stable');
        expect(output).toContain('hprev self update --dev');
      } else expect(output).not.toContain('no longer receives updates');
    }
    expect(requests.map((url) => url.split('/').pop())).toEqual(['cli-stable', 'cli-preview']);
  } finally {
    log.mockRestore(); process.argv = argv; env.restore(); reloadConfiguration();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    rmSync(homeDir, { recursive: true, force: true });
  }
});
