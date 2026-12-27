import { access, chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { runnerArtifactTargetForPlatform } from '@happier-dev/protocol/ephemeralRunner/runnerArtifact';
import tweetnacl from 'tweetnacl';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import * as loggerModule from '@/ui/logger';
import packageJson from '../../package.json';
import { runEphemeralRunner } from './endpointApp';
import { runEphemeralRunnerMain } from './main';

const foreignDirectory = vi.hoisted(() => ({ path: '' }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    chmod: async (...args: Parameters<typeof actual.chmod>) => {
      if (args[0] === foreignDirectory.path) {
        throw Object.assign(new Error('Cannot chmod another user’s directory'), { code: 'EPERM' });
      }
      return await actual.chmod(...args);
    },
  };
});

const roots: string[] = [];

afterEach(async () => {
  foreignDirectory.path = '';
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('ephemeral Runner logging custody', () => {
  it.each(['endpoint', 'main'] as const)('isolates local diagnostics and cleans up the default state after %s start', async (entry) => {
    const root = await mkdtemp(join(tmpdir(), 'happier-runner-logging-'));
    roots.push(root);
    const tempRoot = await realpath(root);
    const wrapper = join(tempRoot, 'happier-runner');
    await mkdir(wrapper);
    await writeFile(join(wrapper, 'keep.txt'), 'keep');
    if (process.platform !== 'win32') {
      await chmod(tempRoot, 0o755);
      await chmod(wrapper, 0o755);
    }
    foreignDirectory.path = wrapper;
    const activationFilePath = join(root, 'happier-runner.activation.json');
    const activationKey = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(71));
    const authoringCommitment = encodeBase64(new Uint8Array(32).fill(73), 'base64url');
    const artifactTarget = runnerArtifactTargetForPlatform({
      os: process.platform === 'win32' ? 'windows' : process.platform,
      arch: process.arch,
    });
    expect(artifactTarget).not.toBeNull();
    const artifact = {
      product: 'happier-runner' as const,
      version: packageJson.version,
      target: artifactTarget!,
      sha256: 'd'.repeat(64),
    };
    await writeFile(activationFilePath, JSON.stringify({
      v: 1,
      home: {
        v: 1,
        homeServerIdentityId: 'srv_runner_home',
        canonicalServerUrl: 'https://home.example.test',
        revision: 1,
        endpoints: [{ kind: 'https', url: 'https://home.example.test' }],
      },
      activation: {
        id: '00000000-0000-4000-8000-000000000071',
        signingPrivateKeyBase64Url: encodeBase64(activationKey.secretKey, 'base64url'),
        creatorAccountId: 'creator-account',
        creatorTokenEpoch: 4,
        activationExpiresAt: null,
        workspace: { kind: 'choose_on_endpoint' as const },
        sessionId: 'runner-session',
        machineId: 'runner-machine',
        authoringCommitment,
        artifact,
        endpointFactsRecipient: { mode: 'plain', creatorAccountId: 'creator-account' },
      },
    }), { mode: 0o600 });

    const priorLogger = loggerModule.logger;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    const env = createEnvKeyScope([
      'DANGEROUSLY_LOG_TO_SERVER_FOR_AI_AUTO_DEBUGGING',
      'HAPPIER_SERVER_URL',
      'TEMP',
      'TMP',
      'TMPDIR',
    ] as const);
    env.patch({
      DANGEROUSLY_LOG_TO_SERVER_FOR_AI_AUTO_DEBUGGING: '1',
      HAPPIER_SERVER_URL: 'https://logs.example.test',
      TEMP: tempRoot,
      TMP: tempRoot,
      TMPDIR: tempRoot,
    });

    let activationHome: string | null = null;
    let capturedLogPath: string | null = null;
    let capturedLogText: string | null = null;
    try {
      const application: Pick<Parameters<typeof runEphemeralRunner>[0], 'artifact' | 'dependencies' | 'ui'> = {
        artifact,
        dependencies: {
          createConnection: vi.fn(async () => ({
            claim: vi.fn(async ({ claim }: { claim: unknown }) => claim),
            storeEndpointFacts: vi.fn(async () => undefined),
            reportProgress: vi.fn(async () => undefined),
            waitForReview: vi.fn(async () => ({
              manifest: { agentId: 'codex' },
              launchManifestCommitment: encodeBase64(new Uint8Array(32).fill(79), 'base64url'),
              authoringCommitment,
              directory: '/workspace/project',
            })),
            submitConsent: vi.fn(async () => undefined),
            submitReadiness: vi.fn(async () => undefined),
            decline: vi.fn(async () => ({ status: 'declined' as const })),
            onConnectionState: () => () => undefined,
            close: vi.fn(async () => undefined),
          })),
          prepareReviewedPluginAcquisition: vi.fn(async () => ({
            review: null,
            apply: vi.fn(async () => undefined),
            release: vi.fn(async () => undefined),
          })),
          prepareAgent: vi.fn(async ({ homeDirectory }: { homeDirectory: string }) => {
            activationHome = homeDirectory;
            expect(dirname(homeDirectory)).toBe(tempRoot);
            if (process.platform !== 'win32') expect((await stat(homeDirectory)).mode & 0o777).toBe(0o700);
            loggerModule.logger.infoFile(
              '[RUNNER] managed preparation failed',
              'Authorization: Bearer runner-secret-token',
            );
            loggerModule.logger.flushSync();
            capturedLogPath = loggerModule.logger.getLogPath();
            capturedLogText = await readFile(capturedLogPath, 'utf8');
            return { executablePath: '/managed/codex' };
          }),
          releasePreparation: vi.fn(async () => undefined),
          checkNonInferenceReadiness: vi.fn(async () => ({ status: 'ready' as const, readiness: {} as never })),
          materialize: vi.fn(async () => ({ sessionId: 'runner-session' })),
          startSession: vi.fn(async () => ({
            terminal: Promise.resolve({ status: 'completed' as const }),
            stop: vi.fn(async () => undefined),
          })),
          releaseMaterialized: vi.fn(async () => undefined),
        },
        ui: {
          selectDirectory: vi.fn(async () => '/workspace/project'),
          requestRegistryProfile: vi.fn(async () => null),
          reviewAndRequestConsent: vi.fn(async () => ({ allow: true as const, optionalSelections: [] })),
          confirmActiveClose: vi.fn(async () => 'stop' as const),
          requestFailureRecovery: vi.fn(async () => 'exit' as const),
          bindControls: vi.fn(() => () => undefined),
          present: vi.fn(),
        },
      };
      if (entry === 'main') {
        await runEphemeralRunnerMain({
          argv: [],
          executablePath: join(root, 'happier-runner-executable'),
          createApplication: async () => application,
        });
      } else {
        await expect(runEphemeralRunner({ activationFilePath, ...application })).resolves.toEqual({ status: 'completed' });
      }
    } finally {
      env.restore();
      fetchSpy.mockRestore();
    }

    expect(capturedLogPath).toBe(join(activationHome!, 'logs', 'runner.log'));
    expect(capturedLogText).toContain('[RUNNER] managed preparation failed');
    expect(capturedLogText).toContain('[REDACTED]');
    expect(capturedLogText).not.toContain('runner-secret-token');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(loggerModule.logger).toBe(priorLogger);
    await expect(access(activationHome!)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await readdir(tempRoot)).sort()).toEqual(['happier-runner', 'happier-runner.activation.json']);
    expect(await readFile(join(wrapper, 'keep.txt'), 'utf8')).toBe('keep');
    if (process.platform !== 'win32') {
      expect((await stat(tempRoot)).mode & 0o777).toBe(0o755);
      expect((await stat(wrapper)).mode & 0o777).toBe(0o755);
    }
  });
});
