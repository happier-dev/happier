import { expect, it, vi } from 'vitest';

import { AcpCatalogDefinitionV1Schema } from '../acp/catalog/catalogSchemasV1.js';
import { formatSharedSavedSecretRefV1 } from '../account/settings/savedSecretReferenceV1.js';
import { prepareKeptOwnAgentsV1 } from '../sessions/creation/restrictedSessionStartValuesV1.js';
import { ArmedWorkflowVersionsV1Schema, readHeldStartRenewalV1, readKeptAccountsStateV1, type OwnAgentVersionSourceV1 } from './armedWorkflowCopyV1.js';

const definition = (id: string, updatedAt = 1) => AcpCatalogDefinitionV1Schema.parse({ id, name: id, title: id, launch: { kind: 'command', command: `/bin/${id}` },
  env: { MODE: { t: 'literal', v: 'quiet' }, API_KEY: { t: 'savedSecret', secretId: formatSharedSavedSecretRefV1(`${id}-key`) } }, createdAt: 1, updatedAt });
const target = (definitionId: string) => ({ kind: 'agent' as const, identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId });
const keep = (source: OwnAgentVersionSourceV1, ids: readonly string[], values = new Map([['mine-key', 'a-key'], ['other-key', 'b-key']])) => prepareKeptOwnAgentsV1(ids.map(target), {
  readOwnAgentVersionSource: async () => source,
  readSavedSecretValues: vi.fn(async refs => new Map(refs.flatMap(ref => [...values].flatMap(([id, value]) =>
    formatSharedSavedSecretRefV1(id) === ref ? [[ref, { value, sendable: true }] as const] : [])))) });

it('calls a kept schedule older once its own Agent or that Agent’s saved key changed or was deleted, and not for anything else', async () => {
  const then: OwnAgentVersionSourceV1 = { definitions: [definition('mine'), definition('other')], secretRevisions: new Map([['mine-key', 1], ['other-key', 1]]) };
  const kept = await keep(then, ['mine']);
  if (!kept.ok) throw new Error('Expected the Agent');
  expect(kept.ownAgents).toMatchObject([{ definition: { id: 'mine' }, secretEnvironment: { API_KEY: 'a-key' } }]);
  // What stays beside the schedule names the Agent and the key, and holds neither.
  expect(JSON.stringify(kept.versions)).not.toMatch(/a-key"|\/bin\//u);
  const set = { enabled: true, placements: [{ machineId: 'theirs' }], context: { armedWorkflow: ArmedWorkflowVersionsV1Schema.parse({ bodyVersions: {},
    holder: { kind: 'computer', accountId: 'somebody', machineId: 'theirs', installationId: 'installation' }, ownAgents: kept.versions }) } };
  const state = (now: OwnAgentVersionSourceV1 | null) => readKeptAccountsStateV1(set, [], now);
  expect(state(then)).toBe('current');
  expect(state({ definitions: [definition('mine'), definition('other', 2)], secretRevisions: new Map([['mine-key', 1], ['other-key', 2]]) })).toBe('current');
  expect(state({ ...then, definitions: [definition('mine', 2)] })).toBe('outdated');
  expect(state({ ...then, secretRevisions: new Map([['mine-key', 2]]) })).toBe('outdated');
  expect(state({ ...then, definitions: [definition('other')] })).toBe('outdated');
  expect(state({ ...then, secretRevisions: new Map() })).toBe('outdated');
  // Not read yet is not "deleted".
  expect(state(null)).toBe('current');
});

it('starts a schedule again by itself only after Restricted access, never after a sign-out by hand', () => {
  const renewal = (reason: string, enabled = true) => readHeldStartRenewalV1({ enabled, scheduleHolds: [{ reason: 'open_occurrence' }, { reason }] });
  expect(['sign_in_ended', 'signed_out', 'machine_restricted', 'machine_access_ended', 'open_occurrence'].map(reason => renewal(reason)))
    .toEqual(['again', 'never', 'never', 'never', null]);
  expect(renewal('sign_in_ended', false)).toBeNull();
});

it('keeps no deleted Agent or key, and fails when one that is there can’t be read', async () => {
  const keys = new Map([['mine-key', 1]]);
  for (const source of [{ definitions: [], secretRevisions: keys }, { definitions: [definition('mine')], secretRevisions: new Map() }]) {
    const kept = await keep(source, ['mine']);
    if (!kept.ok) throw new Error('Expected a copy without the Agent');
    expect(kept.ownAgents).toEqual([]);
    // Saved again it is as new as it can be, so nothing saves it over and over.
    expect(readKeptAccountsStateV1({ enabled: true, placements: [{ machineId: 'theirs' }], context: { armedWorkflow: { bodyVersions: {}, ownAgents: kept.versions,
      holder: { kind: 'computer', accountId: 'somebody', machineId: 'theirs', installationId: 'installation' } } } }, [], source)).toBe('current');
  }
  await expect(keep({ definitions: [definition('mine')], secretRevisions: keys }, ['mine'], new Map())).resolves.toMatchObject({ ok: false,
    errorCode: 'saved_secret_unavailable', details: { name: 'API_KEY' } });
});
