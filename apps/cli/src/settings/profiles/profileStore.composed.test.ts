import { readFileSync } from 'node:fs';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { expect, it } from 'vitest';
import { createActionExecutor, getActionSpec } from '@happier-dev/protocol';
import { ProfileRecordV1Schema, buildProfilePhysicalKey, sealProfileRecordContentV1, PROFILE_RECORDS_ROUTE_V1, PROFILE_RECORD_READ_ROUTE_V1, PROFILE_ROWS_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROFILE_TRANSFER_ROUTE_V1, ProfileTransferMutationV1Schema } from '@happier-dev/protocol/profiles/profileTransferV1';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { createLightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { createAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { accountRoutes } from '../../../../server/sources/app/api/routes/account/accountRoutes';
import { artifactsRoutes } from '../../../../server/sources/app/api/routes/artifacts/artifactsRoutes';
import type { Fastify } from '../../../../server/sources/app/api/types';
import { auth } from '../../../../server/sources/app/auth/auth';
import { db } from '../../../../server/sources/storage/db';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createCliProfileStore } from './profileStore';
import { AIBackendProfileSchema } from '@happier-dev/protocol/profiles/backendProfileSchema';
import { createCliProfileActionExecuteV1 } from '@/session/actions/cliActionDeps/createCliProfileActionDeps';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { CallToolResultSchema } from "@modelcontextprotocol/core";
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { registerHappierMcpBuiltInTools } from '@/mcp/server/registerHappierMcpBuiltInTools';
import { refreshActiveProfileCatalog } from './hydrateProfileCatalog';
import { resolveAccountProfileForSessionStart } from './resolveProfileForAgent';

it.each(['active', 'native'] as const)('opens one addressed %s Profile without reading siblings', async kind => {
  const database = await createLightSqliteHarness({ tempDirPrefix: 'happier-addressed-profile-', initAuth: true, initEncrypt: true });
  const server = createAuthenticatedTestApp({ authentication: 'real' }) as Fastify;
  try {
    const account = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 7,
      settings: JSON.stringify({ t: 'plain', v: { profiles: [] } }) } });
    const credentials = { token: await auth.createToken(account.id, undefined, { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } }), encryption: null };
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${credentials.token}`,
      ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() };
    const requests: string[] = [];
    server.addHook('onRequest', async request => {
      if ([PROFILE_RECORDS_ROUTE_V1, PROFILE_RECORD_READ_ROUTE_V1, PROFILE_ROWS_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1, PROFILE_TRANSFER_ROUTE_V1]
        .some(route => request.url.startsWith(route)) || request.url.startsWith('/v1/artifacts')) requests.push(`${request.method} ${request.url}`);
    });
    accountRoutes(server);
    artifactsRoutes(server);
    const origin = await server.listen({ port: 0, host: '127.0.0.1' });
    const transfer = { v: 1 as const, inventory: [], sourceSettingsVersion: 7, migratedLogicalRevision: 7 };
    const prepare = ProfileTransferMutationV1Schema.parse({ operation: 'prepare', expectedRevision: 'absent',
      sourceSettingsVersion: 7, inventory: [], imports: [], content: { t: 'plain', v: { ...transfer, phase: 'prepared' } } });
    const write = async (url: string, payload: unknown) => {
      const response = await server.inject({ method: 'POST', url, headers, payload: JSON.stringify(payload) });
      expect(response.statusCode, response.body).toBe(200);
      return response.json();
    };
    if (kind === 'active') {
      const prepared = await write(PROFILE_TRANSFER_ROUTE_V1, prepare);
      expect(prepared).toMatchObject({ status: 'updated' });
      const activate = ProfileTransferMutationV1Schema.parse({ operation: 'activate', expectedRevision: prepared.revision,
        sourceSettingsVersion: 7, inventory: [], content: { t: 'plain', v: { ...transfer, phase: 'active' } } });
      expect(await write(PROFILE_TRANSFER_ROUTE_V1, activate)).toMatchObject({ status: 'updated' });
    }
    for (const id of ['wanted', 'other']) {
      const record = ProfileRecordV1Schema.parse({ v: 1, id, enabled: true, secretBindings: {}, promptStack: [],
        definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id, name: id, createdAt: 1, updatedAt: 1,
          capabilitySelection: { skills: { forceIncludeSkillIds: [id] } } } } });
      expect(await write(PROFILE_RECORDS_ROUTE_V1, { id, operation: 'create', expectedRevision: 'absent',
        content: { t: 'plain', v: record }, referencedSavedSecretIds: [] })).toMatchObject({ status: 'updated' });
    }
    await runWithServerHttpBaseUrl(origin, async () => {
      setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
        settingsVersion: 7, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
      const deps = { profileActionExecute: createCliProfileActionExecuteV1({ credentials, serverId: 'profile-home', serverHttpBaseUrl: origin,
        callMachineAction: async () => { throw new Error('Profile lookup must stay at Home'); } }) };
      const target = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
      const targetKey = buildBackendTargetKeyV2(target);
      const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...deps,
        readSessionStartAgentRouting: key => key === targetKey ? { key, target } : undefined,
        sessionSpawnNew: async input => {
          expect(input.admittedInput).toMatchObject({ profileId: 'other',
            capabilitySelection: { skills: { forceIncludeSkillIds: ['other'] } } });
          return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
        },
      });
      const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: 'profile-home' };
      const count = [];
      for (const id of ['wanted', 'other']) {
        requests.length = 0;
        expect(await executor.execute('launch_profiles.read', { id }, context)).toMatchObject({ ok: true, result: {
          status: 'present', profile: { id, capabilitySelection: { skills: { forceIncludeSkillIds: [id] } } },
          location: { kind: 'account_row', revision: 0 },
        } });
        count.push([...requests]);
      }
      requests.length = 0;
      expect(await executor.execute('session.spawn_new', {
        creationKey: 'addressed-preset-start', profileId: 'other', agentTarget: target,
        executionTarget: { serverId: 'profile-home', machineId: 'machine-1' },
        directory: { kind: 'path', path: '/workspace/project' },
        organizationPlacement: { sectionId: null, tagIds: [] },
      }, context)).toMatchObject({ ok: true, result: { type: 'pending' } });
      count.push([...requests]);
      expect(count).toEqual(Array.from({ length: 3 }, () => [`POST ${PROFILE_RECORD_READ_ROUTE_V1}`]));
    });
  } finally {
    resetActiveAccountSettingsSnapshotForTests();
    await server.close(); await database.close();
  }
}, 120_000);

it('reuses the refreshed Profile catalog for a direct launch-profile lookup', async () => {
  const database = await createLightSqliteHarness({ tempDirPrefix: 'happier-profile-catalog-reuse-', initAuth: true, initEncrypt: true });
  const server = createAuthenticatedTestApp({ authentication: 'real' }) as Fastify;
  try {
    const account = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 7 } });
    const credentials = { token: await auth.createToken(account.id, undefined, { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } }), encryption: null };
    const reads: string[] = [];
    server.addHook('onRequest', async request => { reads.push(`${request.method} ${request.url}`); });
    accountRoutes(server);
    artifactsRoutes(server);
    const origin = await server.listen({ port: 0, host: '127.0.0.1' });
    await runWithServerHttpBaseUrl(origin, async () => {
      setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
        settingsVersion: 7, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
      const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
        profileActionExecute: createCliProfileActionExecuteV1({ credentials, serverId: 'profile-home', serverHttpBaseUrl: origin,
          callMachineAction: async () => { throw new Error('Unknown Profile must not reach the Machine'); } }),
      });
      await expect(executor.execute('launch_profiles.read', { id: 'qa-r37g-no-such-profile' }, {
        surface: 'ui', authority: 'present_user', serverId: 'profile-home',
      })).resolves.toMatchObject({ ok: true, result: { status: 'invalid', reason: 'profile-not-found', id: 'qa-r37g-no-such-profile' } });
      expect(reads.filter(path => path === 'GET /v1/account/entity-rows/profiles')).toEqual(['GET /v1/account/entity-rows/profiles']);
    });
  } finally {
    resetActiveAccountSettingsSnapshotForTests();
    await server.close(); await database.close();
  }
}, 120_000);

it.each([
  { id: 'qa-r37g-no-such-profile', message: 'This Preset is no longer available. Choose another Preset.' },
  { id: 'work', refined: 'profile_upgrade_required', message: 'Open the Happier App once to finish the upgrade. Then this Preset works again.' },
])('refuses missing launch Preset $id through real admission and MCP', async ({ id, message, refined }) => {
  const { profiles: releasedProfiles }: { profiles: readonly { id: string; name: string }[] } =
    JSON.parse(readFileSync(new URL(
      '../../../../ui/sources/sync/engine/settings/releasedAccountSettings.v0.2.28.fixture.json', import.meta.url,
    ), 'utf8'));
  const profiles = releasedProfiles.map((profile) => profile.id === 'work' ? { ...profile, name: 'Studio Preset' } : profile);
  const database = await createLightSqliteHarness({ tempDirPrefix: 'happier-profile-admission-', initAuth: true, initEncrypt: true });
  const server = createAuthenticatedTestApp({ authentication: 'real' }) as Fastify;
  try {
    const account = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 7,
      settings: JSON.stringify({ t: 'plain', v: { profiles } }),
    } });
    const credentials = { token: await auth.createToken(account.id, undefined, { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } }), encryption: null };
    const reads: string[] = [];
    let authoringMemoryAvailable = false;
    server.addHook('onRequest', async (request, reply) => {
      reads.push(`${request.method} ${request.url}`);
      // Unrelated remembered builtin evidence is an unavailable HTTP boundary.
      if (!authoringMemoryAvailable && request.url.includes('authoring-memory')) return reply.code(503).send();
    });
    accountRoutes(server);
    artifactsRoutes(server);
    const origin = await server.listen({ port: 0, host: '127.0.0.1' });
    await runWithServerHttpBaseUrl(origin, async () => {
      const settings = { source: 'network' as const, settings: accountSettingsParse({}), rawSettings: { profiles },
        settingsVersion: 7, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) };
      setActiveAccountSettingsSnapshot(settings);
      const diagnostics: { phase: string; elapsedMs?: number }[] = [];
      const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
        profileActionExecute: createCliProfileActionExecuteV1({ credentials, serverId: 'profile-home', serverHttpBaseUrl: origin,
          callMachineAction: async () => { throw new Error('Unknown Profile must not reach the Machine'); } }),
      });
      const bridge = createActionToolExecutorBridge({ surface: 'agent',
        resolveCallerPermissionMode: () => 'default',
        resolveActiveTurnPermissionWitness: () => ({ turnId: 'profile-turn',
          causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } }),
        executor: { execute: (actionId, input, context) => executor.execute(actionId, input, { ...context,
          serverId: 'profile-home', runtimeAccountId: account.id,
          actionCaller: { kind: 'session', sessionId: 'profile-parent', starterDepth: 0, turnDepth: 0 },
          recordActionStartDiagnostic: diagnostic => diagnostics.push(diagnostic),
        }) },
      });
      const tools = new Map<string, (args: unknown, extra?: unknown) => Promise<unknown>>();
      registerHappierMcpBuiltInTools({ registerTool: (name, _metadata, handler) => { tools.set(name, handler); } }, {
        sessionId: 'profile-parent', surface: 'agent', deps: { ...bridge,
          resolveActionOptions: input => bridge.resolveActionOptions(input, 'profile-parent'),
          changeTitle: async () => { throw new Error('Unexpected title mutation'); } },
      });
      const execute = tools.get('action_execute');
      if (!execute) throw new Error('Missing real MCP Action registration');
      const response = CallToolResultSchema.parse(await execute({ actionId: 'session.spawn_new', input: {
        creationKey: 'unknown-profile-child', profileId: id,
        executionTarget: { serverId: 'profile-home', machineId: 'profile-machine' },
        directory: { kind: 'path', path: '/workspace' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      } }));
      const text = response.content.find(block => block.type === 'text');
      if (text?.type !== 'text') throw new Error('Missing MCP result text');
      expect({ isError: response.isError, result: JSON.parse(text.text) }).toEqual({ isError: true,
        result: { errorCode: 'target_unavailable', error: message,
          requestId: expect.any(String), details: { code: 'target_unavailable', reason: 'profile_unavailable',
            ...(refined ? { errorCode: refined } : {}) },
          failureCause: { phase: 'agent_start.preset', errorClass: 'Error', errorCode: 'target_unavailable',
            httpStatus: null, diagnostic: { reason: 'profile_unavailable' }, ...(refined ? { nativeErrorReason: refined } : {}) } } });
      expect(ActionExecuteFailureSchema.safeParse({ ok: false, ...JSON.parse(text.text) }).success).toBe(true);
      expect(reads.some(path => path.includes('/entity-rows/profiles'))).toBe(true);
      expect(reads.filter(path => path.includes('authoring-memory'))).toEqual([]);
      expect(diagnostics.filter(item => item.phase === 'agent_start_context' && item.elapsedMs !== undefined)).toEqual([]);
      expect(await db.session.count({ where: { accountId: account.id } })).toBe(0);
      const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: 'profile-home' };
      expect(await executor.execute('launch_profiles.read', { id: 'qa-r37g-no-such-profile' }, context))
        .toMatchObject({ ok: true, result: { status: 'invalid', reason: 'profile-not-found', id: 'qa-r37g-no-such-profile' } });
      expect(reads.filter(path => path.includes('authoring-memory'))).toEqual([]);
      // Real builtins still require remembered visibility; its failure must not
      // be misreported as evidence that the builtin does not exist.
      await expect(executor.execute('launch_profiles.read', { id: 'azure-openai' }, context))
        .resolves.toMatchObject({ ok: false, errorCode: 'action_failed' });
      expect(reads.some(path => path.includes('authoring-memory'))).toBe(true);
      authoringMemoryAvailable = true;
      const selection = resolveAccountProfileForSessionStart({
        credentials, query: id, accountSettingsContext: { ...settings, whenRefreshed: null },
      });
      if (id === 'work') {
        await expect(selection).rejects.toMatchObject({
          message, code: 'target_unavailable', details: { reason: 'profile_unavailable' },
        });
        await expect(resolveAccountProfileForSessionStart({
          credentials, query: '  sTuDiO PrEsEt  ', accountSettingsContext: { ...settings, whenRefreshed: null },
        })).rejects.toMatchObject({
          message, code: 'target_unavailable', details: { reason: 'profile_unavailable' },
        });
      } else {
        await expect(selection).rejects.toMatchObject({ code: 'invalid_arguments', message: expect.stringContaining(id) });
      }
    });
  } finally {
    resetActiveAccountSettingsSnapshotForTests();
    await server.close(); await database.close();
  }
}, 120_000);

it('saves a retained 0.2-shaped Profile and deletes it through the real Action binding, HTTP catalog and SQLite tombstone', async () => {
  const database = await createLightSqliteHarness({ tempDirPrefix: 'happier-profile-actions-', initAuth: true, initEncrypt: true });
  const server = createAuthenticatedTestApp({ authentication: 'real' }) as Fastify;
  try {
    const account = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 7 } });
    const credentials = { token: await auth.createToken(account.id, undefined, { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } }), encryption: null };
    // The unversioned definition is the predecessor AIBackendProfile writer's shape
    // (../0.2 packages/protocol/src/profiles/backendProfileSchema.ts); its row is current custody.
    const record = ProfileRecordV1Schema.parse({ v: 1, id: 'legacy-review', enabled: true, secretBindings: { MASKED: null },
      definition: { kind: 'legacy', profile: AIBackendProfileSchema.parse({ id: 'legacy-review', name: 'Frontend review',
        environmentVariables: [], compatibility: { claude: true }, createdAt: 1, updatedAt: 1 }) }, skillSeeds: ['kept-seed'],
      promptStack: [
        { id: 'consumed', enabled: true, skillMigrationV1: true, placement: 'skill_instructions', ref: { kind: 'bundle', artifactId: 'missing-consumed' } },
        { id: 'disabled', enabled: false, placement: 'skill_instructions', ref: { kind: 'bundle', artifactId: 'missing-disabled' } },
      ] });
    const key = buildProfilePhysicalKey(record.id);
    await db.userKVStore.create({ data: { accountId: account.id, key, version: 1,
      value: new TextEncoder().encode(JSON.stringify(sealProfileRecordContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'plain' }), mode: 'plain', material: null, record }))) } });
    const memoryRequests: string[] = [];
    const settingsRequests: string[] = [];
    server.addHook('onRequest', async request => {
      if (request.url.includes('/authoring-memory/lastUsedProfile')) memoryRequests.push(request.method);
      if (request.url.includes('/account/settings')) settingsRequests.push(request.method);
    });
    accountRoutes(server);
    artifactsRoutes(server);
    const origin = await server.listen({ port: 0, host: '127.0.0.1' });
    await runWithServerHttpBaseUrl(origin, async () => {
      setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
        settingsVersion: 7, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
      const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
        profileActionExecute: createCliProfileActionExecuteV1({ credentials, serverId: 'profile-home', serverHttpBaseUrl: origin,
          callMachineAction: async () => { throw new Error('Unexpected Machine boundary'); } }),
      });
      const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: 'profile-home' };
      const read = await executor.execute('launch_profiles.read', { id: record.id }, context);
      expect(read.ok, JSON.stringify(read)).toBe(true);
      const opened = getActionSpec('launch_profiles.read').outputSchema.parse(read.ok ? read.result : undefined);
      if (opened.status !== 'present' || !('revision' in opened)) throw new Error('Expected the captured legacy row');
      // The first catalog read moved the retained attachments into converted setup: one write.
      expect(opened.revision).toBe(2);
      const saved = await executor.execute('launch_profiles.save', { id: record.id, expectedRevision: opened.revision,
        profile: { ...opened.profile, name: 'Frontend review saved', updatedAt: 2 } }, context);
      expect(saved).toMatchObject({ ok: true, result: { status: 'updated', id: record.id, revision: 3 } });
      expect(getActionSpec('launch_profiles.save').outputSchema.safeParse(saved.ok ? saved.result : undefined).success).toBe(true);
      const store = createCliProfileStore({ credentials });
      expect(await store.readProfileCatalog({ migrateSkills: true })).toMatchObject({ status: 'ready', records: [{ revision: 3,
        record: { skillSeeds: [], promptStack: [], secretBindings: record.secretBindings,
          convertedSetup: { startsAs: { kind: 'role' }, capabilitySelection: { skills: { forceIncludeSkillIds: record.skillSeeds } } },
          definition: { kind: 'legacy', profile: { name: 'Frontend review saved' } } } }] });
      const { createAuthoringMemoryClient } = await import('@/settings/authoringMemory/createAuthoringMemoryClient');
      const memory = await createAuthoringMemoryClient({ credentials });
      expect(await memory.mutate('lastUsedProfile', 'absent', { value: 42 }))
        .toMatchObject({ status: 'updated' });
      memoryRequests.length = 0;
      settingsRequests.length = 0;
      expect(await executor.execute('launch_profiles.select', { id: null }, context))
        .toMatchObject({ ok: false, errorCode: 'action_failed' });
      expect(memoryRequests).toEqual(['GET']);
      expect(settingsRequests).toEqual([]);
      const invalidRow = await memory.read('lastUsedProfile');
      if (invalidRow.status !== 'present') throw new Error('Expected the invalid current row to remain unchanged');
      expect(await memory.open('lastUsedProfile', invalidRow.content)).toBe(42);
      await memory.mutate('lastUsedProfile', invalidRow.revision, { value: null });
      memoryRequests.length = 0;
      settingsRequests.length = 0;
      // R-NO-INTERMEDIATE: selection uses current memory directly, without a Settings import.
      expect(await executor.execute('launch_profiles.select', { id: null }, context))
        .toMatchObject({ ok: true, result: { status: 'selected', id: null } });
      expect(memoryRequests).toEqual(['GET', 'POST']);
      expect(settingsRequests).toEqual([]);
      memoryRequests.length = 0;
      settingsRequests.length = 0;
      const removed = await executor.execute('launch_profiles.delete', { id: record.id, expectedRevision: 3 }, {
        ...context, presentUserConfirmation: { actionId: 'launch_profiles.delete' },
      });
      expect(memoryRequests).toEqual(['GET']);
      // Catalog preference reads are distinct; deleting a Profile never retires Settings memory.
      expect(settingsRequests).not.toContain('POST');
      expect(removed).toMatchObject({ ok: true, result: { status: 'updated', id: record.id, revision: 4 } });
      expect(getActionSpec('launch_profiles.delete').outputSchema.safeParse(removed.ok ? removed.result : undefined).success).toBe(true);
      for (let pass = 0; pass < 2; pass++) expect(await store.readProfileCatalog({ migrateSkills: true })).toMatchObject({
        status: 'ready', records: [], tombstones: [{ id: record.id, revision: 4 }],
      });
      const row = await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key } } });
      expect(row).toMatchObject({ version: 4, value: null });
      expect(await executor.execute('launch_profiles.save', { id: record.id, expectedRevision: 3,
        profile: opened.profile }, context)).toMatchObject({ ok: true, result: { status: 'conflict' } });
      expect((await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key } } })).value).toBeNull();
    });
  } finally {
    resetActiveAccountSettingsSnapshotForTests();
    await server.close(); await database.close();
  }
}, 120_000);

it('explains how to create a Preset without storing a literal secret', async () => {
  const database = await createLightSqliteHarness({ tempDirPrefix: 'happier-preset-secret-', initAuth: true, initEncrypt: true });
  const server = createAuthenticatedTestApp({ authentication: 'real' }) as Fastify;
  try {
    const account = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 7 } });
    const credentials = { token: await auth.createToken(account.id, undefined, { kind: 'account', authority: 'present_user',
      signIn: { none: 'readiness' } }), encryption: null };
    accountRoutes(server);
    artifactsRoutes(server);
    const origin = await server.listen({ port: 0, host: '127.0.0.1' });
    await runWithServerHttpBaseUrl(origin, async () => {
      setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
        settingsVersion: 7, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
      const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
        profileActionExecute: createCliProfileActionExecuteV1({ credentials, serverId: 'profile-home', serverHttpBaseUrl: origin,
          callMachineAction: async () => { throw new Error('Unexpected Machine boundary'); } }),
      });
      const result = await executor.execute('launch_profiles.create', { expectedRevision: 'absent',
        profile: { v: SESSION_PRESET_BODY_VERSION, id: 'secret-preset', name: 'Release setup', createdAt: 1, updatedAt: 1,
          extraEnvironmentVariables: [{ name: 'DEPLOY_TOKEN', value: 'sample-only', isSecret: true }] },
      }, { surface: 'ui', authority: 'present_user', serverId: 'profile-home' });
      expect(result).toMatchObject({ ok: false, errorCode: 'profile-secret-promotion-required',
        error: expect.stringMatching(/Saved Secret.*secret requirement/i) });
    });
  } finally {
    resetActiveAccountSettingsSnapshotForTests();
    await server.close(); await database.close();
  }
}, 120_000);

it('saves and deletes a Team Preset through the CLI-hosted Actions and Home artifact routes', async () => {
  const database = await createLightSqliteHarness({ tempDirPrefix: 'happier-team-preset-', initAuth: true, initEncrypt: true });
  const server = createAuthenticatedTestApp({ authentication: 'real' }) as Fastify;
  try {
    const account = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 7 } });
    const credentials = { token: await auth.createToken(account.id, undefined, { kind: 'account', authority: 'present_user',
      signIn: { none: 'readiness' } }), encryption: null };
    const team = await db.team.create({ data: { id: 'release-team', name: 'Release Team' } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: 'owner' } });
    accountRoutes(server);
    artifactsRoutes(server);
    const origin = await server.listen({ port: 0, host: '127.0.0.1' });
    await runWithServerHttpBaseUrl(origin, async () => {
      setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
        settingsVersion: 7, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
      const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
        profileActionExecute: createCliProfileActionExecuteV1({ credentials, serverId: 'profile-home', serverHttpBaseUrl: origin,
          callMachineAction: async () => { throw new Error('Unexpected Machine boundary'); } }),
      });
      const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: 'profile-home' };
      const profile = { v: SESSION_PRESET_BODY_VERSION, id: 'team-preset', name: 'Release setup', createdAt: 1, updatedAt: 1 };
      const created = await executor.execute('launch_profiles.create', { profile, expectedRevision: 'absent',
        owner: { kind: 'team', teamId: team.id } }, context);
      expect(created.ok, JSON.stringify(created)).toBe(true);
      const opened = await executor.execute('launch_profiles.read', { id: profile.id }, context);
      expect(opened.ok, JSON.stringify(opened)).toBe(true);
      const reviewed = getActionSpec('launch_profiles.read').outputSchema.parse(opened.ok ? opened.result : undefined);
      if (reviewed.status !== 'present' || reviewed.location.kind !== 'artifact' || 'revision' in reviewed) {
        throw new Error('Expected only the Team artifact');
      }
      const { artifactId, headerVersion, bodyVersion } = reviewed.location;
      const saved = await executor.execute('launch_profiles.save', { id: profile.id, expectedRevision: 'absent',
        expectedArtifactRevision: { headerVersion, bodyVersion },
        profile: { ...reviewed.profile, artifactId, updatedAt: 2,
          envVarRequirements: [{ name: 'DEPLOY_TOKEN', kind: 'secret', required: true }] },
      }, context);
      expect(saved.ok, JSON.stringify(saved)).toBe(true);
      const result = getActionSpec('launch_profiles.save').outputSchema.parse(saved.ok ? saved.result : undefined);
      if (result.status !== 'updated' || !('location' in result)) throw new Error(JSON.stringify(result));
      const deleteContext = { ...context, presentUserConfirmation: { actionId: 'launch_profiles.delete' as const } };
      expect(await executor.execute('launch_profiles.delete', { id: profile.id, artifactId,
        expectedArtifactRevision: { headerVersion, bodyVersion } }, deleteContext))
        .toMatchObject({ ok: true, result: { status: 'conflict' } });
      expect(await executor.execute('launch_profiles.delete', { id: profile.id, artifactId,
        expectedArtifactRevision: { headerVersion: result.location.headerVersion, bodyVersion: result.location.bodyVersion } }, deleteContext))
        .toEqual({ ok: true, result: { status: 'updated', id: profile.id, location: { kind: 'artifact', artifactId } } });
      expect(await executor.execute('launch_profiles.read', { id: profile.id }, context))
        .toMatchObject({ ok: true, result: { status: 'invalid', reason: 'profile-not-found' } });
    });
  } finally {
    resetActiveAccountSettingsSnapshotForTests();
    await server.close(); await database.close();
  }
}, 120_000);

it('converts disabled unavailable Profile custody into its Role once through real authenticated HTTP and SQLite without reading the missing artifact', async () => {
  const database = await createLightSqliteHarness({ tempDirPrefix: 'happier-b1fix-c-profile-', initAuth: true, initEncrypt: true });
  const server = createAuthenticatedTestApp({ authentication: 'real' }) as Fastify;
  try {
    const account = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 7 } });
    const credentials = { token: await auth.createToken(account.id, undefined, { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } }), encryption: null };
    const record = ProfileRecordV1Schema.parse({ v: 1, id: 'retained-profile', enabled: true, secretBindings: {},
      definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: 'retained-profile', name: 'Retained', createdAt: 1, updatedAt: 1 } },
      promptStack: [{ id: 'disabled', enabled: false, placement: 'skill_instructions', ref: { kind: 'bundle', artifactId: 'missing' } }] });
    const key = buildProfilePhysicalKey(record.id);
    const encode = (value: typeof record) => new TextEncoder().encode(JSON.stringify(sealProfileRecordContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'plain' }), mode: 'plain', material: null, record: value })));
    await db.userKVStore.create({ data: { accountId: account.id, key, version: 1, value: encode(record) } });
    let missingReads = 0; let mutations = 0;
    server.addHook('preHandler', async request => {
      if (request.url === '/v1/artifacts/missing'
        || request.url.startsWith('/v1/artifacts/read') && JSON.stringify(request.body ?? null).includes('"missing"')) missingReads++;
      if (request.method === 'POST' && request.url.startsWith('/v1/account/entity-rows/profiles')) mutations++;
    });
    accountRoutes(server);
    artifactsRoutes(server);
    const origin = await server.listen({ port: 0, host: '127.0.0.1' });
    await runWithServerHttpBaseUrl(origin, async () => {
      setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
        settingsVersion: 7, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
      const store = createCliProfileStore({ credentials });
      const converted = { status: 'ready', records: [{ revision: 2, record: { skillSeeds: [], promptStack: [],
        definition: { kind: 'inline', profile: { startsAs: { kind: 'role' } } } } }] };
      expect(await store.readProfileCatalog({ migrateSkills: true })).toMatchObject(converted);
      expect(missingReads).toBe(0); expect(mutations).toBe(1);
      // The conversion is one write: a later read leaves the row alone.
      expect(await store.readProfileCatalog({ migrateSkills: true })).toMatchObject(converted);
      expect(missingReads).toBe(0); expect(mutations).toBe(1);
      expect((await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key } } })).version).toBe(2);
      // Retained data becomes decision-material only when the entry is enabled.
      const enabled = ProfileRecordV1Schema.parse({ ...record, promptStack: record.promptStack.map(entry => ({ ...entry, enabled: true })) });
      await db.userKVStore.update({ where: { accountId_key: { accountId: account.id, key } }, data: { value: encode(enabled), version: 3 } });
      expect(await store.readProfileCatalog({ migrateSkills: true })).toEqual({ status: 'unavailable', reason: 'invalid-stored-content' });
      expect(missingReads).toBe(1); expect(mutations).toBe(1);
    });
  } finally {
    resetActiveAccountSettingsSnapshotForTests();
    await server.close(); await database.close();
  }
}, 120_000);

const releasedProfile = (id: string, name: string, environmentVariables: readonly unknown[], envVarRequirements: readonly unknown[]) => ({
  id, name, environmentVariables, envVarRequirements, defaultPermissionModeByTargetKey: { 'agent:claude': 'default' },
  defaultPermissionModeByAgent: {}, defaultPersistenceModeByTargetKey: {}, defaultPersistenceModeByAgent: {},
  compatibilityByTargetKey: { 'agent:claude': true, 'agent:codex': false, 'agent:gemini': false },
  defaultBackendTargetKey: 'agent:claude', compatibility: {}, isBuiltIn: false, createdAt: 1, updatedAt: 1, version: '1.0.0',
});

it('waits for App conversion of released Profile settings and reads only the resulting rows', async () => {
  const profile = releasedProfile('review', 'Review', [], []);
  const settings = { profiles: [profile] };
  const database = await createLightSqliteHarness({ tempDirPrefix: 'happier-profile-upgrade-reader-', initAuth: true, initEncrypt: true });
  const server = createAuthenticatedTestApp({ authentication: 'real' }) as Fastify;
  try {
    const account = await db.account.create({ data: { encryptionMode: 'plain', settingsVersion: 7,
      settings: JSON.stringify({ t: 'plain', v: settings }) } });
    const token = await auth.createToken(account.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
    const credentials = { token, encryption: null };
    accountRoutes(server);
    const origin = await server.listen({ port: 0, host: '127.0.0.1' });
    await runWithServerHttpBaseUrl(origin, async () => {
      setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse(settings), rawSettings: settings,
        settingsVersion: 7, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
      expect(await refreshActiveProfileCatalog({ credentials })).toMatchObject({ status: 'ready', source: 'destination', records: [] });
      expect((await db.account.findUniqueOrThrow({ where: { id: account.id } })).settingsVersion).toBe(7);
      const response = await server.inject({ method: 'POST', url: '/v1/account/saved-secrets/resources/promote',
        headers: { authorization: `Bearer ${token}` }, payload: { operation: 'settings-upgrade', expectedSettingsVersion: 7,
          nextSettings: { t: 'plain', v: {} }, savedSecrets: [], expectedProfileReferenceGuardRevision: 'absent',
          profileMutations: [{ id: 'review', operation: 'import', expectedRevision: 'absent', artifactRevision: null,
            referencedSavedSecretIds: [], savedSecretRevisions: [], content: sealProfileRecordContentV1({ mode: 'plain', material: null,
              writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
              record: ProfileRecordV1Schema.parse({ v: 1, id: 'review', enabled: true, promptStack: [], secretBindings: {},
                definition: { kind: 'legacy', profile: AIBackendProfileSchema.parse(profile) } }) }) }],
        } });
      expect(response.statusCode, response.body).toBe(200);
      expect(await refreshActiveProfileCatalog({ credentials })).toMatchObject({ status: 'ready', source: 'destination',
        records: [{ record: { id: 'review' } }] });
    });
  } finally {
    resetActiveAccountSettingsSnapshotForTests();
    await server.close(); await database.close();
  }
}, 120_000);
