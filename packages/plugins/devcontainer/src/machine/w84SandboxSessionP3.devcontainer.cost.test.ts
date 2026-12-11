import { performance } from 'node:perf_hooks';
import { describe, expect, it, vi } from 'vitest';
import type { ExecService, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import { createDevcontainerPreparation } from './preparation.js';
import { createDevcontainerProvider } from './provider.js';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    access: vi.fn(async (path: Parameters<typeof actual.access>[0], mode?: number) => {
      if (path === '/run/lima-boot-done') throw Object.assign(new Error('No Lima marker'), { code: 'ENOENT' });
      return actual.access(path, mode);
    }),
  };
});

function delay(ms: number) { return new Promise((r) => setTimeout(r, ms)); }
function ok(stdout = ''): PluginProcessResult {
  return {
    termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
    stdout: new TextEncoder().encode(stdout),
    stderr: new Uint8Array(),
    stdoutTruncated: false,
    stderrTruncated: false,
  };
}
function summarize(times: number[]) {
  const s = [...times].sort((a, b) => a - b);
  return { median: Number(s[Math.floor(s.length / 2)]!.toFixed(2)), min: Number(s[0]!.toFixed(2)), max: Number(s[s.length - 1]!.toFixed(2)) };
}

const dockerRef = { kind: 'managedDependency' as const, id: { pluginId: 'happier.devcontainer', localId: 'docker' } };

describe('W84-P3 Devcontainer local sandbox cost contracts', () => {
  it('P1a: preparation.build collapses N Dockerfile COPY layers -> 1 and overlaps preflight image ls checks', async () => {
    let imageLsInFlight = 0;
    let maxImageLsInFlight = 0;
    let builtOnce = false;
    let capturedDockerfile = '';
    const imageId = 'sha256:' + 'c'.repeat(64);

    const makeExec = (opId: string, latencyMs: number): ExecService => ({
      async run(req: Parameters<ExecService['run']>[0]) {
        const args = req.args ?? [];
        if (args[0] === 'image' && args[1] === 'ls') {
          imageLsInFlight++;
          maxImageLsInFlight = Math.max(maxImageLsInFlight, imageLsInFlight);
          if (latencyMs > 0) await delay(latencyMs);
          imageLsInFlight--;
          return ok(builtOnce ? `${imageId}\n` : '');
        }
        if (args[0] === 'image' && args[1] === 'inspect') {
          return ok(JSON.stringify([{
            Id: imageId,
            Config: {
              Labels: {
                'happier.prepared-operation': opId,
                'happier.prepared-provider': 'happier.devcontainer/devcontainer',
              },
            },
          }]));
        }
        if (args[0] === 'build') {
          builtOnce = true;
          capturedDockerfile = new TextDecoder().decode(req.stdin ?? new Uint8Array());
          return ok('built');
        }
        return ok('');
      },
    } as unknown as ExecService);

    const cliFiles = Array.from({ length: 8 }, (_, i) => ({
      path: `bin/part-${i}.dat`,
      contentsBase64: Buffer.from(`payload-${i}`).toString('base64'),
    }));
    const query = {
      launch: { configuration: { kind: 'image' as const, image: 'node:22-slim' } },
      cli: {
        identity: 'public-release:test',
        versionId: 'test',
        binaryPath: '/root/.local/bin/happier',
        installScript: 'true',
        files: cliFiles,
      },
      setupScript: 'true',
    };

    const prep = createDevcontainerPreparation({
      docker: dockerRef,
      exec: makeExec('op-w84-p1', 15),
      signal: new AbortController().signal,
    });
    const res = await prep.build('op-w84-p1', query);
    expect(res.kind).toBe('ready');
    const copyLines = capturedDockerfile.split('\n').filter((l) => l.startsWith('COPY '));
    // Was 8 COPY layers; must collapse to 1 single COPY layer
    expect(copyLines).toHaveLength(1);
    // Two preflight `docker image ls` checks must overlap
    expect(maxImageLsInFlight).toBeGreaterThanOrEqual(2);

    // Paired N=5 benchmark on preflight + staging + build
    const times: number[] = [];
    for (let t = 0; t < 5; t++) {
      builtOnce = false;
      const opId = `op-w84-bench-${t}`;
      const p = createDevcontainerPreparation({
        docker: dockerRef,
        exec: makeExec(opId, 15),
        signal: new AbortController().signal,
      });
      const t0 = performance.now();
      const out = await p.build(opId, query);
      expect(out.kind).toBe('ready');
      times.push(performance.now() - t0);
    }
    console.log('W84_PLUGIN_DEVCONTAINER_PREP_JSON=' + JSON.stringify(summarize(times)));
  });

  it('P1b: image acquire skips redundant post-prepare test -f and overlaps inspect + namespace', async () => {
    const cid = 'd'.repeat(64);
    const runAcquire = async (latencyMs: number) => {
      let testFCount = 0;
      let postPrepareInFlight = 0;
      let maxPostPrepareInFlight = 0;
      let readyWritten = false;
      let imageReviewLabel = '';
      const exec: Pick<ExecService, 'run' | 'spawn'> = {
        spawn: async () => { throw new Error('unused'); },
        async run(req) {
          const args = req.args ?? [];
          if (args[0] === 'image' && args[1] === 'inspect') {
            return ok(JSON.stringify([{ Id: 'sha256:' + 'a'.repeat(64), Config: { Labels: {} } }]));
          }
          if (args[0] === 'run') {
            for (let i = 0; i < args.length - 1; i++) {
              if (args[i] === '--label' && args[i + 1]?.startsWith('happier.image-review=')) {
                imageReviewLabel = args[i + 1]!.slice('happier.image-review='.length);
              }
            }
            return ok(`${cid}\n`);
          }
          if (args[0] === 'inspect') {
            if (readyWritten) {
              postPrepareInFlight++;
              maxPostPrepareInFlight = Math.max(maxPostPrepareInFlight, postPrepareInFlight);
            }
            if (latencyMs > 0) await delay(latencyMs);
            if (readyWritten) postPrepareInFlight--;
            return ok(JSON.stringify([{
              Id: cid,
              Image: 'sha256:' + 'a'.repeat(64),
              HostConfig: { Dns: [], NanoCpus: 2e9, Memory: 2 * 1024 ** 3, NetworkMode: 'bridge' },
              State: { Running: true, Paused: false },
              Config: {
                Labels: {
                  'happier.managed-machine': 'mm-w84',
                  'happier.image-review': imageReviewLabel,
                },
              },
              Mounts: [{ Type: 'volume', Name: 'happier-mm-w84-workspace', Destination: '/workspace' }],
            }]));
          }
          if (args[0] === 'exec') {
            const joined = args.join(' ');
            if (args.includes('test -f "$1"')) {
              testFCount++;
              if (latencyMs > 0) await delay(latencyMs);
              return ok('');
            }
            if (joined.includes('id -u; id -g')) {
              if (latencyMs > 0) await delay(latencyMs);
              return ok('1000\n1000\n');
            }
            if (args.includes('chown')) {
              if (latencyMs > 0) await delay(latencyMs);
              return ok('');
            }
            if (args.includes(': > "$1"')) {
              if (latencyMs > 0) await delay(latencyMs);
              readyWritten = true;
              return ok('');
            }
            if (joined.includes('id -un; pwd -P')) {
              if (readyWritten) {
                postPrepareInFlight++;
                maxPostPrepareInFlight = Math.max(maxPostPrepareInFlight, postPrepareInFlight);
              }
              if (latencyMs > 0) await delay(latencyMs);
              if (readyWritten) postPrepareInFlight--;
              return ok('coder\n/workspace\n');
            }
          }
          return ok('');
        },
      };

      const provider = createDevcontainerProvider({
        docker: dockerRef,
        exec,
        signal: new AbortController().signal,
        observedAt: 42,
      });
      const t0 = performance.now();
      const out = await provider.acquire({ configuration: { kind: 'image', image: 'node:22-slim' } }, 'mm-w84');
      return { elapsed: performance.now() - t0, testFCount, maxPostPrepareInFlight, kind: out.kind };
    };

    const single = await runAcquire(15);
    expect(single.kind).toBe('bound');
    expect(single.testFCount).toBe(0);
    expect(single.maxPostPrepareInFlight).toBeGreaterThanOrEqual(2);

    const times: number[] = [];
    for (let t = 0; t < 5; t++) times.push((await runAcquire(15)).elapsed);
    console.log('W84_PLUGIN_DEVCONTAINER_ACQUIRE_JSON=' + JSON.stringify(summarize(times)));
  });
});
