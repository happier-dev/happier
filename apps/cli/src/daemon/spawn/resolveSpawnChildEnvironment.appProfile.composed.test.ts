import { describe, expect, it, onTestFinished } from 'vitest';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { accountSettingsParse, sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { createProfileOperations } from '@happier-dev/protocol/profiles/profileOperations';
import type { ProfileCatalogRecordV1, ProfileCatalogSnapshotV1 } from '@happier-dev/protocol/profiles/profileCatalogV1';
import { projectSessionSpawnFailure } from '@/session/creation/projectSessionSpawnFailure';
import { readProfilesFromAccountSettings } from '@/settings/profiles/readProfilesFromAccountSettings';
import { buildSlimProfileSave } from '../../../../ui/sources/components/profiles/edit/slimProfileDraft';
import { buildPluginProjectionV2 } from '@/plugins/projection/registry/projection/v2';
import { prepareDaemonProviderLaunch } from './prepareDaemonProviderLaunch';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { resolveForegroundProfileSavedSecretEnvironment } from '@/daemon/agentRuntime/resolveForegroundProfileSavedSecretEnvironment';
import { withSavedSecretMaterializer } from '@/settings/secrets/savedSecretCatalog.testkit';
import { spawnTestProcess } from '@/testkit/process/spawn';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createProviderLaunchResourceScope } from '@/providers/lifecycle/resourceScope';
import { projectAdmittedSpawnProfileValues } from './resolveSpawnLaunchProfileDefaults';
import { resolveSpawnChildEnvironment } from './resolveSpawnChildEnvironment';
import { resolveNativeAgentLaunchEnvironment } from '@/agent/runtime/launchEnvironment';
import { buildSpawnChildProcessEnv } from './buildSpawnChildProcessEnv';
import { resolveExplicitSpawnScopedEnvironmentFromProcessEnv } from './spawnExplicitEnvKeysMarker';

describe('starting an Agent with a profile saved in the App', () => {
  it.each([
    { agentId: 'opencode', programKey: 'HAPPIER_OPENCODE_PATH' },
    { agentId: 'pi', programKey: 'HAPPIER_PI_PATH' },
  ])('refuses the selected Preset when its $agentId program file is missing', async ({ agentId, programKey }) => {
    const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: [`happier.agent.${agentId}`] } });
    onTestFinished(async () => await fixture.dispose());
    const profile = LaunchProfileV2Schema.parse({
      v: SESSION_PRESET_BODY_VERSION, id: 'alternate-program', name: 'Alternate program',
      extraEnvironmentVariables: [{ name: programKey, value: join(fixture.happyHomeDir, 'missing-program'), isSecret: false }],
      defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {}, compatibilityByTargetKey: {},
      createdAt: 1, updatedAt: 1,
    });
    const backendTarget = { kind: 'backend', backendId: agentId, sourceKind: 'built_in' } as const;
    const options = { directory: fixture.happyHomeDir, profileId: profile.id, backendTarget };
    const admitted = projectAdmittedSpawnProfileValues(options, undefined, undefined, profile);
    if (!admitted.ok) throw new Error('Preset values were not admitted');
    const installed = writeExecutableShimSync({
      dir: fixture.happyHomeDir, fileName: `${agentId}.cjs`,
      contents: `#!/usr/bin/env node\nconsole.log('${agentId === 'pi' ? '1.9.1' : '2.6.7'}');\n`,
    });
    const basis = {
      happyHomeDir: fixture.happyHomeDir, pluginRuntimeRegistry: fixture.registry,
      resolvedAgentId: agentId, daemonSpawnHooks: null, nativeAccountSettings: {},
      processEnv: { NODE_ENV: 'test', PATH: '', HOME: fixture.happyHomeDir, USERPROFILE: fixture.happyHomeDir,
        PI_CODING_AGENT_DIR: fixture.happyHomeDir,
        [programKey]: installed, HAPPIER_JS_RUNTIME_PATH: process.execPath },
      logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
    };
    const input = {
      ...basis, options, profileEnvironmentVariables: admitted.environment ?? {},
      admittedPresetEnvironment: admitted.admittedEnvironment,
    };
    const refusal = await resolveSpawnChildEnvironment(input);
    expect(refusal.ok).toBe(false);
    if (refusal.ok) throw new Error('Expected the missing Preset program to be refused');
    expect(projectSessionSpawnFailure(refusal)).toMatchObject({
      type: 'error', code: 'spawn_failed', retryable: false,
      launchError: { code: 'profile_launch_unavailable',
        message: "The program path in Preset Alternate program doesn't exist",
        profileRefusal: { profileId: profile.id, reason: 'profile_program_path_missing' } },
    });
    const ordinary = await resolveSpawnChildEnvironment({
      ...basis, options: { directory: options.directory, backendTarget }, profileEnvironmentVariables: {},
    });
    if (!ordinary.ok) throw new Error(`The installed program was refused: ${ordinary.errorCode} ${ordinary.errorMessage}`);
    expect(ordinary.agentCliLaunchSpec?.resolvedPath).toBe(installed);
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
      NODE_ENV: 'test', PATH: '', HOME: fixture.happyHomeDir, USERPROFILE: fixture.happyHomeDir,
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
    const runnerEnvironment = { ...buildSpawnChildProcessEnv({
      processEnv, extraEnv: ready.extraEnvForChild, unsetEnvKeys: ready.unsetEnvKeys,
    }), NODE_ENV: 'test' };
    const explicit = resolveExplicitSpawnScopedEnvironmentFromProcessEnv(runnerEnvironment);
    const nativeEnvironment = resolveNativeAgentLaunchEnvironment({
      processEnv: runnerEnvironment, environmentVariables: explicit?.env, unsetEnvironmentVariables: explicit?.unsetEnvKeys,
    });
    const child = spawnTestProcess(launch.command, launch.args, {
      cwd: fixture.happyHomeDir, env: { ...nativeEnvironment.values, NODE_ENV: 'test' },
    });

    await expect(once(child, 'exit')).resolves.toEqual([0, null]);
    await expect(readFile(launchMarker, 'utf8')).resolves.toBe('started');
  });
});
