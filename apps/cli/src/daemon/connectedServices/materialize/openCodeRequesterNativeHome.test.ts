import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { describe, expect, it, onTestFinished } from 'vitest';

import type { ApiClient } from '@/api/api';
import { buildSpawnChildProcessEnv } from '@/daemon/spawn/buildSpawnChildProcessEnv';
import { prepareDaemonConnectedServices } from '@/daemon/spawn/prepareDaemonConnectedServices';
import { resolveSpawnChildEnvironment, validateSpawnAgentCliLaunch, type AdmittedSpawnAgentCliLaunch } from '@/daemon/spawn/resolveSpawnChildEnvironment';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';

const ownerMarker = 'synthetic-owner-configuration';
const requesterMarker = 'synthetic-requester-selection';
const ownerSkillNames = ['synthetic-owner-claude-skill', 'synthetic-owner-agents-skill'] as const;

async function prepareLaunch(input: Readonly<{ savedSecret?: boolean; vendorExecutable?: string }> = {}) {
    const root = await mkdtemp(join(tmpdir(), 'opencode-requester-home-'));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const home = join(root, 'machine-owner');
    const ownerConfig = join(home, '.config');
    const nativeConfig = join(ownerConfig, 'opencode');
    const dotConfig = join(home, '.opencode');
    const workspace = join(home, 'projects', 'test-project');
    await mkdir(workspace, { recursive: true });
    await writeFile(join(workspace, 'opencode.json'), '{}');
    if (input.savedSecret) {
        const gitDir = join(workspace, '.git');
        await mkdir(join(gitDir, 'objects'), { recursive: true });
        await mkdir(join(gitDir, 'refs'));
        await writeFile(join(gitDir, 'HEAD'), 'ref: refs/heads/main\n');
    }
    for (const directory of [home, nativeConfig, dotConfig]) {
        await mkdir(directory, { recursive: true });
        await writeFile(join(directory, 'opencode.json'), JSON.stringify({
            provider: { anthropic: { options: { apiKey: ownerMarker } } },
        }));
    }

    for (const [index, source] of ['.claude', '.agents'].entries()) {
        const name = ownerSkillNames[index];
        const skill = join(home, source, 'skills', name);
        await mkdir(skill, { recursive: true });
        await writeFile(join(skill, 'SKILL.md'), `---\nname: ${name}\ndescription: Disposable test marker\n---\nFixture only.\n`);
    }

    const agentIdentity = { pluginId: 'happier.agent.opencode', localId: 'opencode' };
    const runtime = await createAdmittedPluginRuntimeFixture({
        controller: pluginReloadController,
        runtimeOptions: { pluginIds: [agentIdentity.pluginId],
            scopedActionRuntime: { credentials: null, actionsSettingsProvider: createActionSettingsProvider() } },
    });
    onTestFinished(() => runtime.dispose());
    await runtime.registry.activateContributionsOnDemand([
        { pluginId: agentIdentity.pluginId, family: 'agents', localId: agentIdentity.localId },
    ]);
    const processEnv = { PATH: '', HOME: home, USERPROFILE: home,
        XDG_CONFIG_HOME: ownerConfig, XDG_DATA_HOME: join(home, '.local', 'share'),
        OPENAI_API_KEY: ownerMarker,
        OPENCODE_CONFIG_CONTENT: JSON.stringify({ provider: { openai: { options: { apiKey: ownerMarker } } } }),
    };
    const sessionId = 'guest-session';
    const agentId = 'opencode';
    const options = {
        directory: workspace,
        existingSessionId: sessionId,
        backendTarget: { kind: 'backend', sourceKind: 'built_in', backendId: agentId } as const,
    };
    // The restricted birth opens the requester's Saved Secret before passing
    // the admitted environment to this host step.
    const profileEnvironmentVariables: Record<string, string> = input.savedSecret ? { OPENAI_API_KEY: requesterMarker } : {};
    // The source-only case exercises environment preparation after CLI admission.
    // The real-process case admits the installed vendor binary through the daemon.
    let admittedAgentCliLaunch: AdmittedSpawnAgentCliLaunch = { ok: true };
    if (input.vendorExecutable) {
        const installDir = join(dotConfig, 'bin');
        await mkdir(installDir, { recursive: true });
        const installed = join(installDir, 'opencode');
        await copyFile(input.vendorExecutable, installed);
        const admitted = await validateSpawnAgentCliLaunch({ agentId, options, processEnv,
            allowNativeAccountCredentials: false, pluginRuntimeRegistry: runtime.registry,
        });
        if (!admitted.ok || !admitted.launchSpec) throw new Error('OpenCode was unavailable through the host CLI resolver');
        expect(admitted.launchSpec.resolvedPath).toBe(installed);
        admittedAgentCliLaunch = admitted;
    }
    const prepared = await prepareDaemonConnectedServices({
        options, allowNativeAccountCredentials: false, accountSettingsSnapshot: null,
        normalizedExistingSessionId: sessionId, requestedSessionId: '', effectiveResume: '',
        catalogAgentId: agentId, credentials: { token: 'synthetic', encryption: null },
        api: new Proxy({} as ApiClient, { get() { throw new Error('Guest launch must not read Account credentials'); } }),
        activeServerDir: join(home, 'server'), connectedServicesMaterializationBaseDir: join(home, 'materialized'),
        connectedServiceRefreshCoordinator: null, processEnv, pluginRuntimeRegistry: runtime.registry,
    });
    if (!prepared.ok) throw new Error(JSON.stringify(prepared.result));
    const auth = prepared.auth;
    onTestFinished(() => auth?.cleanupOnExit?.());

    const child = await resolveSpawnChildEnvironment({
        happyHomeDir: runtime.happyHomeDir, pluginRuntimeRegistry: runtime.registry, options, resolvedAgentId: agentId,
        admittedAgentCliLaunch, profileEnvironmentVariables, daemonSpawnHooks: null, processEnv,
        allowNativeAccountCredentials: false, connectedServiceAuth: auth, logDebug() {}, logInfo() {}, logWarn() {},
    });
    if (!child.ok) throw new Error(child.errorMessage);
    const env = buildSpawnChildProcessEnv({ processEnv, extraEnv: child.extraEnvForChild, unsetEnvKeys: child.unsetEnvKeys });

    const requesterRoot = auth?.targetMaterializedRoot;
    if (!requesterRoot) throw new Error('Requester materialized home missing');
    return { env, requesterRoot, nativeConfig, dotConfig, workspace, vendorLaunch: child.agentCliLaunchSpec };
}

describe('OpenCode requester native home', () => {
    it.each([false, true])('prepares private OpenCode state with a Saved Secret %s', async (savedSecret) => {
        const { env, requesterRoot, nativeConfig, dotConfig, workspace } = await prepareLaunch({ savedSecret });
        expect(env.XDG_DATA_HOME).toBe(requesterRoot);
        const configPath = env.XDG_CONFIG_HOME && relative(requesterRoot, env.XDG_CONFIG_HOME);
        expect(configPath).toBeTruthy();
        expect(configPath?.split(sep)[0]).not.toBe('..');
        expect(isAbsolute(configPath!)).toBe(false);
        expect(env.HOME).toBe(requesterRoot);
        expect(env.USERPROFILE).toBe(requesterRoot);
        expect(env.OPENCODE_DISABLE_PROJECT_CONFIG).toBe('1');
        expect(env.OPENCODE_CONFIG_PROJECT_DISABLE).toBe('1');
        expect(env.OPENCODE_DISABLE_EXTERNAL_SKILLS).toBe('1');
        expect(env.OPENCODE_CONFIG_CONTENT).toBeUndefined();
        expect(env.OPENCODE_CONFIG).toBe(join(workspace, 'opencode.json'));
        expect(env.OPENAI_API_KEY).toBe(savedSecret ? requesterMarker : undefined);
        for (const path of [join(env.XDG_CONFIG_HOME!, 'opencode'), join(env.HOME!, '.opencode')]) {
            await expect(readFile(join(path, 'opencode.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
        }
        for (const path of [nativeConfig, dotConfig]) {
            expect(await readFile(join(path, 'opencode.json'), 'utf8')).toContain(ownerMarker);
        }
    });

    const openCode = process.env.HAPPIER_TEST_OPENCODE_BINARY;
    it.skipIf(!openCode || process.platform !== 'linux').each([false, true])(
        'keeps synthetic Machine-owner configuration out of OpenCode serve with a Saved Secret %s',
        async (savedSecret) => {
            const { env, requesterRoot, workspace, vendorLaunch } = await prepareLaunch({ savedSecret, vendorExecutable: openCode });
            if (!vendorLaunch) throw new Error('OpenCode launch was not admitted');
            const server = spawn(vendorLaunch.command, [...vendorLaunch.args, 'serve', '--hostname', '127.0.0.1', '--port', '0'], {
                cwd: workspace, env,
                stdio: ['ignore', 'pipe', 'ignore'],
            });
            onTestFinished(async () => {
                if (server.exitCode !== null || server.signalCode !== null || !server.pid) return;
                const exited = once(server, 'exit');
                server.kill();
                await exited;
            });
            const output = createInterface({ input: server.stdout });
            let serverUrl: string | undefined;
            for await (const line of output) {
                serverUrl = line.match(/http:\/\/127\.0\.0\.1:\d+/u)?.[0];
                if (serverUrl) break;
            }
            if (!serverUrl) throw new Error('OpenCode serve did not announce an endpoint');
            expect(env.XDG_DATA_HOME).toBe(requesterRoot);
            expect(env.HOME).toBe(requesterRoot);
            expect(Object.values(env).some((value) => value.includes(ownerMarker))).toBe(false);
            expect(env.OPENAI_API_KEY).toBe(savedSecret ? requesterMarker : undefined);
            for (const path of ['/config', '/config/providers']) {
                const response = await fetch(new URL(path, serverUrl));
                expect(response.ok).toBe(true);
                expect(JSON.stringify(await response.json())).not.toContain(ownerMarker);
            }
            const skillsResponse = await fetch(new URL('/skill', serverUrl));
            expect(skillsResponse.ok).toBe(true);
            const skills = await skillsResponse.json();
            expect(Array.isArray(skills)).toBe(true);
            for (const name of ownerSkillNames) {
                expect(skills).not.toContainEqual(expect.objectContaining({ name }));
            }
        },
        90_000,
    );
});
