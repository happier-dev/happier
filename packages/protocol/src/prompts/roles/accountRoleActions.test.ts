import { roleInstructionsFromTextV1 } from './roleInstructionsV1.js';
import { describe, expect, it } from 'vitest';
import { ActionsSettingsV1Schema } from '../../actions/actionSettings.js';
import { createActionExecutor, type ActionExecutorDeps } from '../../actions/actionExecutor.js';
import { openStartRoleV1 } from '../../actions/executor/agentStartAdmission.js';
import { prepareAccountRoleArtifactDeletionV1, createAccountRoleActionExecutorV1, createRoleSourceReaderV1, projectAccountRoleActionRefusalV1, RoleActionRefusalV1, type RoleArtifactStoreV1 } from './accountRoleActions.js';
import { BUILT_IN_ROLES_V1 } from './builtInRolesV1.js';
import { RoleActionOutputSchemasV1 } from './roleActionsV1.js';
import type { ActionExecutorContext } from '../../actions/executor/types.js';
import { applyRoleOverrideMutationV1, StoredRoleOverrideCatalogV1Schema, type AccountRoleOverridesReadV1, type RoleOverrideCatalogV1, type RoleOverrideMutationV1 } from './roleOverrideRecordV1.js';
import { readLegacyRoleInventoryV1 } from '../../account/settings/rolesV1Migration.js';

it('preserves the context reason carried by a Role mutation refusal', () => {
  const details = { code: 'target_unavailable', reason: 'caller_depth_unavailable' };
  expect(projectAccountRoleActionRefusalV1(new RoleActionRefusalV1('target_unavailable', details)))
    .toEqual({ ok: false, errorCode: 'target_unavailable', error: 'target_unavailable', details });
});

function createHarness(readError?: Error, guidanceSource?: Readonly<Record<string, unknown>> | Error | (() => Readonly<Record<string, unknown>>), storedArtifactId = 'user-role', retainedArtifactId?: string, settingsMutationError?: Error) {
  const record = (artifactId: string) => ({ artifactId, header: { kind: 'role.v1' }, body: JSON.stringify(BUILT_IN_ROLES_V1.builder),
    revision: { headerVersion: 1, bodyVersion: 1 }, ownerAccountId: 'account', access: 'owner' as const });
  const stored = record(storedArtifactId);
  const rows = new Map([[storedArtifactId, stored]]);
  if (retainedArtifactId) rows.set(retainedArtifactId, record(retainedArtifactId));
  let settingsWrites = 0;
  let writtenSettings: Readonly<Record<string, unknown>> | undefined;
  const readSettings = () => {
    if (guidanceSource instanceof Error) throw guidanceSource;
    return writtenSettings ?? (typeof guidanceSource === 'function' ? guidanceSource() : guidanceSource ?? { rolesV1: { overrides: {} } });
  };
  // Artifact/settings persistence is the system boundary; Role decisions and
  // the public Action admission/failure projection remain real.
  const artifactStore: RoleArtifactStoreV1 = {
    list: async () => ({ items: [...rows.values()].map(row => ({ ...row, headerVersion: row.revision.headerVersion,
      bodyVersion: row.revision.bodyVersion, updatedAt: 1 })) }),
    read: async (artifactId) => {
      if (readError) throw readError;
      return rows.get(artifactId) ?? null;
    },
    create: async () => { throw new Error('Unexpected create'); },
    update: async (input) => {
      const current = rows.get(input.artifactId);
      if (!current || input.expectedRevision.headerVersion !== current.revision.headerVersion || input.expectedRevision.bodyVersion !== current.revision.bodyVersion) {
        return { ok: false, errorCode: 'version_mismatch', error: 'artifact_version_mismatch' };
      }
      current.body = input.body;
      current.revision = { headerVersion: current.revision.headerVersion + 1, bodyVersion: current.revision.bodyVersion + 1 };
      return { ok: true, revision: current.revision };
    },
    delete: async (artifactId, options) => {
      const current = rows.get(artifactId);
      if (!current || options?.expectedRevision?.headerVersion !== current.revision.headerVersion || options.expectedRevision.bodyVersion !== current.revision.bodyVersion) {
        return { ok: false, errorCode: 'version_mismatch', error: 'artifact_version_mismatch' };
      }
      rows.delete(artifactId);
      return { ok: true };
    },
  };
  const roleActionExecute = createAccountRoleActionExecutorV1({
    accountId: 'account', artifactStore, generateId: () => 'generated-role',
    readRawAccountSettings: async () => readSettings(),
    mutateRawAccountSettings: async mutate => {
      if (settingsMutationError) throw settingsMutationError;
      writtenSettings = await mutate(readSettings()); settingsWrites++;
    },
    mutateAccountRoleOverrides: async () => {},
  });
  const unusedHostBoundary = async () => { throw new Error('Unexpected non-Role host boundary'); };
  const deps = {
    roleActionExecute,
    readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1,
      approvalWaivedSurfaces: { 'roles.delete': ['ui'] } }),
    executionRunStart: unusedHostBoundary,
    executionRunList: unusedHostBoundary,
    executionRunGet: unusedHostBoundary,
    detachedExecutionRunSend: unusedHostBoundary,
    executionRunStop: unusedHostBoundary,
    executionRunAction: unusedHostBoundary,
    executionRunWait: unusedHostBoundary,
    sessionOpen: unusedHostBoundary,
    sessionFork: unusedHostBoundary,
    sessionRollback: unusedHostBoundary,
    sessionSpawnNew: unusedHostBoundary,
    pathsListRecent: unusedHostBoundary,
    machinesList: unusedHostBoundary,
    serversList: unusedHostBoundary,
    reviewEnginesList: unusedHostBoundary,
    agentsBackendsList: unusedHostBoundary,
    agentsModelsList: unusedHostBoundary,
    sessionSendMessage: unusedHostBoundary,
    sessionModeSet: unusedHostBoundary,
    sessionModesList: unusedHostBoundary,
    sessionList: unusedHostBoundary,
    sessionActivityGet: unusedHostBoundary,
    resetGlobalVoiceAgent: unusedHostBoundary,
    daemonMemorySearch: unusedHostBoundary,
    daemonMemoryGetWindow: unusedHostBoundary,
    daemonMemoryEnsureUpToDate: unusedHostBoundary,
  } satisfies ActionExecutorDeps;
  const execute = createActionExecutor(deps).execute;
  return { execute, readSettings, state: () => ({ body: stored.body, revision: stored.revision, deleted: !rows.has(storedArtifactId), settingsWrites }) };
}

const context = { surface: 'ui', authority: 'present_user' } as const;

describe('Account Role Action refusal projection', () => {
  it('opens a retained Role with the original instructions and removes its retired Profile link', async () => {
    const artifactId = 'retained-role';
    const read = createRoleSourceReaderV1({ accountId: 'account', artifactStore: {
      list: async () => { throw new Error('Selected Role reads do not inventory Artifacts'); },
      read: async id => id !== artifactId ? null : {
        artifactId, header: { kind: 'role.v1' }, ownerAccountId: 'account', access: 'owner',
        revision: { headerVersion: 2, bodyVersion: 3 },
        body: JSON.stringify({ ...BUILT_IN_ROLES_V1.builder, instructions: 'Keep my instructions', profileId: 'obsolete' }),
      },
    } });
    const inventory = await read(undefined, { roleIds: [artifactId] });
    expect(inventory).toMatchObject({ status: 'ready', diagnostics: [], entries: [{
      roleId: artifactId, role: { instructions: [{ kind: 'inline', id: 'inline', scope: 'session', text: 'Keep my instructions' }] },
      revision: { headerVersion: 2, bodyVersion: 3 },
    }] });
    expect(inventory.entries[0]?.role).not.toHaveProperty('profileId');
  });

  it('demands only the selected source and consults legacy Settings only for unresolved custom Roles', async () => {
    const settings = { executionRunsGuidanceEntries: [{ id: 'legacy', description: 'Retained guidance' }] };
    const [legacy] = readLegacyRoleInventoryV1(settings, 'account').entries;
    if (!legacy) throw new Error('Expected legacy Role identity');
    const reads: string[] = [];
    let pluginsAvailable = false;
    let settingsAvailable = false;
    const read = createRoleSourceReaderV1({ accountId: 'account',
      readRawAccountSettings: async () => { reads.push('settings'); if (!settingsAvailable) throw new Error('Settings unavailable'); return settings; },
      readPluginRoles: () => { reads.push('plugins'); if (!pluginsAvailable) throw new Error('Plugin catalog unavailable');
        return [{ pluginId: 'example', localId: 'review', role: BUILT_IN_ROLES_V1.reviewer }]; },
      artifactStore: {
        list: async () => { throw new Error('Selected reads must not inventory Artifacts'); },
        read: async artifactId => { reads.push(artifactId); return artifactId === 'custom' ? {
          artifactId, header: { kind: 'role.v1' }, body: JSON.stringify(BUILT_IN_ROLES_V1.builder),
          revision: { headerVersion: 1, bodyVersion: 2 }, ownerAccountId: 'account', access: 'owner',
        } : null; },
      },
    });
    expect(await read(undefined, { roleIds: [] })).toEqual({ status: 'ready', entries: [], diagnostics: [] });
    expect(reads).toEqual([]);
    expect(await read(undefined, { roleIds: ['builder'] })).toMatchObject({ status: 'ready', diagnostics: [],
      entries: [{ roleId: 'builder', role: BUILT_IN_ROLES_V1.builder }] });
    expect(reads).toEqual([]);
    expect(await read(undefined, { roleIds: ['custom'] })).toMatchObject({ status: 'ready', diagnostics: [],
      entries: [{ roleId: 'custom', revision: { headerVersion: 1, bodyVersion: 2 } }] });
    expect(reads).toEqual(['custom']);
    pluginsAvailable = true;
    expect(await read(undefined, { roleIds: ['plugin:example/review'] })).toMatchObject({ status: 'ready', diagnostics: [],
      entries: [{ roleId: 'plugin:example/review', role: BUILT_IN_ROLES_V1.reviewer }] });
    expect(reads).toEqual(['custom', 'plugins']);
    expect(await read(undefined, { roleIds: [legacy.artifactId] })).toMatchObject({ status: 'partial', entries: [],
      diagnostics: [{ source: 'legacy-guidance', reason: 'unavailable' }] });
    settingsAvailable = true;
    expect(await read(undefined, { roleIds: [legacy.artifactId] })).toMatchObject({ status: 'ready', diagnostics: [],
      entries: [{ roleId: legacy.artifactId, role: legacy.role, migratedFromV0_2: true }] });
    expect(reads).toEqual(['custom', 'plugins', legacy.artifactId, 'settings', legacy.artifactId, 'settings']);
    const controller = new AbortController(); controller.abort(new Error('cancelled'));
    await expect(read(controller.signal, { roleIds: [] })).rejects.toThrow('cancelled');
  });

  it('reads selected Role identities freshly without opening unrelated Artifact inventory', async () => {
    const rawSettings = { executionRunsGuidanceEntries: [{ id: 'legacy', description: 'Retained guidance' }] };
    const [legacy] = readLegacyRoleInventoryV1(rawSettings, 'account').entries;
    if (!legacy) throw new Error('Expected legacy Role identity');
    const reads: string[] = [];
    let instructions = roleInstructionsFromTextV1('First revision');
    let revision = { headerVersion: 2, bodyVersion: 3 };
    let outcome: 'ready' | 'missing' | 'wrong-kind' | 'invalid' | 'refused' | 'cancelled' = 'ready';
    const controller = new AbortController();
    const read = createRoleSourceReaderV1({ accountId: 'account', readRawAccountSettings: async () => rawSettings,
      readPluginRoles: () => [{ pluginId: 'example', localId: 'review', role: BUILT_IN_ROLES_V1.reviewer }],
      artifactStore: {
        // Persistence is the boundary. A broad scan would encounter an unrelated locked document.
        list: async () => { throw new Error('Unrelated encrypted Artifact must not be opened'); },
        read: async (artifactId, options) => {
          reads.push(artifactId);
          if (outcome === 'refused') throw Object.assign(new Error('Artifact admission refused'), { code: 'artifact_account_mode_mismatch' });
          if (outcome === 'cancelled') { controller.abort(new Error('cancelled')); options?.signal?.throwIfAborted(); }
          if (outcome === 'missing' || artifactId === legacy.artifactId) return null;
          return { artifactId, header: { kind: outcome === 'wrong-kind' ? 'memory_doc.v1' : 'role.v1' },
            body: outcome === 'invalid' ? '{' : JSON.stringify({ ...BUILT_IN_ROLES_V1.builder, instructions }),
            revision, ownerAccountId: 'account', access: 'view' };
        },
      },
    });
    expect(await read(undefined, { roleIds: [] })).toEqual({ status: 'ready', entries: [], diagnostics: [] });
    expect((await read(undefined, { roleIds: ['builder', 'plugin:example/review'] })).entries.map(entry => entry.roleId))
      .toEqual(['builder', 'plugin:example/review']);
    expect(reads).toEqual([]);
    const selected = await read(undefined, { roleIds: ['custom-a', 'custom-b', 'custom-a', legacy.artifactId] });
    expect(reads).toEqual(['custom-a', 'custom-b', legacy.artifactId]);
    expect(selected.entries).toEqual([
      ...['custom-a', 'custom-b'].map(roleId => ({ roleId, role: { ...BUILT_IN_ROLES_V1.builder, instructions },
        revision, shared: true, viewOnly: true, migratedFromV0_2: false })),
      { roleId: legacy.artifactId, role: legacy.role, shared: false, viewOnly: false, migratedFromV0_2: true },
    ]);
    const execute = createAccountRoleActionExecutorV1({ readRoleSources: read, generateId: () => 'unused' });
    instructions = roleInstructionsFromTextV1('Fresh revision'); revision = { headerVersion: 4, bodyVersion: 5 };
    expect(await execute({ actionId: 'roles.get', input: { roleId: 'custom-a' }, context }))
      .toMatchObject({ roleId: 'custom-a', role: { instructions }, revision });
    for (const unavailable of ['missing', 'wrong-kind'] as const) {
      outcome = unavailable;
      await expect(execute({ actionId: 'roles.get', input: { roleId: 'custom-a' }, context }))
        .rejects.toThrow('role_target_unavailable');
    }
    outcome = 'invalid';
    expect(await read(undefined, { roleIds: ['custom-a'] })).toMatchObject({ status: 'partial', entries: [],
      diagnostics: [{ source: 'artifact', artifactId: 'custom-a', reason: 'invalid_stored_content' }] });
    outcome = 'refused';
    await expect(read(undefined, { roleIds: ['custom-a'] })).rejects.toMatchObject({ code: 'artifact_account_mode_mismatch' });
    outcome = 'cancelled';
    await expect(read(controller.signal, { roleIds: ['custom-a'] })).rejects.toThrow('cancelled');
  });

  it('overlaps independent source reads while preserving the complete ordered Role inventory', async () => {
    const rawSettings = { executionRunsGuidanceEntries: [
      { id: 'retained', description: 'Original retained guidance' },
      { id: 'legacy-only', description: 'Current legacy guidance' },
    ] };
    const [retained, legacyOnly] = readLegacyRoleInventoryV1(rawSettings, 'account').entries;
    if (!retained || !legacyOnly) throw new Error('Expected legacy Role identities');
    let releaseArtifacts!: () => void;
    let releaseSettings!: () => void;
    const artifactsPending = new Promise<void>(resolve => { releaseArtifacts = resolve; });
    const settingsPending = new Promise<void>(resolve => { releaseSettings = resolve; });
    const started: string[] = [];
    // Only the independent Artifact/settings persistence ports are held. The
    // source reader, stored Role parser, pagination and legacy merge stay real.
    const read = createRoleSourceReaderV1({ accountId: 'account',
      readRawAccountSettings: async () => { started.push('settings'); await settingsPending; return rawSettings; },
      artifactStore: {
        list: async options => {
          started.push('artifact');
          await artifactsPending;
          return options.cursor ? { items: [{ artifactId: retained.artifactId, header: { kind: 'role.v1', migratedFromV0_2: true },
            access: 'owner', ownerAccountId: 'account', headerVersion: 4, updatedAt: 1,
            ...(options.includeBody ? { body: JSON.stringify(BUILT_IN_ROLES_V1.reviewer), bodyVersion: 5 } : {}) }] }
            : { items: [{ artifactId: 'first-role', header: { kind: 'role.v1' }, access: 'view', ownerAccountId: 'other',
              headerVersion: 2, updatedAt: 1,
              ...(options.includeBody ? { body: JSON.stringify(BUILT_IN_ROLES_V1.builder), bodyVersion: 3 } : {}) }], nextCursor: 'second-page' };
        },
        read: async () => { throw new Error('Role catalog must consume its body page'); },
      },
    });
    const pending = read();
    let inventory: Awaited<typeof pending>;
    try {
      await Promise.resolve();
      expect([...started].sort()).toEqual(['artifact', 'settings']);
    } finally {
      releaseSettings();
      releaseArtifacts();
      inventory = await pending;
    }
    expect(inventory).toEqual({ status: 'ready', diagnostics: [], entries: [
      ...Object.entries(BUILT_IN_ROLES_V1).map(([roleId, role]) => ({
        roleId, role, shared: false, viewOnly: false, migratedFromV0_2: false,
      })),
      { roleId: 'first-role', role: BUILT_IN_ROLES_V1.builder, revision: { headerVersion: 2, bodyVersion: 3 },
        shared: true, viewOnly: true, migratedFromV0_2: false },
      { roleId: retained.artifactId, role: BUILT_IN_ROLES_V1.reviewer, revision: { headerVersion: 4, bodyVersion: 5 },
        shared: false, viewOnly: false, migratedFromV0_2: true },
      { roleId: legacyOnly.artifactId, role: legacyOnly.role, shared: false, viewOnly: false, migratedFromV0_2: true },
    ] });
  });

  it('lists Role documents and revisions from the Artifact body page without serial rereads', async () => {
    const listRequests: Parameters<RoleArtifactStoreV1['list']>[0][] = [];
    const read = createRoleSourceReaderV1({ artifactStore: {
      list: async options => {
        listRequests.push(options);
        return { items: [
          { artifactId: 'first-role', header: { kind: 'role.v1' }, access: 'owner', ownerAccountId: 'account',
            headerVersion: 2, updatedAt: 1,
            ...(options.includeBody ? { body: JSON.stringify(BUILT_IN_ROLES_V1.builder), bodyVersion: 3 } : {}) },
          { artifactId: 'second-role', header: { kind: 'role.v1' }, access: 'view', ownerAccountId: 'other',
            headerVersion: 4, updatedAt: 1,
            ...(options.includeBody ? { body: JSON.stringify(BUILT_IN_ROLES_V1.reviewer), bodyVersion: 5 } : {}) },
        ] };
      },
      // The Artifact body-page transport is the boundary. A reread could pair a
      // later body with the earlier header/revision and reintroduces the N+1.
      read: async () => { throw new Error('Role catalog must consume its body page'); },
    } });
    expect(await read()).toMatchObject({ status: 'ready', diagnostics: [], entries: expect.arrayContaining([
      { roleId: 'first-role', role: BUILT_IN_ROLES_V1.builder, revision: { headerVersion: 2, bodyVersion: 3 },
        shared: false, viewOnly: false, migratedFromV0_2: false },
      { roleId: 'second-role', role: BUILT_IN_ROLES_V1.reviewer, revision: { headerVersion: 4, bodyVersion: 5 },
        shared: true, viewOnly: true, migratedFromV0_2: false },
    ]) });
    expect(listRequests).toEqual([{ kind: 'role.v1', coarseKind: 'other', limit: 500, includeBody: true }]);
  });

  it('keeps partial Artifact page coverage incomplete while serving known Roles', async () => {
    let exactReads = 0;
    const artifactStore: Pick<RoleArtifactStoreV1, 'list' | 'read'> = {
      list: async options => options.cursor ? { items: [], coverage: 'complete' }
        : { items: [{ artifactId: 'known-role', header: { kind: 'role.v1' }, access: 'owner', ownerAccountId: 'account',
          headerVersion: 2, bodyVersion: 3, updatedAt: 1, body: JSON.stringify(BUILT_IN_ROLES_V1.reviewer) }],
          coverage: 'partial', nextCursor: 'last-page' },
      read: async artifactId => {
        exactReads++;
        return artifactId === 'known-role' ? { artifactId, header: { kind: 'role.v1' }, access: 'owner', ownerAccountId: 'account',
          revision: { headerVersion: 2, bodyVersion: 3 }, body: JSON.stringify(BUILT_IN_ROLES_V1.reviewer) } : null;
      },
    };
    const read = createRoleSourceReaderV1({ artifactStore });
    expect(await read()).toMatchObject({ status: 'partial', diagnostics: [], entries: expect.arrayContaining([
      expect.objectContaining({ roleId: 'known-role', role: BUILT_IN_ROLES_V1.reviewer }),
    ]) });
    expect(exactReads).toBe(0);
    const execute = createAccountRoleActionExecutorV1({ readRoleSources: read, generateId: () => 'unused' });
    const listSchema = RoleActionOutputSchemasV1['roles.list'];
    const listed = listSchema.parse(await execute({ actionId: 'roles.list', input: {}, context }));
    expect(listed).toMatchObject({ sourceStatus: 'partial', diagnostics: [], items: expect.arrayContaining([
      expect.objectContaining({ roleId: 'known-role' }),
    ]) });
    expect(listSchema.safeParse({ items: listed.items, diagnostics: [] }).success).toBe(true);
    expect(await execute({ actionId: 'roles.get', input: { roleId: 'known-role' }, context }))
      .toMatchObject({ roleId: 'known-role', role: BUILT_IN_ROLES_V1.reviewer });
    await expect(execute({ actionId: 'roles.get', input: { roleId: 'unknown-role' }, context }))
      .rejects.toThrow('role_target_unavailable');
    expect(exactReads).toBe(2);
  });

  it('lists plugin role documents as read-only and refuses replacing their instructions', async () => {
    const roleId = 'plugin:example/review';
    const read = createRoleSourceReaderV1({ readPluginRoles: () => [{ pluginId: 'example', pluginDisplayName: 'Example tools', localId: 'review', role: BUILT_IN_ROLES_V1.reviewer }] });
    expect((await read()).entries.find(entry => entry.roleId === roleId)).toMatchObject({
      role: BUILT_IN_ROLES_V1.reviewer, viewOnly: true, pluginDisplayName: 'Example tools',
    });
    const h = createHarness(undefined, {}, roleId);
    const before = h.state();
    expect(await h.execute('roles.update', {
      roleId, expectedRevision: before.revision, role: { ...BUILT_IN_ROLES_V1.reviewer, instructions: roleInstructionsFromTextV1('Replace plugin guidance') },
    }, context)).toMatchObject({ ok: false, errorCode: 'role_read_only' });
    expect(h.state()).toEqual(before);
  });

  it('only reads predecessor guidance for a known Role if its ID can be retained guidance', async () => {
    const accountId = 'account';
    const settings = { executionRunsGuidanceEntries: [{ id: 'retained', description: 'Keep guidance' }] };
    const [retained] = readLegacyRoleInventoryV1(settings, accountId).entries;
    if (!retained) throw new Error('Expected retained guidance identity');
    let settingsReads = 0;
    const prepareDelete = (artifactId: string) => prepareAccountRoleArtifactDeletionV1({
      artifactId, accountId, admittedArtifactKind: 'role.v1', readTargetArtifactKind: () => undefined,
      rawSettings: async () => {
        settingsReads += 1;
        return settings;
      },
    });

    await expect(prepareDelete('ordinary-role')).resolves.toBeUndefined();
    expect.soft(settingsReads, 'Settings reads per ordinary Role Artifact deletion').toBe(0);
    const beforeRetained = settingsReads;
    await expect(prepareDelete(retained.artifactId)).rejects.toThrow('role_source_incomplete');
    expect(settingsReads - beforeRetained, 'Settings reads per retained Role Artifact deletion').toBe(1);
  });

  it.each(['known-target-amid-unknown', 'unclassified-target'] as const)('preserves generic deletion refusal for %s', async (scenario) => {
    const [retained] = readLegacyRoleInventoryV1({ executionRunsGuidanceEntries: [{ id: 'retained', description: 'Keep guidance' }] }, 'account').entries;
    if (!retained) throw new Error('Expected current source target');
    await expect(prepareAccountRoleArtifactDeletionV1({ accountId: 'account',
      artifactId: scenario === 'known-target-amid-unknown' ? retained.artifactId : 'unclassified',
      admittedArtifactKind: scenario === 'known-target-amid-unknown' ? 'document.v1' : undefined,
      readTargetArtifactKind: () => undefined,
      rawSettings: { executionRunsGuidanceEntries: scenario === 'known-target-amid-unknown'
        ? [{ id: 'retained', description: null }, { description: 'Missing identity' }] : null },
    })).rejects.toThrow('role_source_incomplete');
  });
  it('deletes the imported Role and its predecessor guidance without changing neighboring settings', async () => {
    // Owner 2026-10-30: deleting an imported Role also removes its 0.2 guidance entry.
    const neighbor = { id: 'neighbor', description: 'Keep this guidance', future: 'retained' };
    const guidance = { executionRunsGuidanceEntries: [{ id: 'legacy-delete', description: 'Retained guidance' }, neighbor],
      executionRunsGuidanceEnabled: false, futureSetting: { keep: true } };
    const [entry, other] = readLegacyRoleInventoryV1(guidance, 'account').entries;
    if (!entry) throw new Error('Expected canonical guidance identity');
    const h = createHarness(undefined, guidance, entry.artifactId, other?.artifactId);
    const input = { roleId: entry.artifactId, expectedRevision: { headerVersion: 1, bodyVersion: 1 } };
    expect(await h.execute('roles.delete', input, context)).toMatchObject({ ok: true, result: { deleted: true } });
    const stale = createHarness(undefined, guidance, entry.artifactId, other?.artifactId);
    expect(await stale.execute('roles.delete', { ...input, expectedRevision: { headerVersion: 0, bodyVersion: 0 } }, context))
      .toMatchObject({ ok: false, errorCode: 'currentness_conflict' });
    expect(stale.readSettings()).toEqual(guidance);
    expect(stale.state().deleted).toBe(false);
    const failed = createHarness(undefined, guidance, entry.artifactId, other?.artifactId, new Error('Settings CAS failed'));
    expect(await failed.execute('roles.delete', input, context)).toMatchObject({ ok: false });
    expect(failed.state().deleted).toBe(false);
    expect(failed.readSettings()).toEqual(guidance);
    expect(h.state().deleted).toBe(true);
    expect(h.readSettings()).toEqual({ ...guidance, executionRunsGuidanceEntries: [neighbor] });
    const listed = await h.execute('roles.list', {}, context);
    expect(listed).toMatchObject({ ok: true, result: { items: expect.not.arrayContaining([expect.objectContaining({ roleId: entry.artifactId })]) } });
    let ordinarySettingsReads = 0;
    const ordinary = createHarness(undefined, () => {
      ordinarySettingsReads++;
      throw new Error('Settings unavailable');
    }, 'ordinary-role', entry.artifactId);
    expect(await ordinary.execute('roles.delete', { ...input, roleId: 'ordinary-role' }, context)).toMatchObject({ ok: true });
    expect(ordinary.state().settingsWrites).toBe(0);
    expect(ordinarySettingsReads).toBe(0);
  });
  it('serves a known canonical Role while reporting an unavailable pre-import guidance source', async () => {
    const h = createHarness(undefined, new Error('Settings transport unavailable'));
    expect(await h.execute('roles.get', { roleId: 'builder' }, context))
      .toMatchObject({ ok: true, result: { roleId: 'builder', role: BUILT_IN_ROLES_V1.builder } });
    expect(await h.execute('roles.list', {}, context)).toMatchObject({ ok: true, result: {
      diagnostics: [{ source: 'legacy-guidance', reason: 'unavailable' }],
    } });
    expect(await h.execute('roles.get', { roleId: 'unknown-origin' }, context))
      .toMatchObject({ ok: false, errorCode: 'role_source_incomplete' });
  });

  it('reports malformed retained guidance without pretending the source inventory is empty', async () => {
    const h = createHarness(undefined, { executionRunsGuidanceEntries: null });
    expect(await h.execute('roles.list', {}, context)).toMatchObject({ ok: true, result: {
      diagnostics: [{ source: 'legacy-guidance', reason: 'invalid_root' }],
    } });
  });
  it('mutates the admitted Role catalog without serializing overrides into Account Settings', async () => {
    let catalog: RoleOverrideCatalogV1 = { overrides: { builder: { roleId: 'builder', workspaceWrites: 'deny', instructionsOverride: roleInstructionsFromTextV1('Keep') } } };
    let settingsWrites = 0;
    const artifactStore: RoleArtifactStoreV1 = { list: async () => ({ items: [] }), read: async () => null,
      create: async () => { throw new Error('Unexpected Role Artifact create'); },
      update: async () => { throw new Error('Unexpected Role Artifact update'); }, delete: async () => ({ ok: true }) };
    const execute = createAccountRoleActionExecutorV1({ accountId: 'account', artifactStore, generateId: () => 'role',
      readRawAccountSettings: async () => { settingsWrites += 1; throw new Error('Unexpected Settings access'); },
      mutateAccountRoleOverrides: async (mutation: RoleOverrideMutationV1) => { catalog = applyRoleOverrideMutationV1(catalog, mutation); },
    });
    await execute({ actionId: 'roles.override.set', input: { roleId: 'scout', workspaceWrites: 'deny', instructionsOverride: roleInstructionsFromTextV1('Scout') }, context });
    expect(catalog.overrides).toEqual({ builder: { roleId: 'builder', workspaceWrites: 'deny', instructionsOverride: roleInstructionsFromTextV1('Keep') },
      scout: { roleId: 'scout', workspaceWrites: 'deny', instructionsOverride: roleInstructionsFromTextV1('Scout') } });
    await execute({ actionId: 'roles.override.reset', input: { roleId: 'scout' }, context });
    expect(catalog.overrides).toEqual({ builder: { roleId: 'builder', workspaceWrites: 'deny', instructionsOverride: roleInstructionsFromTextV1('Keep') } });
    expect(settingsWrites).toBe(0);
  });
  it('shows a person’s changes beside the Role they belong to', async () => {
    let catalog: RoleOverrideCatalogV1 = { overrides: {} };
    const execute = createAccountRoleActionExecutorV1({ generateId: () => 'role',
      readSettingsOverrides: async () => ({ status: 'ready', overrides: catalog.overrides }),
      mutateAccountRoleOverrides: async (mutation: RoleOverrideMutationV1) => { catalog = applyRoleOverrideMutationV1(catalog, mutation); },
    });
    const change = { roleId: 'orchestrator', workspaceWrites: 'allow', secondOpinion: 'encouraged' } as const;
    const get = async () => RoleActionOutputSchemasV1['roles.get'].parse(await execute({ actionId: 'roles.get', input: { roleId: 'orchestrator' }, context }));
    await execute({ actionId: 'roles.override.set', input: change, context });
    expect(await get()).toMatchObject({ role: BUILT_IN_ROLES_V1.orchestrator, override: change });
    const listed = RoleActionOutputSchemasV1['roles.list'].parse(await execute({ actionId: 'roles.list', input: {}, context })).items;
    expect(listed.filter(item => item.override)).toEqual([expect.objectContaining({ roleId: 'orchestrator', override: change })]);
    await execute({ actionId: 'roles.override.reset', input: { roleId: 'orchestrator' }, context });
    expect((await get()).override).toBeUndefined();
  });
  it('refuses to start a Role when its saved overrides cannot be read', async () => {
    const roleActionExecute = createAccountRoleActionExecutorV1({ generateId: () => 'role',
      readSettingsOverrides: async () => ({ status: 'unavailable', reason: 'source-unavailable' }),
    });
    const input = { roleId: 'builder' };
    const listed = RoleActionOutputSchemasV1['roles.list'].parse(await roleActionExecute({ actionId: 'roles.list', input: {}, context }));
    expect(listed.items).toContainEqual(expect.objectContaining({ ...input, role: BUILT_IN_ROLES_V1.builder }));
    expect(await roleActionExecute({ actionId: 'roles.get', input, context }))
      .toMatchObject({ ...input, role: BUILT_IN_ROLES_V1.builder });
    expect(await openStartRoleV1(input.roleId, { roleActionExecute }, context)).toMatchObject({
      ok: false, errorCode: 'account_role_overrides_unavailable', details: { reason: 'source-unavailable' },
    });
  });
  it('awaits the Account override read and starts with the saved Hands-off choice', async () => {
    const read = Promise.withResolvers<AccountRoleOverridesReadV1>();
    const roleActionExecute = createAccountRoleActionExecutorV1({ generateId: () => 'role',
      readSettingsOverrides: () => read.promise,
    });
    const opening = openStartRoleV1('builder', { roleActionExecute }, context);
    read.resolve({ status: 'ready', overrides: { builder: { roleId: 'builder', workspaceWrites: 'deny' } } });
    expect(await opening).toMatchObject({ ok: true, role: { roleId: 'builder', workspaceWrites: 'deny' } });
  });

  it('preserves an unavailable Role read while keeping built-in reads available', async () => {
    const h = createHarness();
    expect(await h.execute('roles.get', { roleId: 'missing' }, context))
      .toMatchObject({ ok: false, errorCode: 'role_target_unavailable' });
    expect(await h.execute('roles.get', { roleId: 'builder' }, context))
      .toMatchObject({ ok: true, result: { roleId: 'builder', role: BUILT_IN_ROLES_V1.builder } });
    expect(h.state()).toMatchObject({ deleted: false, settingsWrites: 0 });
  });

  it('preserves source protection through the public executor before touching settings or Artifacts', async () => {
    const h = createHarness();
    for (const roleId of ['builder', 'plugin:acme/reviewer']) {
      expect(await h.execute('roles.delete', { roleId, expectedRevision: { headerVersion: 1, bodyVersion: 1 } }, context))
        .toMatchObject({ ok: false, errorCode: 'role_read_only' });
    }
    expect(h.state()).toMatchObject({ body: JSON.stringify(BUILT_IN_ROLES_V1.builder), revision: { headerVersion: 1, bodyVersion: 1 }, deleted: false, settingsWrites: 0 });
  });

  it.each(['roles.update', 'roles.delete'] as const)('preserves stale %s refusal and permits recovery with the current revision', async (actionId) => {
    const h = createHarness();
    const input = { roleId: 'user-role', expectedRevision: { headerVersion: 1, bodyVersion: 0 },
      ...(actionId === 'roles.update' ? { role: BUILT_IN_ROLES_V1.reviewer } : {}) };
    expect(await h.execute(actionId, input, context)).toMatchObject({ ok: false, errorCode: 'currentness_conflict' });
    expect(h.state()).toMatchObject({ body: JSON.stringify(BUILT_IN_ROLES_V1.builder), revision: { headerVersion: 1, bodyVersion: 1 }, deleted: false });
    expect(await h.execute(actionId, { ...input, expectedRevision: { headerVersion: 1, bodyVersion: 1 } }, context))
      .toMatchObject({ ok: true });
    const updated = h.state();
    if (actionId === 'roles.update') {
      expect(updated).toMatchObject({ revision: { headerVersion: 2, bodyVersion: 2 }, deleted: false });
      expect(JSON.parse(updated.body)).toEqual(BUILT_IN_ROLES_V1.reviewer);
    } else {
      expect(updated.deleted).toBe(true);
    }
  });

  it('leaves transport exceptions to the public failure normalizer rather than trusting their arbitrary code', async () => {
    const h = createHarness(Object.assign(new Error('Transport failed'), { code: 'role_read_only' }));
    expect(await h.execute('roles.delete', { roleId: 'user-role', expectedRevision: { headerVersion: 1, bodyVersion: 1 } }, context))
      .toMatchObject({ ok: false, errorCode: 'action_failed' });
    expect(h.state().deleted).toBe(false);
  });
});

const role = { name: 'Reviewer', instructions: roleInstructionsFromTextV1('Review the change'), runsAs: { kind: 'session' },
  workspaceWrites: 'deny', secondOpinion: 'off', canDelegateToOtherRoles: true, enabled: true } as const;

describe('Account Role artifact attribution', () => {
  it.each(['missing', 'non-text', 'invalid-json', 'invalid-role'] as const)(
    'keeps built-in, plugin and available roles when another Artifact is %s', async (unavailable) => {
      const header = { kind: 'role.v1', name: role.name };
      const read = createRoleSourceReaderV1({
        readPluginRoles: () => [{ pluginId: 'example', localId: 'review', role }],
        artifactStore: {
          list: async () => ({ items: ['unavailable', 'available'].map(artifactId => ({
            artifactId, header, access: 'owner', ownerAccountId: 'account', headerVersion: 1, bodyVersion: 1, updatedAt: 1,
            body: artifactId === 'available' ? JSON.stringify(role) : unavailable === 'missing' ? undefined
              : unavailable === 'non-text' ? null : unavailable === 'invalid-json' ? '{' : JSON.stringify({ name: 'Incomplete' }),
          })) }),
          read: async () => { throw new Error('Unexpected Role reread'); },
        },
      });
      const { entries } = await read();
      expect(entries.find(entry => entry.roleId === 'orchestrator')?.role.name).toBe('Orchestrator');
      expect(entries.find(entry => entry.roleId === 'plugin:example/review')?.role).toEqual(role);
      expect(entries.find(entry => entry.roleId === 'available')?.role).toEqual(role);
      expect(entries.some(entry => entry.roleId === 'unavailable')).toBe(false);
    },
  );

  it('preserves cancellation when an Artifact read is interrupted', async () => {
    const controller = new AbortController();
    const read = createRoleSourceReaderV1({ artifactStore: {
      list: async () => { controller.abort(new Error('cancelled')); throw controller.signal.reason; },
      read: async () => { throw new Error('Unexpected Role reread'); },
    } });
    await expect(read(controller.signal)).rejects.toThrow('cancelled');
  });

  it('reads stored role documents and preferences with additive fields while keeping mutation inputs strict', async () => {
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const header = { kind: 'role.v1', name: role.name };
    const read = createRoleSourceReaderV1({ artifactStore: {
      list: async () => ({ items: [{ artifactId: 'stored-role', header, access: 'owner',
        ownerAccountId: 'account', headerVersion: 1, bodyVersion: 1, updatedAt: 1,
        body: JSON.stringify({ ...role, future: true, runsAs: { ...role.runsAs, future: true } }) }] }),
      read: async () => ({ artifactId: 'stored-role', header, revision, ownerAccountId: 'account', access: 'owner' as const,
        body: JSON.stringify({ ...role, future: true, runsAs: { ...role.runsAs, future: true } }) }),
    } });
    expect((await read()).entries.find(entry => entry.roleId === 'stored-role')?.role).toEqual(role);
    let catalog = StoredRoleOverrideCatalogV1Schema.parse({ future: true, overrides: {
      builder: { roleId: 'builder', instructionsOverride: roleInstructionsFromTextV1('Keep'), future: true },
    } });
    const execute = createAccountRoleActionExecutorV1({ accountId: 'account', generateId: () => 'new-role',
      artifactStore: { read: async () => null, list: async () => ({ items: [] }),
        create: async () => { throw new Error('Unexpected Role Artifact create'); },
        update: async () => ({ ok: true, revision }), delete: async () => ({ ok: true }) },
      mutateAccountRoleOverrides: async mutation => { catalog = applyRoleOverrideMutationV1(catalog, mutation); },
    });
    await execute({ actionId: 'roles.override.set', input: { roleId: 'scout', workspaceWrites: 'deny' }, context: { surface: 'cli' } });
    expect(catalog).toEqual({ overrides: {
      builder: { roleId: 'builder', instructionsOverride: roleInstructionsFromTextV1('Keep') }, scout: { roleId: 'scout', workspaceWrites: 'deny' },
    } });
    await expect(execute({ actionId: 'roles.override.set', input: { roleId: 'scout', future: true }, context: { surface: 'cli' } })).rejects.toThrow();
  });
  it.each([
    { context: { surface: 'cli', authority: 'present_user', runtimeAccountId: 'account', actionCaller: { kind: 'host' } }, savedBy: { kind: 'person', accountId: 'account' } },
    { context: { surface: 'mcp', runtimeAccountId: 'account', defaultSessionId: 'other-session', actionCaller: { kind: 'session', sessionId: 'admitted-session' } },
      savedBy: { kind: 'agent', accountId: 'account', sessionId: 'admitted-session' } },
  ] satisfies readonly { context: ActionExecutorContext; savedBy: unknown }[])('stamps retention, creation and update from the current caller ($savedBy.kind)', async ({ context, savedBy }) => {
    // Account Settings and Artifact persistence are boundaries; Role migration and mutation stay real.
    const settings: Record<string, unknown> = { executionRunsGuidanceEntries: [{ id: 'legacy', description: 'Retain this role' }] };
    const rows = new Map<string, NonNullable<Awaited<ReturnType<RoleArtifactStoreV1['read']>>>>();
    const writes: unknown[] = [];
    const artifactStore: RoleArtifactStoreV1 = {
      read: async id => rows.get(id) ?? null,
      list: async () => ({ items: [] }),
      create: async input => {
        const row = { ...input, artifactId: input.artifactId ?? 'role',
          revision: { headerVersion: 1, bodyVersion: 1 }, ownerAccountId: 'account', access: 'owner' as const };
        rows.set(row.artifactId, row);
        writes.push(input);
        return { artifactId: row.artifactId, revision: row.revision,
          ...(input.includeAcknowledgedContent ? { acknowledged: row } : {}) };
      },
      update: async input => {
        const revision = { headerVersion: 2, bodyVersion: 2 };
        rows.set(input.artifactId, { ...input, revision, ownerAccountId: 'account', access: 'owner' as const }); writes.push(input); return { ok: true, revision };
      },
      delete: async () => ({ ok: true }),
    };
    const execute = createAccountRoleActionExecutorV1({ accountId: 'account', artifactStore, generateId: () => 'role',
      readRawAccountSettings: async () => settings });
    await execute({ actionId: 'roles.create', input: { role }, context });
    expect(writes).toHaveLength(2);
    expect(writes).toEqual([expect.objectContaining({ savedBy, header: expect.objectContaining({ migratedFromV0_2: true }) }),
      expect.objectContaining({ savedBy })]);
    expect(writes[1]).not.toHaveProperty('artifactId');
    await execute({ actionId: 'roles.update', input: { roleId: 'role', expectedRevision: { headerVersion: 1, bodyVersion: 1 }, role: { ...role, name: 'Edited' } }, context });
    expect(writes[2]).toMatchObject({ savedBy });
    for (const row of rows.values()) {
      expect(row.header).not.toHaveProperty('savedBy');
      expect(JSON.parse(String(row.body))).not.toHaveProperty('savedBy');
    }
  });

  it('creates a Role for the named Team and passes the Home’s refusal on', async () => {
    const owner = { kind: 'team' as const, teamId: 'release' };
    const created: unknown[] = [];
    let refusal: Error | undefined;
    const artifactStore: RoleArtifactStoreV1 = {
      read: async () => null, list: async () => ({ items: [] }),
      create: async input => {
        if (refusal) throw refusal;
        created.push(input.owner); return { artifactId: input.artifactId ?? 'role', revision: { headerVersion: 1, bodyVersion: 1 } };
      },
      update: async () => ({ ok: false, errorCode: 'not_found', error: 'not_found' }), delete: async () => ({ ok: true }),
    };
    const execute = createAccountRoleActionExecutorV1({ accountId: 'account', artifactStore, generateId: () => 'role', readRawAccountSettings: async () => ({}) });
    const context = { surface: 'cli' } satisfies ActionExecutorContext;
    expect(await execute({ actionId: 'roles.create', input: { owner, role }, context })).toEqual({ roleId: 'role', revision: { headerVersion: 1, bodyVersion: 1 } });
    refusal = Object.assign(new Error('artifact_access_forbidden'), { code: 'artifact_access_forbidden' });
    await expect(execute({ actionId: 'roles.create', input: { owner, role }, context })).rejects.toBe(refusal);
    expect(created).toEqual([owner]);
  });
});

describe('an Agent changing a Role after the person turned off the Ask for that Action', () => {
  const revision = { headerVersion: 1, bodyVersion: 1 };
  const automation = { target: { kind: 'inline', definition: { version: 1, blocks: [{ kind: 'action', id: 'notify', actionId: 'notifications.notify_me',
    input: { message: { kind: 'literal', value: 'Ready' } } }] } },
    trigger: { kind: 'schedule', enabled: false, schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: 'UTC' } } } as const;
  /** The Account's Artifact rows and approval rows are the boundary; approval routing and the Role writer stay real. */
  function setup(waivedActionId: string) {
    const saved: unknown[] = [];
    const asked: unknown[] = [];
    const settings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [waivedActionId]: ['agent'] } });
    const executor = createActionExecutor({ readActionsSettings: () => settings,
      approvalsCreate: async ({ request, prepareNewRequest }) => {
        const stored = await prepareNewRequest?.('ask-1') ?? request;
        asked.push(stored);
        return { artifactId: 'ask-1', request: stored };
      },
      roleActionExecute: createAccountRoleActionExecutorV1({ accountId: 'account', generateId: () => 'role',
        readRawAccountSettings: async () => ({}), mutateAccountRoleOverrides: async mutation => { saved.push(mutation); },
        artifactStore: {
          read: async artifactId => ({ artifactId, header: { kind: 'role.v1' }, body: JSON.stringify(role), revision, ownerAccountId: 'account', access: 'owner' }),
          list: async () => ({ items: [] }),
          create: async input => { saved.push(JSON.parse(String(input.body))); return { artifactId: input.artifactId ?? 'role', revision }; },
          update: async input => { saved.push(JSON.parse(String(input.body))); return { ok: true, revision: { headerVersion: 2, bodyVersion: 2 } }; },
          delete: async () => ({ ok: true }),
        } }) });
    const run = (actionId: Parameters<typeof executor.execute>[0], input: unknown) => executor.execute(actionId, input, { surface: 'agent',
      authority: 'account_automation', runtimeAccountId: 'account', expectedAccountId: 'account', serverId: 'home',
      defaultSessionId: 'session-1', defaultSessionMachineId: 'machine-1', callerPermissionMode: 'default', actionRequestId: 'request-1',
      workspaceWrites: 'allow',
      actionCaller: { kind: 'session', sessionId: 'session-1', starterDepth: 0, turnDepth: 0 },
      sessionInputSource: { sourceSessionId: 'session-1', sourceTurnId: 'turn-1', via: 'action' } });
    return { run, saved, asked };
  }

  it.each(['roles.create', 'roles.update'] as const)('saves through %s without another approval', async actionId => {
    const { run, saved, asked } = setup(actionId);
    const next = { ...role, name: 'Release reviewer' };
    const result = await run(actionId, actionId === 'roles.create' ? { role: next } : { roleId: 'role', expectedRevision: revision, role: next });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { roleId: 'role' } });
    expect(saved).toEqual([next]);
    expect(asked).toEqual([]);
  });

  it('saves a Role’s change that keeps both limits', async () => {
    const { run, saved, asked } = setup('roles.override.set');
    const override = { roleId: 'coder', secondOpinion: 'off', workspaceWrites: 'deny', automations: [] };
    expect(await run('roles.override.set', override)).toMatchObject({ ok: true, result: { updated: true } });
    expect(saved).toEqual([{ kind: 'set', override }]);
    expect(asked).toEqual([]);
  });

  it.each([
    ['lets the Role change files', 'roles.update', { roleId: 'role', expectedRevision: revision, role: { ...role, workspaceWrites: 'allow' } }],
    ['lets a built-in Role change files', 'roles.override.set', { roleId: 'reviewer', workspaceWrites: 'allow' }],
    ['leaves out the person’s limit', 'roles.override.set', { roleId: 'coder', secondOpinion: 'off', automations: [] }],
    ['brings back automations the person turned off', 'roles.override.set', { roleId: 'coder', workspaceWrites: 'deny' }],
    ['drops the person’s own limits', 'roles.override.reset', { roleId: 'reviewer' }],
    ['gives its automation another approval profile', 'roles.update', { roleId: 'role', expectedRevision: revision,
      role: { ...role, automations: [{ ...automation, approvalProfileId: 'builtin:allow-everything' }] } }],
    ['saves its automation without the profile it had', 'roles.update', { roleId: 'role', expectedRevision: revision, role: { ...role, automations: [automation] } }],
    ['creates a Role that starts work by itself', 'roles.create', { role: { ...role, automations: [automation] } }],
    ['gives a built-in Role an automation', 'roles.override.set', { roleId: 'coder', workspaceWrites: 'deny', automations: [automation] }],
  ] as const)('still asks a person when the change %s', async (_what, actionId, input) => {
    const { run, saved, asked } = setup(actionId);
    const result = await run(actionId, input);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(asked).toMatchObject([{ deciderRequirement: 'person' }]);
    expect(saved).toEqual([]);
  });
});
