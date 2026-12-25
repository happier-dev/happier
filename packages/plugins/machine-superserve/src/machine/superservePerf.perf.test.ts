import { describe, expect, it } from 'vitest';
import { createSuperservePreparationClient } from './preparation.js';

const sourceId = '1b4e28ba-2fa1-11d2-883f-0016d3cca427';
const seed = {
  sandboxId: 'sb-use-' + sourceId,
  name: 'happier-prepared-perf-one',
  managedId: 'prepared-perf-one',
};

describe('machine-superserve preparation performance cost contracts', () => {
  it('build() combines all directory creations into one mkdir /exec and uploads CLI files concurrently', async () => {
    let mkdirExecCalls = 0;
    let inFlightUploads = 0;
    let peakUploads = 0;
    const uploadGates: Array<() => void> = [];
    const waitUploadWave = () => new Promise<void>(resolve => {
      uploadGates.push(resolve);
      if (uploadGates.length >= 4) {
        for (const release of uploadGates.splice(0)) release();
      }
    });

    const seedDto = () => ({
      id: seed.sandboxId,
      name: seed.name,
      status: 'active',
      metadata: { 'happier-managed-id': seed.managedId },
      access_token: 'guest-only',
    });

    const request: typeof fetch = async (url, init) => {
      const req = new Request(url, init);
      const location = new URL(req.url);
      if (location.origin === 'https://sandbox.superserve.ai') {
        if (location.pathname === '/exec') {
          const body = await req.json() as { args?: string[] };
          const cmd = body.args?.[1] ?? '';
          // Each file write ensures its own parent, and the install step its tools folder; only the shared directory step counts here.
          if (cmd.includes('mkdir') && !cmd.includes('happier-put-file') && !/happier-prepare(?!d)/.test(cmd)) mkdirExecCalls++;
          return Response.json({
            exit_code: 0,
            stdout: JSON.stringify({ exitCode: 0, stdoutBase64: Buffer.from('/tmp/staged').toString('base64'), stderrBase64: '' }),
            stderr: '',
          });
        }
        if (location.pathname === '/files') {
          const path = location.searchParams.get('path') ?? '';
          const bytes = new Uint8Array(await req.arrayBuffer());
          inFlightUploads++;
          peakUploads = Math.max(peakUploads, inFlightUploads);
          try {
            await Promise.race([waitUploadWave(), new Promise<void>(resolve => setTimeout(resolve, 40))]);
            return Response.json({ path, size: bytes.length });
          } finally {
            inFlightUploads--;
          }
        }
      }
      if (location.pathname === '/sandboxes' && req.method === 'POST') {
        return Response.json(seedDto(), { status: 201 });
      }
      if (location.pathname === '/sandboxes/' + seed.sandboxId + '/activate') {
        return Response.json(seedDto());
      }
      if (location.pathname === '/sandboxes/' + seed.sandboxId + '/pause') {
        return new Response(null, { status: 204 });
      }
      if (location.pathname === '/sandboxes/' + seed.sandboxId + '/snapshot') {
        return Response.json({ id: 'snapshot-one', sandbox_id: sourceId, name: seed.name, status: 'ready' }, { status: 201 });
      }
      throw new Error(`Unexpected route: ${req.method} ${location.href}`);
    };

    const client = createSuperservePreparationClient(request);
    const result = await client.build({
      operationId: 'perf-one',
      input: {
        launch: {
          provider: { pluginId: 'happier.machine.superserve', localId: 'superserve' },
          schemaVersion: 1,
          choices: { template: 'chosen/base' },
        },
        cli: {
          identity: 'fixture:0.3.0',
          versionId: '0.3.0',
          binaryPath: '/opt/happier/cli/happier',
          installScript: 'printf cli',
          files: [
            { path: 'bin/a', contentsBase64: 'QQ==' },
            { path: 'bin/b', contentsBase64: 'Qg==' },
            { path: 'lib/core/c', contentsBase64: 'Qw==' },
            { path: 'lib/core/d', contentsBase64: 'RA==' },
            { path: 'share/assets/e', contentsBase64: 'RQ==' },
            { path: 'share/assets/f', contentsBase64: 'Rg==' },
          ],
        },
      },
    });

    expect(result).toMatchObject({ kind: 'ready' });
    expect(mkdirExecCalls).toBe(1);
    expect(peakUploads).toBeGreaterThanOrEqual(4);
  });
});
