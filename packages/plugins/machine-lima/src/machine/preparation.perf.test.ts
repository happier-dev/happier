import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { LimaExecutor } from '@happier-dev/plugin-sdk/machine-provisioners/lima';
import { createLimaPreparationClient } from './preparation.js';
import { limaAcquisitionResource, LIMA_PLUGIN_ID, LIMA_PROVISIONER_ID } from './provider.js';

const root = mkdtempSync(join(tmpdir(), 'happier-lima-prep-perf-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const launch = {
  store: root,
  image: 'https://example.test/ubuntu.img',
  arch: 'x86_64' as const,
  vmType: 'qemu' as const,
  cpus: 2,
  memoryGiB: 3,
  diskGiB: 10,
  mounts: [] as const,
};

function createHarness(operationId: string, options: { executeStageInDir?: string } = {}) {
  const stageScripts: string[] = [];
  const expectedResource = limaAcquisitionResource({ ...launch, mounts: [] }, `prepare:${operationId}`);
  let status = 'Running';
  let message: string | undefined;

  const executor: LimaExecutor = {
    async capture(_command, args, opts) {
      const cmd = args[0];
      if (cmd === 'list') {
        return {
          exitCode: 0,
          out: JSON.stringify({
            name: expectedResource.instance,
            dir: `${opts?.cwd ?? expectedResource.store}/${expectedResource.instance}`,
            status,
            arch: launch.arch,
            vmType: launch.vmType,
            cpus: launch.cpus,
            memory: launch.memoryGiB * 1024 ** 3,
            disk: launch.diskGiB * 1024 ** 3,
            config: {
              images: [{ location: launch.image, arch: launch.arch }],
              mounts: [],
              ssh: { forwardAgent: false },
              containerd: { user: false, system: false },
              ...(message ? { message } : {}),
            },
          }),
          err: '',
        };
      }
      if (cmd === 'shell') {
        const inputText = typeof opts?.input === 'string'
          ? opts.input
          : opts?.input
            ? Buffer.from(opts.input).toString('utf8')
            : '';
        if (args.includes('sh') && args.includes('-s') && !args.includes('sudo')) {
          stageScripts.push(inputText);
          if (options.executeStageInDir) {
            const relocated = inputText.replaceAll('/tmp/happier-preparation', options.executeStageInDir);
            const run = spawnSync('sh', ['-s'], { input: relocated, cwd: root });
            if (run.error) throw run.error;
            return { exitCode: run.status ?? 1, out: '', err: '' };
          }
        }
        return { exitCode: 0, out: '', err: '' };
      }
      if (cmd === 'stop') {
        status = 'Stopped';
        return { exitCode: 0, out: '', err: '' };
      }
      if (cmd === 'edit') {
        const setExpr = args[args.indexOf('--set') + 1] ?? '';
        const match = /^\.message = (".*")$/u.exec(setExpr);
        if (match) message = JSON.parse(match[1]!) as string;
        return { exitCode: 0, out: '', err: '' };
      }
      return { exitCode: 0, out: '', err: '' };
    },
    async run(command, args, opts) {
      return this.capture(command, args, opts);
    },
  };

  const client = createLimaPreparationClient(executor, {
    async acquire() {
      return {
        kind: 'bound' as const,
        resource: {
          contributionRef: { pluginId: LIMA_PLUGIN_ID, localId: LIMA_PROVISIONER_ID },
          schemaVersion: 1,
          value: expectedResource,
          origin: 'created' as const,
        },
      };
    },
  });

  return { client, stageScripts };
}

describe.skipIf(process.platform === 'win32')('machine-lima preparation staging performance cost contracts', () => {
  it('batches mkdir -p and chmod 0600 and avoids redundant base64 decode/re-encode across 60 canonical CLI payload files', async () => {
    const dirs = ['bin', 'lib/core', 'lib/plugins', 'share/assets', 'share/i18n', 'dist'];
    const files = Array.from({ length: 60 }, (_, index) => ({
      path: `${dirs[index % dirs.length]}/file-${index}.bin`,
      contentsBase64: Buffer.from(`payload-${index}-\u0000-data`).toString('base64'),
    }));

    const stageDir = join(root, 'stage-60');
    const { client, stageScripts } = createHarness('perf-60', { executeStageInDir: stageDir });

    let base64BufferFromCalls = 0;
    const realBufferFrom = Buffer.from;
    const spy = vi.spyOn(Buffer, 'from').mockImplementation(((...args: unknown[]) => {
      if (args[1] === 'base64') base64BufferFromCalls += 1;
      return (realBufferFrom as (...params: unknown[]) => Buffer)(...args);
    }) as typeof Buffer.from);

    try {
      const result = await client.build({
        operationId: 'perf-60',
        input: {
          launch: { provider: { pluginId: LIMA_PLUGIN_ID, localId: LIMA_PROVISIONER_ID }, schemaVersion: 1, choices: launch },
          cli: {
            identity: 'public-release:0.3.0',
            versionId: '0.3.0',
            binaryPath: '/opt/happier/cli/happier',
            installScript: 'printf installed',
            files,
          },
        },
      });
      expect(result.kind).toBe('ready');
    } finally {
      spy.mockRestore();
    }

    expect(stageScripts).toHaveLength(1);
    const script = stageScripts[0]!;
    const mkdirCount = script.split('\n').filter((line) => line.startsWith('mkdir -p -- ')).length;
    const chmodCount = script.split('\n').filter((line) => line.startsWith('chmod 0600 -- ')).length;

    // BEFORE: 60 mkdir -p + 60 chmod 0600 + 60 base64 decode/re-encode calls.
    // AFTER: <= 1 batched mkdir -p, <= 1 batched chmod 0600, 0 redundant base64 decode/re-encode calls.
    expect(mkdirCount).toBeLessThanOrEqual(1);
    expect(chmodCount).toBeLessThanOrEqual(1);
    expect(base64BufferFromCalls).toBe(0);

    // Verify real guest shell output: exact binary bytes and 0600 mode on all 60 files.
    for (const file of files) {
      const fullPath = join(stageDir, file.path);
      expect(readFileSync(fullPath)).toEqual(Buffer.from(file.contentsBase64, 'base64'));
      expect(statSync(fullPath).mode & 0o777).toBe(0o600);
    }
  });

  it('preserves exact file/directory collision error codes and normalizes non-canonical base64 with newlines', async () => {
    // 1) ['taken', 'taken/payload'] must still fail at parent creation (exit 2 -> lima_preparation_setup_failed).
    const conflict1 = createHarness('conflict-1', { executeStageInDir: join(root, 'conflict-parent') });
    const res1 = await conflict1.client.build({
      operationId: 'conflict-1',
      input: {
        launch: { provider: { pluginId: LIMA_PLUGIN_ID, localId: LIMA_PROVISIONER_ID }, schemaVersion: 1, choices: launch },
        cli: {
          identity: 'public-release:0.3.0',
          versionId: '0.3.0',
          binaryPath: '/opt/happier/cli/happier',
          installScript: 'printf installed',
          files: [
            { path: 'taken', contentsBase64: 'AAECAw==' },
            { path: 'taken/payload', contentsBase64: 'AAECAw==' },
          ],
        },
      },
    });
    expect(res1).toMatchObject({ kind: 'unknown', code: 'lima_preparation_setup_failed' });

    // 2) ['taken/payload', 'taken'] must still fail at upload (exit 1 -> lima_preparation_upload_unconfirmed).
    const conflict2 = createHarness('conflict-2', { executeStageInDir: join(root, 'conflict-upload') });
    const res2 = await conflict2.client.build({
      operationId: 'conflict-2',
      input: {
        launch: { provider: { pluginId: LIMA_PLUGIN_ID, localId: LIMA_PROVISIONER_ID }, schemaVersion: 1, choices: launch },
        cli: {
          identity: 'public-release:0.3.0',
          versionId: '0.3.0',
          binaryPath: '/opt/happier/cli/happier',
          installScript: 'printf installed',
          files: [
            { path: 'taken/payload', contentsBase64: 'AAECAw==' },
            { path: 'taken', contentsBase64: 'AAECAw==' },
          ],
        },
      },
    });
    expect(res2).toMatchObject({ kind: 'unknown', code: 'lima_preparation_upload_unconfirmed' });

    // 3) Non-canonical base64 containing a newline / attempted heredoc terminator must still be sanitized safely.
    const nonCanonicalDir = join(root, 'non-canonical');
    const nonCanonical = createHarness('non-canonical', { executeStageInDir: nonCanonicalDir });
    const res3 = await nonCanonical.client.build({
      operationId: 'non-canonical',
      input: {
        launch: { provider: { pluginId: LIMA_PLUGIN_ID, localId: LIMA_PROVISIONER_ID }, schemaVersion: 1, choices: launch },
        cli: {
          identity: 'public-release:0.3.0',
          versionId: '0.3.0',
          binaryPath: '/opt/happier/cli/happier',
          installScript: 'printf installed',
          files: [{ path: 'safe.bin', contentsBase64: 'AAEC\nAw==' }],
        },
      },
    });
    expect(res3.kind).toBe('ready');
    expect(readFileSync(join(nonCanonicalDir, 'safe.bin'))).toEqual(Buffer.from([0, 1, 2, 3]));
  });
});
