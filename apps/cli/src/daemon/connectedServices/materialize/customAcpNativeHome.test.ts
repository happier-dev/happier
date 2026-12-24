import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, onTestFinished } from 'vitest';

import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolveSelectedBuiltInContributions } from '@/plugins/projection/registry/selected';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createCustomAcpAdmittedRuntimeFixture } from '@/plugins/testkit/customAcp';
import type { ApiClient } from '@/api/api';
import { buildSpawnChildProcessEnv } from '@/daemon/spawn/buildSpawnChildProcessEnv';
import { prepareDaemonConnectedServices } from '@/daemon/spawn/prepareDaemonConnectedServices';
import { resolveSpawnChildEnvironment } from '@/daemon/spawn/resolveSpawnChildEnvironment';
import { resolveScopedSessionCredentialRefusal } from '@/daemon/spawn/scopedSessionLaunch';
import { retireRequesterSessionCredentialCustody } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { resolveRequesterSessionRuntimeDirectories } from '@/daemon/sessionEncryption/requesterSessionRuntimeDirectories';
import { createExecutionRunRequesterHomePreparer } from '../runs/requesterHome';
import { materializeConnectedServicesForSpawn } from './materializeConnectedServicesForSpawn';
import { resolveConnectedServicesMaterializationBaseDir } from './resolveConnectedServicesMaterializationBaseDir';

describe('Custom ACP requester native home', () => {
  it('prepares distinct empty homes without importing the custodian home', async () => {
    const root = await mkdtemp(join(tmpdir(), 'custom-acp-requester-home-'));
    const nativeHome = join(root, 'native');
    await mkdir(nativeHome);
    await writeFile(join(nativeHome, 'custodian-login'), 'private-fixture');
    const contributes = createResolvedContributionRegistry(resolveSelectedBuiltInContributions({
      agentIdentity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' },
    }));
    const runtime = await createAdmittedPluginRuntimeFixture({
      controller: pluginReloadController,
      runtimeOptions: { contributes, pluginIds: ['happier.agent.custom-acp'],
        scopedActionRuntime: { credentials: null, actionsSettingsProvider: createActionSettingsProvider() } },
    });
    const materials: Array<NonNullable<Awaited<ReturnType<typeof materializeConnectedServicesForSpawn>>>> = [];
    try {
      for (const materializationKey of ['first-requester', 'second-requester']) {
        const material = await materializeConnectedServicesForSpawn({
          agentId: 'custom-acp', materializationKey,
          activeServerDir: join(root, 'server'), baseDir: join(root, 'materialized'),
          recordsByServiceId: new Map(), allowNativeAccountState: false,
          processEnv: { HOME: nativeHome, USERPROFILE: nativeHome },
        });
        expect(material).not.toBeNull();
        if (!material) throw new Error('Requester native home missing');
        materials.push(material);
        expect(material.env.HOME).toBe(material.targetMaterializedRoot);
        expect(material.env.HOME).not.toBe(nativeHome);
        expect(await readdir(material.env.HOME!)).not.toContain('custodian-login');
      }
      expect(materials[0]!.env.HOME).not.toBe(materials[1]!.env.HOME);
      // A Run on Windows also needs its user folder pointed at that home.
      const windows = await createExecutionRunRequesterHomePreparer({ activeServerDir: join(root, 'server'), platform: 'win32',
        readIsolation: () => undefined, resolveBaseDir: async () => join(root, 'materialized') })({
        runKey: 'windows-run', agentId: 'custom-acp', parentSessionId: null, sessionDirectory: root });
      expect(windows!.env.HOME).not.toBe(nativeHome);
      expect(windows!.env.USERPROFILE).toBe(windows!.env.HOME);
      expect(await readFile(join(nativeHome, 'custodian-login'), 'utf8')).toBe('private-fixture');
    } finally {
      for (const material of materials) await material.cleanupOnExit?.();
      await runtime.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });
});

// Stands in for any command-line tool a custom Agent may run: it looks for a
// sign-in where such tools keep one, and keeps its own file in its home.
const TOOL = `
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const read = file => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
const own = path.join(os.homedir(), '.tool-history');
const found = { home: os.homedir(), homeLogin: read(path.join(os.homedir(), '.tool', 'login')),
  variable: process.env.SOME_TOOL_KEY ?? null,
  configPathLogin: process.env.SOME_TOOL_CONFIG ? read(path.join(process.env.SOME_TOOL_CONFIG, 'login')) : null,
  given: process.env.GIVEN_KEY ?? null, language: process.env.LANG ?? null, history: read(own) };
fs.appendFileSync(own, 'run;');
process.stdout.write(JSON.stringify(found));
`;

describe("custom Agent in another person's Session", () => {
  it("sees none of the Machine owner's sign-ins, keeps one home across reopening and loses it with the Session", async () => {
    const root = await mkdtemp(join(tmpdir(), 'custom-acp-other-person-'));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const ownerHome = join(root, 'owner');
    const ownerConfig = join(root, 'owner-config');
    for (const directory of [join(ownerHome, '.tool'), ownerConfig]) {
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, 'login'), 'owner-sign-in');
    }
    const tool = join(root, 'tool.cjs');
    await writeFile(tool, TOOL);
    const runtime = await createCustomAcpAdmittedRuntimeFixture({ controller: pluginReloadController });
    onTestFinished(() => runtime.dispose());
    const agentId = [...runtime.registry.contributes.agentDefinitionsById.values()]
      .find(agent => agent.identity?.pluginId === 'happier.agent.custom-acp')!.id;
    const happyHomeDir = join(root, 'happier');
    const base = resolveRequesterSessionRuntimeDirectories({ activeServerDir: happyHomeDir,
      connectedServicesMaterializationBaseDir: resolveConnectedServicesMaterializationBaseDir(happyHomeDir),
      attribution: { accountId: 'owner' } }).connectedServicesMaterializationBaseDir;
    const processEnv = { ...process.env, HOME: ownerHome, USERPROFILE: ownerHome, LANG: 'en_US.UTF-8',
      SOME_TOOL_KEY: 'owner-sign-in', SOME_TOOL_CONFIG: ownerConfig };
    const api = new Proxy({} as ApiClient, { get() { throw new Error('This launch must not read Account credentials'); } });

    const launch = async (sessionId: string, environmentVariables: Record<string, string>) => {
      await expect(resolveScopedSessionCredentialRefusal({ agentId, registry: runtime.registry,
        connectedServices: undefined, environmentVariables, suppliedProvider: false, grantedSecrets: undefined, sessionCredentialGrants: false,
        teamCredentialBindings: undefined })).resolves.toBeNull();
      const options = { directory: root, existingSessionId: sessionId,
        backendTarget: { kind: 'backend' as const, backendId: agentId, configuredBackendId: 'alpha', sourceKind: 'configured' as const } };
      const prepared = await prepareDaemonConnectedServices({
        options, allowNativeAccountCredentials: false, accountSettingsSnapshot: null,
        normalizedExistingSessionId: sessionId, requestedSessionId: '', effectiveResume: '',
        catalogAgentId: agentId, credentials: { token: 'synthetic', encryption: null }, api,
        activeServerDir: happyHomeDir, connectedServicesMaterializationBaseDir: base,
        connectedServiceRefreshCoordinator: null, processEnv, pluginRuntimeRegistry: runtime.registry,
      });
      if (!prepared.ok) throw new Error(JSON.stringify(prepared.result));
      const child = await resolveSpawnChildEnvironment({
        happyHomeDir: runtime.happyHomeDir, pluginRuntimeRegistry: runtime.registry, options, resolvedAgentId: agentId,
        // Admission resolves the selected definition's command first; here the tool below stands in for it.
        admittedAgentCliLaunch: { ok: true },
        profileEnvironmentVariables: environmentVariables, daemonSpawnHooks: null, processEnv,
        allowNativeAccountCredentials: false, connectedServiceAuth: prepared.auth,
        logDebug() {}, logInfo() {}, logWarn() {},
      });
      if (!child.ok) throw new Error(child.errorMessage);
      const { stdout } = await promisify(execFile)(process.execPath, [tool], { env: buildSpawnChildProcessEnv({
        processEnv, extraEnv: child.extraEnvForChild, unsetEnvKeys: child.unsetEnvKeys }) });
      await prepared.auth?.cleanupOnExit?.();
      return JSON.parse(stdout) as Record<string, string | null>;
    };
    const isolated = { homeLogin: null, variable: null, configPathLogin: null, language: 'en_US.UTF-8' };

    // The control: with the owner's own environment the same tool finds all three.
    const { stdout } = await promisify(execFile)(process.execPath, [tool], { env: processEnv });
    expect(JSON.parse(stdout)).toMatchObject({ homeLogin: 'owner-sign-in', variable: 'owner-sign-in', configPathLogin: 'owner-sign-in' });

    const first = await launch('session-a', {});
    expect(first).toMatchObject({ ...isolated, given: null, history: null });
    expect(first.home).not.toBe(ownerHome);
    const reopened = await launch('session-a', { GIVEN_KEY: 'sent-with-the-start' });
    expect(reopened).toMatchObject({ ...isolated, home: first.home, given: 'sent-with-the-start', history: 'run;' });
    const other = await launch('session-b', {});
    expect(other).toMatchObject({ ...isolated, history: null });
    expect(other.home).not.toBe(first.home);

    await retireRequesterSessionCredentialCustody({ happyHomeDir, serverId: 'server', sessionId: 'session-a' }, 'session_deleted');
    await expect(access(first.home!)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(access(other.home!)).resolves.toBeUndefined();
  });

  it('refuses a private home that no Session names', async () => {
    const root = await mkdtemp(join(tmpdir(), 'custom-acp-unnamed-home-'));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const runtime = await createCustomAcpAdmittedRuntimeFixture({ controller: pluginReloadController });
    onTestFinished(() => runtime.dispose());
    const agentId = [...runtime.registry.contributes.agentDefinitionsById.values()]
      .find(agent => agent.identity?.pluginId === 'happier.agent.custom-acp')!.id;
    const prepared = await prepareDaemonConnectedServices({
      options: { directory: root }, allowNativeAccountCredentials: false, accountSettingsSnapshot: null,
      normalizedExistingSessionId: '', requestedSessionId: '', effectiveResume: '', catalogAgentId: agentId,
      credentials: { token: 'synthetic', encryption: null },
      api: new Proxy({} as ApiClient, { get() { throw new Error('This launch must not read Account credentials'); } }),
      activeServerDir: join(root, 'server'), connectedServicesMaterializationBaseDir: join(root, 'materialized'),
      connectedServiceRefreshCoordinator: null, processEnv: {}, pluginRuntimeRegistry: runtime.registry,
    });
    expect(prepared).toMatchObject({ ok: false,
      result: { errorDetail: { code: 'requester_agent_credential_isolation_unavailable' } } });
    expect(await readdir(root)).not.toContain('materialized');
  });
});
