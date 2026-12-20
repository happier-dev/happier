import { roleInstructionsFromTextV1 } from '../roles/roleInstructionsV1.js';
import { admitAccountWritePolicy } from '../../crypto/accountScopedCipher.js';
import { describe, expect, it } from 'vitest';
import { PromptLibraryRecordV1Schema, PromptLibraryRowMutationV1Schema, PromptLibraryRowMutationResponseV1Schema, StoredPromptLibraryRecordV1Schema, openPromptLibraryContentV1, sealPromptLibraryContentV1 } from './promptLibraryRowsV1.js';
import { PromptFoldersV1WriteSchema } from './promptFoldersV1.js';
import { applyReachRulesChangeV1 } from '../../reach/reachRulesChangeV1.js';
import { PromptLibraryRowReadResponseV1Schema, PromptLibraryRowsListResponseV1Schema } from './promptLibraryRowsV1.js';
import { migrateStackSkillRulesV1 } from './skills/convertStackSkillEntriesV1.js';
import { PromptStackEntryV1StoredSchema } from './promptStacksV1.js';
import { PromptExternalLinksV1Schema } from './promptExternalLinksV1.js';
import { openAccountScopedBlobCiphertext } from '../../crypto/accountScopedCipher.js';
import { PROMPT_LIBRARY_ACCOUNT_CIPHER_KIND_V1 } from './promptLibraryRowsV1.js';

describe('Prompt library Account catalog rows', () => {
  it('reads IR-101a migration output with additive stored fields through both HTTP consumers, keeping writes and routing closed', () => {
    const entry = PromptStackEntryV1StoredSchema.parse({ id: 'legacy-skill', enabled: true,
      placement: 'skill_instructions', ref: { kind: 'bundle', artifactId: 'review' } });
    const value = migrateStackSkillRulesV1({ v: 1, rules: [] }, [entry], { kind: 'account' },
      { skillIds: new Set(['review']), nowMs: 8 });
    const record = PromptLibraryRecordV1Schema.parse({ key: 'skill-rules', value });
    const content = sealPromptLibraryContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'plain' }), record, mode: 'plain', material: null });
    expect(value.consumedLegacyEntryIds).toEqual(['migrated-stack:account:legacy-skill']);
    // A stored producer may add fields; only the persisted record is open, never the HTTP envelope.
    const stored = { t: 'plain', v: { ...record, futureRecord: true, value: { ...value, futureValue: true,
      rules: value.rules.map(rule => ({ ...rule, futureRule: true, target: { ...rule.target, futureTarget: true } })) } } };
    const exact = PromptLibraryRowReadResponseV1Schema.parse({ status: 'present', revision: 9, content: stored });
    expect(exact).toEqual({ status: 'present', revision: 9, content });
    const listed = PromptLibraryRowsListResponseV1Schema.parse({ status: 'listed', rows: [{ key: 'skill-rules', revision: 9, content: stored }] });
    expect(listed).toEqual({ status: 'listed', rows: [{ key: 'skill-rules', revision: 9, content }] });
    if (listed.status !== 'listed') throw new Error('Expected catalog');
    expect(openPromptLibraryContentV1({ key: 'skill-rules', mode: 'plain', material: null, content: listed.rows[0]!.content }))
      .toEqual({ status: 'opened', record });
    expect(openPromptLibraryContentV1({ key: 'coding', mode: 'plain', material: null, content: listed.rows[0]!.content }))
      .toEqual({ status: 'unavailable', reason: 'invalid-stored-content' });
    expect(PromptLibraryRowMutationV1Schema.safeParse({ expectedRevision: 9, content: stored }).success).toBe(false);
    expect(PromptLibraryRowsListResponseV1Schema.safeParse({ status: 'listed', future: true, rows: [] }).success).toBe(false);
    expect(PromptLibraryRowReadResponseV1Schema.safeParse({ status: 'present', revision: 9, content, future: true }).success).toBe(false);
    expect(PromptLibraryRowReadResponseV1Schema.safeParse({ status: 'present', revision: 9, content: { ...content, future: true } }).success).toBe(false);
    expect(PromptLibraryRowReadResponseV1Schema.safeParse({ status: 'present', revision: 9,
      content: { t: 'encrypted', c: 'opaque', future: true } }).success).toBe(false);
    expect(PromptLibraryRowsListResponseV1Schema.safeParse({ status: 'listed', rows: [{ key: 'skill-rules', revision: 9,
      content: { t: 'plain', v: { key: 'skill-rules', value: { ...value, consumedLegacyEntryIds: [42] } } } }] }).success).toBe(false);
  });
  it.each(['plain', 'e2ee'] as const)('omits syncMode from real %s receipt writes while stored reads retain the manual projection', mode => {
    const value = PromptExternalLinksV1Schema.parse({ v: 1, links: [{
      id: 'receipt', artifactId: 'skill', assetTypeId: 'agents.skill', scope: 'user', machineId: 'machine',
      externalRef: { relativePath: 'lint' }, baseDigest: 'sha256:installed',
    }] });
    expect(value.links[0]?.syncMode).toBe('manual');
    const record = PromptLibraryRecordV1Schema.parse({ key: 'external-links', value });
    const material = mode === 'plain' ? null : { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(21) };
    const content = sealPromptLibraryContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), record, mode, material });
    const mutation = PromptLibraryRowMutationV1Schema.parse({ expectedRevision: 4, content });
    const wireRecord = mutation.content?.t === 'plain' ? mutation.content.v
      : mutation.content?.t === 'encrypted' && material
        ? openAccountScopedBlobCiphertext({ kind: PROMPT_LIBRARY_ACCOUNT_CIPHER_KIND_V1,
          material, ciphertext: mutation.content.c })?.value : undefined;
    expect(wireRecord).toEqual({ key: 'external-links', value: { v: 1, links: [{
      id: 'receipt', artifactId: 'skill', assetTypeId: 'agents.skill', scope: 'user', machineId: 'machine',
      externalRef: { relativePath: 'lint' }, baseDigest: 'sha256:installed',
    }] } });
    expect(openPromptLibraryContentV1({ key: 'external-links', mode, material, content: mutation.content }))
      .toEqual({ status: 'opened', record: { key: 'external-links', value } });
  });

  it.each([undefined, 'manual', 'export_on_save', 'read_only'])('reads retained receipt mode %s as manual and omits it on the next write', syncMode => {
    const link = { id: 'legacy', artifactId: 'skill', assetTypeId: 'claude.command', scope: 'user', machineId: 'machine',
      externalRef: { relativePath: 'lint.md' }, ...(syncMode === undefined ? {} : { syncMode }) };
    const opened = openPromptLibraryContentV1({ key: 'external-links', mode: 'plain', material: null,
      content: { t: 'plain', v: { key: 'external-links', value: { v: 1, links: [link] } } } });
    expect(opened).toEqual({ status: 'opened', record: { key: 'external-links', value: { v: 1,
      links: [{ ...link, syncMode: 'manual' }] } } });
    if (opened.status !== 'opened') throw new Error('Expected retained receipt to open');
    const written = sealPromptLibraryContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'plain' }), record: opened.record, mode: 'plain', material: null });
    expect(written).not.toHaveProperty('v.value.links.0.syncMode');
  });

  it.each(['plain', 'e2ee'] as const)('passes real reach-rule output through the strict %s skill-rules row and its opener', mode => {
    let id = 0;
    const rules = applyReachRulesChangeV1([], { kind: 'replace', rules: [
      { target: { t: 'allMachines' }, enabled: true },
      { target: { t: 'project', projectKey: 'project' }, enabled: false },
      { target: { t: 'allMachines' }, agentId: 'gemini', enabled: false },
    ] }, { nowMs: 8, newId: () => `rule-${++id}` });
    const record = PromptLibraryRecordV1Schema.parse({ key: 'skill-rules', value: { v: 1,
      rules: rules.map(rule => ({ ...rule, skillId: 'lint' })) } });
    const material = mode === 'plain' ? null : { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(23) };
    const content = sealPromptLibraryContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), record, mode, material });
    expect(PromptLibraryRowMutationV1Schema.parse({ expectedRevision: 4, content })).toEqual({ expectedRevision: 4, content });
    const row = PromptLibraryRowReadResponseV1Schema.parse({ status: 'present', revision: 5, content });
    if (row.status !== 'present') throw new Error('Expected produced row to be present');
    expect(openPromptLibraryContentV1({ key: 'skill-rules', mode, material, content: row.content }))
      .toEqual({ status: 'opened', record });
    expect(openPromptLibraryContentV1({ key: 'folders', mode, material, content: row.content }))
      .toEqual({ status: 'unavailable', reason: 'invalid-stored-content' });
    expect(PromptLibraryRowReadResponseV1Schema.safeParse({ status: 'present', revision: 5, content, unexpected: true }).success).toBe(false);
  });

  it('admits skill rules and rejects duplicate item/place/agent rules while reading additive stored fields', () => {
    const rule = { id: 'rule', skillId: 'skill', target: { t: 'allMachines' }, enabled: true, createdAt: 1, updatedAt: 1 };
    const record = { key: 'skill-rules', value: { v: 1, rules: [rule] } };
    expect(PromptLibraryRecordV1Schema.safeParse(record).success).toBe(true);
    expect(PromptLibraryRecordV1Schema.safeParse({ ...record, value: { v: 1, rules: [rule, { ...rule, id: 'other' }] } }).success).toBe(false);
    expect(PromptLibraryRecordV1Schema.safeParse({ ...record, value: { v: 1, rules: [rule, { ...rule, id: 'other', agentId: 'codex' }] } }).success).toBe(true);
    expect(StoredPromptLibraryRecordV1Schema.parse({ ...record, future: true, value: { ...record.value, future: true,
      rules: [{ ...rule, future: true, target: { ...rule.target, future: true } }] } })).toEqual(record);
  });
  it('rejects uncaptured first writes, including an absent tombstone', () => {
    const content = { t: 'plain', v: { key: 'folders', value: { v: 1, folders: [] } } };
    expect(PromptLibraryRowMutationV1Schema.safeParse({ expectedRevision: 'absent', content }).success).toBe(false);
    expect(PromptLibraryRowMutationV1Schema.safeParse({ expectedRevision: 'absent', content: null }).success).toBe(false);
  });
  it('admits captured source Settings CAS only for first destination authority', () => {
    const content = { t: 'plain', v: { key: 'folders', value: { v: 1, folders: [] } } };
    expect(PromptLibraryRowMutationV1Schema.safeParse({ expectedRevision: 'absent', sourceSettingsVersion: 7, content }).success).toBe(true);
    expect(PromptLibraryRowMutationV1Schema.safeParse({ expectedRevision: 4, sourceSettingsVersion: 7, content }).success).toBe(false);
    expect(PromptLibraryRowMutationV1Schema.safeParse({ expectedRevision: 'absent', sourceSettingsVersion: 7, content: null }).success).toBe(false);
    expect(PromptLibraryRowMutationResponseV1Schema.safeParse({ status: 'settings-conflict', revision: 8 }).success).toBe(true);
  });
  it('rejects ambiguous duplicate entry identities before catalog activation', () => {
    expect(PromptLibraryRecordV1Schema.safeParse({ key: 'folders', value: { v: 1,
      folders: [{ id: 'folder', name: 'First' }, { id: 'folder', name: 'Second' }] } }).success).toBe(false);
  });

  it.each(['plain', 'e2ee'] as const)('stores personal placement for every Artifact kind in the existing %s folders row', mode => {
    const record = { key: 'folders', value: { v: 1,
      folders: [{ id: 'root', name: 'Library' }, { id: 'child', name: 'Research', parentId: 'root' }],
      artifactHeadersById: {
        'workflow-id': { folderId: 'child', tags: ['daily'] },
        'memory-id': { folderId: null, tags: ['facts'] },
      },
    } };
    const parsed = PromptLibraryRecordV1Schema.parse(record);
    const material = mode === 'plain' ? null : { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(9) };
    expect(openPromptLibraryContentV1({ key: 'folders', mode, material,
      content: sealPromptLibraryContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), record: parsed, mode, material,
        randomBytes: length => new Uint8Array(length).fill(2) }) })).toEqual({ status: 'opened', record });
    expect(StoredPromptLibraryRecordV1Schema.parse({ ...record, future: true,
      value: { ...record.value, future: true, artifactHeadersById: {
        ...record.value.artifactHeadersById, 'workflow-id': { ...record.value.artifactHeadersById['workflow-id'], future: true },
      } } })).toEqual(record);
  });

  it('transfers retained topology without repair while semantic folder writes refuse dangling parents and cycles', () => {
    const retained = { key: 'folders', value: { v: 1, folders: [{ id: 'orphan', name: 'Retained', parentId: 'missing' }] } };
    expect(StoredPromptLibraryRecordV1Schema.parse(retained)).toEqual(retained);
    expect(openPromptLibraryContentV1({ key: 'folders', mode: 'plain', material: null,
      content: sealPromptLibraryContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'plain' }), record: PromptLibraryRecordV1Schema.parse(retained), mode: 'plain', material: null }),
    })).toEqual({ status: 'opened', record: retained });
    expect(PromptFoldersV1WriteSchema.safeParse(retained.value).success).toBe(false);
    const cyclic = { key: 'folders', value: { v: 1, folders: [
      { id: 'a', name: 'A', parentId: 'b' }, { id: 'b', name: 'B', parentId: 'a' },
    ] } };
    expect(PromptLibraryRecordV1Schema.parse(cyclic)).toEqual(cyclic);
    expect(PromptFoldersV1WriteSchema.safeParse(cyclic.value).success).toBe(false);
    expect(StoredPromptLibraryRecordV1Schema.safeParse({ key: 'folders', value: { v: 1,
      folders: [{ id: 'broken', name: 42 }],
    } }).success).toBe(false);
  });

  it('opens retained placements and nested extras without letting malformed known catalogs become empty', () => {
    const stored = StoredPromptLibraryRecordV1Schema.parse({ key: 'coding', future: true, value: { v: 1, future: true,
      scope: { kind: 'coding', future: true }, entries: [{ id: 'skill', ref: { kind: 'bundle', artifactId: 'bundle', future: true },
        enabled: true, placement: 'skill_instructions', maxChars: 1000, future: true }] } });
    expect(stored.value).toMatchObject({ entries: [{ id: 'skill', placement: 'skill_instructions', maxChars: 1000 }] });
    expect(stored).not.toHaveProperty('future');
    expect(StoredPromptLibraryRecordV1Schema.safeParse({ key: 'invocations', value: { v: 1, entries: [{ id: 'broken' }] } }).success).toBe(false);
    expect(StoredPromptLibraryRecordV1Schema.safeParse({ key: 'registry-sources', value: { v: 9, sources: [] } }).success).toBe(false);
  });

  it('keeps Plain keyless, binds encrypted content to the catalog address and refuses unavailable material', () => {
    const record = PromptLibraryRecordV1Schema.parse({ key: 'role-overrides', value: { v: 1,
      overrides: { reviewer: { roleId: 'reviewer', workspaceWrites: 'deny', instructionsOverride: roleInstructionsFromTextV1('Keep deny') } } } });
    const plain = sealPromptLibraryContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'plain' }), record, mode: 'plain', material: null });
    expect(openPromptLibraryContentV1({ key: 'role-overrides', mode: 'plain', material: null, content: plain })).toEqual({ status: 'opened', record });
    const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(4) };
    const encrypted = sealPromptLibraryContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), record, mode: 'e2ee', material, randomBytes: length => new Uint8Array(length).fill(7) });
    expect(openPromptLibraryContentV1({ key: 'role-overrides', mode: 'e2ee', material, content: encrypted })).toEqual({ status: 'opened', record });
    expect(openPromptLibraryContentV1({ key: 'coding', mode: 'e2ee', material, content: encrypted })).toMatchObject({ status: 'unavailable', reason: 'invalid-stored-content' });
    expect(openPromptLibraryContentV1({ key: 'role-overrides', mode: 'e2ee', material: null, content: encrypted })).toMatchObject({ status: 'unavailable', reason: 'encryption-material-unavailable' });
    expect(openPromptLibraryContentV1({ key: 'role-overrides', mode: 'plain', material: null, content: encrypted })).toMatchObject({ status: 'unavailable', reason: 'account-mode-mismatch' });
  });
});
