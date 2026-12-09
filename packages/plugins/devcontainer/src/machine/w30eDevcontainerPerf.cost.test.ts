import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ExecService, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import { readDevcontainerEffectReview } from './effectReview.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

function okJson(value: unknown): PluginProcessResult {
  return {
    termination: { requestedBy: { kind: 'none' }, observed: { kind: 'exit', exitCode: 0 } },
    stdout: new TextEncoder().encode(JSON.stringify(value)),
    stderr: new Uint8Array(),
    stdoutTruncated: false,
    stderrTruncated: false,
  };
}

describe('Devcontainer readDevcontainerEffectReview concurrency cost contract (W30-E)', () => {
  it('runs compose config reads, service image inspects, and locked OCI feature manifests concurrently with deterministic digest', async () => {
    const workspaceFolder = await mkdtemp(join(tmpdir(), 'devcontainer-w30e-perf-'));
    roots.push(workspaceFolder);
    const devcontainerDir = join(workspaceFolder, '.devcontainer');
    await mkdir(devcontainerDir, { recursive: true });
    const configPath = join(devcontainerDir, 'devcontainer.json');
    const composePath = join(devcontainerDir, 'compose.yml');

    const featureEntries = Array.from({ length: 12 }, (_, i) => {
      const hex = String(i).padStart(2, '0').repeat(32);
      const id = `ghcr.io/example/feat-${String(i).padStart(2, '0')}:1`;
      return [id, { version: '1.0.0', resolved: `ghcr.io/example/feat-${String(i).padStart(2, '0')}@sha256:${hex}`, integrity: `sha256:${hex}` }] as const;
    });
    const services = Object.fromEntries(
      Array.from({ length: 4 }, (_, i) => [`svc-${i}`, { image: `example/service-${i}:1.0`, command: [`run-${i}`] }]),
    );

    await writeFile(configPath, JSON.stringify({ dockerComposeFile: ['compose.yml'], service: 'svc-0' }));
    await writeFile(composePath, 'services:\n  svc-0:\n    image: example/service-0:1.0\n');
    await writeFile(
      join(devcontainerDir, 'devcontainer-lock.json'),
      JSON.stringify({ features: Object.fromEntries(featureEntries) }),
    );

    let composeInFlight = 0;
    let maxComposeInFlight = 0;
    let imageInFlight = 0;
    let maxImageInFlight = 0;
    let featureInFlight = 0;
    let maxFeatureInFlight = 0;

    const exec: Pick<ExecService, 'run'> = {
      async run(request) {
        const [cmd, ...rest] = request.args ?? [];
        if (cmd === 'read-configuration') {
          return okJson({
            configuration: {
              dockerComposeFile: ['compose.yml'],
              service: 'svc-0',
              features: Object.fromEntries(featureEntries.map(([id]) => [id, {}])),
            },
            workspace: { workspaceFolder: '/work' },
            mergedConfiguration: { remoteUser: 'vscode' },
            featuresConfiguration: { featureSets: [] },
          });
        }
        if (cmd === 'compose') {
          composeInFlight += 1;
          maxComposeInFlight = Math.max(maxComposeInFlight, composeInFlight);
          await new Promise(resolve => setTimeout(resolve, 15));
          composeInFlight -= 1;
          return okJson({ services });
        }
        if (cmd === 'image' && rest[0] === 'inspect') {
          imageInFlight += 1;
          maxImageInFlight = Math.max(maxImageInFlight, imageInFlight);
          const ref = rest[1] ?? '';
          const idx = Number(ref.match(/service-(\d+)/)?.[1] ?? 0);
          // Reverse completion latency to prove deterministic output ordering.
          await new Promise(resolve => setTimeout(resolve, 24 - idx * 4));
          imageInFlight -= 1;
          return okJson([{ Id: `sha256:img-${idx}`, Config: { Labels: {}, User: `user-${idx}` } }]);
        }
        if (cmd === 'features' && rest[0] === 'info' && rest[1] === 'manifest') {
          featureInFlight += 1;
          maxFeatureInFlight = Math.max(maxFeatureInFlight, featureInFlight);
          const resolved = rest[2] ?? '';
          const idx = Number(resolved.match(/feat-(\d+)/)?.[1] ?? 0);
          await new Promise(resolve => setTimeout(resolve, 25 - (idx % 5) * 4));
          featureInFlight -= 1;
          return okJson({
            canonicalId: resolved,
            manifest: {
              annotations: {
                'dev.containers.metadata': JSON.stringify({ postCreateCommand: `setup-feat-${idx}` }),
              },
            },
          });
        }
        throw new Error(`Unexpected command: ${(request.args ?? []).join(' ')}`);
      },
    };

    const docker = { kind: 'managedDependency' as const, id: { pluginId: 'happier.devcontainer', localId: 'docker' } };
    const devcontainer = { kind: 'managedDependency' as const, id: { pluginId: 'happier.devcontainer', localId: 'devcontainer' } };

    const reviewA = await readDevcontainerEffectReview(
      { exec, docker, devcontainer, signal: new AbortController().signal, environment: {} },
      { workspaceFolder, configPath },
    );
    const reviewB = await readDevcontainerEffectReview(
      { exec, docker, devcontainer, signal: new AbortController().signal, environment: {} },
      { workspaceFolder, configPath },
    );

    // Cost contracts:
    expect(maxComposeInFlight).toBe(2);
    expect(maxImageInFlight).toBeGreaterThanOrEqual(3);
    expect(maxImageInFlight).toBeLessThanOrEqual(6);
    expect(maxFeatureInFlight).toBeGreaterThanOrEqual(4);
    expect(maxFeatureInFlight).toBeLessThanOrEqual(6);

    // Determinism: digest and effect ordering are identical across runs despite reversed completion latencies.
    expect(reviewA.effectReview.reviewedEffectDigest).toBe(reviewB.effectReview.reviewedEffectDigest);
    const featureLifecycleDetails = reviewA.effectReview.effects
      .filter(e => e.kind === 'lifecycle' && e.title.includes('feat-'))
      .map(e => e.details[0]);
    expect(featureLifecycleDetails).toEqual(Array.from({ length: 12 }, (_, i) => `setup-feat-${i}`));
  });
});
