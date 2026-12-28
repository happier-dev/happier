import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { PassThrough, Readable } from 'node:stream';
import { once } from 'node:events';
import { EventEmitter } from 'node:events';
import { resolveAgentCliManagedCommandPathForRuntime, type AgentCliRuntimeDescriptor } from '@happier-dev/cli-common/agents';
import {
  accountSettingsParse, PluginManifestV2Schema, ProviderConnectionIdSchema, sealSavedSecretResourceStoredContentV1,
} from '@happier-dev/protocol';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { createProfileOperations } from '@happier-dev/protocol/profiles/profileOperations';
import type { ProfileCatalogRecordV1, ProfileCatalogSnapshotV1 } from '@happier-dev/protocol/profiles/profileCatalogV1';
import { readProfilesFromAccountSettings } from '@/settings/profiles/readProfilesFromAccountSettings';
import { PLUGIN_MANIFEST as CODEX_MANIFEST } from '@happier-dev/plugins-codex/manifest';
import { buildCodexAgentRuntimeDescriptorV1 } from '@happier-dev/plugins-codex/protocol/runtimeDescriptorV1';
import { PLUGIN_MANIFEST as ANTIGRAVITY_MANIFEST } from '@happier-dev/plugins-antigravity/manifest';
import { ohMyPiExternalSessionTakeoverContribution } from '@happier-dev/plugins-ohmypi/agent/surfaces/sessions/external/semantics';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectManifestAgentContribution } from '@/plugins/projection/registry/projectManifestAgentContribution';
import { projectBuiltInAgents } from '@/plugins/projection/registry/builtIn/agents';
import { BUNDLED_FIRST_PARTY_AGENT_REGISTRATION_BINDINGS } from '@/plugins/projection/registry/sources/generatedBundledPlugins';
import { buildSlimProfileSave } from '../../../../ui/sources/components/profiles/edit/slimProfileDraft';
import { buildPluginProjectionV2 } from '@/plugins/projection/registry/projection/v2';
import { prepareDaemonProviderLaunch } from './prepareDaemonProviderLaunch';
import { projectAgentCliAuthCatalogEntry } from '@/plugins/projection/registry/agentCatalogEntryHooks';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { writeKimiFixture } from '@/plugins/runtime/exec/system/tools/kimiReadiness.testkit';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { resolveForegroundProfileSavedSecretEnvironment } from '@/daemon/agentRuntime/resolveForegroundProfileSavedSecretEnvironment';
import { withSavedSecretMaterializer } from '@/settings/secrets/savedSecretCatalog.testkit';
import { spawnTestProcess } from '@/testkit/process/spawn';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { createAdmittedPluginRuntimeFixture, createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createProviderLaunchResourceScope } from '@/providers/lifecycle/resourceScope';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import { resolveSpawnChildEnvironment, validateSpawnAgentCliLaunch } from './resolveSpawnChildEnvironment';
import { SPAWN_SESSION_ERROR_CODES } from '@/session/shared/spawnSessionContract';
import { prepareDaemonSpawnChildEnvironment } from './prepareDaemonSpawnChildEnvironment';
import * as agentCliLaunch from '@/packagedRuntime/managedTools/requireAgentCliLaunchSpec';
import { commitDaemonLaunchSession } from './commitDaemonLaunchSession';
import { createAccountEncryptionCurrentnessFixture, createPlainSessionFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { buildCommittedLaunchMetadata } from '@/agent/runtime/createSessionMetadata';
import { applyStartupMetadataUpdateToSession, buildModelOverride } from '@/agent/runtime/startupMetadataUpdate';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { resolveExistingSessionAttachContext } from '@/daemon/sessionEncryption/resolveExistingSessionAttachContext';
import { createSessionModelTransitionCoordinator } from '@/providers/sessions/sessionModelTransitionCoordinator';
import { createSessionModelTransitionAuthorizer } from '@/providers/sessions/authorizeSessionModelTransitionTarget';
import { createModelIntentMetadataCasCandidate, createModelIntentV2MetadataCasCandidate } from '@happier-dev/agents/session/state/metadataWriters';
import { readSessionModelSelectionV2FromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { SessionMetadataTuplePatchV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { SessionTeamCredentialBindingMetadataPatchV1Schema } from '@happier-dev/protocol/teams/credentials/sessionBindingV1';
import { readAgentLaunchFrame } from '@/daemon/agentIsolation/agentLaunchFrame';
import { deriveAgentIsolationMemberIdentity } from '@/daemon/agentIsolation/provisioning';
import { buildMemberAgentInstallEnvironment } from '@/capabilities/installJobs/memberInstallEnvironment';
import { resolveMemberAgentInstallCli } from '@/capabilities/installJobs/memberResolveEffect';
import { resolveNativeAgentLaunchEnvironment } from '@/agent/runtime/launchEnvironment';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { buildSpawnChildProcessEnv } from './buildSpawnChildProcessEnv';
import { resolveExplicitSpawnScopedEnvironmentFromProcessEnv } from './spawnExplicitEnvKeysMarker';

const memberProcess = vi.hoisted(() => ({ resolutions: 0, probes: [] as string[] }));

// Keep the resolver, hook dispatch and probe subprocess real. Replace only the
// privileged operating-system user switch in this unprivileged test runner.
vi.mock('@/daemon/agentIsolation/runMemberNativeOperation', async importOriginal => {
  const actual = await importOriginal<typeof import('@/daemon/agentIsolation/runMemberNativeOperation')>();
  return { ...actual, runMemberAgentEffect: async (input: Parameters<typeof actual.runMemberAgentEffect>[0]) => {
    const request = input.request as { kind: string; runtimeSpec: AgentCliRuntimeDescriptor; sharedManagedToolsRoot?: string };
    if (request.kind !== 'resolve') return await actual.runMemberAgentEffect(input);
    const frame = await readAgentLaunchFrame(Readable.from([input.launch.stdinPreamble], { objectMode: false }));
    if (!frame.nativeIdentity) throw new Error('Expected a member executable lookup');
    memberProcess.resolutions++;
    return input.readRecord({ t: 'resolved', launch: resolveMemberAgentInstallCli(
      request, buildMemberAgentInstallEnvironment(frame.nativeIdentity.home),
    ) });
  } };
});

vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: (command: string, args: string[], options: import('node:child_process').SpawnOptions) => {
    if (command !== 'sudo' || args.at(-1) !== 'agent-launch') return actual.spawn(command, args, options);
    // The fixture CLI reads no stdin. Use the existing frame on the simulated
    // RunAs stdin to select the real executable at the native process boundary.
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    });
    void readAgentLaunchFrame(child.stdin).then(frame => {
      if (!frame.nativeIdentity || !args.includes(frame.nativeIdentity.username)) throw new Error('Expected a member version probe');
      memberProcess.probes.push(frame.executable);
      const probe = actual.spawn(frame.executable, [...frame.args], {
        cwd: frame.cwd, env: { ...frame.environment, HOME: frame.nativeIdentity.home },
      });
      probe.stdout.pipe(child.stdout);
      probe.stderr.pipe(child.stderr);
      probe.on('error', error => child.emit('error', error));
      probe.on('close', (code, signal) => child.emit('close', code, signal));
    }).catch(error => child.emit('error', error));
    return child;
  } };
});

async function createPinnedSpawnAgentRegistry(): Promise<ResolvedExecutablePluginRuntimeRegistry> {
  const manifests = [CODEX_MANIFEST, ANTIGRAVITY_MANIFEST].map((manifest) => PluginManifestV2Schema.parse(manifest));
  const agents = projectBuiltInAgents({
    manifestAgents: manifests.flatMap((manifest) => manifest.contributes.agents.map((definition) => ({
      ...projectManifestAgentContribution({
        definition, pluginId: manifest.id, provenance: 'first_party', source: { kind: 'bundled' },
        systemTools: manifest.contributes.systemTools,
      }),
      hostAccess: manifest.hostAccess,
    }))),
    registrationBindings: BUNDLED_FIRST_PARTY_AGENT_REGISTRATION_BINDINGS.filter((binding) => (
      manifests.some((manifest) => manifest.id === binding.identity.pluginId)
    )),
  }).map((agent) => {
    if (agent.id !== 'codex') return agent;
    const manifest = manifests.find((item) => item.id === agent.pluginId);
    const cli = agent.richDefinition?.definition.cli;
    if (!manifest || !cli) throw new Error('Codex fixture needs its declared CLI metadata');
    return { ...agent, catalogEntry: {
      ...agent.catalogEntry!,
      ...projectAgentCliAuthCatalogEntry({
        agentId: 'codex', pluginId: manifest.id, cli, runtimeSpec: agent.runtimeSpec,
        systemTools: manifest.contributes.systemTools, hostAccess: manifest.hostAccess,
        agentCliSystemTool: agent.catalogEntry?.agentCliSystemTool, isCurrent: () => true,
        // The plugin boundary consumes bounded command output; real host tool resolution and execution remain intact.
        cliAuth: { detectAuthStatus: async ({ runDeclaredSystemToolCommand }) => {
          const status = await runDeclaredSystemToolCommand({ toolId: 'codex-cli', args: ['login', 'status'], timeoutMs: 6_000 });
          return status.ok ? { state: 'logged_in', method: 'oauth_cli', source: 'command' }
            : status.exitCode === null ? { state: 'unknown', reason: 'probe_failed' }
              : { state: 'logged_out', reason: 'missing_credentials' };
        } },
      }),
    } };
  });
  const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: {
    contributes: createResolvedContributionRegistry({ agents, activationTargets: [] }), pluginIds: [],
  } });
  onTestFinished(async () => await fixture.dispose());
  return fixture.registry;
}

describe('daemon Agent preconditions', () => {
  it.each(['absolute path', 'Session PATH', 'Session override'])('uses the admitted Claude executable from %s in the prerequisite hook', async (selection) => {
    const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: ['happier.agent.claude'] } });
    onTestFinished(async () => await fixture.dispose());
    await fixture.registry.activateContributionsOnDemand([{ pluginId: 'happier.agent.claude', family: 'agents', localId: 'claude' }]);
    const directory = join(fixture.happyHomeDir, 'workspace');
    const bin = join(directory, 'fixture-bin');
    await mkdir(bin, { recursive: true });
    const fileName = process.platform === 'win32' ? 'claude.cmd' : 'claude';
    const cli = writeExecutableShimSync({ dir: bin, fileName,
      contents: process.platform === 'win32' ? '@echo off\r\necho 2.1.0\r\n' : '#!/bin/sh\necho 2.1.0\n' });
    const executableEnvironment: Record<string, string> = selection === 'Session PATH' ? { PATH: './fixture-bin' }
      : { PATH: '', HAPPIER_CLAUDE_PATH: selection === 'Session override' ? './fixture-bin/' + fileName : cli };
    const result = await resolveSpawnChildEnvironment({
      happyHomeDir: fixture.happyHomeDir, pluginRuntimeRegistry: fixture.registry, resolvedAgentId: 'claude',
      options: { directory, backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' } },
      daemonSpawnHooks: null, profileEnvironmentVariables: {}, providerBindingPrerequisitesOnly: true,
      processEnv: { NODE_ENV: 'test', HOME: fixture.happyHomeDir, USERPROFILE: fixture.happyHomeDir, ...executableEnvironment },
      logDebug() {}, logInfo() {}, logWarn() {},
    });
    expect(result).toMatchObject({ ok: true, agentCliLaunchSpec: { resolvedPath: cli },
      providerToolPrerequisitesAdmitted: expect.any(Function) });
  });

  it('uses the Session Path spelling for Windows executable admission', async () => {
    const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: ['happier.agent.claude'] } });
    onTestFinished(async () => await fixture.dispose());
    const directory = fixture.happyHomeDir;
    const hostBin = join(directory, 'host-bin');
    const sessionBin = join(directory, 'session-bin');
    await Promise.all([mkdir(hostBin), mkdir(sessionBin)]);
    writeExecutableShimSync({ dir: hostBin, fileName: 'claude.exe', contents: '' });
    const executable = writeExecutableShimSync({ dir: sessionBin, fileName: 'claude.exe', contents: '' });
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
      await expect(validateSpawnAgentCliLaunch({
        agentId: 'claude',
        options: { directory, backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' } },
        processEnv: { NODE_ENV: 'test', PATH: hostBin, PATHEXT: '.EXE', USERPROFILE: directory },
        profileEnvironmentVariables: { Path: sessionBin },
        pluginRuntimeRegistry: fixture.registry,
      })).resolves.toMatchObject({ ok: true, launchSpec: { resolvedPath: executable } });
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });

  it('uses the takeover folder when Oh My Pi is reopened after changing its default folder', async () => {
    const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: {
      pluginIds: ['happier.agent.ohmypi'],
      accountSettingsRecordAdapter: {
        async bindOperation() {
          return {
            async readRecord() { return { status: 'absent' }; },
            async writeRecord() { return { status: 'unavailable' }; },
          };
        },
      },
    } });
    onTestFinished(async () => { resetActiveAccountSettingsSnapshotForTests(); await fixture.dispose(); });
    const root = fixture.happyHomeDir;
    const original = join(root, 'original');
    const replacement = join(root, 'replacement');
    await Promise.all([mkdir(original), mkdir(replacement)]);
    const executable = writeExecutableShimSync({ dir: root,
      fileName: process.platform === 'win32' ? 'omp.cmd' : 'omp',
      contents: process.platform === 'win32' ? '@echo off\r\necho 19.4.11\r\n' : '#!/bin/sh\necho 19.4.11\n',
    });
    const providerSessionId = 'original-conversation';
    const takeover = await ohMyPiExternalSessionTakeoverContribution.resolveLaunch({
      linkedSessionId: 'original-linked-session', remoteSessionId: providerSessionId,
      source: { kind: 'ohMyPiAgentDir', agentDir: original }, linkData: {},
      transcriptStorage: 'persisted', targetDirectory: root, signal: new AbortController().signal,
      deadlineAtMs: Number.MAX_SAFE_INTEGER, maxSerializedBytes: 65_536,
    });
    if (!takeover.ok) throw new Error(takeover.code);
    const { runtimeDescriptorV1 } = takeover.value;
    async function launch(folder: string, version: number, environmentVariables?: Readonly<Record<string, string>>) {
      const rawSettings = { ohMyPiAgentDir: folder };
      setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse(rawSettings), rawSettings,
        settingsVersion: version, loadedAtMs: version, settingsSecretsReadKeys: [] });
      return await resolveSpawnChildEnvironment({
        happyHomeDir: root, pluginRuntimeRegistry: fixture.registry, resolvedAgentId: 'ohMyPi',
        options: { directory: root, resume: providerSessionId, runtimeDescriptorV1,
          backendTarget: { kind: 'backend', backendId: 'ohMyPi', sourceKind: 'built_in' } },
        processEnv: { HOME: root, USERPROFILE: root, PATH: root, HAPPIER_OHMYPI_PATH: executable },
        profileEnvironmentVariables: environmentVariables ?? {}, daemonSpawnHooks: null, nativeAccountSettings: rawSettings,
        logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
      });
    }
    const expected = { ok: true, extraEnvForChild: { PI_CODING_AGENT_DIR: original } };
    await expect(launch(original, 1, takeover.value.environmentVariables)).resolves.toMatchObject(expected);
    await expect.soft(launch(original, 1)).resolves.toMatchObject(expected);
    await expect(launch(replacement, 2)).resolves.toMatchObject(expected);
  });

  it('refuses a fresh Session on an installed execution-only Agent before executable resolution', async () => {
    const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: ['happier.review.roborev'] } });
    onTestFinished(async () => await fixture.dispose());
    const agent = fixture.registry.contributes.agents[0]!;
    await expect(validateSpawnAgentCliLaunch({
      agentId: agent.id,
      options: { directory: fixture.happyHomeDir },
      processEnv: { PATH: '', HOME: fixture.happyHomeDir, USERPROFILE: fixture.happyHomeDir },
      pluginRuntimeRegistry: fixture.registry,
    })).resolves.toMatchObject({ ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      errorDetail: { code: 'session_creation_unavailable' } });
  });

  it.each([
    { agentId: 'pi', pluginId: 'happier.agent.pi', executable: 'pi', overrideKey: 'HAPPIER_PI_PATH', version: '1.9.1', homeKey: 'PI_CODING_AGENT_DIR' },
    { agentId: 'ohMyPi', pluginId: 'happier.agent.ohmypi', executable: 'omp', overrideKey: 'HAPPIER_OHMYPI_PATH', version: '19.4.11', homeKey: 'PI_CODING_AGENT_DIR' },
    { agentId: 'gemini', pluginId: 'happier.agent.gemini', executable: 'gemini', overrideKey: 'HAPPIER_GEMINI_PATH', version: '0.25.0', homeKey: 'GEMINI_CLI_HOME' },
  ] as const)('delivers the configured native $agentId home to its admitted runner', async ({ agentId, pluginId, executable, overrideKey, version, homeKey }) => {
    const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: [pluginId] } });
    onTestFinished(async () => await fixture.dispose());
    const nativeHome = join(fixture.happyHomeDir, 'configured-native-home');
    await mkdir(nativeHome);
    const cli = writeExecutableShimSync({ dir: fixture.happyHomeDir,
      fileName: process.platform === 'win32' ? `${executable}.cmd` : executable,
      contents: process.platform === 'win32' ? `@echo off\r\necho ${version}\r\n` : `#!/bin/sh\necho '${version}'\n`,
    });
    const processEnv = {
      NODE_ENV: 'test', HOME: fixture.happyHomeDir, USERPROFILE: fixture.happyHomeDir,
      [homeKey]: nativeHome, GOOGLE_API_KEY: 'synthetic-exported-key', EXPORTED_SETTING: 'exported',
      // Oh My Pi signs in with its own accounts' key names, which don't include Google's general one.
      ...(agentId === 'ohMyPi' ? { ANTHROPIC_API_KEY: 'synthetic-exported-sign-in' } : {}),
      [overrideKey]: cli, HAPPIER_JS_RUNTIME_PATH: process.execPath,
    } satisfies NodeJS.ProcessEnv;
    const profileEnvironmentVariables: Record<string, string> = agentId === 'gemini'
      ? { GEMINI_API_KEY: 'synthetic-selected-gemini-key' }
      : {};
    const params = {
      happyHomeDir: fixture.happyHomeDir,
      pluginRuntimeRegistry: fixture.registry,
      options: { directory: fixture.happyHomeDir, backendTarget: { kind: 'backend', backendId: agentId, sourceKind: 'built_in' } },
      resolvedAgentId: agentId,
      profileEnvironmentVariables,
      daemonSpawnHooks: null,
      processEnv,
      nativeAccountSettings: {},
      logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
    } satisfies Parameters<typeof resolveSpawnChildEnvironment>[0];

    const launchResourceScope = createProviderLaunchResourceScope();
    const providerDiagnosticRedactionLease = createProviderRedactionLease({ values: [] });
    onTestFinished(async () => {
      await launchResourceScope.release();
      providerDiagnosticRedactionLease.close();
    });
    const prepareInput = { ...params, effectiveModelSelection: undefined, terminal: undefined,
      connectedServiceAuth: null, connectedServiceMaterializationIdentity: null, providerBindingAttempt: null,
      providerAgentTargetKey: null, launchResourceScope, providerDiagnosticRedactionLease,
    };
    const admit = async (overrides: Partial<Parameters<typeof prepareDaemonSpawnChildEnvironment>[0]> = {}) => {
      const admitted = await prepareDaemonSpawnChildEnvironment({ ...prepareInput, ...overrides });
      if (!admitted.ok) throw new Error(`${admitted.result.errorCode}: ${admitted.result.errorMessage}`);
      return admitted;
    };
    const prepare = async (overrides: Parameters<typeof admit>[0] = {}) => {
      const admitted = await admit(overrides);
      const runnerEnvironment = buildSpawnChildProcessEnv({
        processEnv: overrides.processEnv ?? processEnv, extraEnv: admitted.extraEnvForChild, unsetEnvKeys: admitted.spawnEnvironment.unsetEnvKeys,
      });
      const explicit = resolveExplicitSpawnScopedEnvironmentFromProcessEnv(runnerEnvironment);
      return resolveNativeAgentLaunchEnvironment({
        processEnv: runnerEnvironment, environmentVariables: explicit?.env, unsetEnvironmentVariables: explicit?.unsetEnvKeys,
      }).values;
    };
    const local = await prepare();
    expect(local[homeKey]).toBe(nativeHome);
    expect(local.EXPORTED_SETTING).toBe('exported');
    // Gemini has a key picked through its Preset; Pi and Oh My Pi have nothing picked.
    expect(local.GOOGLE_API_KEY).toBe(agentId === 'gemini' ? undefined : 'synthetic-exported-key');
    if (agentId !== 'gemini') {
      const nativeAccountSettings = { [agentId === 'pi' ? 'piAgentDir' : 'ohMyPiAgentDir']: join(fixture.happyHomeDir, 'agent-directory-setting') };
      const chosen = join(fixture.happyHomeDir, 'chosen-home');
      // The home of a chosen account or Preset is the start's own; an exported or configured one doesn't replace it.
      expect((await prepare({ nativeAccountSettings, connectedServiceAuth: { env: { [homeKey]: chosen }, cleanupOnFailure: null, cleanupOnExit: null,
        connectedServicesBindings: { v: 2, bindingsByServiceId: {} }, qualifiedPurposeBindingSnapshot: null } }))[homeKey]).toBe(chosen);
      expect((await prepare({ nativeAccountSettings, profileEnvironmentVariables: { [homeKey]: chosen } }))[homeKey]).toBe(chosen);
    }
    const guest = { home: '/guest/home', holderPath: '/guest/happier-session-holder',
      lifetime: new AbortController().signal,
      openChannel: () => { throw new Error('Unbound Session preparation should not open a guest channel'); } };
    // Only the start's own values cross to a managed target, never what this computer exported.
    const delivered = (await admit({ managedTarget: guest })).extraEnvForChild;
    for (const name of [homeKey, 'EXPORTED_SETTING', 'GOOGLE_API_KEY']) expect(delivered).not.toHaveProperty(name);
    if (agentId === 'gemini') {
      expect((await prepare({ processEnv: { ...processEnv, GEMINI_CLI_HOME: undefined } }))[homeKey]).toBe(fixture.happyHomeDir);
      expect((await prepare({ processEnv: { ...processEnv, GEMINI_CLI_HOME: undefined },
        profileEnvironmentVariables: { ...params.profileEnvironmentVariables, GEMINI_CLI_HOME: ' ' } }))[homeKey]).toBe(fixture.happyHomeDir);
      const explicitHome = join(fixture.happyHomeDir, 'profile-native-home');
      expect((await prepare({ profileEnvironmentVariables: { ...params.profileEnvironmentVariables, GEMINI_CLI_HOME: explicitHome } }))[homeKey]).toBe(explicitHome);
      // With nothing picked Gemini reads the exported key here, but no exported key crosses to a managed target.
      expect((await prepare({ profileEnvironmentVariables: {} })).GOOGLE_API_KEY).toBe('synthetic-exported-key');
      await expect(admit({ profileEnvironmentVariables: {}, managedTarget: guest })).rejects.toThrow('Gemini ACP auth requires GEMINI_API_KEY');
      return;
    }
    await expect(resolveSpawnChildEnvironment({ ...params, allowNativeAccountCredentials: false })).resolves.toMatchObject({
      ok: false, errorDetail: { code: 'requester_agent_credential_isolation_unavailable' },
    });
  });

  it.each<Readonly<{ start: string; exported: Record<string, string>; preset: Record<string, string>; guest: boolean; refusal: string | null }>>([
    { start: 'nothing is picked or exported', exported: {}, preset: {}, guest: false, refusal: 'Gemini ACP auth requires GEMINI_API_KEY' },
    { start: 'another person brings no key', exported: { GEMINI_API_KEY: 'synthetic-owner-key' }, preset: {}, guest: true,
      refusal: 'Gemini ACP auth requires GEMINI_API_KEY' },
    { start: 'a Preset picks a cloud sign-in and lacks its project', exported: { GEMINI_API_KEY: 'synthetic-owner-key' },
      preset: { GOOGLE_GENAI_USE_VERTEXAI: '1' }, guest: false, refusal: 'Gemini Vertex ACP auth requires' },
    { start: 'a Preset writes only an address', exported: { GEMINI_API_KEY: 'synthetic-owner-key' },
      preset: { GOOGLE_GEMINI_BASE_URL: 'https://gateway.example' }, guest: false, refusal: null },
  ])('starts Gemini on an exported key only for its own person with nothing picked: $start', async ({ exported, preset, guest, refusal }) => {
    const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: ['happier.agent.gemini'] } });
    onTestFinished(async () => await fixture.dispose());
    const cli = writeExecutableShimSync({ dir: fixture.happyHomeDir, fileName: process.platform === 'win32' ? 'gemini.cmd' : 'gemini',
      contents: process.platform === 'win32' ? '@echo off\r\necho 0.25.0\r\n' : "#!/bin/sh\necho '0.25.0'\n" });
    const guestHome = join(fixture.happyHomeDir, 'guest-home');
    const resolved = await resolveSpawnChildEnvironment({
      happyHomeDir: fixture.happyHomeDir, pluginRuntimeRegistry: fixture.registry, resolvedAgentId: 'gemini',
      options: { directory: fixture.happyHomeDir, backendTarget: { kind: 'backend', backendId: 'gemini', sourceKind: 'built_in' } },
      profileEnvironmentVariables: preset, daemonSpawnHooks: null, nativeAccountSettings: {},
      ...(guest ? { allowNativeAccountCredentials: false, connectedServiceAuth: { env: { GEMINI_CLI_HOME: guestHome },
        targetMaterializedRoot: guestHome, cleanupOnFailure: null, cleanupOnExit: null } } : {}),
      processEnv: { HOME: fixture.happyHomeDir, USERPROFILE: fixture.happyHomeDir, HAPPIER_GEMINI_PATH: cli,
        HAPPIER_JS_RUNTIME_PATH: process.execPath, ...exported },
      logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
    });
    if (refusal) {
      expect(resolved).toMatchObject({ ok: false, errorMessage: expect.stringContaining(refusal) });
      return;
    }
    if (!resolved.ok) throw new Error(`${resolved.errorCode}: ${resolved.errorMessage}`);
    expect(resolved.unsetEnvKeys).not.toContain('GEMINI_API_KEY');
  });

  it('counts a name of the Agent\'s sign-in as picked when a Saved Secret fills it, not when a plain variable does', async () => {
    const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: ['happier.agent.kimi'] } });
    onTestFinished(async () => await fixture.dispose());
    const cli = await writeKimiFixture({ dir: fixture.happyHomeDir, acpMode: 'current', surface: 'supported', version: '1.0.0',
      invocationLog: join(fixture.happyHomeDir, 'kimi-probes.jsonl') });
    const readUnset = async (savedSecretEnvironmentNames: readonly string[]) => {
      const resolved = await resolveSpawnChildEnvironment({
        happyHomeDir: fixture.happyHomeDir, pluginRuntimeRegistry: fixture.registry, resolvedAgentId: 'kimi',
        options: { directory: fixture.happyHomeDir, backendTarget: { kind: 'backend', backendId: 'kimi', sourceKind: 'built_in' } },
        profileEnvironmentVariables: { KIMI_API_KEY: 'synthetic-preset-key' }, savedSecretEnvironmentNames,
        daemonSpawnHooks: null, nativeAccountSettings: {},
        processEnv: { HOME: fixture.happyHomeDir, USERPROFILE: fixture.happyHomeDir, HAPPIER_KIMI_PATH: cli,
          HAPPIER_JS_RUNTIME_PATH: process.execPath, MOONSHOT_API_KEY: 'synthetic-exported-key' },
        logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
      });
      if (!resolved.ok) throw new Error(`${resolved.errorCode}: ${resolved.errorMessage}`);
      expect(resolved.extraEnvForChild.KIMI_API_KEY).toBe('synthetic-preset-key');
      return resolved.unsetEnvKeys ?? [];
    };
    expect(await readUnset(['KIMI_API_KEY'])).toContain('MOONSHOT_API_KEY');
    expect(await readUnset([])).not.toContain('MOONSHOT_API_KEY');
  });

  it.each<Readonly<{ picked: string; account?: true; provider?: true; key: string | undefined }>>([
    { picked: 'nothing else', key: 'synthetic-preset-key' },
    { picked: 'a connected account', account: true, key: undefined },
    { picked: 'a Provider', provider: true, key: undefined },
  ])('starts Claude on the Preset\'s saved key unless the Session has its own pick: $picked', async ({ account, provider, key }) => {
    const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: ['happier.agent.claude'] } });
    onTestFinished(async () => await fixture.dispose());
    const cli = writeExecutableShimSync({ dir: fixture.happyHomeDir, fileName: process.platform === 'win32' ? 'claude.cmd' : 'claude',
      contents: process.platform === 'win32' ? '@echo off\r\necho 2.1.0\r\n' : "#!/bin/sh\necho '2.1.0'\n" });
    const accountEnvironment = { CLAUDE_CODE_OAUTH_TOKEN: 'synthetic-account-token' };
    const purpose = { consumer: { pluginId: 'happier.agent.claude', localId: 'claude' }, purpose: 'model_upstream' };
    const resolved = await resolveSpawnChildEnvironment({
      happyHomeDir: fixture.happyHomeDir, pluginRuntimeRegistry: fixture.registry, resolvedAgentId: 'claude',
      options: { directory: fixture.happyHomeDir, backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' } },
      profileEnvironmentVariables: { ANTHROPIC_API_KEY: 'synthetic-preset-key', DEPLOY_TOKEN: 'synthetic-deploy-token' },
      savedSecretEnvironmentNames: ['ANTHROPIC_API_KEY', 'DEPLOY_TOKEN'],
      ...(account ? { connectedServiceAuth: { env: accountEnvironment, cleanupOnFailure: null, cleanupOnExit: null,
        qualifiedPurposeBindingSnapshot: { purposes: [purpose], bindings: [{ purpose, target: { kind: 'account', account: {
          service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, accountId: 'work' } } }] } } } : {}),
      ...(provider ? { providerEnvironmentOverlay: [{ source: 'provider', name: 'ANTHROPIC_AUTH_TOKEN', value: 'synthetic-provider-token' }] } : {}),
      daemonSpawnHooks: null, nativeAccountSettings: {},
      processEnv: { HOME: fixture.happyHomeDir, USERPROFILE: fixture.happyHomeDir, HAPPIER_CLAUDE_PATH: cli,
        HAPPIER_JS_RUNTIME_PATH: process.execPath },
      logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
    });
    if (!resolved.ok) throw new Error(`${resolved.errorCode}: ${resolved.errorMessage}`);
    expect(resolved.extraEnvForChild.ANTHROPIC_API_KEY).toBe(key);
    expect(resolved.extraEnvForChild).toMatchObject({ DEPLOY_TOKEN: 'synthetic-deploy-token', ...(account ? accountEnvironment : {}),
      ...(provider ? { ANTHROPIC_AUTH_TOKEN: 'synthetic-provider-token' } : {}) });
  });

  it('starts Pi with the DeepSeek Saved Secret selected by its launch profile', async () => {
    const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: ['happier.agent.pi'] } });
    onTestFinished(async () => await fixture.dispose());
    const projection = buildPluginProjectionV2({
      registry: fixture.registry.contributes, generation: fixture.registry.generation,
    });
    const piProjection = projection.agentsById.pi;
    if (!piProjection) throw new Error('Pi is absent from the daemon projection');
    const reserved = new Set(piProjection.providerOwnedEnvironmentKeys);
    const draft = { name: 'Pi DeepSeek', description: '', extraEnvironmentVariables: [] };
    const source = LaunchProfileV2Schema.parse({
      v: SESSION_PRESET_BODY_VERSION, id: 'pi-deepseek', name: draft.name, extraEnvironmentVariables: [],
      defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {}, compatibilityByTargetKey: {},
      createdAt: 1, updatedAt: 1,
    });
    const saved = buildSlimProfileSave(source, {
      ...draft, envVarRequirements: [{ name: 'DEEPSEEK_API_KEY', kind: 'secret', required: true }],
    }, () => 2, reserved);
    expect(saved.status, saved.status === 'success' ? undefined : saved.message).toBe('success');
    if (saved.status !== 'success') return;
    const noCredential = buildSlimProfileSave({ ...source, id: 'pi-no-credential' }, {
      ...draft, name: 'Pi without credentials',
    }, () => 2, reserved);
    if (noCredential.status !== 'success') throw new Error(noCredential.message);
    const resourceId = 'deepseek-start-fixture';
    const syntheticValue = 'fixture-deepseek-credential';
    const profileRows: ProfileCatalogRecordV1[] = [];
    const profileCatalog = {
      status: 'ready', source: 'destination', authority: 'active', controlRevision: 1,
      control: { revision: 1, record: { v: 1, phase: 'active', sourceSettingsVersion: 1,
        migratedLogicalRevision: 1, inventory: [] } },
      records: profileRows, diagnostics: [], referenceGuardRevision: 1,
    } satisfies ProfileCatalogSnapshotV1;
    const profiles = createProfileOperations({
      readCatalog: () => profileCatalog,
      writeRecord: async ({ record }) => {
        const revision = profileRows.length + 1;
        profileRows.push({ record, revision });
        return { status: 'updated', id: record.id, revision };
      },
      deleteRecord: async () => { throw new Error('Unexpected Profile deletion'); },
    });
    await expect(profiles.save({
      profile: saved.profile, expectedRevision: 'absent',
      secretBindings: { DEEPSEEK_API_KEY: `happier:shared-secret:v1:${resourceId}` },
      savedSecretRevisions: [{ resourceId, expectedRevision: 1 }],
    })).resolves.toMatchObject({ status: 'updated' });
    await expect(profiles.save({ profile: noCredential.profile, expectedRevision: 'absent' }))
      .resolves.toMatchObject({ status: 'updated' });
    const accountSettings = accountSettingsParse({});
    const { visibleProfiles } = readProfilesFromAccountSettings(accountSettings, undefined, undefined, profileCatalog);
    const profile = visibleProfiles.find(({ id }) => id === saved.profile.id);
    if (!profile) throw new Error('The saved V2 profile is missing from the Account Profile catalog');
    const profileEnvironmentVariables = resolveForegroundProfileSavedSecretEnvironment(withSavedSecretMaterializer({
      profile,
      accountSettings,
      settingsSecretsReadKeys: [],
      foregroundSatisfiedSecretRequirementNames: [],
      savedSecretResources: [{
        resourceId, ownerAccountId: 'owner-account', displayName: 'DeepSeek fixture',
        kind: 'apiKey', encryptionMode: 'plain', revision: 1, materialStatus: 'ready',
        storedContent: sealSavedSecretResourceStoredContentV1({
          resourceId, mode: 'plain',
          content: { v: 1, name: 'DeepSeek fixture', kind: 'apiKey', value: syntheticValue },
        }),
      }],
    }));
    const launchMarker = join(fixture.happyHomeDir, 'pi-started');
    // Match Pi 1.9.1's installed JavaScript launcher. This boundary fixture
    // consumes the selected credential without logging its value.
    const cli = writeExecutableShimSync({
      dir: fixture.happyHomeDir, fileName: 'pi.cjs',
      contents: `#!/usr/bin/env node
if (process.argv.includes('--version')) {
  console.log('1.9.1');
} else if (process.env.DEEPSEEK_API_KEY === ${JSON.stringify(syntheticValue)}) {
  require('node:fs').writeFileSync(${JSON.stringify(launchMarker)}, 'started');
} else {
  process.exitCode = 1;
}
`,
    });
    const processEnv = {
      PATH: '', HOME: fixture.happyHomeDir, USERPROFILE: fixture.happyHomeDir,
      PI_CODING_AGENT_DIR: fixture.happyHomeDir,
      HAPPIER_PI_PATH: cli, HAPPIER_JS_RUNTIME_PATH: process.execPath,
    };
    const launchResourceScope = createProviderLaunchResourceScope();
    onTestFinished(async () => await launchResourceScope.release());
    const backendTarget = { kind: 'backend', backendId: 'pi', sourceKind: 'built_in' } as const;
    const prepare = async (profileId: string, environment: Readonly<Record<string, string>>) => {
      const prepared = await prepareDaemonProviderLaunch({
        options: { directory: fixture.happyHomeDir, profileId, backendTarget },
        effectiveBackendTarget: backendTarget, catalogAgentId: 'pi',
        profileEnvironmentVariables: environment, daemonSpawnHooks: null, persistedProviderBinding: null,
        normalizedExistingSessionId: '', processEnv, launchResourceScope,
        pluginRuntimeLease: {
          currentRegistry: fixture.registry, projectRefusals: undefined,
          acquire: async () => fixture.lease, release: fixture.lease.release,
        },
        accountSettingsSnapshot: {
          source: 'cache', settings: accountSettings, settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
          profileCatalog,
        },
      });
      if (!prepared.ok) throw new Error(`Pi refused the V2 profile: ${prepared.result.errorMessage}`);
      return await resolveSpawnChildEnvironment({
        happyHomeDir: fixture.happyHomeDir, pluginRuntimeRegistry: fixture.registry, options: prepared.options,
        resolvedAgentId: 'pi', profileEnvironmentVariables: environment, daemonSpawnHooks: null, processEnv,
        nativeAccountSettings: {}, logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
      });
    };
    // Without the secret Pi starts too, because it may have a sign-in of its own; it just doesn't get the secret.
    const withoutSecret = await prepare(noCredential.profile.id, {});
    if (!withoutSecret.ok) throw new Error(`Pi refused a profile without a key: ${withoutSecret.errorCode}`);
    expect(withoutSecret.extraEnvForChild).not.toHaveProperty('DEEPSEEK_API_KEY');
    const ready = await prepare(profile.id, profileEnvironmentVariables);
    if (!ready.ok) throw new Error(`Pi refused the bound profile at readiness: ${ready.errorCode}`);
    const launch = ready.agentCliLaunchSpec;
    if (!launch) throw new Error('Pi readiness did not admit its executable');
    const runnerEnvironment = buildSpawnChildProcessEnv({
      processEnv, extraEnv: ready.extraEnvForChild, unsetEnvKeys: ready.unsetEnvKeys,
    });
    const explicit = resolveExplicitSpawnScopedEnvironmentFromProcessEnv(runnerEnvironment);
    const nativeEnvironment = resolveNativeAgentLaunchEnvironment({
      processEnv: runnerEnvironment, environmentVariables: explicit?.env, unsetEnvironmentVariables: explicit?.unsetEnvKeys,
    });
    const child = spawnTestProcess(launch.command, launch.args, {
      cwd: fixture.happyHomeDir, env: nativeEnvironment.values,
    });

    await expect(once(child, 'exit')).resolves.toEqual([0, null]);
    await expect(readFile(launchMarker, 'utf8')).resolves.toBe('started');
  });

  it.skipIf(process.platform !== 'linux')('checks the Provider minimum on the actual member Codex selected for launch', async () => {
    const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: ['happier.agent.codex'] } });
    try {
      await fixture.registry.activateContributionsOnDemand([{ pluginId: 'happier.agent.codex', family: 'agents', localId: 'codex' }]);
      const daemonHome = fixture.happyHomeDir;
      const home = join(daemonHome, 'members', 'member');
      const identity = { ...deriveAgentIsolationMemberIdentity({
        homeServerIdentityId: 'fixture-home',
        requester: { serverId: 'fixture-server', accountId: 'fixture-member', machineId: 'fixture-machine', installationId: 'fixture-installation' },
      }), home, agentUid: 12001, agentGid: 12001 };
      const spec = fixture.registry.contributes.agentDefinitionsById.get('codex')?.runtimeSpec;
      if (!spec) throw new Error('Codex fixture needs its declared CLI metadata');
      const cli = resolveAgentCliManagedCommandPathForRuntime(spec, { processEnv: buildMemberAgentInstallEnvironment(home) });
      const writeVersion = async (version: string) => {
        await mkdir(dirname(cli), { recursive: true });
        await writeFile(cli, `#!/bin/sh\n[ "$1" = "--version" ] || exit 1\nprintf '%s\\n' 'codex-cli ${version}'\n`, { mode: 0o755 });
      };
      await writeVersion('0.162.1');
      const common = {
        happyHomeDir: daemonHome, pluginRuntimeRegistry: fixture.registry, resolvedAgentId: 'codex',
        options: { directory: home, backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } },
        profileEnvironmentVariables: {}, daemonSpawnHooks: null, processEnv: { NODE_ENV: 'test', HOME: daemonHome, PATH: '' },
        providerBindingContext: { v: 1, agentTargetKey: 'codex', connectionId: 'pc_fixture', modelId: 'fixture-model' },
        logDebug() {}, logInfo() {}, logWarn() {},
      } satisfies Parameters<typeof resolveSpawnChildEnvironment>[0];
      const managedHappierBinaryPath = '/opt/happier/cli/current/happier';
      const preflight = await resolveSpawnChildEnvironment({ ...common, providerBindingPrerequisitesOnly: true,
        agentIsolation: { managedHappierBinaryPath, read: () => ({
          enabled: true, memberProvisioning: 'linuxUsersV1', status: { kind: 'effective', platform: 'linux' }, workspaceRoots: [home],
        }) },
      });
      expect(preflight, JSON.stringify(preflight)).toMatchObject({ ok: true });
      const final = { ...common, runtimePrerequisitesAlreadyResolved: true, memberAgentCliLaunch: {
        memberIdentity: identity, managedHappierBinaryPath, runtimeHome: join(home, 'runtime', 'session'),
      } };
      const resolutionsBefore = memberProcess.resolutions;
      await expect(resolveSpawnChildEnvironment(final)).resolves.toMatchObject({
        ok: true, agentCliLaunchSpec: { resolvedPath: cli },
      });
      expect(memberProcess.resolutions - resolutionsBefore).toBe(1);
      expect(memberProcess.probes).toEqual([cli]);
      await writeVersion('0.146.0');
      await expect(resolveSpawnChildEnvironment(final)).resolves.toMatchObject({
        ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
        errorMessage: expect.stringContaining('0.147.0'),
      });
    } finally {
      memberProcess.probes.length = 0;
      await fixture.dispose();
    }
  });

  it('reuses the profile-selected executable from precommit admission in the prepared child', async () => {
    const home = await createTempDir('happier-spawn-profile-executable-', tmpdir());
    const launchResourceScope = createProviderLaunchResourceScope();
    const providerDiagnosticRedactionLease = createProviderRedactionLease({ values: [] });
    const resolveLaunch = vi.spyOn(agentCliLaunch, 'resolveAgentCliLaunchSpecForSession');
    try {
      const registry = await createPinnedSpawnAgentRegistry();
      const cli = writeExecutableShimSync({ dir: home,
        fileName: process.platform === 'win32' ? 'codex.cmd' : 'codex',
        contents: process.platform === 'win32' ? '@echo off\r\necho codex-cli 0.160.0\r\n' : '#!/bin/sh\necho codex-cli 0.160.0\n' });
      const input = {
        options: { directory: home, backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } },
        happyHomeDir: home, pluginRuntimeRegistry: registry, processEnv: { NODE_ENV: 'test', PATH: '', HOME: home, USERPROFILE: home },
        profileEnvironmentVariables: { AGENT_DIRECTORY: home,
          HAPPIER_CODEX_PATH: '${AGENT_DIRECTORY}/' + (process.platform === 'win32' ? 'codex.cmd' : 'codex') },
        daemonSpawnHooks: null, logDebug() {}, logInfo() {}, logWarn() {},
      } satisfies Parameters<typeof resolveSpawnChildEnvironment>[0];
      const beforeCommit = await validateSpawnAgentCliLaunch({ ...input, agentId: 'codex' });
      expect(beforeCommit).toMatchObject({ ok: true, launchSpec: { resolvedPath: cli } });
      if (!beforeCommit.ok) throw new Error(beforeCommit.errorMessage);
      const childInput = {
        ...input, resolvedAgentId: 'codex', admittedAgentCliLaunch: beforeCommit,
        effectiveModelSelection: undefined, terminal: undefined, connectedServiceAuth: null,
        connectedServiceMaterializationIdentity: null, providerBindingAttempt: null, providerAgentTargetKey: null,
        launchResourceScope, providerDiagnosticRedactionLease,
      };
      const final = await prepareDaemonSpawnChildEnvironment(childInput);
      expect(final).toMatchObject({ ok: true, spawnEnvironment: { agentCliLaunchSpec: beforeCommit.launchSpec } });
      expect(resolveLaunch).toHaveBeenCalledTimes(1);
    } finally {
      resolveLaunch.mockRestore();
      await launchResourceScope.release();
      providerDiagnosticRedactionLease.close();
      await removeTempDir(home);
    }
  });

  it('admits a validated custom Session factory without an undeclared CLI prerequisite', async () => {
    const fixtureRoot = new URL('../../../../../packages/tests/fixtures/plugin-platform/agent-runtime-conformance/', import.meta.url);
    const sourceManifest = PluginManifestV2Schema.parse(JSON.parse(await readFile(new URL('.happier-plugin/plugin.json', fixtureRoot), 'utf8')));
    const nativeManifest = { ...sourceManifest, contributes: { ...sourceManifest.contributes,
      agents: sourceManifest.contributes.agents.map(({ cli: _cli, ...agent }) => agent) } };
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
      plugins: [{ manifest: nativeManifest,
        files: { 'daemon.mjs': await readFile(new URL('daemon.mjs', fixtureRoot), 'utf8'),
          'agent-runtime.mjs': await readFile(new URL('agent-runtime.mjs', fixtureRoot), 'utf8') } }],
      runtimeOptions: { pluginIds: ['acme.native-runtime-proof'] },
    });
    try {
      await fixture.registry.activateContributionsOnDemand([
        { pluginId: 'acme.native-runtime-proof', family: 'agents', localId: 'novel-native-agent' },
      ]);
      const agentId = 'acme.native-runtime-proof/novel-native-agent';
      expect(fixture.registry.agentRuntimesByAgentId.get(agentId)?.sessionRunnerFactoryBinding).toBeDefined();
      const spawnInput = {
        happyHomeDir: fixture.happyHomeDir, pluginRuntimeRegistry: fixture.registry, resolvedAgentId: agentId,
        options: { directory: fixture.happyHomeDir,
          backendTarget: { kind: 'backend', backendId: agentId, sourceKind: 'built_in' },
          agentTarget: { kind: 'agent', identity: { pluginId: 'acme.native-runtime-proof', localId: 'novel-native-agent' } } },
        profileEnvironmentVariables: {}, daemonSpawnHooks: null,
        processEnv: { NODE_ENV: 'test', PATH: '', HAPPIER_HOME_DIR: fixture.happyHomeDir },
        logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
      } satisfies Parameters<typeof resolveSpawnChildEnvironment>[0];
      const result = await resolveSpawnChildEnvironment(spawnInput);
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
      expect(result).not.toHaveProperty('agentCliLaunchSpec');
      fixture.registry.retireConsumers();
      expect(await resolveSpawnChildEnvironment(spawnInput)).toMatchObject({ ok: false,
        errorCode: SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING, agentId });
    } finally { await fixture.dispose(); }
  });

  it('uses the activated native auth probe for an OAuth-only connected home and still rejects a missing credential', async () => {
    const home = await createTempDir('happier-spawn-activated-auth-', tmpdir());
    const fixture = await createAdmittedPluginRuntimeFixture({
      // The fixture's scoped pluginIds are activation authority, not just
      // eager-load preferences. Admit Codex before asking for its native probe.
      runtimeOptions: { pluginIds: ['happier.agent.codex'] },
    });
    try {
      const connectedHome = join(home, 'connected');
      await mkdir(connectedHome);
      await writeFile(join(connectedHome, 'auth.json'), JSON.stringify({
        auth_mode: 'chatgptAuthTokens', tokens: { access_token: 'fixture-access' },
      }));
      const probe = join(home, 'native-probe.cjs');
      const vendorCalls = join(home, 'vendor-calls.txt');
      const guestProbeEnvironment = join(home, 'guest-probe-environment.json');
      await writeFile(vendorCalls, '');
      // The native executable is an OS boundary: only this synthetic CLI is replaced.
      // Keep the real manifest, activation, catalog, environment and result parser.
      await writeFile(probe, `const fs = require('node:fs'); const path = require('node:path');
if (process.argv.includes('--cloud')) { fs.appendFileSync(${JSON.stringify(vendorCalls)}, 'cloud'); process.exit(1); }
if (process.argv.includes('--version')) { console.log('codex-cli 0.160.0'); process.exit(0); }
const environment = { ...process.env };
if (environment.MY_VALUE) fs.writeFileSync(${JSON.stringify(guestProbeEnvironment)}, JSON.stringify({
  authored: environment.undeclared_tool_key, inherited: environment.UNDECLARED_TOOL_KEY, credential: environment.openai_api_key,
}));
try { const auth = JSON.parse(fs.readFileSync(path.join(process.env.CODEX_HOME, 'auth.json'), 'utf8'));
process.exit(auth.tokens.access_token === 'fixture-access' ? 0 : 1); } catch { process.exit(1); }
`);
      const runtime = `'${process.execPath.replace(/'/g, `'\\''`)}'`;
      const script = `'${probe.replace(/'/g, `'\\''`)}'`;
      const cli = writeExecutableShimSync({
        dir: home, fileName: process.platform === 'win32' ? 'codex.cmd' : 'codex',
        contents: process.platform === 'win32'
          ? `@echo off\r\n"${process.execPath}" "${probe}" %*\r\n`
          : `#!/bin/sh\nexec ${runtime} ${script} "$@"\n`,
      });
      const params = {
        happyHomeDir: fixture.happyHomeDir,
        pluginRuntimeRegistry: fixture.registry,
        options: { directory: home, backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } },
        profileEnvironmentVariables: {}, daemonSpawnHooks: null,
        processEnv: { NODE_ENV: 'test', PATH: '', HOME: home, USERPROFILE: home, CODEX_HOME: join(home, 'signed-out'),
          HAPPIER_HOME_DIR: fixture.happyHomeDir, HAPPIER_CODEX_PATH: cli, HAPPIER_JS_RUNTIME_PATH: process.execPath },
        connectedServiceAuth: { env: { CODEX_HOME: connectedHome }, cleanupOnFailure: null, cleanupOnExit: null,
          connectedServicesBindings: { v: 2, bindingsByServiceId: {} }, qualifiedPurposeBindingSnapshot: null },
        logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
      } satisfies Parameters<typeof resolveSpawnChildEnvironment>[0] & {
        connectedServiceAuth: NonNullable<Parameters<typeof prepareDaemonSpawnChildEnvironment>[0]['connectedServiceAuth']>;
      };
      await mkdir(join(home, 'custodian-home'));
      await writeFile(join(home, 'custodian-home', 'auth.json'), JSON.stringify({
        tokens: { access_token: 'fixture-access' },
      }));
      await expect(resolveSpawnChildEnvironment({ ...params, allowNativeAccountCredentials: false,
        connectedServiceAuth: null, processEnv: { ...params.processEnv, CODEX_HOME: join(home, 'custodian-home') },
      })).resolves.toMatchObject({ ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED });
      const cloud = buildCodexAgentRuntimeDescriptorV1({ backendMode: 'appServer', appServerTransport: 'cloud' });
      await expect(resolveSpawnChildEnvironment({
        ...params,
        options: { ...params.options, runtimeDescriptorV1: cloud },
        allowNativeAccountCredentials: false,
        connectedServiceAuth: null,
        processEnv: { ...params.processEnv, CODEX_HOME: join(home, 'custodian-home') },
      })).resolves.toMatchObject({
        ok: false,
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
        errorDetail: { kind: 'launch_error', code: 'requester_agent_credential_isolation_unavailable' },
      });
      expect(await readFile(vendorCalls, 'utf8')).toBe('');
      // Connected-account materialization acquires the Agent before spawn;
      // the startup catalog must not be mistaken for this activated entry.
      const entry = await fixture.registry.acquireAgentCatalogEntry?.('codex');
      const authSpec = await entry?.getCliAuthSpec?.();
      await expect(authSpec?.detectAuthStatus?.({ resolvedPath: cli, processEnv: {
        ...params.processEnv, ...params.connectedServiceAuth?.env,
      } })).resolves.toMatchObject({ state: 'logged_in' });
      const admitted = await resolveSpawnChildEnvironment(params);
      if (!admitted.ok) expect(admitted.errorCode).toBe('agent_signed_out');
      expect(admitted).toMatchObject({ ok: true, extraEnvForChild: { CODEX_HOME: connectedHome } });
      const requester = await resolveSpawnChildEnvironment({ ...params, allowNativeAccountCredentials: false,
        connectedServiceAuth: { ...params.connectedServiceAuth!, targetMaterializedRoot: connectedHome },
        processEnv: { ...params.processEnv, OPENAI_API_KEY: 'custodian-key' },
      });
      expect(requester).toMatchObject({ ok: true, extraEnvForChild: { CODEX_HOME: connectedHome } });
      if (requester.ok) expect(requester.unsetEnvKeys).toContain('OPENAI_API_KEY');
      const requesterParams = { ...params, allowNativeAccountCredentials: false,
        connectedServiceAuth: { ...params.connectedServiceAuth, targetMaterializedRoot: connectedHome } };
      // The owner's shell also exports names no Agent declares. None reaches a launch without the
      // owner's sign-in, and a launch value that differs only by case does not let one through.
      const ownerExports = { UNDECLARED_TOOL_KEY: 'owner', SOME_TOOL_CONFIG: '/owner/tool', NODE_OPTIONS: '--require=/owner/hook.cjs',
        HAPPIER_CLAUDE_CONFIG_DIR: '/owner/claude', HAPPIER_API_TOKEN: 'owner', HAPPIER_CODEX_PROVIDER_API_KEY: 'owner',
        HAPPIER_OPENCODE_SERVER_URL: 'http://owner-opencode.invalid', HAPPIER_SERVER_AUTH_KEYRING: 'owner', HAPPIER_SERVER_STORAGE_KEYRING: 'owner',
        HAPPIER_STACK_DEV_AUTH_SECRET_KEY: 'owner', HAPPIER_GITHUB_TOKEN: 'owner',
        HTTPS_PROXY: 'http://owner:password@proxy.invalid' };
      const hostFacts = { LANG: 'en_US.UTF-8', TMPDIR: home, HTTP_PROXY: 'http://proxy.invalid' };
      const ownerEnvironment = { ...params.processEnv, ...ownerExports, ...hostFacts };
      const childEnvironment = async (launch: Parameters<typeof resolveSpawnChildEnvironment>[0]) => {
        const child = await resolveSpawnChildEnvironment(launch);
        if (!child.ok) throw new Error(child.errorMessage);
        return buildSpawnChildProcessEnv({ processEnv: launch.processEnv, extraEnv: child.extraEnvForChild, unsetEnvKeys: child.unsetEnvKeys });
      };
      const guestProbeHome = join(home, 'guest-probe-home');
      await mkdir(guestProbeHome);
      await writeFile(join(guestProbeHome, 'auth.json'), await readFile(join(connectedHome, 'auth.json')));
      const builtUp = await childEnvironment({ ...requesterParams, processEnv: ownerEnvironment,
        connectedServiceAuth: { ...requesterParams.connectedServiceAuth,
          env: { CODEX_HOME: guestProbeHome }, targetMaterializedRoot: guestProbeHome },
        profileEnvironmentVariables: { undeclared_tool_key: 'mine', MY_VALUE: 'mine' },
        daemonSpawnHooks: { augmentEnv: () => ({ openai_api_key: 'synthetic-hook-value' }) },
      });
      expect(Object.values(builtUp).filter(value => (Object.values(ownerExports) as string[]).includes(value))).toEqual([]);
      expect(builtUp).toMatchObject({ ...hostFacts, MY_VALUE: 'mine', CODEX_HOME: guestProbeHome });
      expect.soft(builtUp).toHaveProperty('undeclared_tool_key', 'mine');
      expect(builtUp).not.toHaveProperty('UNDECLARED_TOOL_KEY');
      expect(builtUp).not.toHaveProperty('openai_api_key');
      expect(JSON.parse(await readFile(guestProbeEnvironment, 'utf8'))).toEqual({ authored: 'mine' });
      // The owner's own start keeps its whole environment.
      expect(await childEnvironment({ ...params, processEnv: ownerEnvironment })).toMatchObject({
        UNDECLARED_TOOL_KEY: 'owner', SOME_TOOL_CONFIG: '/owner/tool' });
      const requesterWithInheritedAlias = await resolveSpawnChildEnvironment({ ...requesterParams,
        daemonSpawnHooks: { augmentEnv: () => ({ openai_api_key: 'custodian-key' }) },
      });
      expect(requesterWithInheritedAlias).toMatchObject({ ok: true });
      if (!requesterWithInheritedAlias.ok) throw new Error(requesterWithInheritedAlias.errorMessage);
      expect(requesterWithInheritedAlias.extraEnvForChild).not.toHaveProperty('openai_api_key');
      expect(requesterWithInheritedAlias.unsetEnvKeys).toContain('OPENAI_API_KEY');
      const mutations = [
        { name: 'daemon hook replaces requester home', daemonSpawnHooks: {
          augmentEnv: () => ({ CODEX_HOME: join(home, 'custodian-home') }),
        } },
        { name: 'provider replaces requester home', providerEnvironmentOverlay: [
          { name: 'CODEX_HOME', value: join(home, 'custodian-home'), source: 'provider' as const },
        ] },
        { name: 'provider unsets requester home', providerEnvironmentOverlay: [
          { name: 'CODEX_HOME', value: null, source: 'provider' as const },
        ] },
      ] satisfies readonly (Partial<Parameters<typeof resolveSpawnChildEnvironment>[0]> & { name: string })[];
      for (const { name, ...mutation } of mutations) {
        await expect(resolveSpawnChildEnvironment({ ...requesterParams, ...mutation }), name)
          .resolves.toMatchObject({ ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED });
      }
      await expect(resolveSpawnChildEnvironment({ ...requesterParams,
        daemonSpawnHooks: { augmentEnv: () => ({ CODEX_HOME: join(home, 'custodian-home') }) },
        providerEnvironmentOverlay: [{ name: 'CODEX_HOME', value: connectedHome, source: 'provider' }],
      })).resolves.toMatchObject({ ok: true, extraEnvForChild: { CODEX_HOME: connectedHome } });
      const sessionId = 'session-requester-committed';
      const requesterCredentials = { token: 'fixture-requester-token', encryption: null } as const;
      const launchResourceScope = createProviderLaunchResourceScope();
      const providerDiagnosticRedactionLease = createProviderRedactionLease({ values: [] });
      try {
        // Home creation is the boundary; the real committed
        // launch and child-environment owners carry the requester identity.
        const committed = await commitDaemonLaunchSession({
          api: { getOrCreateSession: async input => {
            const metadata = createTestMetadata(input.metadata);
            return { ...createPlainSessionFixture({ id: sessionId, metadata }),
              sessionCreationOutcome: { disposition: 'created' as const, organizationPlacement: { folderId: null, tagIds: [] } },
              launchWitness: {
                accountEncryptionMode: 'plain' as const,
                rawSession: createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadata: JSON.stringify(metadata) }),
              },
            };
          } },
          credentials: requesterCredentials, directory: home, options: params.options, accountSettings: {},
        });
        expect(committed.ok).toBe(true);
        if (!committed.ok) throw new Error('Fixture committed Session could not attach');
        const child = await prepareDaemonSpawnChildEnvironment({
          options: { ...committed.session.options, requesterSessionCredentialFile: join(home, 'requester.json') },
          pluginRuntimeRegistry: fixture.registry, effectiveModelSelection: undefined, terminal: undefined,
          profileEnvironmentVariables: {}, daemonSpawnHooks: null, processEnv: params.processEnv,
          connectedServiceAuth: params.connectedServiceAuth!, connectedServiceMaterializationIdentity: null,
          providerBindingAttempt: null, providerAgentTargetKey: null, launchResourceScope, providerDiagnosticRedactionLease,
        });
        expect(child).toMatchObject({ ok: true, extraEnvForChild: {
          HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: join(home, 'requester.json'),
          HAPPIER_SESSION_REQUESTER_SESSION_ID: sessionId, CODEX_HOME: connectedHome,
        } });
      } finally {
        await launchResourceScope.release();
        providerDiagnosticRedactionLease.close();
      }
      await expect(resolveSpawnChildEnvironment({ ...params, allowNativeAccountCredentials: false,
        connectedServiceAuth: { ...params.connectedServiceAuth!, targetMaterializedRoot: connectedHome },
        profileEnvironmentVariables: { OPENAI_API_KEY: '${CUSTODIAN_PRIVATE_KEY}' },
        processEnv: { ...params.processEnv, CUSTODIAN_PRIVATE_KEY: 'alice-private-key' },
      })).resolves.toMatchObject({ ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.AUTH_ENV_UNEXPANDED });
      // A connected home never observed signed in is refused before launch. (The signed-in
      // fact for `connectedHome` is held; a credential removed under it surfaces at provider
      // start instead: P03 redesign plan r2, S4 / accepted imperfection #8.)
      const signedOutHome = join(home, 'connected-signed-out');
      await mkdir(signedOutHome);
      await expect(resolveSpawnChildEnvironment({ ...params,
        connectedServiceAuth: { ...params.connectedServiceAuth!, env: { CODEX_HOME: signedOutHome } },
      })).resolves.toMatchObject({
        ok: false, errorCode: 'agent_signed_out', agentId: 'codex',
      });
    } finally {
      await fixture.dispose();
      await removeTempDir(home);
    }
  });

  it.skipIf(process.platform === 'win32').each([
    ['answers without an OpenAI sign-in', `{ account: null, requiresOpenaiAuth: false }`, { ok: true }],
    ['needs an OpenAI sign-in', `{ account: null, requiresOpenaiAuth: true }`, { ok: false, errorCode: 'agent_signed_out' }],
    ['does not say', `null`, { ok: false, errorCode: 'agent_signed_out' }],
  ] as const)('starts signed-out Codex only when its own model provider %s', async (_case, answer, expected) => {
    const home = await createTempDir('happier-spawn-codex-own-provider-', tmpdir());
    const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: ['happier.agent.codex'] } });
    onTestFinished(async () => { await fixture.dispose(); await removeTempDir(home); });
    const script = join(home, 'codex.cjs');
    await writeFile(script, `
      if (process.argv.includes('--version')) { console.log('codex-cli 0.180.0'); process.exit(0); }
      if (process.argv[2] !== 'app-server') process.exit(1);
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        const { id, method } = JSON.parse(line);
        if (id !== undefined) process.stdout.write(JSON.stringify({ id, result: method === 'account/read' ? ${answer} : {} }) + '\\n');
      });
    `);
    const cli = writeExecutableShimSync({ dir: home, fileName: 'codex', contents: `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n` });
    await expect(resolveSpawnChildEnvironment({
      happyHomeDir: fixture.happyHomeDir, pluginRuntimeRegistry: fixture.registry,
      options: { directory: home, backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } },
      profileEnvironmentVariables: {}, daemonSpawnHooks: null, connectedServiceAuth: null,
      processEnv: { PATH: '', HOME: home, USERPROFILE: home, CODEX_HOME: join(home, 'codex-home'),
        HAPPIER_HOME_DIR: fixture.happyHomeDir, HAPPIER_CODEX_PATH: cli, HAPPIER_JS_RUNTIME_PATH: process.execPath },
      logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
    })).resolves.toMatchObject(expected);
  });

  it('preserves the missing Agent identity through daemon child preparation', async () => {
    const home = await createTempDir('happier-spawn-prepared-preconditions-', tmpdir());
    const launchResourceScope = createProviderLaunchResourceScope();
    const providerDiagnosticRedactionLease = createProviderRedactionLease({ values: [] });
    try {
      const result = await prepareDaemonSpawnChildEnvironment({
        pluginRuntimeRegistry: await createPinnedSpawnAgentRegistry(),
        options: { directory: home, backendTarget: { kind: 'backend', backendId: 'antigravity', sourceKind: 'built_in' } },
        effectiveModelSelection: undefined,
        terminal: undefined,
        profileEnvironmentVariables: {},
        daemonSpawnHooks: null,
        processEnv: { PATH: '', HOME: home, USERPROFILE: home, HAPPIER_HOME_DIR: home, HAPPIER_ANTIGRAVITY_PATH: join(home, 'missing-cli') },
        connectedServiceAuth: null,
        connectedServiceMaterializationIdentity: null,
        providerBindingAttempt: null,
        providerAgentTargetKey: null,
        providerDiagnosticRedactionLease,
        launchResourceScope,
      });
      expect(result).toMatchObject({ ok: false, result: { type: 'error', errorCode: 'agent_cli_missing', agentId: 'antigravity' } });
    } finally {
      await launchResourceScope.release();
      providerDiagnosticRedactionLease.close();
      await removeTempDir(home);
    }
  });

  it('requires the Agent CLI when dependency prerequisites succeed', async () => {
    const home = await createTempDir('happier-spawn-preconditions-', tmpdir());
    try {
      const result = await resolveSpawnChildEnvironment({
        pluginRuntimeRegistry: await createPinnedSpawnAgentRegistry(),
        options: { directory: home, backendTarget: { kind: 'backend', backendId: 'antigravity', sourceKind: 'built_in' } },
        profileEnvironmentVariables: {},
        // An external plugin's prerequisite callback is the boundary; CLI resolution stays real.
        daemonSpawnHooks: { resolveRuntimePrerequisites: async () => ({ ok: true }) },
        processEnv: { PATH: '', HAPPIER_HOME_DIR: join(home, 'happier') },
        logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
      });
      expect(result).toMatchObject({ ok: false, errorCode: 'agent_cli_missing', agentId: 'antigravity' });
      if (result.ok) throw new Error('expected missing Agent CLI');
      expect(result.errorMessage).toContain('Antigravity');
    } finally {
      await removeTempDir(home);
    }
  });

  it.each([
    { agentId: 'pi', pluginId: 'happier.agent.pi', binary: 'pi', path: 'HAPPIER_PI_PATH' },
    { agentId: 'ohMyPi', pluginId: 'happier.agent.ohmypi', binary: 'omp', path: 'HAPPIER_OHMYPI_PATH' },
  ])('starts $agentId for a person who signed in inside it, and refuses a guest without an account', async ({ agentId, pluginId, binary, path }) => {
    const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: [pluginId] } });
    onTestFinished(async () => await fixture.dispose());
    const home = fixture.happyHomeDir;
    const nativeHome = join(home, 'agent-home');
    const guestHome = join(home, 'guest-home');
    await mkdir(nativeHome);
    await mkdir(guestHome);
    await writeFile(join(nativeHome, 'auth.json'),
      JSON.stringify({ anthropic: { type: 'oauth', access: 'synthetic', refresh: 'synthetic', expires: 1 } }));
    const cli = writeExecutableShimSync({ dir: home,
      fileName: process.platform === 'win32' ? `${binary}.cmd` : binary,
      contents: process.platform === 'win32' ? '@echo off\r\necho 1.9.1\r\n' : "#!/bin/sh\necho '1.9.1'\n" });
    const params = {
      happyHomeDir: home, pluginRuntimeRegistry: fixture.registry, resolvedAgentId: agentId,
      options: { directory: home, backendTarget: { kind: 'backend', backendId: agentId, sourceKind: 'built_in' } },
      profileEnvironmentVariables: {}, daemonSpawnHooks: null, nativeAccountSettings: {},
      processEnv: { NODE_ENV: 'test', HOME: home, USERPROFILE: home, PATH: '', PI_CODING_AGENT_DIR: nativeHome,
        [path]: cli, HAPPIER_JS_RUNTIME_PATH: process.execPath },
      logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
    } satisfies Parameters<typeof resolveSpawnChildEnvironment>[0];
    // Only the Agent knows whether that sign-in still works, so its start must reach it.
    const started = await resolveSpawnChildEnvironment(params);
    expect(started, started.ok ? '' : `${started.errorCode}: ${started.errorMessage}`).toMatchObject({ ok: true });
    // A guest who was lent no account doesn't start at all, so the Agent can't find the owner's other sign-ins either.
    await expect(resolveSpawnChildEnvironment({ ...params, allowNativeAccountCredentials: false,
      processEnv: { ...params.processEnv, ANTHROPIC_API_KEY: 'synthetic-owner-key' },
      connectedServiceAuth: { env: { PI_CODING_AGENT_DIR: guestHome }, targetMaterializedRoot: guestHome,
        cleanupOnFailure: null, cleanupOnExit: null } })).resolves.toMatchObject({ ok: false, errorCode: 'agent_signed_out', agentId });
  });

  it('does not invoke prerequisite acquisition when the Agent CLI is missing', async () => {
    const home = await createTempDir('happier-spawn-no-download-', tmpdir());
    let acquired = false;
    try {
      const result = await resolveSpawnChildEnvironment({
        pluginRuntimeRegistry: await createPinnedSpawnAgentRegistry(),
        options: { directory: home, backendTarget: { kind: 'backend', backendId: 'antigravity', sourceKind: 'built_in' } },
        profileEnvironmentVariables: {},
        daemonSpawnHooks: { resolveRuntimePrerequisites: async () => { acquired = true; return { ok: true }; } },
        processEnv: { PATH: '', HOME: home, USERPROFILE: home, HAPPIER_HOME_DIR: home },
        logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
      });
      expect(result).toMatchObject({ ok: false, errorCode: 'agent_cli_missing', agentId: 'antigravity' });
      expect(acquired).toBe(false);
    } finally {
      await removeTempDir(home);
    }
  });

  it('uses an admitted Team inference route without native login, but never caller intent or another purpose', async () => {
    const home = await createTempDir('happier-spawn-team-auth-', tmpdir());
    try {
      const cli = writeExecutableShimSync({ dir: home,
        fileName: process.platform === 'win32' ? 'codex.cmd' : 'codex',
        contents: process.platform === 'win32' ? '@echo off\r\nexit /b 1\r\n' : '#!/bin/sh\nexit 1\n' });
      const binding = { v: 1 as const, slot: { kind: 'provider_model' as const }, resourceId: 'resource-1',
        expectedResourceRevision: 3, deliveryMode: 'brokered' as const, teamId: 'team-1' };
      const params = { pluginRuntimeRegistry: await createPinnedSpawnAgentRegistry(),
        options: { directory: home, existingSessionId: 'accepted-session', teamCredentialBindings: [binding],
          backendTarget: { kind: 'backend' as const, backendId: 'codex', sourceKind: 'built_in' as const } },
        profileEnvironmentVariables: {}, daemonSpawnHooks: null,
        processEnv: { NODE_ENV: 'test' as const, PATH: '', HOME: home, USERPROFILE: home, CODEX_HOME: home, HAPPIER_HOME_DIR: home,
          HAPPIER_CODEX_PATH: cli, HAPPIER_JS_RUNTIME_PATH: process.execPath },
        logDebug: () => {}, logInfo: () => {}, logWarn: () => {} };
      expect(await resolveSpawnChildEnvironment(params)).toMatchObject({ ok: false, errorCode: 'agent_signed_out' });
      expect(await resolveSpawnChildEnvironment({ ...params, acceptedTeamCredentialBinding: binding })).toMatchObject({ ok: true });
      expect(await resolveSpawnChildEnvironment({ ...params, acceptedTeamCredentialBinding: { ...binding,
        slot: { kind: 'connected_service_purpose', purpose: { consumer: { pluginId: 'acme.other', localId: 'other' }, purpose: 'mcp' } },
      } })).toMatchObject({ ok: false, errorCode: 'agent_signed_out' });
      const metadata = createTestMetadata(buildCommittedLaunchMetadata({ directory: home, options: {
        modelSelection: { v: 1, updatedAt: 10, ref: {
          agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'team-model',
        } }, teamCredentialBindings: [binding],
      } }));
      for (const acceptedTeamCredentialBinding of [undefined, { ...binding, resourceId: 'another-resource' },
        { ...binding, deliveryMode: 'direct' as const }]) {
        expect(await resolveSpawnChildEnvironment({ ...params, existingSessionMetadata: metadata, acceptedTeamCredentialBinding }))
          .toMatchObject({ ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED, errorMessage: 'team_credential_provider_binding_unavailable' });
      }
      expect(await resolveSpawnChildEnvironment({ ...params, existingSessionMetadata: metadata, acceptedTeamCredentialBinding: binding }))
        .toMatchObject({ ok: true });
      const directBinding = { ...binding, deliveryMode: 'direct' as const,
        providerModelSelection: { agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model' } };
      const directMetadata = createModelIntentV2MetadataCasCandidate({ nowMs: () => 10, selection: { v: 2, updatedAt: 10, ref: {
        source: 'team_resource', resourceId: binding.resourceId, teamId: binding.teamId,
        expectedResourceRevision: binding.expectedResourceRevision, deliveryMode: 'direct',
        ...directBinding.providerModelSelection,
      } } }).update(metadata);
      const direct = { ...params, options: { ...params.options, teamCredentialBindings: [directBinding] } };
      expect(await resolveSpawnChildEnvironment(direct)).toMatchObject({ ok: false, errorCode: 'agent_signed_out' });
      expect(await resolveSpawnChildEnvironment({ ...direct, acceptedTeamCredentialBinding: directBinding }))
        .toMatchObject({ ok: true });
      const retainedDirect = { ...direct, existingSessionMetadata: directMetadata };
      expect(await resolveSpawnChildEnvironment(retainedDirect)).toMatchObject({ ok: false,
        errorMessage: 'team_credential_provider_binding_unavailable' });
      expect(await resolveSpawnChildEnvironment({ ...retainedDirect, acceptedTeamCredentialBinding: directBinding }))
        .toMatchObject({ ok: true });
      const nativeDelivery = { managedId: 'managed', controllerInstallationId: 'controller-installation',
        guestInstallationId: 'guest-installation', bindingKey: 'binding', placeholderRef: 'placeholder',
        sourceRevision: 'source-1', providerTicket: 't'.repeat(43) };
      const nativeBinding = { ...binding, deliveryMode: 'vendor-native' as const, nativeDelivery,
        providerModelSelection: { agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model',
          nativeSource: { sourceRevision: nativeDelivery.sourceRevision, providerTicket: nativeDelivery.providerTicket } } };
      const nativeMetadata = createModelIntentV2MetadataCasCandidate({ nowMs: () => 10, selection: { v: 2, updatedAt: 10, ref: {
        source: 'team_resource', resourceId: binding.resourceId, teamId: binding.teamId,
        expectedResourceRevision: binding.expectedResourceRevision, deliveryMode: 'vendor-native',
        agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model', nativeDelivery,
      } } }).update(metadata);
      expect(await resolveSpawnChildEnvironment({ ...params, existingSessionMetadata: nativeMetadata,
        acceptedTeamCredentialBinding: nativeBinding })).toMatchObject({ ok: true });
      for (const acceptedTeamCredentialBinding of [{ ...nativeBinding, nativeDelivery: undefined }, {
        ...nativeBinding, nativeDelivery: { ...nativeDelivery, placeholderRef: 'another-placeholder' },
      }]) {
        expect(await resolveSpawnChildEnvironment({ ...params, existingSessionMetadata: nativeMetadata,
          acceptedTeamCredentialBinding }))
          .toMatchObject({ ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
            errorMessage: 'team_credential_provider_binding_unavailable' });
      }
      const pendingNativeMetadata = createModelIntentV2MetadataCasCandidate({ nowMs: () => 10, selection: { v: 2, updatedAt: 10, ref: {
        source: 'team_resource', resourceId: binding.resourceId, teamId: binding.teamId,
        expectedResourceRevision: binding.expectedResourceRevision, deliveryMode: 'vendor-native',
        agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model',
      } } }).update(nativeMetadata);
      for (const existingSessionMetadata of [nativeMetadata, pendingNativeMetadata]) {
      const tracked = await prepareDaemonSpawnChildEnvironment({ ...params, existingSessionMetadata,
        options: { ...params.options, teamCredentialBindings: [{ ...nativeBinding,
          nativeDelivery: { ...nativeDelivery, placeholderRef: 'caller-stale' } }] },
        sessionAttachPayload: { v: 2, encryptionMode: 'plain', snapshot: { metadata: existingSessionMetadata,
          metadataVersion: 1, agentState: null, agentStateVersion: 1, acceptedTeamCredentialBinding: nativeBinding } },
        effectiveModelSelection: { v: 1, updatedAt: 1, ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'team-model' } },
        terminal: undefined, connectedServiceAuth: null, connectedServiceMaterializationIdentity: null,
        providerBindingAttempt: null, providerAgentTargetKey: null,
        providerDiagnosticRedactionLease: createProviderRedactionLease({ values: [] }), launchResourceScope: createProviderLaunchResourceScope(),
      });
      expect(tracked).toMatchObject({ ok: true, trackedSpawnOptions: { teamCredentialBindings: [nativeBinding] } });
      }
    } finally { await removeTempDir(home); }
  });

  it('resumes a Team selection after failed prompt dispatch and startup replay through the real metadata and attach owners', async () => {
    const home = await createTempDir('happier-team-retained-attach-', tmpdir());
    const credentials = { token: 'fixture-token', encryption: null } as const;
    const binding = { v: 1 as const, slot: { kind: 'provider_model' as const }, resourceId: 'resource-1', teamId: 'team-1',
      expectedResourceRevision: 3, deliveryMode: 'brokered' as const };
    const selection = { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'team-model' } as const;
    const modelSelection = { v: 1 as const, updatedAt: 10, ref: selection };
    const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
      metadata: buildCommittedLaunchMetadata({ directory: home, options: {
        backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' }, modelSelection, teamCredentialBindings: [binding] } }), agentState: null });
    let rawSession = createSessionRecordFixture({ id: 'team-retained', encryptionMode: 'plain', dataEncryptionKey: null, share: null,
      metadataLayoutVersion: 1, metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata,
      metadataVersion: 1, agentState: null, agentStateVersion: 1, acceptedTeamCredentialBinding: binding });
    // Substitute only Home HTTP. All serializers, intent/tuple writers, startup
    // merge, attach reader, model authorizer and native sign-in admission run.
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (String(url).endsWith('/v2/sessions/team-retained')) return { status: 200, data: { session: rawSession } };
      throw new Error('Unexpected Home read');
    });
    const patch = vi.spyOn(axios, 'patch').mockImplementation(async (_url, body: unknown) => {
      const team = SessionTeamCredentialBindingMetadataPatchV1Schema.safeParse(body);
      const request = team.success ? team.data : SessionMetadataTuplePatchV1Schema.parse(body);
      if (request.mode !== 'owner' && request.mode !== 'owner_team_credential_binding') throw new Error('Expected owner write');
      // These metadata-only writes preserve the server producer's AgentState version.
      rawSession = { ...rawSession, metadata: request.sharedMetadata.ciphertext, ownerMetadata: request.ownerMetadata,
        metadataVersion: rawSession.metadataVersion + 1, agentStateVersion: request.agentState.expectedVersion,
        ...(team.success && team.data.teamCredentialBindings.some(item => item.slot.kind === 'provider_model' && item.resourceId === null)
          ? { acceptedTeamCredentialBinding: null } : {}) };
      return { status: 200, data: { success: true, metadataLayoutVersion: 1,
        sharedMetadata: { version: rawSession.metadataVersion }, agentState: { version: rawSession.agentStateVersion } } };
    });
    const currentness = createAccountEncryptionCurrentnessFixture();
    const session: Parameters<typeof applyStartupMetadataUpdateToSession>[0]['session'] = { updateMetadata: async updater => {
      await updateSessionMetadataWithRetry({ token: credentials.token, credentials, sessionId: rawSession.id, rawSession,
        accountEncryptionCurrentness: currentness, updater: (current, context) => updater(createTestMetadata(current), context) });
    } };
    const initialTarget = { selection, policy: 'live' as const, providerBinding: null, sessionBindingMetadata: null,
      runtimeBindingBasis: null, revalidateBeforeEffect: async () => true,
      readAppliedTeamCredentialModel: () => ({ kind: 'team_credential_provider_model' as const,
        resourceId: binding.resourceId, teamId: binding.teamId, expectedResourceRevision: binding.expectedResourceRevision,
        deliveryMode: binding.deliveryMode, agentTargetKey: selection.agentTargetKey, modelId: selection.modelId }) };
    const authorize = createSessionModelTransitionAuthorizer({ sessionId: rawSession.id, machineId: 'machine-1', agentId: 'codex',
      agentTargetKey: selection.agentTargetKey, nativeModelApplyPolicy: 'restart_session', readActiveTarget: () => initialTarget });
    const coordinator = createSessionModelTransitionCoordinator({ runId: 'run-1', agentTargetKey: selection.agentTargetKey,
      initialActiveTarget: initialTarget, initialActiveTargetConfirmed: true, isCurrentRun: () => true,
      readModelSelectionIntent: () => readSessionModelSelectionV2FromMetadata(tryDecryptSessionOwnerMetadataView({
        credentials, rawSession, accountEncryptionMode: 'plain',
      })),
      checkCurrentPublisherAuthority: async () => true, authorize,
      publishIntent: async requested => {
        const candidate = 'source' in requested
          ? createModelIntentV2MetadataCasCandidate({ selection: { v: 2, updatedAt: 0, ref: requested }, nowMs: () => 20 })
          : createModelIntentMetadataCasCandidate({ selection: requested, nowMs: () => 20 });
        await session.updateMetadata(candidate.update);
        return { accepted: candidate.readState().accepted, updatedAt: candidate.readState().updatedAt! };
      }, applyRuntime: async () => { throw new Error('Carried model must not be reapplied'); },
      publishActive: async () => { throw new Error('Carried model must not publish new active facts'); },
      revokeActiveSelectionProof: async () => {}, fencePromptAdmission: async () => {}, clearPromptAdmission: async () => {},
      transferPromptAdmission: async (_epoch, options) => { await options.dispatch(); return { status: 'dispatched', value: undefined }; },
    });
    try {
      const cli = writeExecutableShimSync({ dir: home, fileName: process.platform === 'win32' ? 'codex.cmd' : 'codex',
        contents: process.platform === 'win32' ? '@echo off\r\nexit /b 1\r\n' : '#!/bin/sh\nexit 1\n' });
      const registry = await createPinnedSpawnAgentRegistry();
      await expect(coordinator.submit(selection, { source: 'prompt', runWithActiveSelection: async transfer => {
        await transfer({ abortSignal: new AbortController().signal, dispatch: async () => { throw new Error('controlled turn failure'); } });
      } })).rejects.toThrow('controlled turn failure');
      expect(patch).not.toHaveBeenCalled();
      await applyStartupMetadataUpdateToSession({ session, next: createTestMetadata({ flavor: 'codex', hostPid: 42 }),
        nowMs: 30, permissionModeOverride: null, modelOverride: buildModelOverride({ modelSelection: { ...modelSelection, updatedAt: 25 } }),
        capturedTeamCredentialBinding: binding, mode: 'attach' });
      expect(rawSession.acceptedTeamCredentialBinding).toEqual(binding);
      const attach = await resolveExistingSessionAttachContext({ token: credentials.token, credentials, sessionId: rawSession.id });
      expect(attach.ok, attach.ok ? '' : JSON.stringify(attach)).toBe(true);
      if (!attach.ok) throw new Error(attach.reason);
      expect(attach.metadata).toHaveProperty('modelSelectionIntentV2.ref.source', 'team_resource');
      const spawnInput = { pluginRuntimeRegistry: registry, options: { directory: home, existingSessionId: rawSession.id,
        backendTarget: { kind: 'backend' as const, backendId: 'codex', sourceKind: 'built_in' as const } },
        profileEnvironmentVariables: {}, daemonSpawnHooks: null,
        processEnv: { NODE_ENV: 'test' as const, PATH: '', HOME: home, USERPROFILE: home, CODEX_HOME: home, HAPPIER_HOME_DIR: home,
          HAPPIER_CODEX_PATH: cli, HAPPIER_JS_RUNTIME_PATH: process.execPath }, logDebug() {}, logInfo() {}, logWarn() {} };
      expect(await resolveSpawnChildEnvironment({ ...spawnInput, existingSessionMetadata: attach.metadata,
        acceptedTeamCredentialBinding: attach.attachPayload.snapshot?.acceptedTeamCredentialBinding })).toMatchObject({ ok: true });
      await expect(coordinator.submit(selection, { source: 'command' })).resolves.toMatchObject({ ok: false, status: 'restart_required' });
      expect(rawSession.acceptedTeamCredentialBinding).toBeNull();
      const nativeAttach = await resolveExistingSessionAttachContext({ token: credentials.token, credentials, sessionId: rawSession.id });
      if (!nativeAttach.ok) throw new Error(nativeAttach.reason);
      expect(nativeAttach.metadata).not.toHaveProperty('modelSelectionIntentV2');
      expect(await resolveSpawnChildEnvironment({ ...spawnInput, existingSessionMetadata: nativeAttach.metadata,
        acceptedTeamCredentialBinding: nativeAttach.attachPayload.snapshot?.acceptedTeamCredentialBinding }))
        .toMatchObject({ ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT });
    } finally { await coordinator.dispose(); get.mockRestore(); patch.mockRestore(); await removeTempDir(home); }
  });

  it('refuses a signed-out Agent and preserves cleanup for its prepared credentials', async () => {
    const home = await createTempDir('happier-spawn-signed-out-', tmpdir());
    try {
      const cli = writeExecutableShimSync({
        dir: home,
        fileName: process.platform === 'win32' ? 'codex.cmd' : 'codex',
        contents: process.platform === 'win32'
          ? '@echo off\r\nif "%1"=="--version" (echo 1.2.3 & exit /b 0)\r\nexit /b 1\r\n'
          : '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1.2.3; exit 0; fi\nexit 1\n',
      });
      const cleanup = async () => {};
      const result = await resolveSpawnChildEnvironment({
        pluginRuntimeRegistry: await createPinnedSpawnAgentRegistry(),
        options: { directory: home, backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } },
        profileEnvironmentVariables: {},
        daemonSpawnHooks: { resolveRuntimePrerequisites: async () => ({ ok: true }) },
        processEnv: { PATH: '', HOME: home, USERPROFILE: home, CODEX_HOME: home, HAPPIER_HOME_DIR: home, HAPPIER_CODEX_PATH: cli, HAPPIER_JS_RUNTIME_PATH: process.execPath },
        connectedServiceAuth: { env: {}, cleanupOnFailure: cleanup, cleanupOnExit: cleanup },
        logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
      });
      expect(result).toMatchObject({ ok: false, errorCode: 'agent_signed_out', agentId: 'codex', cleanupOnFailure: cleanup });
    } finally {
      await removeTempDir(home);
    }
  });

  it('holds the signed-in Agent fact per binary identity and config dir instead of probing every spawn', async () => {
    const home = await createTempDir('happier-spawn-held-auth-', tmpdir());
    try {
      if (process.platform === 'win32') return;
      // The installed CLI is the process boundary: it records each invocation.
      const log = join(home, 'invocations.log');
      const writeCli = (exitCode: number) => writeExecutableShimSync({ dir: home, fileName: 'codex',
        contents: `#!/bin/sh\n${exitCode === 0 ? '' : '# signed out\n'}echo "$*" >> '${log}'\nexit ${exitCode}\n` });
      const cli = writeCli(0);
      // The Agent's config dir is its sign-in state; the process log lives outside it.
      const codexHome = join(home, 'codex-home');
      const otherHome = join(home, 'other-codex-home');
      await mkdir(codexHome, { recursive: true });
      await mkdir(otherHome, { recursive: true });
      // The real activated Codex plugin supplies its auth probe and native-home declaration.
      const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: ['happier.agent.codex'] } });
      onTestFinished(async () => await fixture.dispose());
      const spawn = async (codexHome: string) => await resolveSpawnChildEnvironment({
        happyHomeDir: fixture.happyHomeDir,
        pluginRuntimeRegistry: fixture.registry,
        options: { directory: home, backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } },
        profileEnvironmentVariables: {},
        daemonSpawnHooks: { resolveRuntimePrerequisites: async () => ({ ok: true }) },
        processEnv: { PATH: '', HOME: home, USERPROFILE: home, CODEX_HOME: codexHome, HAPPIER_HOME_DIR: fixture.happyHomeDir, HAPPIER_CODEX_PATH: cli, HAPPIER_JS_RUNTIME_PATH: process.execPath },
        logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
      });
      const authProbes = async () => (await readFile(log, 'utf8').catch(() => '')).split('\n')
        .filter((line) => line.includes('login status')).length;

      for (let index = 0; index < 3; index += 1) expect(await spawn(codexHome)).toMatchObject({ ok: true });
      expect(await authProbes()).toBe(1);
      expect(await spawn(otherHome)).toMatchObject({ ok: true });
      expect(await authProbes()).toBe(2);
      // A replaced binary changes its stat identity and is observed again.
      writeCli(1);
      expect(await spawn(codexHome)).toMatchObject({ ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT });
      expect(await authProbes()).toBe(3);
      // Codex may keep its sign-in in the OS keyring (cli_auth_credentials_store), so it declares no
      // observable sign-in state: a signed-out answer is checked again on the next spawn.
      expect(await spawn(codexHome)).toMatchObject({ ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT });
      expect(await authProbes()).toBe(4);
    } finally {
      await removeTempDir(home);
    }
  });

  it.each(['opencode/big-pickle', 'loopback/model'] as const)('lets OpenCode launch %s with an empty native credential inventory', async (modelId) => {
    const home = await createTempDir('happier-spawn-opencode-inventory-', tmpdir());
    onTestFinished(async () => await removeTempDir(home));
    const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: ['happier.agent.opencode'] } });
    onTestFinished(async () => await fixture.dispose());
    const cli = writeExecutableShimSync({
      dir: home,
      fileName: process.platform === 'win32' ? 'opencode.cmd' : 'opencode',
      contents: process.platform === 'win32'
        ? '@echo off\r\nif "%1"=="--version" (echo 1.15.0 & exit /b 0)\r\nif "%1 %2"=="auth list" (echo 0 credentials & exit /b 0)\r\nexit /b 1\r\n'
        : '#!/bin/sh\ncase "$*" in\n  --version) echo 1.15.0;;\n  "auth list") echo "0 credentials";;\n  *) exit 1;;\nesac\n',
    });
    const processEnv = { PATH: '', HOME: home, USERPROFILE: home, HAPPIER_HOME_DIR: fixture.happyHomeDir,
      HAPPIER_OPENCODE_PATH: cli, HAPPIER_JS_RUNTIME_PATH: process.execPath };
    const configuredProvider = {
      loopback: { npm: '@ai-sdk/openai-compatible', options: { baseURL: 'http://127.0.0.1:43175/v1' },
        models: { model: { name: 'Loopback fixture' } } },
    };
    await expect(resolveSpawnChildEnvironment({
      happyHomeDir: fixture.happyHomeDir,
      pluginRuntimeRegistry: fixture.registry,
      options: {
        directory: home,
        backendTarget: { kind: 'backend', backendId: 'opencode', sourceKind: 'built_in' },
        modelSelection: { v: 1, updatedAt: 1, ref: {
          agentTargetKey: 'agent:happier.agent.opencode/opencode', providerConnectionId: null, modelId,
        } },
      },
      profileEnvironmentVariables: {},
      daemonSpawnHooks: { resolveRuntimePrerequisites: async () => ({ ok: true }) },
      processEnv: { ...processEnv, OPENCODE_CONFIG_CONTENT: JSON.stringify({
        provider: modelId === 'loopback/model' ? configuredProvider : {},
      }) },
      logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
    })).resolves.toMatchObject({ ok: true, agentCliLaunchSpec: { resolvedPath: cli } });
  });

  it.each(['profile', 'connected', 'provider'] as const)('admits credentials from the effective %s environment', async (source) => {
    const home = await createTempDir('happier-spawn-effective-auth-', tmpdir());
    try {
      const cli = writeExecutableShimSync({
        dir: home,
        fileName: process.platform === 'win32' ? 'codex.cmd' : 'codex',
        contents: process.platform === 'win32' ? '@echo off\r\nexit /b 1\r\n' : '#!/bin/sh\nexit 1\n',
      });
      const result = await resolveSpawnChildEnvironment({
        pluginRuntimeRegistry: await createPinnedSpawnAgentRegistry(),
        options: { directory: home, backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } },
        profileEnvironmentVariables: source === 'profile' ? { CODEX_API_KEY: 'fixture-key' } : {},
        daemonSpawnHooks: { resolveRuntimePrerequisites: async () => ({ ok: true }) },
        processEnv: { PATH: '', HOME: home, USERPROFILE: home, CODEX_HOME: home, HAPPIER_HOME_DIR: home, HAPPIER_CODEX_PATH: cli, HAPPIER_JS_RUNTIME_PATH: process.execPath },
        ...(source === 'connected' ? { connectedServiceAuth: { env: { CODEX_API_KEY: 'fixture-key' }, cleanupOnFailure: null, cleanupOnExit: null } } : {}),
        ...(source === 'provider' ? { providerEnvironmentOverlay: [{ name: 'CODEX_API_KEY', value: 'fixture-key', source: 'provider' as const }] } : {}),
        logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
      });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.errorMessage);
      expect(result.agentCliLaunchSpec?.resolvedPath).toBe(cli);
      expect(result.extraEnvForChild.CODEX_API_KEY).toBe('fixture-key');
    } finally {
      await removeTempDir(home);
    }
  });

  it('admits a materialized Provider binding without requiring unrelated native login', async () => {
    const home = await createTempDir('happier-spawn-provider-auth-', tmpdir());
    try {
      const cli = writeExecutableShimSync({
        dir: home, fileName: process.platform === 'win32' ? 'codex.cmd' : 'codex',
        contents: process.platform === 'win32'
          ? '@echo off\r\nif "%1"=="--version" (echo 1.2.3 & exit /b 0)\r\nexit /b 1\r\n'
          : '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1.2.3; exit 0; fi\nexit 1\n',
      });
      const connectionId = ProviderConnectionIdSchema.parse('pc_fixture');
      const result = await resolveSpawnChildEnvironment({
        pluginRuntimeRegistry: await createPinnedSpawnAgentRegistry(),
        options: { directory: home, backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } },
        profileEnvironmentVariables: {}, daemonSpawnHooks: null,
        processEnv: { PATH: '', HOME: home, USERPROFILE: home, CODEX_HOME: home, HAPPIER_HOME_DIR: home, HAPPIER_CODEX_PATH: cli, HAPPIER_JS_RUNTIME_PATH: process.execPath },
        providerBindingContext: { v: 1, agentTargetKey: 'codex', connectionId, modelId: 'fixture-model' },
        // The already-authorized Provider materializer is the external boundary.
        // Its real Codex adapter clears native keys and owns a separate transport key.
        materializeProviderBindingAfterHooks: async () => ({
          ok: true,
          providerEnvironmentOverlay: [
            { name: 'CODEX_API_KEY', value: null, source: 'provider' },
            { name: 'OPENAI_API_KEY', value: null, source: 'provider' },
            { name: 'HAPPIER_CODEX_PROVIDER_API_KEY', value: 'fixture-key', source: 'provider' },
          ],
          providerBindingLaunchHandoff: {
            v: 1, materialization: { v: 1, kind: 'spawnEnv' },
            sessionBindingMetadata: {
              v: 1, connectionId, contributionKey: 'plugin.openrouter/openrouter', connectionRevision: 1,
              protocol: 'openai-responses', materialization: 'spawnEnv', adapterBindingKey: 'fixture',
              compatibilityFingerprint: 'fixture-compatibility', bindingSecurityFingerprint: 'fixture-security',
              displaySnapshot: { providerName: 'Fixture', connectionName: 'Fixture', connectionRole: 'named', connectionDisplayNameMode: 'custom' },
            },
          },
        }),
        logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
      });
      expect(result).toMatchObject({ ok: true, extraEnvForChild: { HAPPIER_CODEX_PROVIDER_API_KEY: 'fixture-key' } });
      if (!result.ok) throw new Error(result.errorMessage);
      expect(result.extraEnvForChild).not.toHaveProperty('CODEX_API_KEY');
      expect(result.unsetEnvKeys).toContain('CODEX_API_KEY');
    } finally {
      await removeTempDir(home);
    }
  });
});
