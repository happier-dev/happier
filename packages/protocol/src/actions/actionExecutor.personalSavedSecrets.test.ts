import { describe, expect, it } from 'vitest';
import { RpcError } from '../rpc/errors.js';
import { createActionExecuteFailureError, projectActionFailureCauseV1 } from './actionExecutionResult.js';
import { doesExternalActionConsumeRequesterAccountContentV1, getActionSpec } from './actionSpecs.js';
import { normalizeActionsSettingsV1 } from './actionSettings.js';
import { resolveActionApprovalRouting } from './actionApprovalPolicy.js';
import { createPersonalSavedSecretActionExecuteV1, createSavedSecretVaultLinkDraftV1 } from '../account/settings/personalSavedSecretActionsV1.js';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '../account/settings/personalSavedSecretActionsV1.js';
import { actionSpecToActionDefinitionV1 } from './actionCatalog.js';
import { compileActionInputJsonSchema } from './actionInputJsonSchemaValidation.js';
import { formatSharedSavedSecretRefV1, listAccountSettingsSavedSecretReferences } from '../account/settings/savedSecretMutationOwner.js';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, ProviderConnectionsCatalogV1Schema } from '../providers/connections/connectionRowsV1.js';

describe('personal Saved Secret Action boundary', () => {
  it('advertises an explicit, safe Machine probe and excludes native references from its input', () => {
    const spec = getActionSpec('secrets.sources.verify');
    expect(spec.safety).toBe('safe');
    expect(spec.approval.result).toBe('none');
    const parse = (subject: unknown) => spec.inputSchema.safeParse({ machineId: 'target', subject }).success;
    expect(parse({ kind: 'saved', secretId: 'saved-id', revision: 3 })).toBe(true);
    expect(parse({ kind: 'saved', secretId: 'saved-id' })).toBe(false);
    expect(parse({ kind: 'source', contribution: { pluginId: 'fixture.vault', localId: 'vault' }, account: 'work',
      reference: 'op://private/item/field' })).toBe(false);
    expect(spec.outputSchema.safeParse({ ok: true, scope: 'vault', item: 'private' }).success).toBe(false);
    for (const subject of [{ kind: 'saved', secretId: 'saved-id', revision: 3 },
      { kind: 'source', contribution: { pluginId: 'fixture.vault', localId: 'vault' }, account: 'work' }]) {
      expect(doesExternalActionConsumeRequesterAccountContentV1({
        actionId: spec.id, input: { machineId: 'target', subject },
      })).toBe(true);
    }
  });
  it.each([
    ['coded Error', Object.assign(new Error('Secret store unavailable'), { code: 'secret_store_unavailable', details: { secret: 'x' } }), 'action_failed'],
    ['RpcError', Object.assign(new RpcError('Secret store unavailable', 'RPC_FORBIDDEN'), { details: { secret: 'x' } }), 'RPC_FORBIDDEN'],
    ['coded RpcError', Object.assign(new RpcError('Secret store unavailable', 'RPC_FORBIDDEN'), { code: 'RPC_FORBIDDEN', details: { secret: 'x' } }), 'RPC_FORBIDDEN'],
  ] as const)('keeps private exception details out of Saved Secret refusals (%s)', async (_kind, error, errorCode) => {
    // The private-resource persistence port is the boundary, not the family owner.
    const execute = createPersonalSavedSecretActionExecuteV1({ list: async () => { throw error; },
      create: async () => ({ secretId: 'unused', secretRef: 'unused' }), update: async () => ({ revision: 2 }), delete: async () => {} });
    const result = await execute('secrets.list', {});
    expect(result).not.toHaveProperty('details');
    expect(result).toMatchObject({ ok: false, errorCode });
  });

  it('retains a public Action failure diagnostic through Saved Secret refusals', async () => {
    const failure = { ok: false as const, errorCode: 'RPC_TRANSPORT_UNAVAILABLE', error: 'Transport unavailable',
      requestId: 'secret-request', details: { requiredFact: 'connected_account_machine_online' }, effectAttempted: false,
      failureCause: projectActionFailureCauseV1(new RpcError('Transport unavailable', 'RPC_TRANSPORT_UNAVAILABLE'), 'secrets.list') };
    const execute = createPersonalSavedSecretActionExecuteV1({ list: async () => { throw createActionExecuteFailureError(failure); },
      create: async () => ({ secretId: 'unused', secretRef: 'unused' }), update: async () => ({ revision: 2 }), delete: async () => {} });
    await expect(execute('secrets.list', {})).resolves.toMatchObject(failure);
  });

  it.each([new Error('Uncoded failure'), { code: 'plain_object_failure', details: { secret: 'x' } }])(
    'keeps non-carrier Saved Secret throws unchanged (%s)', async error => {
      const execute = createPersonalSavedSecretActionExecuteV1({ list: async () => { throw error; },
        create: async () => ({ secretId: 'unused', secretRef: 'unused' }), update: async () => ({ revision: 2 }), delete: async () => {} });
      await expect(execute('secrets.list', {})).rejects.toBe(error);
    },
  );

  it('describes one secret with its value-free census and leaves ordinary lists census-free', async () => {
    const requested: string[] = [];
    const selected: (string | undefined)[] = [];
    const references = [{ owner: 'provider' as const, path: 'diagnostic-only',
      referrer: { kind: 'provider' as const, id: 'pc_northwind', displayName: 'Northwind models' } }];
    const providerConnections = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
      connections: [{ v: 1, id: 'pc_northwind', source: { kind: 'contribution', contributionKey: 'happier.provider.fixture/default' },
        role: 'default', displayName: 'Northwind models', displayNameMode: 'automatic', revision: 1, createdAt: 1, updatedAt: 1 }],
      secretBindingsByConnectionId: { pc_northwind: { account: { apiKey: formatSharedSavedSecretRefV1('one') }, byMachineId: {} } },
    });
    const execute = createPersonalSavedSecretActionExecuteV1({
      list: async (secretId?: string) => {
        selected.push(secretId);
        return [{ secretId: 'one', name: 'Key', kind: 'apiKey', revision: 1 },
          { secretId: 'other', name: 'Other', kind: 'token', revision: 2 }];
      },
      usedBy: async secretId => {
        requested.push(secretId);
        return listAccountSettingsSavedSecretReferences({}, formatSharedSavedSecretRefV1(secretId), { profileRecords: [], providerConnections });
      },
      create: async () => ({ secretId: 'unused', secretRef: 'unused' }),
      update: async () => ({ revision: 2 }), delete: async () => { throw new Error('read must not delete'); },
    });
    const listed = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.list'].parse(await execute('secrets.list', {}));
    expect(listed.secrets).toMatchObject([{ secretId: 'one', secretRef: formatSharedSavedSecretRefV1('one') },
      { secretId: 'other', secretRef: formatSharedSavedSecretRefV1('other') }]);
    const selectedSecret = listed.secrets[0]!;
    const binding = { serverId: 'home', environmentId: 'environment', expectedRevision: 1,
      set: [{ purpose: 'variable', name: 'API_TOKEN', phase: 'runtime', source: {
        kind: 'secret', ref: selectedSecret.secretRef, resourceRevision: selectedSecret.updatedAt,
      } }], remove: [] };
    expect(getActionSpec('deployments.bindings.set').inputSchema.safeParse(binding).success).toBe(true);
    expect(requested).toEqual([]);
    await expect(execute('secrets.list', { secretId: 'one' })).resolves.toEqual({
      secrets: [{ secretId: 'one', secretRef: formatSharedSavedSecretRefV1('one'), name: 'Key', kind: 'apiKey', updatedAt: 1 }], usedBy: [{ ...references[0],
        path: 'providerConnectionsCatalog.secretBindingsByConnectionId.pc_northwind.account.apiKey' }],
    });
    expect(requested).toEqual(['one']);
    expect(selected).toEqual([undefined, 'one']);
  });
  it('advertises the exact shared Saved Secret binding reference to agent callers', () => {
    const spec = getActionSpec('deployments.bindings.set');
    const advertised = compileActionInputJsonSchema(actionSpecToActionDefinitionV1(spec, { surface: 'agent' }).inputSchema);
    const patch = (ref: string, resourceRevision = 1) => ({ serverId: 'home', environmentId: 'environment', expectedRevision: 1,
      set: [{ purpose: 'variable', name: 'API_TOKEN', phase: 'runtime', source: { kind: 'secret', ref, resourceRevision } }], remove: [] });
    const exact = formatSharedSavedSecretRefV1('7f34d8b1-9085-4fde-b088-cb3b27383c67');
    expect(advertised(patch(exact))).toBe(true);
    for (const invalid of ['7f34d8b1-9085-4fde-b088-cb3b27383c67', '', 'happier:shared-secret:v1:']) {
      expect(advertised(patch(invalid))).toBe(false);
      expect(spec.inputSchema.safeParse(patch(invalid)).success).toBe(false);
    }
    for (const invalid of ['happier:shared-secret:v1: resource', 'happier:shared-secret:v1:resource\u0000']) {
      expect(spec.inputSchema.safeParse(patch(invalid)).success).toBe(false);
    }
    expect(advertised(patch(exact, 0))).toBe(false);
    // Earlier value-free metadata remains readable during the development reload.
    expect(PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.list'].safeParse({
      secrets: [{ secretId: 'one', name: 'Key', kind: 'apiKey', updatedAt: 1 }],
    }).success).toBe(true);
  });
  it('admits one metadata browse, bulk link, and export operation while keeping Store-in private', async () => {
    const target = { contribution: { pluginId: 'acme.vault', localId: 'vault' }, account: 'account', vaultId: 'vault' };
    expect(getActionSpec('secrets.create').inputSchema.safeParse({ name: 'Token', value: 'private-test-value', storeIn: target }).success).toBe(true);
    expect(getActionSpec('secrets.create').inputSchema.safeParse({ name: 'Token', source: { kind: 'external', ...target, reference: 'op://v/i/f' }, storeIn: target }).success).toBe(false);
    expect(getActionSpec('secrets.list').inputSchema.safeParse({ source: target }).success).toBe(true);
    expect(getActionSpec('secrets.link').inputSchema.safeParse({ source: target, itemIds: ['item-a', 'item-b'] }).success).toBe(true);
    expect(getActionSpec('secrets.export').inputSchema.safeParse({ target, secrets: [{ secretId: 'one', expectedUpdatedAt: 1 }] }).success).toBe(true);
    let mutations = 0;
    const execute = createPersonalSavedSecretActionExecuteV1({ list: async () => [],
      create: async () => { mutations += 1; return { secretId: 'unused', secretRef: 'unused' }; },
      update: async () => { mutations += 1; return { revision: 2 }; }, delete: async () => { mutations += 1; } });
    for (const [actionId, input] of [
      ['secrets.list', { source: target }],
      ['secrets.link', { source: target }],
      ['secrets.export', { target, secrets: [{ secretId: 'one', expectedUpdatedAt: 1 }] }],
    ] as const) {
      expect(await execute(actionId, input)).toMatchObject({ ok: false, errorCode: 'unsupported_action' });
    }
    expect(await execute('secrets.update', { secretId: 'one', expectedUpdatedAt: 1 }))
      .toMatchObject({ ok: false, errorCode: 'invalid_request' });
    expect(mutations).toBe(0);
    expect(JSON.stringify(getActionSpec('secrets.create').projectObservationInput?.({ name: 'Token', value: 'private-test-value', storeIn: target }))).not.toContain('private-test-value');
  });
  it('links and updates external sources through the existing private mutation port', async () => {
    const source = { kind: 'external' as const, contribution: { pluginId: 'acme.vault', localId: 'vault' },
      account: 'my-account', reference: 'op://vault/item/token' };
    const writes: unknown[] = [];
    const execute = createPersonalSavedSecretActionExecuteV1({ list: async () => [],
      create: async input => { writes.push(input); return { secretId: 'linked', secretRef: 'saved-secret-resource:linked' }; },
      update: async input => { writes.push(input); return { revision: 2 }; }, delete: async () => {} });
    await expect(execute('secrets.create', { name: 'Vault token', source })).resolves.toMatchObject({ secretId: 'linked' });
    await expect(execute('secrets.update', { secretId: 'linked', expectedUpdatedAt: 1, source: { ...source, reference: 'op://vault/item/rotated' } }))
      .resolves.toEqual({ secretId: 'linked', updatedAt: 2 });
    expect(writes).toEqual([{ name: 'Vault token', source }, { secretId: 'linked', expectedUpdatedAt: 1,
      source: { ...source, reference: 'op://vault/item/rotated' } }]);
    expect(getActionSpec('secrets.create').inputSchema.safeParse({ name: 'ambiguous', source, value: 'copied' }).success).toBe(false);
  });
  it('keeps plaintext in live input custody and reuses exact UI confirmation while automated writes and a typed delete require approval', () => {
    const settings = normalizeActionsSettingsV1({ v: 1, actions: {} });
    for (const id of ['secrets.create', 'secrets.update', 'secrets.delete'] as const) {
      const spec = getActionSpec(id);
      const input = id === 'secrets.create' ? { name: 'Private token', value: 'private-test-value' }
        : id === 'secrets.update' ? { secretId: 'resource-id', value: 'private-test-value', expectedUpdatedAt: 1 }
          : { secretId: 'resource-id', expectedUpdatedAt: 1 };
      expect(spec.safety).toBe('danger');
      expect(resolveActionApprovalRouting({ actionId: id, spec, settings,
        context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } }).required).toBe(false);
      for (const surface of ['ui', 'agent', 'cli', 'mcp'] as const) {
        expect(resolveActionApprovalRouting({ actionId: id, spec, settings,
          context: { surface, authority: 'present_user', actionCaller: { kind: 'host' },
            ...(surface === 'ui' ? { presentUserConfirmation: { actionId: id } } : {}) } }).required, `${id} ${surface}`)
          // A typed command is the person's yes, except for what can't be undone.
          .toBe(surface === 'agent' || surface === 'mcp' || surface === 'cli' && id === 'secrets.delete');
      }
      if (id !== 'secrets.delete') {
        expect(spec.approvalInputCustody).toBe('live_only');
        expect(JSON.stringify(spec.projectObservationInput?.(input))).not.toContain('private-test-value');
      }
      expect(spec.inputSchema.safeParse(input).success).toBe(true);
    }
    expect(getActionSpec('secrets.list').outputSchema?.safeParse({ secrets: [{ secretId: 'resource-id',
      name: 'Private token', kind: 'token', updatedAt: 1, value: 'must never be listed' }] }).success).toBe(false);
  });

  it("reads a vault's items without opening the saved secrets first", async () => {
    const field = { account: 'team', reference: 'p/prod/DB_URL', vault: { id: 'p/prod', name: 'App / Production' },
      item: { id: 'DB_URL', title: 'DB_URL' }, field: { id: 'value', title: 'DB_URL', kind: 'secret' } };
    const execute = createPersonalSavedSecretActionExecuteV1({ list: async () => { throw new Error('the catalog is unavailable'); },
      browse: async () => ({ fields: [field] }), create: async () => { throw new Error('unused'); },
      update: async () => { throw new Error('unused'); }, delete: async () => { throw new Error('unused'); } });
    const source = { contribution: { pluginId: 'happier.secret-source.infisical', localId: 'infisical' }, account: 'team' };
    await expect(execute('secrets.list', { source })).resolves.toMatchObject({ secrets: [], fields: [field] });
    await expect(execute('secrets.list', {})).rejects.toThrow('the catalog is unavailable');
  });

  it('names a linked secret once when the item is the secret itself', () => {
    const contribution = { pluginId: 'happier.secret-source.infisical', localId: 'infisical' };
    const field = (item: string, title: string) => ({ account: 'team', reference: 'r', vault: { id: 'v', name: 'V' },
      item: { id: item, title: item }, field: { id: 'value', title, kind: 'secret' } });
    expect(createSavedSecretVaultLinkDraftV1(contribution, field('DB_URL', 'DB_URL')).name).toBe('DB_URL');
    expect(createSavedSecretVaultLinkDraftV1(contribution, field('GitHub', 'token')).name).toBe('GitHub / token');
  });
});
