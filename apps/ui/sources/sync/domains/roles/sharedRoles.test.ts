import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { describe, expect, it } from 'vitest';
import { buildRoleCatalog, createRoleCatalogProjection, parseRolesListOutput } from './roleCatalog';

const role = { name: 'Builder', instructions: roleInstructionsFromTextV1('Build carefully'), runsAs: { kind: 'session' as const }, workspaceWrites: 'allow' as const, secondOpinion: 'off' as const, enabled: true };
const item = { roleId: 'shared-role', role, shared: true, viewOnly: true, migratedFromV0_2: false, revision: { headerVersion: 1, bodyVersion: 1 } };

describe('shared role Settings layer', () => {
  it('projects reader overrides of disabled Roles without granting execution admission', () => {
    const engine = { agentTargetKey: 'agent:example.agents/external', modelId: 'reader-model' };
    const entries = buildRoleCatalog({ items: [{ ...item, role: { ...role, enabled: false } }], overrides: {
      [item.roleId]: { roleId: item.roleId, instructionsOverride: roleInstructionsFromTextV1('Reader instructions'), engine },
    } });
    expect(entries[0]?.role).toMatchObject({ enabled: false, instructions: roleInstructionsFromTextV1('Reader instructions'), engine });
    expect(role.instructions).toEqual(roleInstructionsFromTextV1('Build carefully'));
  });

  it('reuses equal projected entries and arrays while updating only a changed role or override', () => {
    const project = createRoleCatalogProjection();
    const first = { items: parseRolesListOutput({ items: [item, { ...item, roleId: 'other-role' }] })!.items, overrides: {} };
    const before = project(first);
    expect(project(structuredClone(first))).toBe(before);
    const changed = project({ ...first, items: parseRolesListOutput({ items: [item, { ...item, roleId: 'other-role', role: { ...role, instructions: roleInstructionsFromTextV1('Other changed') } }] })!.items });
    expect(changed[0]).toBe(before[0]);
    expect(changed[1]).not.toBe(before[1]);
    const overridden = project({ ...first, overrides: { 'other-role': { roleId: 'other-role', instructionsOverride: roleInstructionsFromTextV1('Reader override') } } });
    expect(overridden[0]).toBe(before[0]);
    expect(overridden[1]?.role.instructions).toEqual(roleInstructionsFromTextV1('Reader override'));
    expect(project({ items: [], overrides: {} })).toEqual([]);
  });
  it('retains shared source and view access while applying only the reader’s local override', () => {
    const parsed = parseRolesListOutput({ items: [item] })!;
    expect(parsed.choicesComplete).toBe(false);
    const entry = buildRoleCatalog({ items: parsed.items, overrides: { 'shared-role': { roleId: 'shared-role', instructionsOverride: roleInstructionsFromTextV1('My instructions'), workspaceWrites: 'deny' } } })[0]!;
    expect(entry).toMatchObject({ source: 'shared', viewOnly: true, role: { instructions: roleInstructionsFromTextV1('My instructions'), workspaceWrites: 'deny' } });
    expect(parseRolesListOutput({ items: [{ roleId: item.roleId, role: item.role }], sourceStatus: 'ready' }))
      .toMatchObject({ items: [], choicesComplete: false });
  });

  it('follows the current source revision while retaining local per-field overrides', () => {
    const project = (instructions: string) => buildRoleCatalog({
      items: parseRolesListOutput({ items: [{ ...item, role: { ...role, instructions: roleInstructionsFromTextV1(instructions) }, viewOnly: false, revision: { headerVersion: 2, bodyVersion: 2 } }] })!.items,
      overrides: { 'shared-role': { roleId: 'shared-role', workspaceWrites: 'deny' } },
    });
    expect(project('New owner instructions')[0]).toMatchObject({ source: 'shared', viewOnly: false, role: { instructions: roleInstructionsFromTextV1('New owner instructions'), workspaceWrites: 'deny' } });
    expect(buildRoleCatalog({ items: parseRolesListOutput({ items: [] })!.items, overrides: { 'shared-role': { roleId: 'shared-role', workspaceWrites: 'deny' } } })).toEqual([]);
  });
});
