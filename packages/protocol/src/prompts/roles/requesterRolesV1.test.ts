import { ExternalActionRequestEnvelopeV1Schema } from '../../actions/externalActionApi.js';
import { describe, expect, it } from 'vitest';

import type { RoleSourceInventoryV1 } from './accountRoleActions.js';
import { BUILT_IN_ROLES_V1 } from './builtInRolesV1.js';
import { resolveRoleSelectionV1 } from './resolveRoleSelectionV1.js';
import { describeRoleLeftOutV1 } from './roleLeftOutV1.js';
import { projectRequesterRolesV1, readRequesterRoleOverridesV1, readRequesterRoleSourcesV1, RequesterRolesV1Schema } from './requesterRolesV1.js';

const inline = (text: string) => [{ kind: 'inline' as const, id: 'inline', scope: 'session' as const, text }];
const reference = { kind: 'reference' as const, id: 'style', scope: 'user_prompt' as const, enabled: true,
  ref: { kind: 'doc' as const, artifactId: 'library-document' } };
const role = (name: string, fields: Readonly<Record<string, unknown>> = {}) => ({ name, instructions: inline(`${name} text`),
  runsAs: { kind: 'background_run' as const, intent: 'task' as const }, workspaceWrites: 'deny' as const,
  secondOpinion: 'off' as const, enabled: true, ...fields });
const entry = (roleId: string, value: ReturnType<typeof role>) => ({ roleId, role: value, shared: false, viewOnly: false, migratedFromV0_2: false });
const inventory = (entries: RoleSourceInventoryV1['entries'], status: RoleSourceInventoryV1['status'] = 'ready'): RoleSourceInventoryV1 => ({
  status, entries: [...Object.entries(BUILT_IN_ROLES_V1).map(([roleId, value]) => ({ roleId, role: value, shared: false, viewOnly: false,
    migratedFromV0_2: false })), ...entries], diagnostics: [] });
const changes = { status: 'ready' as const, overrides: { reviewer: { roleId: 'reviewer', instructionsOverride: inline('My review rules') } } };

describe("a guest's Roles for one start on another person's computer", () => {
  it("brings their changes and their own Roles, and answers the computer's two questions from them", () => {
    const roles = projectRequesterRolesV1({ overrides: changes, inventory: inventory([entry('guest-scout', role('Scout'))]) });
    expect(RequesterRolesV1Schema.parse(roles)).toEqual(roles);
    expect(readRequesterRoleOverridesV1(roles)).toEqual(changes);
    expect(readRequesterRoleSourcesV1(roles)).toMatchObject({ status: 'ready', entries: [{ roleId: 'guest-scout', role: { name: 'Scout' } }] });
    // The computer has the built-in Roles itself.
    expect(JSON.stringify(roles)).not.toContain(BUILT_IN_ROLES_V1.second_opinion.name);
  });

  it('says so when a part could not be read, and never calls that "no Roles"', () => {
    const roles = projectRequesterRolesV1({ overrides: { status: 'unavailable', reason: 'source-unavailable' } });
    for (const unread of [roles, projectRequesterRolesV1({}), undefined]) {
      expect(readRequesterRoleOverridesV1(unread)).toMatchObject({ status: 'unavailable' });
      expect(readRequesterRoleSourcesV1(unread)).toMatchObject({ status: 'partial', entries: [] });
    }
    // A Review needs only the changes, so an unreadable list doesn't stop it.
    expect(readRequesterRoleOverridesV1(projectRequesterRolesV1({ overrides: changes }))).toEqual(changes);
  });

  it('takes the Roles it could read, and says which one it could not', () => {
    const roles = projectRequesterRolesV1({ inventory: { ...inventory([entry('guest-scout', role('Scout'))], 'partial'),
      diagnostics: [{ source: 'artifact', artifactId: 'broken', reason: 'invalid_stored_content' }] } });
    const sources = readRequesterRoleSourcesV1(roles);
    expect(sources).toMatchObject({ status: 'ready', entries: [{ roleId: 'guest-scout' }] });
    const leftOut = { roleId: 'broken', name: 'broken', reason: 'unreadable' } as const;
    expect(resolveRoleSelectionV1({ roleId: 'broken', roleSourceInventory: sources })).toMatchObject({ ok: false, refusal: { roleLeftOut: leftOut } });
    // No name could be read, so the sentence shows none.
    expect(describeRoleLeftOutV1(leftOut)).not.toContain('broken');
    expect(resolveRoleSelectionV1({ roleId: 'scout', roleSourceInventory: sources })).toMatchObject({ ok: true });
  });

  it('copies a fixed list of fields and names each Role it has to leave out', () => {
    const engine = { agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'model-1', effort: 'high' };
    const roles = projectRequesterRolesV1({ overrides: { status: 'ready', overrides: {
      reviewer: { roleId: 'reviewer', instructionsOverride: [...inline('Read the guide'), reference] } } },
    inventory: inventory([
      entry('kept', role('Kept', { engine, automations: [], laterField: 'secret-value' })),
      entry('guided', role('Guided', { instructions: [reference] })),
      entry('own-provider', role('Own Provider', { engine: { ...engine, providerConnectionId: 'connection-1' } })),
      entry('plugin:some.plugin/helper', role('Helper')),
    ]) });
    expect(readRequesterRoleSourcesV1(roles).entries).toEqual([entry('kept', role('Kept', { engine }))]);
    expect(roles.leftOut).toEqual([
      { roleId: 'reviewer', name: BUILT_IN_ROLES_V1.reviewer.name, reason: 'library_document' },
      { roleId: 'guided', name: 'Guided', reason: 'library_document' },
      { roleId: 'own-provider', name: 'Own Provider', reason: 'provider_connection' },
      { roleId: 'plugin:some.plugin/helper', name: 'Helper', reason: 'plugin' },
    ]);
    // Such a Role is refused with its reason, also when the rest of the list couldn't be read and a built-in one has its id.
    for (const inventoryRead of [roles, { ...roles, own: { status: 'unavailable' as const } }]) {
      expect(resolveRoleSelectionV1({ roleId: 'reviewer', roleSourceInventory: readRequesterRoleSourcesV1(inventoryRead) }))
        .toEqual({ ok: false, refusal: { code: 'role_target_unavailable', roleId: 'reviewer', roleLeftOut: roles.leftOut[0] } });
    }
    for (const absent of ['secret-value', 'automations', 'connection-1', 'library-document']) expect(JSON.stringify(roles)).not.toContain(absent);
  });

  it('brings of their own Roles only those a Workflow names', () => {
    const roles = projectRequesterRolesV1({ roleIds: new Set(['guest-scout']), overrides: { status: 'ready', overrides: { ...changes.overrides,
      'plugin:some.plugin/helper': { roleId: 'plugin:some.plugin/helper', instructionsOverride: inline('Helper rules') } } },
      inventory: inventory([entry('guest-scout', role('Scout')), entry('other', role('Other'))]) });
    expect(readRequesterRoleSourcesV1(roles).entries.map(({ roleId }) => roleId)).toEqual(['guest-scout']);
    expect(JSON.stringify(roles)).not.toMatch(/Other|Helper rules/u);
    // A built-in Workflow names built-in Roles only on the other computer, so a changed one always goes along.
    expect(readRequesterRoleOverridesV1(roles)).toEqual(changes);
  });

  it('brings only the Role a Session starts with, and no other change', () => {
    const helper = { roleId: 'guest-scout', instructionsOverride: inline('My scout rules') };
    const person = { overrides: { status: 'ready' as const, overrides: { ...changes.overrides, 'guest-scout': helper } },
      inventory: inventory([entry('guest-scout', role('Scout')), entry('guided', role('Guided', { instructions: [reference] })), entry('other', role('Other'))]) };
    const scout = projectRequesterRolesV1({ ...person, roleIds: 'guest-scout' });
    expect(readRequesterRoleSourcesV1(scout).entries.map(({ roleId }) => roleId)).toEqual(['guest-scout']);
    expect(readRequesterRoleOverridesV1(scout)).toEqual({ status: 'ready', overrides: { 'guest-scout': helper } });
    expect(scout.leftOut).toEqual([]);
    const guided = projectRequesterRolesV1({ ...person, roleIds: 'guided' });
    expect(guided).toEqual({ changes: { status: 'ready', overrides: {} }, own: { status: 'ready', entries: [] },
      leftOut: [{ roleId: 'guided', name: 'Guided', reason: 'library_document' }] });
  });

  it('refuses a readable start that brings a second Role', () => {
    const person = { overrides: changes, inventory: inventory([entry('guest-scout', role('Scout')), entry('other', role('Other'))]) };
    const envelope = (roleIds?: string) => ExternalActionRequestEnvelopeV1Schema.safeParse({ v: 1, input: {},
      startValues: { roles: projectRequesterRolesV1({ ...person, ...(roleIds ? { roleIds } : {}) }) } });
    expect(envelope('guest-scout').success).toBe(true);
    expect(envelope().success).toBe(false);
  });
});
