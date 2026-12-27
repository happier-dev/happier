import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fastify from 'fastify';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';

const REVISION = 'csr_abcdefghijklmnopqrstuv';
const CREDENTIAL_PATH = '/v2/connect/claude-subscription/profiles/Claude2/credential';

describe('connect disconnect', () => {
  const envKeys = ['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_VARIANT'] as const;
  let envScope = createEnvKeyScope(envKeys);
  let homeDir = '';
  let restoreAxios: (() => void) | null = null;
  let app: ReturnType<typeof fastify> | null = null;
  let stored = true;
  let deleteStatus = 200;
  let reads = 0;
  let deletes: string[] = [];

  async function run(args: string[]) {
    envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'http://happier-connect.test', HAPPIER_LOCAL_SERVER_URL: 'http://happier-connect.test', HAPPIER_VARIANT: 'stable' });
    vi.resetModules();
    const { writeCredentialsLegacy } = await import('@/persistence');
    await writeCredentialsLegacy({ secret: new Uint8Array(32).fill(7), token: 'happy-token' });
    const { handleConnectCommand } = await import('./connect');
    return handleConnectCommand(args);
  }

  beforeEach(async () => {
    envScope = createEnvKeyScope(envKeys);
    homeDir = await createTempDir('happier-cli-disconnect-');
    stored = true;
    deleteStatus = 200;
    reads = 0;
    deletes = [];
    const server = fastify({ logger: false });
    server.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => done(null, body ? JSON.parse(String(body)) : undefined));
    server.get('/v1/account/encryption', async () => ({ mode: 'e2ee', updatedAt: 1 }));
    server.get('/v2/connect/claude-subscription/profiles', async () => ({ serviceId: 'claude-subscription', profiles: [] }));
    server.get(CREDENTIAL_PATH, async (_request, reply) => {
      reads += 1;
      if (!stored) return reply.code(404).send({ error: 'connect_credential_not_found' });
      return { sealed: { format: 'account_scoped_v1', ciphertext: 'ciphertext' }, metadata: { kind: 'oauth' }, credentialRevision: REVISION };
    });
    server.delete(CREDENTIAL_PATH, async (request, reply) => {
      deletes.push(String(request.url));
      if (deleteStatus === 200) stored = false;
      return reply.code(deleteStatus).send(deleteStatus === 200 ? { success: true } : { error: 'not_found' });
    });
    await server.ready();
    app = server;
    restoreAxios = installAxiosFastifyAdapter({ app, origin: 'http://happier-connect.test' });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation((code): never => { throw new Error(`process.exit:${String(code ?? '')}`); });
  });

  afterEach(async () => {
    restoreAxios?.();
    await app?.close();
    envScope.restore();
    vi.restoreAllMocks();
    vi.resetModules();
    await removeTempDir(homeDir);
  });

  it('removes the profile behind the revision guard and exits successfully', async () => {
    await expect(run(['disconnect', 'claude', '--profile', 'Claude2'])).rejects.toThrow('process.exit:0');

    expect(deletes).toEqual([`${CREDENTIAL_PATH}?expectedCredentialRevision=${REVISION}`]);
  });

  it.each(['--help', '-h'])('prints help for %s without reading or deleting any credential', async (flag) => {
    await run(['disconnect', 'claude', '--profile', 'Claude2', flag]);

    expect(reads).toBe(0);
    expect(deletes).toEqual([]);
    expect(stored).toBe(true);
  });

  it('prints help for a disconnect command that is still missing its profile', async () => {
    await run(['disconnect', 'claude', '--help']);

    expect(deletes).toEqual([]);
  });

  it('exits successfully when the profile is already gone, and points at API-key profiles', async () => {
    stored = false;

    await expect(run(['disconnect', 'claude', '--profile', 'Claude2'])).rejects.toThrow('process.exit:0');
    expect(deletes).toEqual([]);
    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toContain('--api-key');
  });

  it('does not report success when the server has connected services switched off', async () => {
    deleteStatus = 404;

    await expect(run(['disconnect', 'claude', '--profile', 'Claude2'])).rejects.toThrow('Failed to remove');
    expect(stored).toBe(true);
  });
});
