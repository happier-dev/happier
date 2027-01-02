import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { captureStdout } from '@/testkit/logger/captureOutput';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createMinisignTestSigner } from '../../../../../scripts/testing/releaseArtifactFixtures.mjs';

const INSTALLED = '9.9.9';
const OFFERED = '9.9.10';
const ARCHIVE = `happier-v${OFFERED}-${process.platform}-${process.arch}.tar.gz`;
const CHECKSUMS = `checksums-happier-v${OFFERED}.txt`;
const SIGNATURE = `${CHECKSUMS}.minisig2`;
const TELL_US = 'Try again later. If it stays like this, tell us: https://github.com/happier-dev/happier/issues';

/** The release server is the only stand-in: lookup, download, checks and the update transaction are real. */
describe.skipIf(process.platform === 'win32')('happier self update from a release that fails its checks', { timeout: 300_000 }, () => {
  const envScope = createEnvKeyScope([
    'HOME', 'USERPROFILE', 'HAPPIER_HOME_DIR', 'HAPPIER_FIRST_PARTY_INSTALL_HOME', 'HAPPIER_PUBLIC_RELEASE_CHANNEL',
    'HAPPIER_RELEASE_RING', 'HAPPIER_RELEASE_CHANNEL', 'HAPPIER_CLI_UPDATE_CHECK', 'NODE_ENV',
    'HAPPIER_FIRST_PARTY_RELEASE_API_BASE_URL', 'HAPPIER_MINISIGN_PUBKEY',
  ]);
  const originalArgv = [...process.argv];
  const signer = createMinisignTestSigner();
  let homeDir = '';
  let server: Server | null = null;

  async function offer(files: Readonly<Record<string, string>>): Promise<void> {
    let origin = '';
    server = createServer((request, response) => {
      if (request.url === '/repos/happier-dev/happier/releases/tags/cli-stable') {
        response.end(JSON.stringify({
          assets: Object.keys(files).map(name => ({ name, browser_download_url: `${origin}/${name}` })),
        }));
        return;
      }
      const body = files[request.url?.slice(1) ?? ''];
      if (body === undefined) return void response.writeHead(404).end();
      response.end(body);
    });
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing release server address');
    origin = `http://127.0.0.1:${address.port}`;
    envScope.patch({ HAPPIER_FIRST_PARTY_RELEASE_API_BASE_URL: origin });
  }

  async function installInitial(): Promise<void> {
    const payloadRoot = join(homeDir, 'initial-payload');
    mkdirSync(join(payloadRoot, 'package-dist'), { recursive: true });
    writeFileSync(join(payloadRoot, 'happier'), `#!/bin/sh\necho ${INSTALLED}\n`);
    chmodSync(join(payloadRoot, 'happier'), 0o755);
    writeFileSync(join(payloadRoot, 'package-dist', 'index.mjs'), 'export {};\n');
    const { installVersionedPayload } = await import('@happier-dev/cli-common/firstPartyRuntime');
    await installVersionedPayload({
      componentId: 'happier-cli', channel: 'stable', versionId: INSTALLED, payloadRoot,
      processEnv: { ...process.env, HAPPIER_HOME_DIR: homeDir },
    });
  }

  async function runSelf(...command: string[]): Promise<Readonly<{ errors: string; exitCode: number | null }>> {
    const { handleSelfCliCommand } = await import('./self');
    let exitCode: number | null = null;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation(((code?: string | number | null) => {
      exitCode = Number(code ?? 0);
      throw new Error(`process.exit(${exitCode})`);
    }) as typeof process.exit);
    const stdout = captureStdout();
    process.argv[1] = '/opt/happier/bin/happier';
    try {
      await handleSelfCliCommand({
        args: ['self', ...command], rawArgv: ['happier', 'self', ...command], terminalRuntime: null,
      }).catch((error: unknown) => {
        if (!(error instanceof Error) || !error.message.startsWith('process.exit(')) throw error;
      });
    } finally {
      stdout.restore();
    }
    return { errors: errorSpy.mock.calls.map(call => call.join(' ')).join('\n'), exitCode };
  }

  beforeEach(() => {
    homeDir = mkdtempSync(join(tmpdir(), 'happier-self-update-signature-'));
    envScope.patch({
      HOME: homeDir, USERPROFILE: homeDir, HAPPIER_HOME_DIR: homeDir, HAPPIER_FIRST_PARTY_INSTALL_HOME: undefined,
      HAPPIER_PUBLIC_RELEASE_CHANNEL: undefined, HAPPIER_RELEASE_RING: undefined, HAPPIER_RELEASE_CHANNEL: undefined,
      HAPPIER_CLI_UPDATE_CHECK: '0', NODE_ENV: 'development', HAPPIER_MINISIGN_PUBKEY: signer.publicKeyFile,
    });
  });

  afterEach(async () => {
    process.argv = [...originalArgv];
    vi.restoreAllMocks();
    envScope.restore();
    server?.closeAllConnections();
    await new Promise<void>(resolve => { if (server) server.close(() => resolve()); else resolve(); });
    server = null;
    rmSync(homeDir, { recursive: true, force: true });
  });

  const wrongList = `${'0'.repeat(64)}  ${ARCHIVE}\n`;
  const otherList = `${'0'.repeat(64)}  another-file.tar.gz\n`;
  const cases = [{
    fault: 'a missing signature',
    files: { [ARCHIVE]: 'archive', [CHECKSUMS]: wrongList },
    sentence: "This update's signature is missing",
    cause: `[release-assets] missing release asset: ${SIGNATURE}`,
  }, {
    fault: 'a signature that does not match',
    files: { [ARCHIVE]: 'archive', [CHECKSUMS]: wrongList, [SIGNATURE]: signer.sign(otherList) },
    sentence: "This update's signature doesn't match",
    cause: '[download] signature verification failed for checksums file',
  }, {
    fault: 'a signed list without the archive',
    files: { [ARCHIVE]: 'archive', [CHECKSUMS]: otherList, [SIGNATURE]: signer.sign(otherList) },
    sentence: "This update's checksum is missing",
    cause: `[checksums] sha256 not found for ${ARCHIVE}`,
  }, {
    fault: 'a damaged archive',
    files: { [ARCHIVE]: 'archive', [CHECKSUMS]: wrongList, [SIGNATURE]: signer.sign(wrongList) },
    sentence: "This update's download doesn't match its checksum",
    cause: `[download] checksum verification failed for ${ARCHIVE}`,
  }];

  it.each(cases)('says in plain words that $fault stopped the update and the installed version stays', async ({ files, sentence, cause }) => {
    await installInitial();
    await offer(files);

    const result = await runSelf('update');

    const message = `${sentence}, so nothing was installed and the version you have keeps running. ${TELL_US}\n`
      + `Details: happier-cli (stable) from happier-dev/happier@cli-stable: ${cause}`;
    expect(result.errors).toBe(`Error: ${message}`);
    expect(result.exitCode).toBe(1);
    expect(readFileSync(join(homeDir, 'cli', 'current.version'), 'utf8').trim()).toBe(INSTALLED);
    expect(existsSync(join(homeDir, 'cli', 'versions', OFFERED))).toBe(false);
    // What the App shows when it started the update on this computer.
    expect(JSON.parse(readFileSync(join(homeDir, 'cli', 'last-update.json'), 'utf8'))).toMatchObject({ outcome: 'failed', message });
  });

  it('claims no running version where none is installed', async () => {
    await offer(cases[0].files);
    const result = await runSelf('update');
    expect(result.errors).toContain(`This release's signature is missing, so nothing was installed. ${TELL_US}\n`);
    expect(result.errors).not.toContain('keeps running');
    expect(result.exitCode).toBe(1);
  });

  it('keeps its message for a release file that is not there', async () => {
    await installInitial();
    await offer({ [ARCHIVE]: 'archive', [CHECKSUMS]: wrongList, [SIGNATURE]: 'unused' });
    server!.removeAllListeners('request');
    server!.on('request', (_request, response) => { response.writeHead(404).end(); });
    const result = await runSelf('update');
    expect(result.errors).toContain('[first-party-release] Failed to resolve release tag');
    expect(result.errors).not.toContain('signature');
    expect(result.exitCode).toBe(1);
  });
});
