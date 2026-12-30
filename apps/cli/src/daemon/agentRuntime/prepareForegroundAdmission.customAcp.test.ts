import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse, AIBackendProfileSchema } from '@happier-dev/protocol';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRecordV1Schema, AcpCatalogRowReadResponseV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowListResponseV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';

import { ProfileRecordV1Schema } from '@happier-dev/protocol/profiles/profileRecordV1';

import * as persistence from '@/persistence';
import { configuration } from '@/configuration';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { commitActiveAcpCatalog, getActiveAccountSettingsSnapshotLifetimeToken, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { AgentRuntimeRunnerBootstrapV1Schema } from '@/agent/runtime/session/process/agentRuntimeRunnerProtocol';
import { projectResolvedAgentBackendTarget } from '@/session/creation/resolveSessionCreationAgentTarget';
import { writeExecutableShim } from '@/testkit/fs/executableShim';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { withdrawActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { projectAdmittedSpawnProfileValues } from '../spawn/resolveSpawnLaunchProfileDefaults';
import { validateSpawnAgentCliLaunch } from '../spawn/resolveSpawnChildEnvironment';
import { withRealForegroundAdmissionFixture } from './foregroundAdmission.testkit';
import { ForegroundAgentRuntimeAdmissionRequestV1Schema } from './foregroundAdmissionContract';

afterEach(() => vi.restoreAllMocks());

describe('Custom ACP foreground instance admission', () => {
  it.each([
    { title: 'retains exact definitions and refuses deleted or mismatched choices', surface: 'selection' },
    { title: 'admits a relative runner in the foreground Session directory', surface: 'foreground', relative: true },
    { title: 'admits a Preset-only runner for spawn', surface: 'spawn' },
    { title: 'prefers the Preset runner for spawn', surface: 'spawn', competing: true },
    { title: 'admits a Preset-only runner in the foreground with a cold plain Account catalog', surface: 'foreground', coldCatalog: true },
    { title: 'prefers the Preset runner in the foreground', surface: 'foreground', competing: true },
  ])('$title', async ({ surface, relative, competing, coldCatalog }) => {
    await withRealForegroundAdmissionFixture({ runtimeOptions: { pluginIds: ['happier.agent.custom-acp'] } }, async fixture => {
      // Persistence is the OS boundary; Account/catalog admission stays real.
      const credentials = { token: 'custom-acp-foreground', encryption: null } as const;
      vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
      const runnerName = process.platform === 'win32' ? 'npx.cmd' : 'npx';
      const runnerDirectory = join(fixture.directory, relative ? 'workspace' : 'preset-bin');
      const hostBin = join(fixture.directory, 'host-bin');
      const writeRunner = async (dir: string) => {
        await mkdir(dir, { recursive: true });
        return await writeExecutableShim({ dir, fileName: runnerName,
          contents: process.platform === 'win32' ? '@exit /b 0\r\n' : '#!/bin/sh\nexit 0\n' });
      };
      const runner = surface === 'selection' ? undefined : await writeRunner(runnerDirectory);
      if (competing) await writeRunner(hostBin);
      const profile = !runner || relative ? undefined : AIBackendProfileSchema.parse({
        id: 'runner-preset', name: 'Runner Preset', environmentVariables: [{ name: 'PATH', value: runnerDirectory }],
      });
      const profileRecord = profile && ProfileRecordV1Schema.parse({
        v: 1, id: profile.id, enabled: true, definition: { kind: 'legacy', profile }, promptStack: [], secretBindings: {},
      });
      const home = fastify();
      let projectCensusObserved = false;
      const definitions = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: ['definition-a', 'definition-b'].map(id => ({
        id, name: id, title: id, launch: { kind: 'command' as const, command: runner ? (relative ? `./${runnerName}` : runnerName) : `command-${id}`, args: [id] }, env: {}, capabilities: {}, createdAt: 1, updatedAt: 1,
      })) });
      let catalogRecord = definitions;
      let catalogRevision = 1;
      // Home's complete census proves this ordinary directory is not an accepted Project.
      home.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 0 }));
      home.get('/v1/account/encryption/currentness', async () => ({
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 0,
      }));
      if (coldCatalog && profileRecord) {
        const transferControl = { status: 'present', revision: 1, content: { t: 'plain', v: {
          v: 1, phase: 'active', sourceSettingsVersion: 1, migratedLogicalRevision: 1, inventory: [],
        } } };
        home.get('/v1/account/entity-rows/profiles/transfer', async () => transferControl);
        home.get('/v1/account/entity-rows/profiles/reference-guard', async () => ({ status: 'ready', revision: 1 }));
        home.get('/v1/account/entity-rows/profiles', async () => ({ status: 'listed', complete: true,
          nextCursor: null, diagnostics: [], referenceGuardRevision: 1, transferControl,
          rows: [{ id: profileRecord.id, revision: 1, content: { t: 'plain', v: profileRecord } }],
        }));
      }
      home.get('/v1/artifacts', async request => {
        expect(request.headers.authorization).toBe(`Bearer ${credentials.token}`);
        return { items: [], hasUnclassified: false, coverage: { status: 'complete', unclassifiedCount: 0 } };
      });
      home.get(ACP_CATALOG_ROWS_ROUTE_V1, async request => {
        expect(request.headers.authorization).toBe(`Bearer ${credentials.token}`);
        return AcpCatalogRowReadResponseV1Schema.parse({ status: 'present', revision: catalogRevision,
          content: { t: 'plain', v: catalogRecord } });
      });
      home.post(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, async request => {
        expect(request.headers.authorization).toBe(`Bearer ${credentials.token}`);
        projectCensusObserved = true;
        return ProjectAccountRowListResponseV1Schema.parse({ status: 'listed', coverage: 'complete', rows: [] });
      });
      await home.ready();
      const restoreAxios = installAxiosFastifyAdapter({ app: home, origin: new URL(configuration.serverUrl).origin });
      try {
        const scopeKey = resolveAccountSettingsScopeKey(credentials);
        const publish = (record = definitions) => setActiveAccountSettingsSnapshot({
          source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 1, loadedAtMs: 1,
          settingsSecretsReadKeys: [], scopeKey,
          ...(profileRecord && !coldCatalog ? { profileCatalog: { status: 'ready' as const, source: 'destination' as const,
            authority: 'active' as const, control: null, controlRevision: 'absent' as const, diagnostics: [],
            referenceGuardRevision: 'absent' as const, records: [{ record: profileRecord, revision: 1 }],
          } } : {}),
          acpCatalog: { status: 'ready', revision: 1, record },
        });
        publish();
        const agent = [...fixture.runtime.registry.contributes.agentDefinitionsById.values()]
          .find(value => value.identity?.pluginId === CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1.pluginId);
        if (!agent) throw new Error('Actual Custom ACP contribution missing');
        const choice = (definitionId: string, describedDefinitionId = definitionId) => {
          const agentTarget = { kind: 'agent' as const, identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId };
          return {
            agentId: agent.id,
            backendTarget: projectResolvedAgentBackendTarget(agentTarget, agent.id),
            agentTarget,
            runtimeDescriptorV1: { v: 1 as const, agentId: agent.id, agent: { definitionId: describedDefinitionId } },
          };
        };
        if (runner) {
          const selected = choice('definition-a');
          vi.stubEnv('PATH', hostBin);
          if (surface === 'spawn') {
            const options = { ...selected, directory: fixture.directory, profileId: profile?.id };
            const preset = projectAdmittedSpawnProfileValues(options, undefined, undefined, profile);
            if (!preset.ok) throw new Error('Preset unavailable');
            await expect(validateSpawnAgentCliLaunch({
              agentId: agent.id, options, processEnv: process.env, profileEnvironmentVariables: preset.environment,
              pluginRuntimeRegistry: fixture.runtime.registry,
            })).resolves.toMatchObject({ ok: true, launchSpec: { resolvedPath: runner,
              configuredAcp: { material: { command: runner } }, args: expect.arrayContaining(['definition-a']),
            } });
          } else {
            const admitted = await fixture.prepare({ ...selected, directory: relative ? runnerDirectory : fixture.directory,
              ...(profile ? { profileId: profile.id, profileRecordRevision: 1, accountSettingsVersion: 1,
                accountSettingsScopeKey: scopeKey } : {}),
            });
            expect(admitted.ok, admitted.ok ? undefined : JSON.stringify(admitted.error)).toBe(true);
            if (!admitted.ok) throw new Error(admitted.error.code);
            const claimed = await admitted.prepared.claim({ canonicalSessionId: 'runner-session', httpPort: 43127,
              foregroundSatisfiedProfileSecretRequirementNames: [] });
            const expectedCommand = relative && process.platform !== 'win32' ? './npx' : runner;
            expect(claimed).toMatchObject({ ok: true,
              invocationContext: { agentCliLaunch: { spec: { resolvedPath: expectedCommand } } },
            });
            expect(claimed).toMatchObject({ invocationContext: { configuredAcpLaunch: {
              definitionId: 'definition-a', material: { command: expectedCommand },
            } } });
            const bootstrap = AgentRuntimeRunnerBootstrapV1Schema.parse(JSON.parse(await readFile(admitted.prepared.authorization.bootstrapFilePath, 'utf8')));
            expect(bootstrap.launch?.configuredAcp?.definitionId).toBe('definition-a');
          }
          return;
        }
        const { machineId: _machineId, ...wireRequest } = fixture.request();
        for (const definition of definitions.definitions) {
          const selected = choice(definition.id);
          const parsed = ForegroundAgentRuntimeAdmissionRequestV1Schema.safeParse({ ...wireRequest, ...selected });
          expect(parsed.success, parsed.success ? undefined : parsed.error.message).toBe(true);
          const admitted = await fixture.prepare(selected);
          expect(admitted.ok, admitted.ok ? undefined : JSON.stringify(admitted.error)).toBe(true);
          if (!admitted.ok) throw new Error(admitted.error.code);
          const bootstrap = AgentRuntimeRunnerBootstrapV1Schema.parse(JSON.parse(await readFile(admitted.prepared.authorization.bootstrapFilePath, 'utf8')));
          expect(bootstrap.launch?.runtimeDescriptorV1).toEqual(selected.runtimeDescriptorV1);
          await admitted.prepared.cleanup();
        }
        expect(projectCensusObserved).toBe(true);
        expect(await fixture.prepare(choice('definition-a', 'definition-b'))).toMatchObject({ ok: false });
        catalogRecord = { v: 1, definitions: [] };
        catalogRevision = 2;
        expect(commitActiveAcpCatalog({
          scopeKey: resolveAccountSettingsScopeKey(credentials),
          lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(),
          catalog: { status: 'ready', revision: catalogRevision, record: catalogRecord },
        })).toBe(true);
        expect(await fixture.prepare(choice('definition-a'))).toMatchObject({ ok: false });
      } finally {
        vi.unstubAllEnvs();
        withdrawActiveProjectAccountRowsSnapshot();
        restoreAxios();
        await home.close();
      }
    });
  });
});
