import { statSync, utimesSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ExecService, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import '@happier-dev/plugin-sdk/machine-provisioners/ssh';
import { withLumeSshGuest, type LumeSshHost } from './machine/sshGuest.js';
import { createLumePreparationBuildExecutor } from './machine/preparationGuest.js';

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 10));

const okResult = (stdout = ''): PluginProcessResult => ({
  termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
  stdout: new TextEncoder().encode(stdout),
  stderr: new Uint8Array(),
  stdoutTruncated: false,
  stderrTruncated: false,
});

const carrier: LumeSshHost = {
  kind: 'ssh',
  address: '127.0.0.1',
  port: 22,
  user: 'lume',
  hostKeyEvidence: { hostKey: '127.0.0.1 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestKey', fingerprintSha256: 'SHA256:test' },
};

describe('machine-lume Pass 2 perf cost contracts', () => {
  it('writes askpass.sh lazily once per withLumeSshGuest and runs upfront mkdir + bounded(6) uploads', async () => {
    let askpassPath: string | undefined;
    let askpassRewritten = false;
    let execCalls = 0;
    const exec: ExecService = {
      systemTools: {
        resolve: async () => ({ executable: '/usr/bin/ssh', toolId: 'ssh', source: 'system' }),
      },
      run: async req => {
        execCalls++;
        const p = req.env?.SSH_ASKPASS;
        expect(p).toBeTruthy();
        if (!askpassPath) {
          askpassPath = p!;
          utimesSync(askpassPath, 1000, 1000);
        } else {
          if (statSync(askpassPath).mtimeMs !== 1000 * 1000) askpassRewritten = true;
        }
        return okResult('ok');
      },
    } as unknown as ExecService;

    await withLumeSshGuest({ exec, carrier, establishSshHostTrust: async () => {} }, async guest => {
      await guest.runPassword('echo 1');
      await guest.runPassword('echo 2');
      await guest.runPassword('echo 3');
    });
    expect(execCalls).toBe(3);
    expect(askpassRewritten).toBe(false);

    let inFlightUpload = 0;
    let uploadPeak = 0;
    let mkdirCalls = 0;
    const prepExec: ExecService = {
      systemTools: {
        resolve: async ({ toolId }: { toolId: string }) => ({
          executable: { kind: 'systemTool', id: { pluginId: 'happier.machine.lume', localId: toolId } },
          executablePath: `/usr/bin/${toolId}`,
        }),
      },
      run: async req => {
        const execId = typeof req.executable === 'string' ? req.executable : req.executable.id.localId;
        if (execId.includes('keyscan')) {
          return okResult(`192.168.64.7 ssh-ed25519 ${Buffer.from('public-host-key').toString('base64')}\n`);
        }
        const cmd = req.args[req.args.length - 1] ?? '';
        if (cmd.includes('mktemp -d')) return okResult('/tmp/happier-build.abc123\n');
        if (cmd.includes('mkdir -p')) mkdirCalls++;
        if (cmd.includes('cat >')) {
          inFlightUpload++;
          uploadPeak = Math.max(uploadPeak, inFlightUpload);
          await tick();
          inFlightUpload--;
        }
        return okResult('');
      },
    } as unknown as ExecService;

    const buildExec = createLumePreparationBuildExecutor({
      native: {
        connection: async () => ({ kind: 'connection', address: '192.168.64.7', guestOs: 'macos' }),
      } as never,
      exec: prepExec,
      establishSshHostTrust: async () => {},
      waitForNativeObservation: async () => { throw new Error('unexpected observation retry'); },
    });

    const files = Array.from({ length: 8 }, (_, i) => ({
      path: `${i < 4 ? 'bin' : 'lib'}/file-${i}.js`,
      contentsBase64: Buffer.from(`data-${i}`).toString('base64'),
    }));
    await buildExec({
      resource: { storage: 'default', vmName: 'vm-1' },
      cli: {
        identity: 'public:test', versionId: 'v1', binaryPath: '/opt/happier/bin/happier',
        installScript: 'mkdir -p /opt/happier/bin && cp bin/file-0.js /opt/happier/bin/happier',
        files,
      },
      setupScript: 'echo ok',
    });
    expect(mkdirCalls).toBe(1);
    expect(uploadPeak).toBeGreaterThanOrEqual(4);
    expect(uploadPeak).toBeLessThanOrEqual(6);
  });
});
