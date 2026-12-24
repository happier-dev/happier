import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { createActiveAccountSettingsConnectedAccountPurposeBindingStore, createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createSessionGrantConnectedAccounts } from '@/daemon/connectedServices/sessionGrants/sessionGrantConnectedAccounts';
import { prepareRunnerDaemonPluginServices } from '@/agent/runtime/session/process/runnerDaemonPluginServices';
import { decodeRunnerDaemonPluginServiceWireValueV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonPluginServicesProtocol';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { prepareOpenCodeQualifiedConnectedAccounts } from '../../../../../packages/plugins/opencode/src/agent/auth/services/qualifiedPurposeLaunch';
import { OPEN_CODE_CONNECTED_ACCOUNT_DESCRIPTORS } from '../../../../../packages/plugins/opencode/src/agent/auth/services/purposes';
import { preparePiQualifiedConnectedAccounts } from '../../../../../packages/plugins/pi/src/agent/runtime/qualifiedConnectedAccounts';
import { PI_QUALIFIED_CONNECTED_ACCOUNT_PURPOSES } from '../../../../../packages/plugins/pi/src/agent/auth/services/qualifiedPurposes';

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
// Only the listening socket is replaced; the Agent's requests pass the real daemon dispatcher.
vi.mock('@/daemon/controlServer', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlServer')>(),
  startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
    boundary.control = input;
    return { port: 43131, stop: async () => {} };
  },
}));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); boundary.control = null; });

const agents = {
  opencode: OPEN_CODE_CONNECTED_ACCOUNT_DESCRIPTORS.map(row => row.declaration),
  pi: PI_QUALIFIED_CONNECTED_ACCOUNT_PURPOSES,
};

it.each([
  ['opencode', 'none'], ['opencode', 'one'], ['opencode', 'all'], ['pi', 'none'], ['pi', 'one'], ['pi', 'all'],
] as const)("tells %s in an encrypted guest's Session which accounts the guest lent (%s)", async (agent, lent) => {
  const declarations = agents[agent];
  const lentDeclarations = lent === 'none' ? [] : lent === 'one' ? declarations.slice(-1) : declarations;
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, agent, false, undefined, createPluginReloadController());
  const unused = async () => { throw new Error('Asking for the chosen accounts cannot use one'); };
  const { attribution, homeServerIdentityId, savedSecretOperationContext } = h.requester.bootstrap;
  if (!homeServerIdentityId) throw new Error('Missing the Home of the guest');
  h.tracked.scopedSessionRequester = { attribution, homeServerIdentityId };
  // The guest's sign-in came with the start. Their settings are encrypted, and the key stayed on their device.
  h.tracked.requesterSessionRuntimeContext = { ...h.requester, connectedAccountsOwner: createConnectedAccountPurposeBindingOwner({
    store: createActiveAccountSettingsConnectedAccountPurposeBindingStore({
      operationContext: { ...savedSecretOperationContext, readSnapshot: () => null } }),
    resolveTarget: unused, selectTarget: unused, materializeAccount: unused,
    projectTargetAccounts: unused, assertTargetAccountMaterializable: unused,
  }) };
  if (lentDeclarations.length) {
    const { owner } = createSessionGrantConnectedAccounts({
      grants: new Map(lentDeclarations.map(({ service }) => [`${service.pluginId}/${service.localId}`, {
        account: { service, accountId: 'lent' },
        content: { kind: 'connectedService' as const, credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', authenticationModeId: 'token', payload: { v: 1 as const, values: {} } },
      }])),
      registry: {}, reloadController: { acquireRuntimeRegistry: unused, isRuntimeRegistryCurrent: () => true },
    });
    const purposes = lentDeclarations.map(({ purpose }) => ({ purpose,
      consumer: { pluginId: h.retainedAgent.pluginId, localId: h.retainedAgent.localAgentId } }));
    const lease = owner.activateSessionPurposeBindings({ sessionId: h.sessionId, purposes,
      bindings: lentDeclarations.map(({ service }, index) => ({ purpose: purposes[index]!,
        target: { kind: 'account' as const, account: { service, accountId: 'lent' } } })) });
    onTestFinished(() => lease.dispose());
    h.tracked.lentConnectedAccountsOwner = owner;
  }
  const services = await prepareRunnerDaemonPluginServices({ invocationId: 'guest-agent', signal: h.signal,
    local: createUnavailablePluginServices(), dispatch: async (operation, options) => {
      const response = await h.dispatch(operation, undefined, options?.signal);
      if (!response.ok) throw Object.assign(new Error(response.error.code), { code: response.error.code });
      if (response.result.kind !== 'plugin_services.result_v1') throw new Error('Missing PluginServices result');
      return decodeRunnerDaemonPluginServiceWireValueV1(response.result.value);
    } });
  const answers = await Promise.all(declarations.map(async ({ purpose }) => {
    await new Promise<void>(resolve => {
      const watch = services.connectedAccounts.watch(purpose, () => { resolve(); });
      onTestFinished(() => watch.dispose());
    });
    return [purpose, (await services.connectedAccounts.getBinding(purpose))?.account.accountId ?? null];
  }));
  expect(answers).toEqual(declarations.map(declaration =>
    [declaration.purpose, lentDeclarations.some(row => row.purpose === declaration.purpose) ? 'lent' : null]));
  if (lent === 'none') {
    const context = { signal: h.signal, services };
    const prepared = agent === 'opencode' ? await prepareOpenCodeQualifiedConnectedAccounts({}, context)
      : await preparePiQualifiedConnectedAccounts({ context });
    expect(prepared.isInvalidated()).toBe(false);
    await prepared.dispose();
  }
});
