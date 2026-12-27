import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll } from 'vitest';
import type { z } from 'zod/mini';
import { resolveAgentCliOverrideEnvKey } from '@happier-dev/cli-common/agents/resolution';

import { reloadConfiguration } from '@/configuration';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import {
  createAdmittedPluginRuntimeFixture,
  createAuthoredAdmittedPluginRuntimeFixture,
} from '@/plugins/testkit/admittedRuntime';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { writeExecutableShim } from '@/testkit/fs/executableShim';
import { withTempDir } from '@/testkit/fs/tempDir';
import { spawnTestProcess, waitForProcessExit } from '@/testkit/process/spawn';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { resolvePluginContributes } from '@/plugins/projection/registry/resolvePluginContributions';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import type { PreparedForegroundAgentRuntimeAdmission } from './foregroundAdmission';
import {
  ForegroundAgentRuntimeAdmissionRequestV1Schema,
  type ForegroundAgentRuntimeAdmissionOwnerRequestV1,
} from './foregroundAdmissionContract';
import {
  prepareForegroundAgentRuntimeAdmission,
  type PrepareForegroundAgentRuntimeAdmissionDependencies,
} from './prepareForegroundAdmission';

afterAll(async () => await pluginReloadController.shutdown());

type RequestOverrides = Partial<z.input<typeof ForegroundAgentRuntimeAdmissionRequestV1Schema>>
  & Readonly<{ machineId?: string }>;

type FixtureOptions = Readonly<{
  plugins?: Parameters<typeof createAuthoredAdmittedPluginRuntimeFixture>[0]['plugins'];
  runtimeOptions?: NonNullable<Parameters<typeof createAdmittedPluginRuntimeFixture>[0]>['runtimeOptions'];
  createRuntime?: (resources: Readonly<{
    home: string;
    controller: typeof pluginReloadController;
  }>) => Promise<Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>>;
}>;

type FixtureContext = Readonly<{
  home: string;
  directory: string;
  foregroundPid: number;
  foregroundProcessArgs: readonly string[];
  runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
  request(overrides?: RequestOverrides): ForegroundAgentRuntimeAdmissionOwnerRequestV1;
  prepare(
    overrides?: RequestOverrides,
    dependencies?: PrepareForegroundAgentRuntimeAdmissionDependencies,
  ): ReturnType<typeof prepareForegroundAgentRuntimeAdmission>;
}>;

/** A physical Agent CLI boundary; catalog resolution and auth probing stay real. */
export async function installForegroundAgentCliFixture(
  registry: ResolvedExecutablePluginRuntimeRegistry,
  directory: string,
): Promise<() => void> {
  const agentCliSpecs = [...registry.contributes.agentDefinitionsById.values()].flatMap(agent => (
    agent.runtimeSpec
    && agent.pluginId
    && registry.readPluginSourceCustody?.(agent.pluginId)
      ? [agent.runtimeSpec]
      : []
  ));
  const environment = createEnvKeyScope(agentCliSpecs.map(spec => resolveAgentCliOverrideEnvKey(spec.id)));
  try {
    for (const [index, spec] of agentCliSpecs.entries()) {
      const command = await writeExecutableShim({
        dir: directory,
        fileName: process.platform === 'win32' ? `agent-cli-${index}.cmd` : `agent-cli-${index}`,
        contents: process.platform === 'win32'
          ? '@echo off\r\nif "%1"=="--version" (echo 1.0.0 & exit /b 0)\r\nif "%1"=="login" if "%2"=="status" (exit /b 0)\r\nexit /b 1\r\n'
          : '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1.0.0; exit 0; fi\nif [ "$1" = "login" ] && [ "$2" = "status" ]; then exit 0; fi\nexit 1\n',
      });
      environment.patch({ [resolveAgentCliOverrideEnvKey(spec.id)]: command });
    }
    return () => environment.restore();
  } catch (error) {
    environment.restore();
    throw error;
  }
}

/** Real daemon-applied source custody and a real, inspectable foreground process. */
export async function withRealForegroundAdmissionFixture<T>(
  options: FixtureOptions,
  run: (context: FixtureContext) => Promise<T>,
): Promise<T> {
  return await withTempDir('happier-composed-foreground-', async (directory) => {
    const home = join(directory, 'home');
    const env = createEnvKeyScope([
      'HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL',
      'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_ACTIVE_SERVER_ID', 'CODEX_HOME',
    ]);
    let runtime: FixtureContext['runtime'] | null = null;
    let foreground: ReturnType<typeof spawnTestProcess> | null = null;
    let restoreAgentCliEnvironment: (() => void) | null = null;
    const prepared: PreparedForegroundAgentRuntimeAdmission[] = [];
    resetActiveAccountSettingsSnapshotForTests();
    try {
      const serverUrl = `https://${basename(directory)}.example.test`;
      env.patch({
        HAPPIER_HOME_DIR: home, HAPPIER_SERVER_URL: serverUrl,
        HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: serverUrl,
        HAPPIER_ACTIVE_SERVER_ID: 'fixture', CODEX_HOME: join(directory, 'native-home'),
      });
      reloadConfiguration();
      await mkdir(join(directory, 'native-home'), { recursive: true });
      // The idle child stands in for the source runner. Give its OS command line
      // the checkout’s CLI entrypoint so source custody resolves the real plugin tree.
      const foregroundProcessArgs = [
        '--import', fileURLToPath(new URL('../../testkit/process/fixtures/src/index.mjs', import.meta.url)),
        '--eval', '', '--', fileURLToPath(new URL('../../index.ts', import.meta.url)),
      ];
      foreground = spawnTestProcess(process.execPath, foregroundProcessArgs);
      await once(foreground, 'spawn');
      if (!foreground.pid) throw new Error('Foreground fixture process has no OS identity');
      runtime = options.createRuntime
        ? await options.createRuntime({ home, controller: pluginReloadController })
        : options.plugins
        ? await createAuthoredAdmittedPluginRuntimeFixture({
            plugins: options.plugins, happyHomeDir: home, controller: pluginReloadController,
            runtimeOptions: options.runtimeOptions,
            resolveContributes: async happyHomeDir => createResolvedContributionRegistry(
              await resolvePluginContributes({ happyHomeDir }),
            ),
          })
        : await createAdmittedPluginRuntimeFixture({
            happyHomeDir: home, controller: pluginReloadController,
            runtimeOptions: options.runtimeOptions ?? { pluginIds: ['happier.agent.codex'] },
          });
      restoreAgentCliEnvironment = await installForegroundAgentCliFixture(runtime.registry, directory);
      const request = (overrides: RequestOverrides = {}): ForegroundAgentRuntimeAdmissionOwnerRequestV1 => {
        const { machineId = 'machine-1', ...wireOverrides } = overrides;
        return {
          ...ForegroundAgentRuntimeAdmissionRequestV1Schema.parse({
            v: 1, attemptId: 'attempt-1', sessionId: 'session-1',
            foregroundPid: foreground!.pid, directory, agentId: 'codex',
            backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
            ...wireOverrides,
          }),
          machineId,
        };
      };
      return await run({
        home, directory, foregroundPid: foreground.pid, foregroundProcessArgs, runtime, request,
        async prepare(overrides = {}, dependencies = {}) {
          const admission = await prepareForegroundAgentRuntimeAdmission(request(overrides), dependencies);
          if (admission.ok) prepared.push(admission.prepared);
          return admission;
        },
      });
    } finally {
      try {
        try {
          // Every tracked admission is idempotently released even when one
          // cleanup rejects, so a failed assertion cannot leak its siblings.
          const cleanups = await Promise.allSettled(prepared.map(admission => Promise.resolve().then(() => admission.cleanup())));
          const failed = cleanups.find(result => result.status === 'rejected');
          if (failed?.status === 'rejected') throw failed.reason;
        } finally {
          try {
            await runtime?.dispose();
          } finally {
            if (foreground?.pid) {
              foreground.kill();
              if (!await waitForProcessExit(foreground.pid)) throw new Error('Foreground fixture process did not exit');
            }
          }
        }
      } finally {
        resetActiveAccountSettingsSnapshotForTests();
        restoreAgentCliEnvironment?.();
        env.restore();
        reloadConfiguration();
      }
    }
  });
}
