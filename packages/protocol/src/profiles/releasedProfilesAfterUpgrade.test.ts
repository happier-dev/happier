import type { RoleArtifactStoreV1 } from '../prompts/roles/accountRoleActions.js';
import { createAccountRoleActionExecutorV1, createRoleSourceReaderV1 } from '../prompts/roles/accountRoleActions.js';
import { describe, expect, it } from 'vitest';
import { loadProfileCatalogV1, type ProfileCatalogSnapshotV1 } from './profileCatalogV1.js';
import { prepareLegacyProfileRecordsV1, removeTransferredProfileSourcesV1 } from './read.js';
import type { ProfileRecordV1 } from './profileRecordV1.js';
import { readHomeStackSkillHeadersV1 } from '../prompts/library/skills/convertStackSkillEntriesV1.js';

import { createProfileOperations } from './profileOperations.js';
import { createProfileActionExecuteV1, parseProfileActionRequestV1, ProfileOwnerReadResultV1Schema } from './profileActionsV1.js';
import { openPersonSessionStartV1 } from '../actions/executor/agentStartAdmission.js';
import { projectSessionSpawnStartV1 } from '../sessions/creation/projectSessionSpawnStartV1.js';
import { SessionSpawnNewActionInputV2Schema } from '../sessions/creation/sessionSpawnNewInputV2.js';
import { buildBackendTargetKeyV2 } from '../backends/targets/backendTargetRefV2.js';
import { materializeWorkflowAcceptedSnapshotV1 } from '../workflows/materializeWorkflowAcceptedSnapshotV1.js';
import { DEFAULT_PROVIDER_SETTINGS_V1 } from '../providers/settings/v1.js';
import { confirmLegacyAiLaunchProfileMigrationV1, createLegacyProfileMigrationSourceFingerprintV1,
  LegacyProfileReviewedMappingV1Schema } from '../providers/migrations/legacyProfilesV1.js';

const source = (id: string) => ({ id, name: id, environmentVariables: [{ name: 'TEAM_FLAG', value: '1', isSecret: false }], createdAt: 1, updatedAt: 1 });
const inactive = (): Extract<ProfileCatalogSnapshotV1, { status: 'ready' }> => ({ status: 'ready', authority: 'inactive', control: null,
  controlRevision: 'absent', records: [], tombstones: [], diagnostics: [], referenceGuardRevision: 'absent' });

/** A released Profile as the App's upgrade stores it, then read through the current catalog, which moves its instructions. */
function harness(raw: Readonly<Record<string, unknown>>) {
  let catalog: ProfileCatalogSnapshotV1 = inactive();
  let writes = 0;
  const rows = new Map(prepareLegacyProfileRecordsV1(raw).records.map(record => [record.id, { record, revision: 0 }]));
  const roles = new Map<string, NonNullable<Awaited<ReturnType<RoleArtifactStoreV1['read']>>>>();
  const artifactStore = {
    read: async (id: string) => roles.get(id) ?? null,
    create: async ({ artifactId, header, body }: Parameters<RoleArtifactStoreV1['create']>[0]) => {
      if (!artifactId) throw new Error('Expected the retained Role ID');
      if (roles.has(artifactId)) throw Object.assign(new Error('Artifact conflict'), { code: 'conflict' });
      const revision = { headerVersion: 2, bodyVersion: 7 };
      const acknowledged = { artifactId, header, body, revision, ownerAccountId: 'account', access: 'owner' as const };
      roles.set(artifactId, acknowledged);
      return { artifactId, revision, acknowledged };
    },
  };
  const attachmentMigration: NonNullable<Parameters<typeof loadProfileCatalogV1>[0]['attachmentMigration']> = {
    accountId: 'account', artifactStore,
    readArtifactHeaders: refs => readHomeStackSkillHeadersV1(refs, home => home === 'home', async ids =>
      Promise.allSettled(ids.map(async id => id === 'skill' || id === 'instruction' ? { header: {
        v: 1, kind: 'prompt_bundle.v2', title: 'Bundle',
        bundleSchemaId: id === 'skill' ? 'skills.skill_md_v1' : 'bundle.generic_v1',
      } } : null))),
    writeRecord: async (record: ProfileRecordV1, expectedRevision: number) => {
      writes += 1;
      rows.set(record.id, { record, revision: expectedRevision + 1 });
      return { status: 'updated' as const, revision: expectedRevision + 1 };
    },
  };
  const readRoleSources = createRoleSourceReaderV1({ accountId: 'account', artifactStore: { ...artifactStore,
    list: async () => ({ items: [...roles.values()].map(row => ({ ...row, headerVersion: row.revision.headerVersion,
      bodyVersion: row.revision.bodyVersion, updatedAt: 1 })) }),
  } });
  // Persistence/HTTP boundary: the rows and the Role artifacts; the catalog owner converts and writes.
  const load = async () => {
    catalog = await loadProfileCatalogV1({ mode: 'plain', material: null,
      readPage: async () => ({ status: 'listed', rows: [...rows.values()].map(({ record, revision }) =>
        ({ id: record.id, revision, content: { t: 'plain', v: record } })),
        nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: 1, transferControl: { status: 'absent' } }),
      readReferenceGuard: async () => ({ status: 'ready', revision: 1 }),
      readTransfer: async () => ({ status: 'absent' }), readSource: async () => ({}), attachmentMigration });
    return catalog;
  };
  return { load, readRoleSources, writes: () => writes, read: () => {
    if (catalog.status !== 'ready') throw new Error(`Expected the moved Profile: ${catalog.status}`);
    return catalog;
  } };
}

describe('released Profiles after the upgrade moved them', () => {
  it('keeps the released Profile id and secret binding while moving its instructions to one Role across retries', async () => {
    // Released 0.2 (925f6a19372) stores these entries in Account settings.
    const raw = {
      profiles: [{ ...source('docs'), environmentVariables: [{ name: 'DOCS_TOKEN', value: '${TOKEN}', isSecret: true }] }],
      profileEnabledById: { docs: false },
      secretBindingsByProfileId: { docs: { TOKEN: 'happier:shared-secret:v1:token' } },
      promptStacksV1: { v: 1, surfaces: { profilesById: { docs: [
        { id: 'style', ref: { kind: 'doc', artifactId: 'style-doc' }, enabled: true, placement: 'system_append' },
        { id: 'voice', ref: { kind: 'doc', artifactId: 'voice-doc' }, enabled: true, placement: 'system_append' },
      ] } } },
    };
    const h = harness(raw);
    expect(await h.load()).toMatchObject({ status: 'ready' });
    const record = h.read().records[0]?.record;
    expect(record).toMatchObject({
      id: 'docs', enabled: false, secretBindings: { TOKEN: 'happier:shared-secret:v1:token' },
      definition: { kind: 'legacy' },
      convertedSetup: { startsAs: { kind: 'role', roleId: expect.any(String) } },
    });
    const role = (await h.readRoleSources()).entries.find(entry => entry.migratedFromV0_2);
    expect(record?.convertedSetup).toMatchObject({ startsAs: { roleId: role?.roleId } });
    expect(role?.role.instructions).toMatchObject([
      { id: 'style', scope: 'user_prompt', kind: 'reference', ref: { artifactId: 'style-doc' } },
      { id: 'voice', scope: 'user_prompt', kind: 'reference', ref: { artifactId: 'voice-doc' } },
    ]);
    const cleaned = removeTransferredProfileSourcesV1(raw, ['docs']);
    expect(cleaned.promptStacksV1).not.toHaveProperty('surfaces.profilesById');
    expect(await h.load()).toMatchObject({ status: 'ready' });
    expect(h.read().records[0]?.record).toEqual(record);
    expect(h.writes()).toBe(1);
  });

  it('retains the qualified Home of legacy Skills and refuses an unreadable match before converting the source', async () => {
    const startTransfer = (serverId: string) => harness({
      profiles: [source('docs')],
      promptStacksV1: { v: 1, surfaces: { profilesById: { docs: [
        { id: 'skill-entry', ref: { kind: 'bundle', artifactId: 'skill', serverId }, enabled: true, placement: 'system_append' },
        { id: 'plain-entry', ref: { kind: 'bundle', artifactId: 'instruction', serverId: 'home' }, enabled: true, placement: 'system_append' },
      ] } } },
    });
    const remote = startTransfer('different-home');
    expect(await remote.load()).toMatchObject({ status: 'unavailable' });
    expect(remote.writes()).toBe(0);
    expect((await remote.readRoleSources()).entries.some(entry => entry.migratedFromV0_2)).toBe(false);

    const local = startTransfer('home');
    expect(await local.load()).toMatchObject({ status: 'ready' });
    expect(local.read().records[0]?.record.convertedSetup?.capabilitySelection).toMatchObject({
      skills: { forceIncludeSkillIds: ['skill'] },
    });
    expect((await local.readRoleSources()).entries.find(entry => entry.migratedFromV0_2)?.role.instructions).toMatchObject([
      { id: 'skill-entry', skillMigrationV1: true },
      { id: 'plain-entry', kind: 'reference', ref: { artifactId: 'instruction', serverId: 'home' } },
    ]);
  });

  it('preserves released Provider routing until the reviewed mapping can migrate the transferred row', async () => {
    const sourceProfileId = 'company';
    const environmentVariables = [
      { name: 'ANTHROPIC_BASE_URL', value: 'https://company.example', isSecret: false },
      { name: 'ANTHROPIC_MODEL', value: 'company-model', isSecret: false },
      { name: 'TEAM_FLAG', value: '1', isSecret: false },
    ];
    const raw = { profiles: [{ ...source(sourceProfileId), environmentVariables,
      defaultPermissionMode: 'read-only', defaultModelMode: 'company-model' }],
      promptStacksV1: { v: 1, surfaces: { profilesById: { [sourceProfileId]: [
        { id: 'guidance', ref: { kind: 'doc', artifactId: 'company-guide' }, enabled: true, placement: 'system_append' },
      ] } } } };
    const h = harness(raw);
    expect(await h.load()).toMatchObject({ status: 'ready' });
    const row = h.read().records[0];
    expect(row?.record).toMatchObject({ definition: { kind: 'legacy', profile: {
      environmentVariables, defaultPermissionMode: 'read-only', defaultModelMode: 'company-model',
    } }, convertedSetup: { startsAs: { kind: 'role' } } });
    if (!row || row.record.definition.kind !== 'legacy') throw new Error('Expected the transferred Provider migration source');
    const operations = createProfileOperations({ readCatalog: () => ({ ...h.read(), source: 'destination' }),
      writeRecord: async () => { throw new Error('Unexpected Profile write'); },
      deleteRecord: async () => { throw new Error('Unexpected Profile deletion'); } });
    const read = await createProfileActionExecuteV1({ operations })(
      parseProfileActionRequestV1('launch_profiles.read', { id: sourceProfileId }), { surface: 'cli' });
    expect(read).toMatchObject({ ok: true, result: { status: 'present', profile: { environmentVariables } } });
    const reviewedMapping = LegacyProfileReviewedMappingV1Schema.parse({
      connection: { v: 1, id: 'pc-company', source: { kind: 'custom', template: {
        v: 1, name: 'Company', endpointTemplates: [{ id: 'chat', protocol: 'anthropic',
          baseUrl: 'https://company.example', capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown',
            statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
        catalog: { source: 'manual', manualModelPolicy: 'allowed' },
      } }, role: 'named', displayName: 'Company', displayNameMode: 'custom', revision: 0, createdAt: 20, updatedAt: 20 },
      credentialMoves: [], routingEnvironmentVariableNames: ['ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL'],
      manualModelIds: ['company-model'], selectedModel: { agentTargetKey: 'agent:claude', modelId: 'company-model' },
    });
    const cleanedSettings = removeTransferredProfileSourcesV1(raw, [sourceProfileId]);
    expect(cleanedSettings.profiles).toBeUndefined();
    const migration = { rawSettings: { ...cleanedSettings, profiles: [row.record.definition.profile] }, sourceProfileId, reviewedMapping,
      authoringMemory: { lastUsedProfile: sourceProfileId }, recordContext: { profileRecordIds: [sourceProfileId], records: [row] } };
    const result = confirmLegacyAiLaunchProfileMigrationV1({ ...migration,
      expectedSourceFingerprint: createLegacyProfileMigrationSourceFingerprintV1(migration),
      providerSettings: DEFAULT_PROVIDER_SETTINGS_V1, migratedAt: 20 });
    expect(result).toMatchObject({ ok: true, settings: { profiles: [{ id: sourceProfileId,
      extraEnvironmentVariables: [environmentVariables[2]],
      preferredModelSelection: { ref: { providerConnectionId: 'pc-company', modelId: 'company-model' } },
    }] } });
  });

  it.each(['direct', 'workflow'])('admits a transferred machine-login Preset’s Role and skills on a %s start', async path => {
    const profileId = 'login';
    const raw = { profiles: [{ ...source(profileId), authMode: 'machineLogin', requiresMachineLogin: 'codex',
      defaultPermissionMode: 'read-only', defaultBackendTargetKey: 'agent:codex',
      compatibility: { codex: true, claude: false } }], promptStacksV1: { v: 1, surfaces: { profilesById: { [profileId]: [
        { id: 'guidance', ref: { kind: 'doc', artifactId: 'login-guide' }, enabled: true, placement: 'system_append' },
        { id: 'skill-seed', ref: { kind: 'bundle', artifactId: 'skill' }, enabled: true, placement: 'skill_instructions' },
      ] } } } };
    const h = harness(raw);
    expect(await h.load()).toMatchObject({ status: 'ready' });
    const inventory = await h.readRoleSources();
    const role = inventory.entries.find(entry => entry.migratedFromV0_2);
    if (!role) throw new Error('Expected transfer to retain guidance');
    const expectedRole = { roleId: role.roleId, instructions: expect.arrayContaining([
      expect.objectContaining({ id: 'guidance', kind: 'reference', ref: { kind: 'doc', artifactId: 'login-guide' } }),
    ]) };
    const expectedStart = { permissionMode: 'read-only', capabilitySelection: { skills: { forceIncludeSkillIds: ['skill'] } } };
    const operations = createProfileOperations({ readCatalog: () => ({ ...h.read(), source: 'destination' }),
      writeRecord: async () => { throw new Error('Unexpected Profile write'); },
      deleteRecord: async () => { throw new Error('Unexpected Profile deletion'); } });
    const profileActionExecute = createProfileActionExecuteV1({ operations });
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    if (path === 'direct') {
      const roleActionExecute = createAccountRoleActionExecutorV1({ accountId: 'account', readRoleSources: h.readRoleSources,
        generateId: () => { throw new Error('Unexpected Role creation'); } });
      const opened = await openPersonSessionStartV1({ profileId }, { profileActionExecute, roleActionExecute }, { surface: 'cli' });
      expect(opened).toMatchObject({ ok: true, documents: { role: expectedRole } });
      if (!opened.ok) throw new Error('Expected a direct Session start');
      const routing = { target: agentTarget, key: buildBackendTargetKeyV2(agentTarget) };
      const claude = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
      const fallback = { target: claude, key: buildBackendTargetKeyV2(claude) };
      const facts = { documents: opened.documents, accountTarget: fallback,
        managed: { homeDefaults: { permissionModeByAgentTargetKey: { [routing.key]: 'yolo' as const } } },
        routingFor: (key: string) => key === routing.key ? routing : key === fallback.key ? fallback : undefined };
      const start = projectSessionSpawnStartV1(SessionSpawnNewActionInputV2Schema.parse({ profileId }), facts);
      expect(start).toMatchObject({ ok: true, input: { ...expectedStart, agentTarget, roleId: role.roleId } });
      expect(projectSessionSpawnStartV1(SessionSpawnNewActionInputV2Schema.parse({ profileId, agentTarget: claude }), facts))
        .toMatchObject({ ok: false, refusal: { code: 'target_unavailable' } });
      return;
    }
    const result = await materializeWorkflowAcceptedSnapshotV1({
      definition: { version: 1, defaults: { agentTarget, profileId }, blocks: [
        { kind: 'step', id: 'work', document: { text: 'Work', references: [], attachments: [] } },
      ] },
      context: { source: { kind: 'inline' }, inputs: {}, machineId: 'machine', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine', directory: '/project', checkoutRootPath: '/project' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'user' },
      effects: { resolveTargetAvailability: async () => true,
        readLaunchProfile: async id => {
          const outcome = await profileActionExecute(parseProfileActionRequestV1('launch_profiles.read', { id }), { surface: 'cli' });
          if (!outcome.ok) return null;
          const read = ProfileOwnerReadResultV1Schema.parse(outcome.result);
          return read.status === 'present' ? read.profile : null;
        },
        readRoleSelection: async () => ({ roleSourceInventory: await h.readRoleSources() }),
      },
    });
    expect(result).toMatchObject({ ok: true, snapshot: { materializedLeaves: [{ role: expectedRole, selection: expectedStart }] } });
  });

  it('refuses to start an opened Preset while its released instructions are still pending conversion', async () => {
    const profileId = 'pending-preset';
    const raw = { profiles: [source(profileId)], promptStacksV1: { v: 1, surfaces: { profilesById: {
      [profileId]: [{ id: 'guidance', ref: { kind: 'doc', artifactId: 'company-guide' }, enabled: true, placement: 'system_append' }],
    } } } };
    const predecessor = prepareLegacyProfileRecordsV1(raw).records[0];
    if (!predecessor) throw new Error('Expected the released Preset row');
    const operations = createProfileOperations({ readCatalog: () => ({
      ...inactive(), source: 'destination', authority: 'active', records: [{ record: predecessor, revision: 1 }],
    }),
      writeRecord: async () => { throw new Error('Unexpected Profile write'); },
      deleteRecord: async () => { throw new Error('Unexpected Profile deletion'); } });
    const opened = await openPersonSessionStartV1({ profileId }, {
      profileActionExecute: createProfileActionExecuteV1({ operations }),
    }, { surface: 'cli' });
    expect(opened).toMatchObject({ ok: true, documents: { preset: { promptStack: [{ id: 'guidance' }] } } });
    if (!opened.ok) throw new Error('Expected to open the pending Preset');
    const target = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const routing = { target, key: buildBackendTargetKeyV2(target) };
    expect(projectSessionSpawnStartV1(SessionSpawnNewActionInputV2Schema.parse({ profileId }), {
      documents: opened.documents, managed: {}, routingFor: key => key === routing.key ? routing : undefined,
      accountTarget: routing,
    })).toMatchObject({ ok: false, refusal: { code: 'target_unavailable', reason: 'profile_unavailable' } });
  });
});
