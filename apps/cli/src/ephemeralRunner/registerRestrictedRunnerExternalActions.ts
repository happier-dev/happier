import type { RunnerActivationBindingV1 } from '@happier-dev/protocol/ephemeralRunner/activation';
import type { VerifiedEphemeralSessionRunnerPrincipal } from '@happier-dev/protocol/ephemeralRunner/principal';

import { verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import type { RpcHandlerRegistrar } from '@/api/rpc/types';
import { registerExternalActionRpcHandler } from '@/rpc/handlers/externalAction';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';

import type { createRestrictedMachineRpcClient } from './createRestrictedMachineRpcClient';
import type { VerifiedRunnerRuntimeBootstrap } from './runtimeBootstrap';

/**
 * Lets the Home relay a protected public Action to this exact Runner.
 *
 * Installing the canonical daemon receiver — only when the installation key
 * that proves execution is present — is what publishes the capability the Home
 * requires before dispatching.
 */
export function registerRestrictedRunnerExternalActions(rpc: RpcHandlerRegistrar, input: Readonly<{
  binding: Pick<RunnerActivationBindingV1, 'homeServerIdentityId' | 'sessionId' | 'machineId'>;
  principal: Pick<VerifiedEphemeralSessionRunnerPrincipal, 'accountId' | 'installationId'>;
  runtimeOrigin: string;
  runtimeToken: string;
  bootstrap: VerifiedRunnerRuntimeBootstrap;
  serverId: string;
  actionsSettingsProvider: NonNullable<Parameters<typeof createCliActionExecutorFromCredentials>[0]['actionsSettingsProvider']>;
  installationPrivateKey: string | Uint8Array;
  enqueueSessionPending: ReturnType<typeof createRestrictedMachineRpcClient>['enqueueSessionPending'];
}>): void {
  const { binding, principal, bootstrap, installationPrivateKey } = input;
  const machineContentKey = bootstrap.mode === 'e2ee' ? bootstrap.machineContentKey : null;
  registerExternalActionRpcHandler(rpc, {
    machineId: binding.machineId,
    // This Runner executes inside exactly one Session, so a
    // foreign Session target is refused before its envelope is
    // opened, symmetric to the Machine arm.
    sessionId: binding.sessionId,
    currentServerId: input.serverId,
    // The Action's own signed reads go back to this Home.
    currentServerHttpBaseUrl: input.runtimeOrigin,
    resolveAccountId: async () => principal.accountId,
    resolveInstallationId: () => principal.installationId,
    verifyExecutionAuthorization: async (request) =>
      await verifyExternalActionExecutionAuthorizationCurrent({
        ...request,
        privateKey: installationPrivateKey,
        installationId: principal.installationId,
        serverHttpBaseUrl: input.runtimeOrigin,
      }),
    // A Runner executes inside its own Session and nowhere else:
    // its own outer Machine target resolves to that Session, and
    // any other target is refused before the Action runs.
    resolveTarget: async ({ target }) => {
      if (
        target === undefined
        || (target.kind === 'machine' && target.machineId === binding.machineId)
      ) return { kind: 'session', sessionId: binding.sessionId };
      return target.kind === 'session' && target.sessionId === binding.sessionId
        ? target
        : null;
    },
    executor: createCliActionExecutorFromCredentials({
      credentials: { token: input.runtimeToken, encryption: null },
      // A Runner's runtime token is Session-scoped, so these
      // credentials carry no Account encryption material at all and
      // the Session's own stored content — its messages, its Board and its
      // discussions — would be unreadable to it. The bootstrap key
      // this process already holds is the material that opens them,
      // offered for this one Session id and refused for any other.
      resolveExactSessionEncryptionMaterial: (sessionId) => {
        if (sessionId !== binding.sessionId) return null;
        return bootstrap.mode === 'plain'
          ? { mode: 'plain' }
          : { mode: 'e2ee', dataEncryptionKey: bootstrap.sessionDataEncryptionKey };
      },
      serverId: input.serverId,
      serverApiUrl: input.runtimeOrigin,
      machineId: binding.machineId,
      actionsSettingsProvider: input.actionsSettingsProvider,
      // A relayed Action's Home-bound effects are authorized by the
      // Home-minted invocation authority signed with this
      // installation's key, exactly as the ordinary daemon executor
      // does. Without this identity every such effect is
      // `not_authenticated`.
      serverIdentityId: binding.homeServerIdentityId,
      externalActionMachineRequestPrivateKey: installationPrivateKey,
      externalActionMachineInstallationId: principal.installationId,
      machineAdmissionTransport: input.enqueueSessionPending,
      // The Runner hosts its own plugin runtime in this process and
      // has no daemon to route plugin and meta Actions to.
      pluginActionExecutionOwner: 'current_process',
    }),
    // The Runner holds no Account material by contract. Its own
    // Machine content key is what the creator's SDK sealed the
    // request against, so it is the only material that opens it.
    ...(machineContentKey
      ? {
          receivingCustody: { kind: 'encrypted-runner' as const },
          resolveEncryption: async () => ({
            serverIdentityId: binding.homeServerIdentityId,
            material: { type: 'dataKey' as const, machineKey: machineContentKey },
          }),
        }
      : { receivingCustody: { kind: 'plain-runner' as const } }),
    externalActionMachineRequestPrivateKey: installationPrivateKey,
  });
}
