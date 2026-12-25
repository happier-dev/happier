import { describe, expect, it, vi } from 'vitest';
import { formatSharedSavedSecretRefV1 } from '../../account/settings/savedSecretReferenceV1.js';
import { AcpCatalogRecordV1Schema } from '../../acp/catalog/catalogSchemasV1.js';
import { listBackgroundRunOwnAgentTargetsV1, WorkflowRunSignInsV1Schema } from '../../workflows/workflowRunSignInsV1.js';
import { prepareRunOwnAgentsV1 } from './restrictedSessionStartValuesV1.js';

const own = formatSharedSavedSecretRefV1('own');
const borrowed = formatSharedSavedSecretRefV1('borrowed');
const definition = (id: string, env: Record<string, unknown>) => AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [
  { id, name: id, title: id, launch: { kind: 'command', command: `/guest/${id}` }, env, createdAt: 1, updatedAt: 1 }] }).definitions[0]!;
const target = (definitionId?: string) => ({ kind: 'agent' as const, identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, ...(definitionId ? { definitionId } : {}) });

const agents = [
  definition('mine', { MODE: { t: 'literal', v: 'quiet' }, API_KEY: { t: 'literal', v: 'typed-key' }, HEADER: { t: 'template', template: 'Bearer {key}', vars: { key: { t: 'savedSecret', secretId: own } } }, SAVED: { t: 'savedSecret', secretId: own } }),
  definition('lent', { TOKEN: { t: 'savedSecret', secretId: borrowed } }),
];
const prepare = (ids: readonly (string | undefined)[], required: boolean) => {
  const readSavedSecretValues = vi.fn(async (refs: readonly string[]) => new Map(refs.map(ref => [ref, { value: `value-of-${ref === own ? 'own' : 'borrowed'}`, sendable: ref === own }])));
  return { readSavedSecretValues, result: prepareRunOwnAgentsV1(ids.map(target), { required, readSavedSecretValues,
    readAgentDefinition: async id => agents.find(agent => agent.id === id) ?? null }) };
};

describe('the own Agents a Run takes to another person\'s Machine', () => {
  it('sends the Agent the Run names once, without a secret in it, and reads no other Agent\'s secrets', async () => {
    const { result, readSavedSecretValues } = prepare(['mine', undefined, 'mine'], true);
    const prepared = await result;
    expect(prepared).toMatchObject({ ok: true, ownAgents: [{ definition: { id: 'mine', env: { MODE: { t: 'literal', v: 'quiet' } } },
      secretEnvironment: { API_KEY: 'typed-key', HEADER: 'Bearer value-of-own', SAVED: 'value-of-own' } }] });
    if (!prepared.ok) throw new Error('Expected the Agent');
    expect(prepared.ownAgents).toHaveLength(1);
    expect(JSON.stringify(prepared.ownAgents.map(agent => agent.definition))).not.toMatch(/typed-key|value-of-|shared-secret/u);
    expect(readSavedSecretValues).toHaveBeenCalledExactlyOnceWith([own]);
    expect(WorkflowRunSignInsV1Schema.safeParse({ defaultsByAgentTargetKey: {}, accounts: [], ownAgents: prepared.ownAgents }).success).toBe(true);
  });

  it('starts nothing with a secret of somebody else, and names the variable', async () => {
    await expect(prepare(['lent'], false).result).resolves.toMatchObject({ ok: false, errorCode: 'saved_secret_unavailable', effectAttempted: false,
      details: { name: 'TOKEN', reason: 'not_shareable' } });
  });

  it('refuses a background Run whose Agent is gone, and lets a Workflow go on to the step that names it', async () => {
    await expect(prepare(['gone'], true).result).resolves.toMatchObject({ ok: false, errorCode: 'ACP_CATALOG_UNAVAILABLE', details: { definitionId: 'gone' } });
    await expect(prepare(['gone'], false).result).resolves.toEqual({ ok: true, ownAgents: [] });
  });

  it('opens no Agent that carries a secret or a reference to one', () => {
    for (const env of [{ API_KEY: { t: 'literal', v: 'typed-key' } }, { SAVED: { t: 'savedSecret', secretId: own } }]) {
      expect(WorkflowRunSignInsV1Schema.safeParse({ defaultsByAgentTargetKey: {}, accounts: [], ownAgents: [{ definition: definition('mine', env) }] }).success).toBe(false);
    }
  });

  it('sends nothing along with a Run in a Session, whose own process starts it', () => {
    const input = { backendTarget: target('mine') };
    expect(listBackgroundRunOwnAgentTargetsV1(input)).toEqual([target('mine')]);
    expect(listBackgroundRunOwnAgentTargetsV1({ ...input, sessionId: 'shared' })).toEqual([]);
  });
});
