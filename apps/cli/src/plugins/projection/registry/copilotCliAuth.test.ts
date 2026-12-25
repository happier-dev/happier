import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ghBinPath } from '@happier-dev/cli-common/agents';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-copilot';
import { describe, expect, it, vi } from 'vitest';

import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { createTempDirSync, removeTempDirSync } from '@/testkit/fs/tempDir';
import { createNativeAgentCliAuthSpec, projectNativeAgentCliRuntimeDescriptor } from './agentCliMetadata';
import { createAgentCliSystemToolService } from '@/plugins/runtime/exec/system/tools/agentCliBinding';
import { authorizePluginExecLaunchForHost, createStablePluginExecService, spawnAuthorizedHostExecLaunchForHost } from '@/plugins/runtime/invocation/services/exec';
import { readHeldNativeAgentCliAuthStatus } from '@/capabilities/cliAuth/heldNativeAgentCliAuthStatus';

describe('Copilot native Agent CLI authentication', () => {
    const cli = normalizePluginManifestV2(PLUGIN_MANIFEST).contributes.agents?.[0]?.cli;
    if (!cli) throw new Error('Current Copilot CLI metadata not loaded');

    it.each([
        ['// Copilot CLI config\n{"loggedInUsers":[{"login":"fixture-user"}]}\n', 'logged_in'],
        ['{"loggedInUsers":[]}', 'logged_out'],
        ['{"firstLaunchAt":"2026-01-01"}', 'unknown'],
        ['{"loggedInUsers":[{}]}', 'unknown'],
        ['{"loggedInUsers": [', 'unknown'],
    ])('reads the recorded sign-in state from the selected Copilot home (%s)', async (record, state) => {
        const home = createTempDirSync('happier-copilot-auth-');
        try {
            const config = join(home, 'override');
            mkdirSync(config);
            writeFileSync(join(config, 'config.json'), record);
            const spec = createNativeAgentCliAuthSpec(cli);
            await expect(spec.detectAuthStatus?.({
                resolvedPath: join(home, 'copilot'),
                processEnv: { HOME: home, USERPROFILE: home, PATH: join(home, 'bin'), COPILOT_HOME: config },
            })).resolves.toMatchObject({ state });
        } finally { removeTempDirSync(home); }
    });

    it.skipIf(process.platform === 'win32')('recognizes authenticated GitHub CLI on the Copilot launch path', async () => {
        const home = createTempDirSync('happier-copilot-gh-');
        try {
            const bin = join(home, 'bin');
            mkdirSync(bin);
            writeFileSync(join(bin, 'gh'), '#!/bin/sh\n[ "$*" = "auth token --hostname example.ghe.com" ] || exit 1\nprintf "fixture-token\\n"\n', { mode: 0o755 });
            const spec = createNativeAgentCliAuthSpec(cli);
            await expect(spec.detectAuthStatus?.({
                resolvedPath: join(bin, 'copilot'),
                processEnv: { HOME: home, USERPROFILE: home, PATH: bin, COPILOT_GH_HOST: 'https://example.ghe.com' },
            })).resolves.toMatchObject({ state: 'logged_in', source: 'command' });
        } finally { removeTempDirSync(home); }
    });
    it('observes sign-out between launch checks without retaining an obsolete native sign-in', async () => {
        const home = createTempDirSync('happier-copilot-auth-refresh-');
        try {
            const dir = join(home, '.copilot');
            mkdirSync(dir);
            const config = join(dir, 'config.json');
            const binary = join(home, 'copilot');
            writeFileSync(binary, 'fixture');
            const probe = { agentId: 'copilot', resolvedPath: binary, authSpec: createNativeAgentCliAuthSpec(cli),
                authEnvironmentVariables: [], processEnv: { HOME: home, USERPROFILE: home, PATH: join(home, 'bin') } };
            writeFileSync(config, '{"loggedInUsers":[{"login":"fixture-user"}]}');
            await expect(readHeldNativeAgentCliAuthStatus(probe)).resolves.toMatchObject({ state: 'logged_in' });
            writeFileSync(config, '{"loggedInUsers":[]}');
            await expect(readHeldNativeAgentCliAuthStatus(probe)).resolves.toMatchObject({ state: 'logged_out' });
        } finally { removeTempDirSync(home); }
    });

    it.skipIf(process.platform === 'win32').each(['host', 'project'] as const)('launches Copilot with managed GitHub CLI in the %s environment', async (placement) => {
        const home = createTempDirSync('happier-copilot-managed-gh-');
        try {
            const bin = join(home, 'bin');
            const env = { HOME: home, PATH: bin, HAPPIER_MANAGED_TOOLS_ROOT: join(home, 'tools') };
            vi.stubEnv('HAPPIER_MANAGED_TOOLS_ROOT', env.HAPPIER_MANAGED_TOOLS_ROOT);
            const managed = ghBinPath(env);
            mkdirSync(dirname(managed), { recursive: true });
            mkdirSync(bin);
            writeFileSync(join(bin, 'copilot'), '#!/bin/sh\ngh auth token --hostname github.com\n', { mode: 0o755 });
            writeFileSync(managed, '#!/bin/sh\nprintf "fixture-token\\n"\n', { mode: 0o755 });
            const systemTools = createAgentCliSystemToolService({
                agentId: 'copilot', runtimeSpec: projectNativeAgentCliRuntimeDescriptor({ agentId: 'copilot', pluginId: 'happier.agent.copilot', title: 'Copilot', cli }),
                binding: { toolId: 'copilot-cli' },
                definition: { toolId: 'copilot-cli', displayName: 'Copilot CLI', lookupNames: ['copilot'] },
                processEnv: env, delegate: { async resolve() { throw new Error('Expected the Agent CLI tool'); } },
            });
            const exec = createStablePluginExecService({ systemTools, environment: {}, isOccurrenceCurrent: () => true,
                signal: new AbortController().signal,
                async resolveExecutable() { throw new Error('Expected the admitted Agent CLI'); },
                async resolvePath() { return home; },
            });
            const grant = await exec.systemTools.resolve({ toolId: 'copilot-cli', purpose: 'Open Copilot', cwd: home });
            const request = { executable: grant.executable, env, cwd: home };
            const result = placement === 'host' ? await exec.run(request) : await (async () => {
                const launch = await authorizePluginExecLaunchForHost(exec, request, {
                    agentIsolation: null,
                    projectLaunch: { status: 'ready', reviewedEffectDigest: 'fixture', launchEnvironment: env,
                        toolchain: { selection: { kind: 'host' }, platform: process.platform, io: {
                            resolveTool: async () => null,
                            run: async () => { throw new Error('Host toolchain should not start a helper'); },
                        } },
                    },
                });
                return spawnAuthorizedHostExecLaunchForHost(launch).handle.wait();
            })();
            expect(result.termination.observed).toEqual({ kind: 'exit', exitCode: 0 });
            expect(new TextDecoder().decode(result.stdout)).toBe('fixture-token\n');
            await expect(createNativeAgentCliAuthSpec(cli).detectAuthStatus?.({
                resolvedPath: join(bin, 'copilot'), processEnv: env, cwd: home,
            })).resolves.toMatchObject({ state: 'logged_in', source: 'command' });
        } finally {
            vi.unstubAllEnvs();
            removeTempDirSync(home);
        }
    });
});
