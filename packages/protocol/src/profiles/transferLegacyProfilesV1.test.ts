import type { RoleArtifactStoreV1 } from '../prompts/roles/accountRoleActions.js';
import { createAccountRoleActionExecutorV1, createRoleSourceReaderV1 } from '../prompts/roles/accountRoleActions.js';
import { admitAccountWritePolicy } from '../crypto/accountScopedCipher.js';
import { describe, expect, it } from 'vitest';
import { cleanupTransferredProfileSourcesV1, transferLegacyProfilesV1, type LegacyProfileTransferInputV1, type ProfileTransferSourceCleanupInputV1 } from './transferLegacyProfilesV1.js';
import { loadProfileCatalogV1, type ProfileCatalogSnapshotV1 } from './profileCatalogV1.js';
import { prepareLegacyProfileRecordsV1, removeTransferredProfileSourcesV1 } from './read.js';
import { openProfileRecordContentV1 } from './profileRecordV1.js';
import { openProfileTransferContentV1, type ProfileTransferMutationV1, type ProfileTransferRowReadResponseV1 } from './profileTransferV1.js';
import { parseSavedSecretCatalogReferenceV1 } from '../account/settings/savedSecretCatalogV1.js';
import { readHomeStackSkillHeadersV1 } from '../prompts/library/skills/convertStackSkillEntriesV1.js';

import { createProfileOperations } from './profileOperations.js';
import { createProfileActionExecuteV1, parseProfileActionRequestV1, PROFILE_ACTION_OUTPUT_SCHEMAS_V1 } from './profileActionsV1.js';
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

function harness(raw: Readonly<Record<string, unknown>>, mode: 'plain' | 'e2ee' = 'plain') {
  let catalog = inactive();
  const mutations: ProfileTransferMutationV1[] = [];
  const material = mode === 'plain' ? null : { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(9) };
  const roles = new Map<string, NonNullable<Awaited<ReturnType<RoleArtifactStoreV1['read']>>>>();
  const artifactStore = {
    read: async (id: string) => roles.get(id) ?? null,
    create: async ({ artifactId, header, body }: Parameters<RoleArtifactStoreV1['create']>[0]) => {
      if (roles.has(artifactId)) throw Object.assign(new Error('Artifact conflict'), { code: 'conflict' });
      const revision = { headerVersion: 2, bodyVersion: 7 };
      roles.set(artifactId, { artifactId, header, body, revision, ownerAccountId: 'account', access: 'owner' });
      return { artifactId, revision };
    },
  };
  const attachmentConversion: NonNullable<LegacyProfileTransferInputV1['attachmentConversion']> = {
    accountId: 'account', artifactStore,
    readArtifactHeaders: refs => readHomeStackSkillHeadersV1(refs, home => home === 'home', async ids =>
      Promise.allSettled(ids.map(async id => id === 'skill' || id === 'instruction' ? { header: {
        v: 1, kind: 'prompt_bundle.v2', title: 'Bundle',
        bundleSchemaId: id === 'skill' ? 'skills.skill_md_v1' : 'bundle.generic_v1',
      } } : null))),
  };
  const readRoleSources = createRoleSourceReaderV1({ accountId: 'account', artifactStore: { ...artifactStore,
    list: async () => ({ items: [...roles.values()].map(row => ({ ...row, headerVersion: row.revision.headerVersion,
      bodyVersion: row.revision.bodyVersion, updatedAt: 1 })) }),
  } });
  // Persistence/HTTP boundary: execute the real client preparation, codecs and schemas.
  const input: LegacyProfileTransferInputV1 = { source: { raw, version: 12 }, catalog, artifactsById: new Map(), attachmentConversion, providerContributions: [], homeServerId: 'home', mode, material,
    writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
    assertCurrent: () => undefined, randomBytes: length => new Uint8Array(length).fill(3),
    readSavedSecretRevisions: async refs => ({ status: 'ready', resourcesByRef: new Map(refs.flatMap(ref => {
      const parsed = parseSavedSecretCatalogReferenceV1(ref);
      return parsed?.kind === 'shared_resource' ? [[ref, { resourceId: parsed.id, revision: 4 }] as const] : [];
    })) }),
    readArtifactRevisions: async ids => ({ status: 'ready', resourcesByRef: new Map(ids.map(id => [id, { headerVersion: 2, bodyVersion: 7 }])) }),
    mutateTransfer: async mutation => {
      mutations.push(mutation);
      const opened = openProfileTransferContentV1({ mode, material, content: mutation.content });
      if (opened.status !== 'opened') throw new Error('invalid control');
      const revision = mutation.expectedRevision === 'absent' ? 0 : mutation.expectedRevision + 1;
      const records = mutation.operation === 'prepare' ? mutation.imports.map(row => {
        const decoded = openProfileRecordContentV1({ mode, material, content: row.content, expectedId: row.id });
        if (decoded.status !== 'opened') throw new Error('invalid record');
        return { record: decoded.record, revision: row.expectedRevision === 'absent' ? 0 : row.expectedRevision + 1 };
      }) : [];
      catalog = { ...catalog, records: [...catalog.records, ...records], authority: opened.record.phase === 'active' ? 'active' : 'inactive',
        control: { record: opened.record, revision }, controlRevision: revision };
      return { status: 'updated', revision, cursor: revision };
    }, reloadCatalog: async () => catalog };
  return { input, mutations, readRoleSources, attachmentConversion, read: () => catalog };
}

describe('consumed predecessor Profile transfer', () => {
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
    expect(await transferLegacyProfilesV1(h.input)).toMatchObject({ status: 'active' });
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
    const mutations = h.mutations.length;
    expect(await transferLegacyProfilesV1({ ...h.input, catalog: h.read(), source: { raw: cleaned, version: 13 } }))
      .toMatchObject({ status: 'active' });
    expect(h.read().records[0]?.record).toEqual(record);
    expect(h.mutations).toHaveLength(mutations);
  });

  it.each(['plain', 'e2ee'] as const)('moves every Profile when one names a Saved Secret that was deleted in 0.2 (%s)', async mode => {
    const requirement = { name: 'TOKEN', kind: 'secret', required: true };
    const h = harness({ secrets: [], profiles: [{ ...source('broken'), envVarRequirements: [requirement] }, source('first'), source('second')],
      secretBindingsByProfileId: { broken: { TOKEN: 'deleted-in-0.2' }, first: { TOKEN: 'happier:shared-secret:v1:token' } } }, mode);
    expect(await transferLegacyProfilesV1(h.input)).toMatchObject({ status: 'active' });
    // The requirement keeps its name, so the person sees which secret is missing and a start refuses it by name.
    expect(h.read().records.map(({ record }) => [record.id, record.secretBindings])).toEqual([
      ['broken', {}], ['first', { TOKEN: 'happier:shared-secret:v1:token' }], ['second', {}]]);
    expect(h.read().records[0]?.record).toMatchObject({ definition: { profile: { envVarRequirements: [requirement] } } });
  });

  it('keeps Profiles in Settings while the Saved Secret one names is still there to import', async () => {
    const h = harness({ secrets: [{ id: 'not-imported' }], profiles: [source('docs')],
      secretBindingsByProfileId: { docs: { TOKEN: 'not-imported' } } });
    expect(await transferLegacyProfilesV1(h.input)).toEqual({ status: 'pending', reason: 'resources-not-ready' });
    expect(h.mutations).toEqual([]);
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
    expect(await transferLegacyProfilesV1(remote.input)).toEqual({ status: 'pending', reason: 'resources-not-ready' });
    expect(remote.mutations).toEqual([]);
    expect((await remote.readRoleSources()).entries.some(entry => entry.migratedFromV0_2)).toBe(false);

    const local = startTransfer('home');
    expect(await transferLegacyProfilesV1(local.input)).toMatchObject({ status: 'active' });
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
    expect(await transferLegacyProfilesV1(h.input)).toMatchObject({ status: 'active' });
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
    expect(await transferLegacyProfilesV1(h.input)).toMatchObject({ status: 'active' });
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
          const read = PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.read'].parse(outcome.result);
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

  it('keeps the predecessor when the prepared Profile does not reopen with all retained routing', async () => {
    const raw = { profiles: [{ ...source('company'), defaultBackendTargetKey: 'agent:claude',
      defaultPermissionMode: 'read-only', compatibility: { codex: false } }] };
    const h = harness(raw);
    const result = await transferLegacyProfilesV1({ ...h.input, reloadCatalog: async () => {
      const current = h.read();
      if (current.control?.record.phase !== 'prepared') return current;
      return { ...current, records: current.records.map(({ record, revision }) => ({
        revision, record: record.definition.kind === 'legacy' ? {
          ...record, definition: { kind: 'legacy' as const, profile: { ...record.definition.profile, defaultPermissionMode: undefined } },
        } : record,
      })) };
    } });
    expect(result).toMatchObject({ status: 'pending', reason: 'destination-diverged' });
    expect(h.read().authority).toBe('inactive');
    expect(h.mutations.map(mutation => mutation.operation)).toEqual(['prepare']);
  });

  it('converts an already-transferred skill attachment with no legacy Settings left', async () => {
    const stack = [{ id: 'retained-exclusion-id', ref: { kind: 'bundle', artifactId: 'skill' }, enabled: true,
      placement: 'skill_instructions' }];
    const raw = { profiles: [source('old')], promptStacksV1: { v: 1, surfaces: { profilesById: { old: stack } } } };
    const h = harness(raw);
    const predecessor = prepareLegacyProfileRecordsV1(raw).records[0]!;
    const record = predecessor;
    const cleaned = removeTransferredProfileSourcesV1(raw, ['old']);
    expect(cleaned.profiles).toBeUndefined();
    let stored = { record, revision: 1 };
    const transferControl: ProfileTransferRowReadResponseV1 = { status: 'present', revision: 3, content: { t: 'plain', v: {
      v: 1, phase: 'active', sourceSettingsVersion: 12, migratedLogicalRevision: 12,
      inventory: [{ kind: 'account_row', id: 'old', revision: 1 }],
    } } };
    const loaded = await loadProfileCatalogV1({ mode: 'plain', material: null,
      readPage: async () => ({ status: 'listed', rows: [{ id: stored.record.id, revision: stored.revision,
        content: { t: 'plain', v: stored.record } }], complete: true, nextCursor: null, diagnostics: [],
        referenceGuardRevision: stored.revision, transferControl }),
      readReferenceGuard: async () => ({ status: 'ready', revision: stored.revision }),
      readTransfer: async () => transferControl, readSource: async () => cleaned,
      attachmentMigration: { ...h.attachmentConversion,
        writeRecord: async (replacement, expectedRevision) => {
          expect(expectedRevision).toBe(stored.revision);
          stored = { record: replacement, revision: stored.revision + 1 };
          return { status: 'updated', revision: stored.revision };
        } },
    });
    const role = (await h.readRoleSources()).entries.find(entry => entry.migratedFromV0_2);
    expect(role?.role.instructions).toMatchObject([{ id: 'retained-exclusion-id', skillMigrationV1: true }]);
    expect(loaded).toMatchObject({ status: 'ready', source: 'destination', authority: 'active', records: [{ record: { promptStack: [], skillSeeds: [],
      definition: { kind: 'legacy' },
      convertedSetup: {
        capabilitySelection: { skills: { forceIncludeSkillIds: ['skill'] } },
        startsAs: { kind: 'role', roleId: role?.roleId },
      },
    } }] });
  });
  it('retains explicit secret unbinding without requesting a null resource', async () => {
    const h = harness({ profiles: [{ ...source('old'), environmentVariables: [
      { name: 'ANTHROPIC_API_KEY', value: '${TOKEN}', isSecret: true },
    ] }], secretBindingsByProfileId: { old: { TOKEN: 'happier:shared-secret:v1:token' } } });
    const record = prepareLegacyProfileRecordsV1({ profiles: [source('old')] }).records[0]!;
    // The admitted daemon preparation response is the transport boundary; its
    // current Profile schema permits an explicit private NONE override.
    expect(await transferLegacyProfilesV1({ ...h.input, legacySourcePreparation: {
      prepare: async () => ({ status: 'ready', settingsVersion: 12, records: [{ ...record, secretBindings: { TOKEN: null } }] }),
      reloadSource: async () => h.input.source,
    } })).toMatchObject({ status: 'active' });
    expect(h.read().records[0]?.record.secretBindings).toEqual({ TOKEN: null });
    const preparation = h.mutations[0];
    if (preparation?.operation !== 'prepare') throw new Error('missing preparation');
    expect(preparation.imports[0]?.referencedSavedSecretIds).toEqual([]);
    expect(preparation.inventory).toEqual([{ kind: 'account_row', id: 'old', revision: 0 }]);
  });
  it.each(['plain', 'e2ee'] as const)('retains all 257 genuine predecessor records and exact resource proof in %s mode', async mode => {
    // Exact 0.2 Profile producer at clean relevant HEAD 37a6541578749067b49d4579be8c752c9591b8c8.
    const raw = { profiles: Array.from({ length: 257 }, (_, index) => source(`old-${index}`)),
      secretBindingsByProfileId: { 'old-256': { TOKEN: 'happier:shared-secret:v1:last' } }, promptStacksV1: { v: 1, surfaces: { profilesById: {
        'old-256': [{ id: 'prompt', ref: { kind: 'doc', artifactId: 'doc' }, enabled: true, placement: 'system_append' }],
      } } } };
    const h = harness(raw, mode);
    const result = await transferLegacyProfilesV1(h.input);
    expect(result.status).toBe('active');
    expect(h.read().records).toHaveLength(257);
    expect(h.mutations.map(mutation => mutation.operation)).toEqual(['prepare', 'activate']);
    const preparation = h.mutations[0];
    expect(preparation?.operation).toBe('prepare');
    if (preparation?.operation !== 'prepare') throw new Error('missing preparation');
    expect(preparation.imports).toHaveLength(257);
    expect(preparation.expectedRevision).toBe('absent');
    expect(preparation.inventory).toContainEqual({ kind: 'account_row', id: 'old-256', revision: 0 });
    expect(preparation.inventory).toContainEqual({ kind: 'saved_secret', id: 'last', revision: 4 });
    expect(preparation.imports.find(row => row.id === 'old-256')?.savedSecretRevisions)
      .toEqual([{ resourceId: 'last', expectedRevision: 4 }]);
    expect(preparation.inventory).toContainEqual({ kind: 'artifact', id: 'doc', revision: { headerVersion: 2, bodyVersion: 7 } });
    expect(h.read().records[256]?.record.secretBindings).toEqual({ TOKEN: 'happier:shared-secret:v1:last' });
    expect(raw.profiles).toHaveLength(257);
  });

  it('preserves a newer divergent row and a tombstone without importing or activating', async () => {
    for (const deleted of [false, true]) {
      const h = harness({ profiles: [source('old')] });
      const retained = prepareLegacyProfileRecordsV1(h.input.source.raw).records[0]!;
      const catalog = { ...inactive(), records: deleted ? [] : [{ record: { ...retained, enabled: false }, revision: 7 }],
        tombstones: deleted ? [{ id: 'old', revision: 7 }] : [] };
      expect(await transferLegacyProfilesV1({ ...h.input, catalog })).toMatchObject({ status: 'pending', reason: 'destination-diverged' });
      expect(h.mutations).toEqual([]);
    }
  });

  it('resumes identical retained rows at their actual revisions without rewriting them', async () => {
    const h = harness({ profiles: [source('old')] });
    const record = prepareLegacyProfileRecordsV1(h.input.source.raw).records[0]!;
    const result = await transferLegacyProfilesV1({ ...h.input, catalog: { ...inactive(), records: [{ record, revision: 8 }] } });
    expect(result.status).toBe('active');
    const mutation = h.mutations[0];
    expect(mutation?.operation).toBe('prepare');
    if (mutation?.operation !== 'prepare') throw new Error('missing preparation');
    expect(mutation.imports).toEqual([]);
    expect(mutation.inventory).toContainEqual({ kind: 'account_row', id: 'old', revision: 8 });
  });

  it('keeps future profiles and unavailable reference inventories inactive', async () => {
    const future = harness({ profiles: [source('valid'), { v: 99, id: 'future' }] });
    expect(await transferLegacyProfilesV1(future.input)).toMatchObject({ status: 'incomplete' });
    expect(future.mutations).toEqual([]);
    const secret = harness({ profiles: [source('old')], secrets: [{ id: 'locked' }],
      secretBindingsByProfileId: { old: { TOKEN: 'locked' } } });
    expect(await transferLegacyProfilesV1({ ...secret.input, readSavedSecretRevisions: async () => ({ status: 'partial' }) }))
      .toMatchObject({ status: 'pending', reason: 'resources-not-ready' });
    expect(secret.mutations).toEqual([]);
  });

  it('accepts authoritative empty activation after an ambiguous committed response without replaying old source', async () => {
    const h = harness({ profiles: [source('obsolete')] });
    const control = { v: 1 as const, phase: 'active' as const, sourceSettingsVersion: 12, migratedLogicalRevision: 12, inventory: [] };
    const active = { ...inactive(), authority: 'active' as const, control: { record: control, revision: 4 }, controlRevision: 4 };
    let calls = 0;
    const result = await transferLegacyProfilesV1({ ...h.input, mutateTransfer: async () => { calls++; throw new Error('disconnected after commit'); },
      reloadCatalog: async () => active });
    expect(result).toEqual({ status: 'active', control, revision: 4 });
    expect(calls).toBe(1);
    expect(await transferLegacyProfilesV1({ ...h.input, catalog: active, source: { raw: { profiles: 'corrupt' }, version: 19 } }))
      .toEqual({ status: 'active', control, revision: 4 });
    expect(h.mutations).toEqual([]);
  });

  it('refuses a retired Account after preparation before activation', async () => {
    const h = harness({ profiles: [source('old')] });
    const result = transferLegacyProfilesV1({ ...h.input, assertCurrent: () => { if (h.mutations.length) throw new Error('scope-retired'); } });
    await expect(result).rejects.toThrow('scope-retired');
    expect(h.mutations.map(mutation => mutation.operation)).toEqual(['prepare']);
    expect(h.read().authority).toBe('inactive');
  });

  it('transfers an explicitly empty predecessor source and resumes prepared proof without reimporting', async () => {
    const empty = harness({ profiles: [] });
    expect(await transferLegacyProfilesV1(empty.input)).toMatchObject({ status: 'active', control: { inventory: [] } });
    const h = harness({ profiles: [source('old')] });
    const record = prepareLegacyProfileRecordsV1(h.input.source.raw).records[0]!;
    const control = { v: 1 as const, phase: 'prepared' as const, sourceSettingsVersion: 12, migratedLogicalRevision: 3,
      inventory: [{ kind: 'account_row' as const, id: 'old', revision: 8 }] };
    const result = await transferLegacyProfilesV1({ ...h.input, catalog: { ...inactive(), records: [{ record, revision: 8 }],
      control: { record: control, revision: 5 }, controlRevision: 5 } });
    expect(result).toMatchObject({ status: 'active', control: { migratedLogicalRevision: 3 } });
    expect(h.mutations.map(mutation => mutation.operation)).toEqual(['activate']);
    expect(h.mutations[0]?.expectedRevision).toBe(5);
  });

  it('never activates after captured source CAS refusal, missing promoted material, or cancellation', async () => {
    const h = harness({ profiles: [source('old')] });
    let calls = 0;
    expect(await transferLegacyProfilesV1({ ...h.input, mutateTransfer: async () => { calls++; return { status: 'settings-conflict', revision: 13 }; } }))
      .toMatchObject({ status: 'pending', response: { status: 'settings-conflict', revision: 13 } });
    expect(calls).toBe(1);
    const secret = harness({ profiles: [source('old')], secrets: [{ id: 'unpromoted-personal-secret' }],
      secretBindingsByProfileId: { old: { TOKEN: 'unpromoted-personal-secret' } } });
    expect(await transferLegacyProfilesV1(secret.input)).toMatchObject({ status: 'pending', reason: 'resources-not-ready' });
    expect(secret.mutations).toEqual([]);
    const cancelled = new AbortController();
    cancelled.abort();
    expect(await transferLegacyProfilesV1({ ...h.input, signal: cancelled.signal })).toMatchObject({ status: 'pending', reason: 'cancelled' });
    expect(h.mutations).toEqual([]);
  });

  it('activates the new prepared proof when a referenced resource changes without a Settings version change', async () => {
    const h = harness({ profiles: [source('old')], promptStacksV1: { v: 1, surfaces: { profilesById: { old: [
      { id: 'stack', ref: { kind: 'doc', artifactId: 'doc' }, enabled: true, placement: 'system_append' },
    ] } } } });
    const record = prepareLegacyProfileRecordsV1(h.input.source.raw).records[0]!;
    const staleControl = { v: 1 as const, phase: 'prepared' as const, sourceSettingsVersion: 12, migratedLogicalRevision: 3,
      inventory: [{ kind: 'account_row' as const, id: 'old', revision: 8 },
        { kind: 'artifact' as const, id: 'doc', revision: { headerVersion: 1, bodyVersion: 1 } }] };
    const result = await transferLegacyProfilesV1({ ...h.input, catalog: { ...inactive(), records: [{ record, revision: 8 }],
      control: { record: staleControl, revision: 5 }, controlRevision: 5 } });
    expect(result).toMatchObject({ status: 'active', control: { migratedLogicalRevision: 12,
      inventory: expect.arrayContaining([{ kind: 'artifact', id: 'doc', revision: { headerVersion: 2, bodyVersion: 7 } }]) } });
  });

  it('keeps unclassified historical environment inactive while admitting fresh and canonical V2 data without a Machine registry', async () => {
    const legacy = harness({ profiles: [{ ...source('old'), environmentVariables: [{ name: 'DEEPSEEK_AUTH_TOKEN', value: 'private-literal' }] }] });
    expect(await transferLegacyProfilesV1({ ...legacy.input, providerContributions: null }))
      .toMatchObject({ status: 'pending', reason: 'provider-classification-unavailable' });
    expect(legacy.mutations).toEqual([]);
    const publicProfile = harness({ profiles: [source('public')] });
    expect(await transferLegacyProfilesV1({ ...publicProfile.input, providerContributions: null })).toMatchObject({ status: 'active' });
    const fresh = harness({});
    expect(await transferLegacyProfilesV1({ ...fresh.input, providerContributions: null })).toEqual({ status: 'not-required', reason: 'no-predecessor-source' });
    expect(fresh.mutations).toEqual([]);
    const slim = harness({ profiles: [{ v: 2, id: 'slim', name: 'Slim', createdAt: 1, updatedAt: 1 }] });
    expect(await transferLegacyProfilesV1({ ...slim.input, providerContributions: null })).toMatchObject({ status: 'active' });
  });

  it('preserves the Artifact id and its validated revision instead of admitting a newer unread definition', async () => {
    const h = harness({ profiles: [{ artifactId: 'published' }] });
    const artifact = { artifactId: 'published', revision: { headerVersion: 2, bodyVersion: 7 },
      header: { kind: 'launch-profile.v1', profileId: 'shared', name: 'Shared' }, body: JSON.stringify({ kind: 'launch-profile.v1',
        profile: { v: 2, id: 'shared', name: 'Shared', createdAt: 1, updatedAt: 1 }, secretBindings: {} }) };
    const good = await transferLegacyProfilesV1({ ...h.input, artifactsById: new Map([['published', artifact]]) });
    expect(good.status).toBe('active');
    expect(h.read().records[0]?.record).toMatchObject({ id: 'shared', definition: { kind: 'artifact', artifactId: 'published' } });
    const stale = harness({ profiles: [{ artifactId: 'published' }] });
    expect(await transferLegacyProfilesV1({ ...stale.input, artifactsById: new Map([['published', artifact]]),
      readArtifactRevisions: async () => ({ status: 'ready', resourcesByRef: new Map([['published', { headerVersion: 2, bodyVersion: 8 }]]) }) }))
      .toMatchObject({ status: 'pending', reason: 'resources-not-ready' });
    expect(stale.mutations).toEqual([]);
  });

  it('uses accepted Provider credential descriptors before activating an unflagged inline literal', async () => {
    const h = harness({ profiles: [{ ...source('old'), environmentVariables: [{ name: 'DEPLOY_TOKEN', value: 'private-literal' }] }] });
    const result = await transferLegacyProfilesV1({ ...h.input, providerContributions: [{ legacyProfileMigrations: [{
      sourceProfileId: 'old', descriptorRevision: 1, implicitModelAliasReplacements: [],
      credentialBinding: { legacyEnvVarName: 'DEPLOY_TOKEN', credentialSlotId: 'api_key' },
      migratedEnvironmentVariables: [{ name: 'DEPLOY_TOKEN', value: '${DEPLOY_TOKEN}' }], retainedEnvironmentVariables: [],
    }] }] });
    expect(result).toMatchObject({ status: 'incomplete', diagnostics: expect.arrayContaining([
      { profileId: 'old', reason: 'inline-secret-requires-promotion' },
    ]) });
    expect(h.mutations).toEqual([]);
  });

  it('retains qualified foreign prompt refs without reading a colliding local Artifact id', async () => {
    const h = harness({ profiles: [source('old')], promptStacksV1: { v: 1, surfaces: { profilesById: { old: [
      { id: 'foreign', ref: { kind: 'doc', artifactId: 'collision', serverId: 'elsewhere' }, enabled: true, placement: 'system_append' },
      { id: 'local', ref: { kind: 'doc', artifactId: 'same-home', serverId: 'home' }, enabled: true, placement: 'system_append' },
    ] } } } });
    const result = await transferLegacyProfilesV1(h.input);
    const role = (await h.readRoleSources()).entries.find(entry => entry.migratedFromV0_2);
    // U2 moves references to the retained Role and includes that Role in the transfer proof.
    expect(result).toMatchObject({ status: 'active', control: { inventory: [
      { kind: 'account_row', id: 'old', revision: 0 },
      { kind: 'artifact', id: role?.roleId, revision: { headerVersion: 2, bodyVersion: 7 } },
      { kind: 'artifact', id: 'same-home', revision: { headerVersion: 2, bodyVersion: 7 } },
    ] } });
    expect(h.read().records[0]?.record).toMatchObject({ promptStack: [], definition: { kind: 'legacy' },
      convertedSetup: { startsAs: { kind: 'role', roleId: role?.roleId } },
    });
    expect(role?.role.instructions).toMatchObject([
      { id: 'foreign', kind: 'reference', ref: { kind: 'doc', artifactId: 'collision', serverId: 'elsewhere' } },
      { id: 'local', kind: 'reference', ref: { kind: 'doc', artifactId: 'same-home', serverId: 'home' } },
    ]);
  });

  it('uses the incumbent source preparation result only at its exact freshly read Settings version', async () => {
    const raw = { profiles: [{ ...source('old'), environmentVariables: [{ name: 'TOKEN', value: 'private-literal', isSecret: true }] }] };
    const promoted = { profiles: [{ ...source('old'), environmentVariables: [{ name: 'TOKEN', value: '${TOKEN}', isSecret: true }] }],
      secretBindingsByProfileId: { old: { TOKEN: 'happier:shared-secret:v1:last' } } };
    const records = [...prepareLegacyProfileRecordsV1(promoted).records];
    const h = harness(raw);
    const input: LegacyProfileTransferInputV1 = { ...h.input, providerContributions: null, legacySourcePreparation: {
      prepare: async request => request.expectedSettingsVersion === 12 ? { status: 'ready', settingsVersion: 13, records }
        : { status: 'partial', settingsVersion: 13, diagnostics: [{ reason: 'inline-secret-requires-promotion', profileId: 'old' }] },
      reloadSource: async () => ({ raw: promoted, version: 13 }),
    } };
    expect(await transferLegacyProfilesV1(input)).toMatchObject({ status: 'active', control: { sourceSettingsVersion: 13, migratedLogicalRevision: 13 } });
    expect(h.mutations[0]?.sourceSettingsVersion).toBe(13);
    expect(JSON.stringify(h.mutations)).not.toContain('private-literal');
    const changed = harness(raw);
    expect(await transferLegacyProfilesV1({ ...changed.input, providerContributions: null, legacySourcePreparation: {
      prepare: async () => ({ status: 'ready', settingsVersion: 13, records }),
      reloadSource: async () => ({ raw: promoted, version: 14 }),
    } })).toMatchObject({ status: 'pending', reason: 'source-version-conflict' });
    expect(changed.mutations).toEqual([]);
  });
});

describe('active Profile source cleanup', () => {
  function cleanupHarness() {
    const control = { record: { v: 1 as const, phase: 'active' as const, sourceSettingsVersion: 12, migratedLogicalRevision: 12,
      inventory: [{ kind: 'account_row' as const, id: 'old', revision: 0 }] }, revision: 4 };
    let raw: Readonly<Record<string, unknown>> = { profiles: [source('old')], secretBindingsByProfileId: { old: {} },
      profileEnabledById: { old: false, anthropic: false }, favoriteProfiles: ['old'], density: 'compact' };
    let sourceVersion = 19;
    let historyNormalized = false;
    const input: ProfileTransferSourceCleanupInputV1 = { control, assertCurrent: () => undefined,
      reloadCatalog: async () => ({ ...inactive(), authority: 'active', control, controlRevision: 4, tombstones: [{ id: 'old', revision: 8 }] }),
      readSource: async () => ({ raw, version: sourceVersion }),
      replaceSource: async request => {
        if (request.expectedVersion !== sourceVersion || request.expectedProfileTransferRevision !== control.revision) {
          return { status: 'conflict', currentSettingsVersion: sourceVersion };
        }
        raw = request.raw;
        sourceVersion++;
        return { status: 'applied', settingsVersion: sourceVersion };
      }, normalizeHistory: async () => { historyNormalized = true; return { status: 'complete' }; } };
    return { input, read: () => ({ raw, sourceVersion, historyNormalized, control }) };
  }

  it('cleans only transferred source at the current Settings CAS and then normalizes history', async () => {
    const h = cleanupHarness();
    await expect(cleanupTransferredProfileSourcesV1(h.input)).resolves.toEqual({ status: 'complete' });
    expect(h.read()).toMatchObject({ sourceVersion: 20, historyNormalized: true,
      raw: { profileEnabledById: { anthropic: false }, favoriteProfiles: ['old'], density: 'compact' } });
    expect(h.read().raw).not.toHaveProperty('profiles');
    expect(h.read().raw).not.toHaveProperty('secretBindingsByProfileId');
    expect(h.read().control.record.phase).toBe('active');
  });

  it('skips the destination read for an already cleaned source', async () => {
    const h = cleanupHarness();
    let destinationReads = 0;
    await expect(cleanupTransferredProfileSourcesV1({ ...h.input,
      readSource: async () => ({ raw: { density: 'compact' }, version: 19 }),
      reloadCatalog: async () => { destinationReads++; return h.input.reloadCatalog(); },
    })).resolves.toEqual({ status: 'complete' });
    expect(destinationReads).toBe(0);
    expect(h.read()).toMatchObject({ sourceVersion: 19, historyNormalized: false });
  });

  it('keeps predecessor source when the active destination still has retained attachments', async () => {
    const h = cleanupHarness();
    const [record] = prepareLegacyProfileRecordsV1({ profiles: [source('old')],
      promptStacksV1: { v: 1, surfaces: { profilesById: { old: [
        { id: 'style', ref: { kind: 'doc', artifactId: 'style-doc' }, enabled: true, placement: 'system_append' },
      ] } } },
    }).records;
    expect(record?.promptStack).toHaveLength(1);
    await expect(cleanupTransferredProfileSourcesV1({ ...h.input,
      reloadCatalog: async () => {
        const catalog = await h.input.reloadCatalog();
        if (catalog.status !== 'ready') throw new Error('test destination is unavailable');
        return { ...catalog, records: [{ record: record!, revision: 0 }], tombstones: [] };
      },
    })).resolves.toEqual({ status: 'cleanup-pending', reason: 'authority-not-confirmed' });
    expect(h.read()).toMatchObject({ sourceVersion: 19, historyNormalized: false });
  });

  it('never cleans an unconfirmed authority and never rolls active control back after cleanup failures', async () => {
    const inactiveCleanup = cleanupHarness();
    await expect(cleanupTransferredProfileSourcesV1({ ...inactiveCleanup.input, reloadCatalog: async () => inactive() }))
      .resolves.toMatchObject({ status: 'cleanup-pending', reason: 'authority-not-confirmed' });
    expect(inactiveCleanup.read()).toMatchObject({ sourceVersion: 19, historyNormalized: false });
    const conflict = cleanupHarness();
    expect(await cleanupTransferredProfileSourcesV1({ ...conflict.input, replaceSource: async () => ({
      status: 'conflict', currentSettingsVersion: 20,
    }) })).toMatchObject({ status: 'cleanup-pending', reason: 'source-conflict' });
    expect(conflict.read()).toMatchObject({ sourceVersion: 19, historyNormalized: false, control: { record: { phase: 'active' } } });
    const history = cleanupHarness();
    expect(await cleanupTransferredProfileSourcesV1({ ...history.input, normalizeHistory: async () => ({ status: 'cleanup-pending', versions: [2] }) }))
      .toEqual({ status: 'cleanup-pending', reason: 'history-incomplete', versions: [2] });
    expect(history.read()).toMatchObject({ sourceVersion: 20, control: { record: { phase: 'active' } } });
    const retired = cleanupHarness();
    await expect(cleanupTransferredProfileSourcesV1({ ...retired.input, assertCurrent: () => {
      if (retired.read().sourceVersion === 20) throw new Error('scope-retired');
    } })).rejects.toThrow('scope-retired');
    expect(retired.read()).toMatchObject({ sourceVersion: 20, historyNormalized: false, control: { record: { phase: 'active' } } });
  });
});
