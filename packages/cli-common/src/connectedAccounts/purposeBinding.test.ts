import { describe, expect, it } from 'vitest';
import { PluginConnectedAccountAuthenticationV2Schema } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { SCM_HOSTING_ACCOUNT_CHOICE_PURPOSE_ID } from '@happier-dev/protocol/plugins/contributions/scmHostingProviders';
import { listConnectedAccountActionFormOptions, type ConnectedAccountPurposeTeamResource } from './purposeInventory.js';
import { captureConnectedAccountInvocationPurposeBinding, createConnectedAccountPurposePort, readDeclaredConnectedAccountActionSelection,
  assertConnectedAccountPurposeTargetAuthorized,
  type ConnectedAccountInvocationPurposeBinding } from './purposeBinding.js';

const service = { pluginId: 'acme.cloud', localId: 'cloud-account' };
const purpose = { consumer: { pluginId: 'acme.compute', localId: 'create' }, purpose: 'cloud-api' };
const account = { service, accountId: 'selected' };
const authentication = PluginConnectedAccountAuthenticationV2Schema.parse({ defaultModeId: 'token', modes: [
  { id: 'token', kind: 'manual', outcomeReconciliation: 'none', fields: [
    { id: 'token', title: 'Token', secret: true, schema: { type: 'string', minLength: 1 } },
  ] },
] });
const profile = QualifiedConnectedAccountProfileV4Schema.parse({ ref: account, authenticationModeId: 'token',
  status: 'connected', revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
  configurationReady: true, configurationRevision: null, kind: 'token', expiresAt: null, displayName: 'Cloud', scopes: [] });

describe('Account purpose selection through the shared Credentials owner', () => {
  it('projects entitled Team delivery choices beside personal accounts without opening material', async () => {
    const direct = { source: 'team_resource' as const, resourceId: 'shared-cloud', deliveryMode: 'direct' as const,
      disclosedMember: { service, accountId: 'sharer-account' } };
    const brokered = { source: 'team_resource' as const, resourceId: 'shared-cloud', deliveryMode: 'brokered' as const };
    const resource: ConnectedAccountPurposeTeamResource = {
      id: 'shared-cloud', teamId: 'team-a', displayName: 'Shared cloud', sourceOwnerDisplayName: null, resourceRevision: 1,
      readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: true,
      directMaterialState: 'current', sessionUsePolicy: 'personal_allowed', providerModels: [],
      connectedServiceSelections: [direct, brokered], sourcePresentation: { kind: 'connected_service', service },
    };
    let catalogReads = 0;
    const options = await listConnectedAccountActionFormOptions({ available: true,
      resolveService: async () => ({ service, authentication }), listAccounts: async () => [profile],
      listTeamResources: async () => { catalogReads++; return [resource, { ...resource, id: 'unrelated',
        sourcePresentation: { kind: 'connected_service', service: { ...service, localId: 'other-service' } } }]; },
    }, { serviceRefs: [service], signal: new AbortController().signal });
    expect(options).toEqual([{ value: account, label: 'Cloud' },
      { value: { teamId: 'team-a', selection: direct }, label: 'Shared cloud' },
      { value: { teamId: 'team-a', selection: brokered }, label: 'Shared cloud' }]);
    expect(catalogReads).toBe(1);
  });

  it('selects the one declared credential operand across ordinary source and configured-instance inputs', () => {
    const mapping = { path: 'instance.binding.account', alternativePaths: ['sourceConfig.credentialRef'],
      nativeServicePath: 'instance.binding.service', purpose: 'cloud-api' };
    expect(readDeclaredConnectedAccountActionSelection({ sourceConfig: { credentialRef: account } }, mapping, [service]))
      .toEqual({ kind: 'account', account });
    expect(readDeclaredConnectedAccountActionSelection({ instance: { binding: { account } } }, mapping, [service]))
      .toEqual({ kind: 'account', account });
    expect(readDeclaredConnectedAccountActionSelection({ instance: { binding: { service } } }, mapping, [service]))
      .toEqual({ kind: 'native' });
    for (const input of [{}, { sourceConfig: { credentialRef: account }, instance: { binding: { account } } },
      { sourceConfig: { credentialRef: account }, instance: { binding: { service } } }]) {
      expect(readDeclaredConnectedAccountActionSelection(input, mapping, [service])).toEqual({ kind: 'invalid' });
    }
    const foreign = readDeclaredConnectedAccountActionSelection({ sourceConfig: { credentialRef: {
      ...account, service: { ...service, pluginId: 'foreign.cloud' },
    } } }, mapping, [service]);
    if (foreign.kind !== 'account') throw new Error('expected exact Account selection');
    expect(() => assertConnectedAccountPurposeTargetAuthorized(foreign, [service]))
      .toThrow(expect.objectContaining({ code: 'plugin_connected_account_binding_out_of_scope' }));
  });
  it('retains Team delivery choices in the declared Action credential operand', () => {
    for (const deliveryMode of ['direct', 'brokered'] as const) {
      const selection = { source: 'team_resource' as const, resourceId: 'shared-cloud', deliveryMode,
        ...(deliveryMode === 'direct' ? { disclosedMember: account } : {}) };
      const value = { teamId: 'team-a', selection };
      expect(readDeclaredConnectedAccountActionSelection({ credential: value }, { path: 'credential', purpose: 'cloud-api' }, [service]))
        .toEqual({ kind: 'team_resource', ...value });
    }
    expect(readDeclaredConnectedAccountActionSelection({ credential: {
      teamId: 'team-a', selection: { source: 'team_resource', resourceId: 'shared-cloud', deliveryMode: 'direct' },
    } }, { path: 'credential', purpose: 'cloud-api' }, [service])).toEqual({ kind: 'invalid' });
  });

  it('captures the exact invocation receiver and launch binding without admitting a foreign consumer', () => {
    let current = true;
    let managedCurrent = true;
    const input = {
      identity: { pluginId: ' acme.compute ', localId: ' create ' }, operationId: ' launch-1 ',
      purposes: [purpose], purposeBindings: { v: 1 as const, bindings: [{ purpose, target: {
        kind: 'account' as const, account: { service: { ...service }, accountId: account.accountId },
      } }] },
      isCurrent: () => current,
      managedOperation: { role: 'acquire' as const, isCurrent: () => managedCurrent,
        credentialConfigurations: [{ account, revision: null }] },
    } satisfies ConnectedAccountInvocationPurposeBinding;
    const captured = captureConnectedAccountInvocationPurposeBinding(input, purpose.consumer);
    expect(captured.identity).toEqual(purpose.consumer);
    expect(captured.operationId).toBe('launch-1');
    expect(captured.managedOperation?.credentialConfigurations).toEqual([{ account, revision: null }]);
    expect(captured.isCurrent()).toBe(true);
    input.purposeBindings.bindings[0]!.target.account.accountId = 'changed-default';
    expect(captured.purposeBindings.bindings[0]?.target).toEqual({ kind: 'account', account });
    managedCurrent = false;
    expect(captured.isCurrent()).toBe(false);
    managedCurrent = true;
    current = false;
    expect(captured.isCurrent()).toBe(false);
    expect(() => captureConnectedAccountInvocationPurposeBinding(input, { ...purpose.consumer, localId: 'another-action' }))
      .toThrow('managed_provider_operation_authority_consumer_mismatch');
    expect(() => captureConnectedAccountInvocationPurposeBinding({ ...input, purposes: [purpose, purpose] }))
      .toThrow('managed_provider_operation_authority_duplicate_purpose');
    expect(() => captureConnectedAccountInvocationPurposeBinding({ ...input, purposes: [] }))
      .toThrow('managed_provider_operation_authority_binding_invalid');
  });

  it('refuses a selected Account that differs from the admitted launch binding', async () => {
    const port = createConnectedAccountPurposePort({ available: true,
      resolveService: async () => ({ service, authentication }), listAccounts: async () => [profile],
      materializeAccount: async () => { throw new Error('Unadmitted material acquisition'); },
    });
    await expect(port.bind({ purpose, serviceRefs: [service],
      expectedAccount: { service, accountId: 'not-selected' },
      purposeBindings: { v: 1, bindings: [{ purpose, target: { kind: 'account', account } }] },
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ code: 'plugin_connected_account_binding_out_of_scope' });
  });

  it('says which account is signed out', async () => {
    const port = createConnectedAccountPurposePort({ available: true,
      resolveService: async () => ({ service, authentication }),
      listAccounts: async () => [{ ...profile, status: 'needs_reauth', displayName: 'Work' }],
      materializeAccount: async () => { throw new Error('Unadmitted material acquisition'); },
    });
    await expect(port.bind({ purpose, serviceRefs: [service],
      purposeBindings: { v: 1, bindings: [{ purpose, target: { kind: 'account', account } }] },
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ code: 'connected_service_credential_reconnect_required', account, displayName: 'Work' });
  });

  describe('unselected configured-account listing', () => {
    const oldAccount = { service, accountId: 'old' };
    const previous = { ...profile, ref: oldAccount, displayName: 'Old Cloud' };
    const signedOut = { ...previous, status: 'needs_reauth' as const };
    const expired = { ...previous, expiresAt: 1 };
    const unavailable = { ...previous, authenticationModeId: 'removed-mode' };
    const origin = 'https://cloud.example.test';
    const base = `${origin}/organization`;
    const retained = (state: 'reconnectRequired' | 'expired' | 'unavailable') => ({
      account: oldAccount, displayName: 'Old Cloud', state,
      connectedAccountOrigins: [origin], connectedAccountBases: [base],
    });
    const connected = {
      account, displayName: 'Cloud', state: 'connected',
      connectedAccountOrigins: [origin], connectedAccountBases: [base],
    };

    it.each([
      { scenario: 'keeps the only signed-out account with its configured base', profiles: [signedOut],
        expected: [retained('reconnectRequired')] },
      { scenario: 'keeps a signed-out account and the connected account at the same base', profiles: [signedOut, profile],
        expected: [retained('reconnectRequired'), connected] },
      { scenario: 'keeps an expired account and the connected account at the same base', profiles: [expired, profile],
        expected: [retained('expired'), connected] },
      { scenario: 'keeps an unavailable account and the connected account at the same base', profiles: [unavailable, profile],
        expected: [retained('unavailable'), connected] },
      { scenario: 'omits both connected accounts at the same base', profiles: [previous, profile], expected: [] },
    ])('$scenario', async ({ profiles, expected }) => {
      const port = createConnectedAccountPurposePort({
        available: true,
        resolveService: async () => ({ service, authentication }),
        listAccounts: async () => profiles,
        resolveConnectedAccountEndpoints: async () => [{ base, origin }],
        materializeAccount: async () => { throw new Error('Listing must not acquire credentials'); },
      });

      await expect(port.listUnselectedConfiguredAccounts({
        purpose, serviceRefs: [service], purposeBindings: { v: 1, bindings: [] }, signal: new AbortController().signal,
      })).resolves.toEqual({ status: 'complete', accounts: expected });
    });
  });

  it('acquires listed material once without postread metadata or configuration acquisitions', async () => {
    let materialized = false;
    let acquisitions = 0;
    let postreadMetadata = 0;
    let postreadConfiguration = 0;
    let metadataReads = 0;
    let configurationReads = 0;
    // Metadata transport and credential/configuration custody are physical host ports.
    const port = createConnectedAccountPurposePort({ available: true,
      resolveService: async () => ({ service, authentication }),
      listAccounts: async () => { metadataReads++; if (materialized) postreadMetadata++; return [profile]; },
      resolveConnectedAccountEndpoints: async () => { configurationReads++; if (materialized) postreadConfiguration++; return []; },
      materializeAccount: async () => { acquisitions++; materialized = true; return { kind: 'httpHeaders' as const, headers: {} }; },
    });
    const binding = await port.bind({ purpose, serviceRefs: [service],
      purposeBindings: { v: 1, bindings: [{ purpose, target: { kind: 'account', account } }] },
      signal: new AbortController().signal });
    await expect(binding.materializeListedAccount(account, { kind: 'httpHeaders', origin: 'https://cloud.example.test',
      headerNames: ['authorization'] })).resolves.toEqual({ kind: 'httpHeaders', headers: {} });
    expect(acquisitions).toBe(1);
    expect(postreadMetadata).toBe(0);
    expect(postreadConfiguration).toBe(0);
    expect(metadataReads).toBe(1);
    expect(configurationReads).toBe(0);
  });

  it('uses the Account chosen for the hosting provider only for an Action that asks for that choice', async () => {
    const port = createConnectedAccountPurposePort({ available: true,
      resolveService: async () => ({ service, authentication }),
      listAccounts: async () => [profile, { ...profile, ref: { service, accountId: 'own' }, displayName: 'Own' }],
      materializeAccount: async () => { throw new Error('Unadmitted material acquisition'); },
    });
    const hosting = (pluginId: string, accountId = account.accountId) => ({
      purpose: { consumer: { pluginId, localId: 'forge' }, purpose: 'authentication' },
      target: { kind: 'account' as const, account: { service, accountId } } });
    const bind = (id: string, bindings: Parameters<typeof port.bind>[0]['purposeBindings']['bindings']) => port.bind({
      purpose: { ...purpose, purpose: id }, serviceRefs: [service], purposeBindings: { v: 1, bindings },
      signal: new AbortController().signal }).then(result => result.binding.account.accountId);
    const choice = SCM_HOSTING_ACCOUNT_CHOICE_PURPOSE_ID;
    await expect(bind(choice, [hosting('acme.compute')])).resolves.toBe('selected');
    // The Action's own choice wins; another plugin's choice, two hosting choices and an ordinary purpose never stand in.
    await expect(bind(choice, [hosting('acme.compute'), { purpose: { ...purpose, purpose: choice },
      target: { kind: 'account', account: { service, accountId: 'own' } } }])).resolves.toBe('own');
    for (const [id, bindings] of [[choice, [hosting('other.plugin')]],
      [choice, [hosting('acme.compute'), { ...hosting('acme.compute', 'own'), purpose: { ...hosting('acme.compute').purpose, consumer: { pluginId: 'acme.compute', localId: 'second-forge' } } }]],
      [purpose.purpose, [hosting('acme.compute')]]] as const) {
      await expect(bind(id, [...bindings])).rejects.toMatchObject({ details: { reasonCode: 'unselected' } });
    }
    await expect(port.bind({ purpose: { ...purpose, purpose: choice }, serviceRefs: [service], signal: new AbortController().signal,
      purposeBindings: { v: 1, bindings: [], teamResourceSelections: [{ purpose: hosting('acme.compute').purpose, teamId: 'team',
        selection: { source: 'team_resource', resourceId: 'shared', deliveryMode: 'brokered' } }] },
    })).rejects.toMatchObject({ details: { reasonCode: 'target_unavailable' } });
  });

  it('distinguishes an absent selection from an unavailable selected target without acquiring material', async () => {
    const port = createConnectedAccountPurposePort({ available: false,
      resolveService: async () => ({ service, authentication }), listAccounts: async () => [profile],
      materializeAccount: async () => { throw new Error('Unadmitted material acquisition'); },
    });
    const input = { purpose, serviceRefs: [service], signal: new AbortController().signal };
    await expect(port.bind({ ...input, purposeBindings: { v: 1, bindings: [] } }))
      .rejects.toMatchObject({ code: 'plugin_connected_account_binding_unavailable', details: { reasonCode: 'unselected' } });
    await expect(port.bind({ ...input, purposeBindings: { v: 1,
      bindings: [{ purpose, target: { kind: 'account', account } }] } }))
      .rejects.toMatchObject({ code: 'plugin_connected_account_binding_unavailable', details: { reasonCode: 'target_unavailable' } });
  });

  it('lists each selectable Account once without opening keys and refuses an unauthorized service', async () => {
    const port = createConnectedAccountPurposePort({ available: true,
      resolveService: async () => ({ service, authentication }),
      listAccounts: async () => [profile],
      materializeAccount: async () => { throw new Error('Metadata selection must not acquire credentials'); },
    });
    expect(await port.listActionFormConnectedAccountOptions({ serviceRefs: [service, service], signal: new AbortController().signal }))
      .toEqual([{ value: account, label: 'Cloud' }]);
    const selection = { purpose, serviceRefs: [service], purposeBindings: { v: 1 as const,
      bindings: [{ purpose, target: { kind: 'account' as const, account } }] }, signal: new AbortController().signal };
    await expect(port.bind({ ...selection, serviceRefs: [{ pluginId: 'other.cloud', localId: service.localId }] }))
      .rejects.toMatchObject({ code: 'plugin_connected_account_binding_out_of_scope' });
  });
});
