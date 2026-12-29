import { describe, expect, it } from 'vitest';
import { loadProfileCatalogV1 } from './profileCatalogV1.js';
import { ProfileRecordV1Schema, StoredProfileRecordV1Schema, ProfileRowMutationV1Schema, ProfileRowsListResponseV1Schema, type ProfileRecordV1, type ProfileRowsListResponseV1 } from './profileRecordV1.js';
import type { ProfileTransferRowReadResponseV1 } from './profileTransferV1.js';
import type { RoleArtifactStoreV1 } from '../prompts/roles/accountRoleActions.js';
import { readStoredRoleBodyV1 } from '../prompts/roles/roleArtifactV1.js';
import { readHomeStackSkillHeadersV1 } from '../prompts/library/skills/convertStackSkillEntriesV1.js';
import capturedPicker from '../../fixtures/0.2-picker-skill-instructions-stack.json';

const record = (id: string): ProfileRecordV1 => ProfileRecordV1Schema.parse({
  v: 1, id, enabled: true, promptStack: [], secretBindings: {},
  definition: { kind: 'artifact', artifactId: `artifact-${id}` },
});

function roleArtifactBoundary() {
  const roles = new Map<string, NonNullable<Awaited<ReturnType<RoleArtifactStoreV1['read']>>>>();
  const artifactStore: Pick<RoleArtifactStoreV1, 'read' | 'create'> = {
    read: async id => roles.get(id) ?? null,
    create: async ({ artifactId, header, body, includeAcknowledgedContent }) => {
      if (!artifactId) throw new Error('Expected the retained Role ID');
      const revision = { headerVersion: 1, bodyVersion: 1 };
      const acknowledged = { artifactId, header, body, revision, ownerAccountId: 'account', access: 'owner' as const };
      roles.set(artifactId, acknowledged);
      return { artifactId, revision, ...(includeAcknowledgedContent ? { acknowledged } : {}) };
    },
  };
  return { accountId: 'account', artifactStore, roles };
}

describe('complete opened Profile catalog', () => {
  it('ignores disabled and consumed unavailable migration candidates but refuses enabled unavailable content', async () => {
    let stored = ProfileRecordV1Schema.parse({ ...record('profile'), promptStack: [
      { id: 'disabled', enabled: false, placement: 'skill_instructions', ref: { kind: 'bundle', artifactId: 'missing' } },
      { id: 'consumed', enabled: true, skillMigrationV1: true, placement: 'system_append', ref: { kind: 'bundle', artifactId: 'consumed' } },
    ] });
    const predecessor = stored;
    const roleBoundary = roleArtifactBoundary();
    const reads: string[] = [];
    let writes = 0;
    let revision = 1;
    const load = () => loadProfileCatalogV1({ mode: 'plain', material: null,
      readPage: async () => ProfileRowsListResponseV1Schema.parse({ status: 'listed', rows: [{ id: stored.id, revision, content: { t: 'plain', v: stored } }],
        nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: 1, transferControl: { status: 'absent' } }),
      readReferenceGuard: async () => ({ status: 'ready', revision: 1 }), readTransfer: async () => ({ status: 'absent' }),
      readSource: async () => ({}), attachmentMigration: {
        ...roleBoundary,
        readArtifactHeaders: async refs => Promise.allSettled(refs.map(async ref => { reads.push(ref.artifactId); return null; })),
        writeRecord: async replacement => { stored = replacement; writes++; return { status: 'updated', revision: ++revision }; },
      },
    });
    // The disabled and consumed entries move to the Role without being reopened.
    expect(await load()).toMatchObject({ status: 'ready', records: [{ record: { skillSeeds: [], promptStack: [],
      convertedSetup: { startsAs: { kind: 'role' } } } }] });
    expect(reads).toEqual([]); expect(writes).toBe(1);
    stored = ProfileRecordV1Schema.parse({ ...predecessor, promptStack: predecessor.promptStack.map(entry => entry.id === 'disabled' ? { ...entry, enabled: true } : entry) });
    expect(await load()).toEqual({ status: 'unavailable', reason: 'invalid-stored-content' });
    expect(reads).toEqual(['missing']); expect(writes).toBe(1);
  });
  it('puts enabled skills in the Preset while moving ordered exclusion identities to the Role', async () => {
    let stored = ProfileRecordV1Schema.parse({ ...record('profile'), skillSeeds: ['existing'], promptStack: [
      { id: 'skill-entry', enabled: true, placement: 'skill_instructions', ref: { kind: 'bundle', artifactId: 'skill', serverId: 'draft-home' } },
      { id: 'repeated-skill', enabled: true, placement: 'system_append', ref: { kind: 'bundle', artifactId: 'skill', serverId: 'draft-home' } },
      { id: 'disabled-skill', enabled: false, placement: 'system_append', ref: { kind: 'bundle', artifactId: 'disabled' } },
      { id: 'generic-entry', enabled: true, placement: 'system_append', ref: { kind: 'bundle', artifactId: 'generic' } },
      { id: 'doc-entry', enabled: true, placement: 'system_append', ref: { kind: 'doc', artifactId: 'doc' } },
    ] });
    const retainedStack = stored.promptStack;
    const roleBoundary = roleArtifactBoundary();
    let revision = 4;
    let writes = 0;
    const batches: string[][] = [];
    const input = { mode: 'plain' as const, material: null,
      readPage: async () => ({ status: 'listed' as const, rows: [{ id: stored.id, revision, content: { t: 'plain' as const, v: stored } }],
        nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: 1, transferControl: { status: 'absent' as const } }),
      readReferenceGuard: async () => ({ status: 'ready' as const, revision: 1 }),
      readTransfer: async () => ({ status: 'absent' as const }), readSource: async () => ({}),
      attachmentMigration: {
        ...roleBoundary,
        readArtifactHeaders: refs => readHomeStackSkillHeadersV1(refs, home => home === 'draft-home', async ids => {
          batches.push([...ids]);
          return Promise.allSettled(ids.map(async id => ({ header: {
            v: 1, kind: 'prompt_bundle.v2', title: 'Bundle',
            bundleSchemaId: id === 'generic' ? 'bundle.generic_v1' : 'skills.skill_md_v1',
          } })));
        }),
        writeRecord: async (next: ProfileRecordV1, expectedRevision: number) => {
          expect(expectedRevision).toBe(revision);
          const mutation = ProfileRowMutationV1Schema.parse({ id: next.id, operation: 'update', expectedRevision,
            content: { t: 'plain', v: next }, referencedSavedSecretIds: [] });
          if (mutation.content?.t !== 'plain') throw new Error('Expected the real plaintext producer');
          stored = mutation.content.v; revision++; writes++;
          return { status: 'updated' as const, revision };
        },
      },
    } satisfies Parameters<typeof loadProfileCatalogV1>[0];
    type Catalog = Awaited<ReturnType<typeof loadProfileCatalogV1>>;
    let publish!: (catalog: Catalog) => void;
    let release!: () => void;
    const projection = new Promise<Catalog>(resolve => { publish = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    const read = loadProfileCatalogV1({ ...input, attachmentMigration: {
      ...input.attachmentMigration,
      beforeWrite: async (catalog: Catalog) => { publish(catalog); await held; return true; },
    } });
    try {
      const interim = await Promise.race([projection, read]);
      expect(writes).toBe(0);
      expect(interim).toMatchObject({ status: 'partial', records: [{ revision: 4, record: { id: 'profile' } }] });
    } finally { release(); await read; }
    const catalog = await read;
    expect(batches).toEqual([['skill', 'generic']]);
    expect(catalog).toMatchObject({ status: 'ready', records: [{ revision: 5, record: { promptStack: [], skillSeeds: [],
      convertedSetup: { capabilitySelection: { skills: { forceIncludeSkillIds: ['existing', 'skill'] } } },
    } }] });
    const startsAs = stored.convertedSetup?.startsAs;
    const roleId = startsAs?.kind === 'role' ? startsAs.roleId : '';
    const role = roleBoundary.roles.get(roleId);
    expect(role && readStoredRoleBodyV1(role.body)?.instructions.map(entry => entry.id)).toEqual(retainedStack.map(entry => entry.id));
    expect((await loadProfileCatalogV1(input)).status).toBe('ready');
    expect(writes).toBe(1);
    // Removing a force-include does not read or re-import the Role's inert exclusion IDs.
    stored = ProfileRecordV1Schema.parse({ ...stored, convertedSetup: { ...stored.convertedSetup, capabilitySelection: {
      skills: { forceIncludeSkillIds: ['existing'] },
    } } });
    revision++;
    for (let pass = 0; pass < 2; pass++) {
      expect((await loadProfileCatalogV1(input)).status).toBe('ready');
      expect(stored.convertedSetup?.capabilitySelection).toMatchObject({ skills: { forceIncludeSkillIds: ['existing'] } });
      expect(writes).toBe(1);
    }
    stored = ProfileRecordV1Schema.parse({ ...stored, promptStack: [{ id: 'other-home', enabled: true,
      placement: 'system_append', ref: { kind: 'bundle', artifactId: 'skill', serverId: 'other-home' } }] });
    expect(await loadProfileCatalogV1(input)).toMatchObject({ status: 'unavailable' });
    expect(batches).toEqual([['skill', 'generic']]);
    expect(writes).toBe(1);
    stored = ProfileRecordV1Schema.parse({ ...stored, promptStack: [{ id: 'unreadable', enabled: true,
      placement: 'system_append', ref: { kind: 'bundle', artifactId: 'missing' } }] });
    const unavailable = { ...input, attachmentMigration: { ...input.attachmentMigration,
      readArtifactHeaders: async refs => refs.map(() => ({ status: 'fulfilled', value: null })),
    } } satisfies Parameters<typeof loadProfileCatalogV1>[0];
    expect(await loadProfileCatalogV1(unavailable))
      .toMatchObject({ status: 'unavailable' });
    expect(writes).toBe(1);
  });
  it('consumes the real predecessor picker once even when its seed already exists', async () => {
    let stored = StoredProfileRecordV1Schema.parse({ ...record('golden'), skillSeeds: ['session-control-skill'],
      promptStack: capturedPicker.stacks.surfaces.coding });
    let revision = 1;
    let writes = 0;
    let artifactReadable = true;
    const roleBoundary = roleArtifactBoundary();
    const load = () => loadProfileCatalogV1({ mode: 'plain', material: null,
      readPage: async () => ({ status: 'listed', rows: [{ id: stored.id, revision, content: { t: 'plain', v: stored } }],
        nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: revision, transferControl: { status: 'absent' } }),
      readReferenceGuard: async () => ({ status: 'ready', revision }), readTransfer: async () => ({ status: 'absent' }),
      readSource: async () => ({}), attachmentMigration: {
        ...roleBoundary,
        readArtifactHeaders: async refs => Promise.allSettled(refs.map(async ref => artifactReadable ? capturedPicker.artifacts.find(artifact => artifact.id === ref.artifactId) ?? null : null)),
        writeRecord: async (next, expectedRevision) => {
          expect(expectedRevision).toBe(revision);
          const mutation = ProfileRowMutationV1Schema.parse({ id: next.id, operation: 'update', expectedRevision,
            content: { t: 'plain', v: next }, referencedSavedSecretIds: [] });
          if (mutation.content?.t !== 'plain') throw new Error('Golden mutation must be plain');
          stored = mutation.content.v; writes++; revision++;
          return { status: 'updated', revision };
        },
      },
    });
    expect((await load()).status).toBe('ready');
    expect(writes).toBe(1);
    const startsAs = stored.convertedSetup?.startsAs;
    const roleId = startsAs?.kind === 'role' ? startsAs.roleId : '';
    const role = roleBoundary.roles.get(roleId);
    expect(role && readStoredRoleBodyV1(role.body)?.instructions.map(entry => entry.id))
      .toEqual(capturedPicker.stacks.surfaces.coding.map(entry => entry.id));
    expect(stored.convertedSetup?.capabilitySelection).toMatchObject({ skills: { forceIncludeSkillIds: ['session-control-skill'] } });
    stored = ProfileRecordV1Schema.parse({ ...stored, convertedSetup: { ...stored.convertedSetup, capabilitySelection: undefined } });
    revision++;
    artifactReadable = false;
    for (let pass = 0; pass < 2; pass++) {
      expect((await load()).status).toBe('ready');
      expect(stored.convertedSetup?.capabilitySelection).toBeUndefined();
      expect(writes).toBe(1);
    }
  });
  it('keeps a failed or partial source census read-only, including an otherwise migratable preceding row', async () => {
    const rows = ['available', 'missing'].map(id => ({ id, revision: 1, content: { t: 'plain' as const,
      v: ProfileRecordV1Schema.parse({ ...record(id), promptStack: [{ id: `${id}-entry`, enabled: true,
        placement: 'system_append', ref: { kind: 'bundle', artifactId: id } }] }) } }));
    let writes = 0;
    const roleBoundary = roleArtifactBoundary();
    const input = { mode: 'plain' as const, material: null,
      readPage: async () => ProfileRowsListResponseV1Schema.parse({ status: 'listed', rows, nextCursor: null,
        complete: true, diagnostics: [], referenceGuardRevision: 1, transferControl: { status: 'absent' } }),
      readReferenceGuard: async () => ({ status: 'ready' as const, revision: 1 }),
      readTransfer: async () => ({ status: 'absent' as const }), readSource: async () => ({}),
      attachmentMigration: { ...roleBoundary,
        readArtifactHeaders: async refs => Promise.allSettled(refs.map(async ref => ref.artifactId === 'missing' ? null
        : { header: { v: 1, kind: 'prompt_bundle.v2', title: 'Skill', bundleSchemaId: 'skills.skill_md_v1' } })),
        writeRecord: async () => { writes++; return { status: 'updated' as const, revision: 2 }; } },
    } satisfies Parameters<typeof loadProfileCatalogV1>[0];
    expect(await loadProfileCatalogV1(input)).toEqual({ status: 'unavailable', reason: 'invalid-stored-content' });
    expect(await loadProfileCatalogV1({ ...input, readPage: async () => ({ ...await input.readPage(), complete: false }) }))
      .toMatchObject({ status: 'partial' });
    expect(await loadProfileCatalogV1({ ...input, readSource: async () => ({ profiles: [] }) }))
      .toMatchObject({ status: 'ready', source: 'legacy' });
    expect(writes).toBe(0);
    expect(roleBoundary.roles.size).toBe(0);
  });
  it('admits a captured native source only across the same census/control cut and skips stale raw source after activation', async () => {
    const active: ProfileTransferRowReadResponseV1 = { status: 'present', revision: 2, content: { t: 'plain', v: {
      v: 1, phase: 'active', sourceSettingsVersion: 4, migratedLogicalRevision: 4, inventory: [],
    } } };
    let transfer: ProfileTransferRowReadResponseV1 = { status: 'absent' };
    const input = { mode: 'plain' as const, material: null,
      readPage: async () => ({ status: 'listed' as const, rows: [], nextCursor: null, complete: true,
        diagnostics: [], referenceGuardRevision: 1, transferControl: transfer }),
      readReferenceGuard: async () => ({ status: 'ready' as const, revision: 1 }),
      readTransfer: async () => transfer,
      readSource: async () => ({}),
    };
    expect(await loadProfileCatalogV1(input)).toMatchObject({ status: 'ready', source: 'destination', authority: 'inactive' });
    expect(await loadProfileCatalogV1({ ...input, readSource: async () => { transfer = active; return {}; } }))
      .toEqual({ status: 'unavailable', reason: 'reference-conflict' });
    expect(await loadProfileCatalogV1({ ...input, readSource: async () => { throw new Error('stale_source_must_not_be_disclosed'); } }))
      .toMatchObject({ status: 'ready', source: 'destination', authority: 'active' });
  });
  it('opens a single active Profile page without another guard, control, or source request', async () => {
    const control: ProfileTransferRowReadResponseV1 = { status: 'present', revision: 2, content: { t: 'plain', v: {
      v: 1, phase: 'active', sourceSettingsVersion: 4, migratedLogicalRevision: 1, inventory: [],
    } } };
    const requests: string[] = [];
    const outcome = await loadProfileCatalogV1({
      mode: 'plain', material: null,
      readPage: async () => {
        requests.push('page');
        return { status: 'listed', rows: [], nextCursor: null, complete: true, diagnostics: [],
          referenceGuardRevision: 1, transferControl: control };
      },
      readReferenceGuard: async () => { requests.push('guard'); return { status: 'ready', revision: 1 }; },
      readTransfer: async () => { requests.push('control'); return control; },
      readSource: async () => { requests.push('source'); return {}; },
    });
    expect(outcome).toMatchObject({ status: 'ready', authority: 'active', source: 'destination', referenceGuardRevision: 1, controlRevision: 2 });
    expect(requests).toEqual(['page']);
  });

  it('refuses a phase change across Profile pages', async () => {
    const control = { status: 'present' as const, revision: 2, content: { t: 'plain' as const, v: {
      v: 1 as const, phase: 'active' as const, sourceSettingsVersion: 4, migratedLogicalRevision: 1, inventory: [],
    } } };
    const input = { mode: 'plain' as const, material: null,
      readPage: async (cursor?: string) => ({ status: 'listed' as const, rows: [], nextCursor: cursor ? null : 'last', complete: true,
        diagnostics: [], referenceGuardRevision: 1, transferControl: control }),
      readReferenceGuard: async () => ({ status: 'ready' as const, revision: 1 }),
      readTransfer: async () => control,
    };
    expect(await loadProfileCatalogV1(input)).toMatchObject({ status: 'ready', authority: 'active', controlRevision: 2,
      control: { record: { phase: 'active' }, revision: 2 } });
    expect(await loadProfileCatalogV1({ ...input, readTransfer: async () => ({ status: 'deleted', revision: 3 }) }))
      .toEqual({ status: 'unavailable', reason: 'reference-conflict' });
  });

  it('starts both trailing reads together after multiple active Profile pages', async () => {
    const control = { status: 'present' as const, revision: 2, content: { t: 'plain' as const, v: {
      v: 1 as const, phase: 'active' as const, sourceSettingsVersion: 4, migratedLogicalRevision: 1, inventory: [],
    } } };
    const guardStarted = Promise.withResolvers<void>();
    const finishGuard = Promise.withResolvers<void>();
    let enumerated = false;
    let transferStartedAfterEnumeration = false;
    const loading = loadProfileCatalogV1({
      mode: 'plain', material: null,
      readPage: async cursor => {
        enumerated = cursor === 'last';
        return { status: 'listed', rows: [], nextCursor: enumerated ? null : 'last', complete: true, diagnostics: [],
          referenceGuardRevision: 1, transferControl: control };
      },
      readReferenceGuard: async () => {
        guardStarted.resolve();
        await finishGuard.promise;
        return { status: 'ready', revision: 1 };
      },
      readTransfer: async () => {
        transferStartedAfterEnumeration = enumerated;
        return control;
      },
      readSource: async () => { throw new Error('stale_source_must_not_be_disclosed'); },
    });
    await guardStarted.promise;
    try {
      expect(transferStartedAfterEnumeration).toBe(true);
    } finally {
      finishGuard.resolve();
      expect(await loading).toMatchObject({ status: 'ready', authority: 'active', controlRevision: 2 });
    }
  });

  it('distinguishes authenticated absent transfer authority from an active empty catalog', async () => {
    const result = await loadProfileCatalogV1({ mode: 'plain', material: null,
      readPage: async () => ({ status: 'listed', rows: [], nextCursor: null, complete: true,
        diagnostics: [], referenceGuardRevision: 1, transferControl: { status: 'absent' } }),
      readReferenceGuard: async () => ({ status: 'ready', revision: 1 }),
      readTransfer: async () => ({ status: 'absent' }),
    });
    expect(result).toMatchObject({ status: 'ready', authority: 'inactive', control: null });
  });
  it('drains a 257-Profile inventory and rechecks its reference guard', async () => {
    const pages: ProfileRowsListResponseV1[] = [
      { status: 'listed', rows: Array.from({ length: 256 }, (_, index) => ({
        id: `profile-${index}`, revision: 1, content: { t: 'plain', v: record(`profile-${index}`) },
      })), nextCursor: 'last', complete: true, diagnostics: [], referenceGuardRevision: 9, transferControl: { status: 'absent' } },
      { status: 'listed', rows: [{ id: 'profile-256', revision: 3,
        content: { t: 'plain', v: record('profile-256') } }],
        nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: 9, transferControl: { status: 'absent' } },
    ];
    const result = await loadProfileCatalogV1({ mode: 'plain', material: null,
      readPage: async (cursor) => pages[cursor === undefined ? 0 : 1]!,
      readReferenceGuard: async () => ({ status: 'ready', revision: 9 }),
      readTransfer: async () => ({ status: 'absent' }),
    });
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') throw new Error('expected complete inventory');
    expect(result.records).toHaveLength(257);
    expect(result.records[256]).toMatchObject({ record: { id: 'profile-256' }, revision: 3 });
  });

  it('fences one census cut once: after the legacy source read when one follows, otherwise after enumeration', async () => {
    let guardReads = 0;
    let transferReads = 0;
    let guardRevision = 4;
    let transfer: ProfileTransferRowReadResponseV1 = { status: 'absent' };
    const input = { mode: 'plain' as const, material: null,
      readPage: async () => ({ status: 'listed' as const, rows: [], nextCursor: null, complete: true,
        diagnostics: [], referenceGuardRevision: 4, transferControl: { status: 'absent' as const } }),
      readReferenceGuard: async () => { guardReads++; return { status: 'ready' as const, revision: guardRevision }; },
      readTransfer: async () => { transferReads++; return transfer; },
      readSource: async () => ({}),
    };
    expect(await loadProfileCatalogV1(input)).toMatchObject({ status: 'ready', referenceGuardRevision: 4 });
    expect({ guardReads, transferReads }).toEqual({ guardReads: 1, transferReads: 1 });
    // A row or control change anywhere after the census cut is still refused.
    expect(await loadProfileCatalogV1({ ...input, readSource: async () => { guardRevision = 5; return {}; } }))
      .toEqual({ status: 'unavailable', reason: 'reference-conflict' });
    guardRevision = 4;
    expect(await loadProfileCatalogV1({ ...input, readSource: async () => { transfer = { status: 'deleted', revision: 1 }; return {}; } }))
      .toEqual({ status: 'unavailable', reason: 'reference-conflict' });
  });

  it('refuses a phantom insertion after enumeration instead of admitting an incomplete reference census', async () => {
    const result = await loadProfileCatalogV1({ mode: 'plain', material: null,
      readPage: async () => ({ status: 'listed', rows: [], diagnostics: [], nextCursor: null,
        complete: true, referenceGuardRevision: 9, transferControl: { status: 'absent' } }),
      readReferenceGuard: async () => ({ status: 'ready', revision: 10 }),
      readTransfer: async () => ({ status: 'absent' }),
    });
    expect(result).toEqual({ status: 'unavailable', reason: 'reference-conflict' });
  });
});
