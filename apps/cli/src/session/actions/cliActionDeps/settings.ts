import type { CliMachineActionCall } from './machineTransport';
import type { CliActionDepsParams } from './types';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { ActionExecutorDeps } from '@happier-dev/protocol';
import { configuration } from '@/configuration';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
export function createCliSettingsActionDeps(
  params: Pick<CliActionDepsParams, 'credentials' | 'isCredentialCurrent' | 'serverHttpBaseUrl' | 'serverId' | 'savedSecretOperationContext'>,
  { callMachineAction, readBotSettingsMetadata, renewKeptWorkflowStarts, tellActionChoicesElsewhere }: Readonly<{
    callMachineAction: CliMachineActionCall;
    readBotSettingsMetadata?: Parameters<typeof import('../settingsDeclarationAction').createCliSettingsDeclarationAction>[0]['readBotSettingsMetadata'];
    renewKeptWorkflowStarts?: Parameters<typeof import('../settingsDeclarationAction').createCliSettingsDeclarationAction>[0]['renewKeptWorkflowStarts'];
    tellActionChoicesElsewhere?: Parameters<typeof import('../settingsDeclarationAction').createCliSettingsDeclarationAction>[0]['tellActionChoicesElsewhere'];
  }>,
): Pick<ActionExecutorDeps, 'settingsDeclarationAction' | 'settingsDeclarationWriteRefusal'> {
  const serverId = params.serverId ?? configuration.activeServerId;
  const readProjectionForMachine = async (machineId: string, context: Parameters<NonNullable<ActionExecutorDeps['settingsDeclarationAction']>>[0]['context'], selection: 'agents' | 'settings') => {
    const readProjection = async () => {
      let raw: unknown;
      try {
        raw = await callMachineAction({ machineId, serverId,
          method: RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
          request: { machineId, selection }, exactMachine: true,
          context, authority: context.authority, ...(context.signal ? { signal: context.signal } : {}),
        });
      } catch {
        context.signal?.throwIfAborted();
        return null;
      }
      const response = DaemonContributionRegistryProjectionDescribeResponseSchema.safeParse(raw);
      return response.success ? response.data.projection : null;
    };
    return await (params.serverHttpBaseUrl ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, readProjection) : readProjection());
  };
  let execute: ReturnType<typeof import('../settingsDeclarationAction').createCliSettingsDeclarationAction> | undefined;
  const run: NonNullable<typeof execute> = async request => {
      if (!execute) {
        const { createCliSettingsDeclarationAction } = await import('../settingsDeclarationAction');
        execute ??= createCliSettingsDeclarationAction({ credentials: params.credentials,
          serverId,
          serverHttpBaseUrl: params.serverHttpBaseUrl, isCredentialCurrent: params.isCredentialCurrent,
          savedSecretOperationContext: params.savedSecretOperationContext,
          readBotSettingsMetadata, renewKeptWorkflowStarts, tellActionChoicesElsewhere,
          readMachineAgentProjection: (machineId, context) => readProjectionForMachine(machineId, context, 'agents'),
          readMachineVoiceProjection: (machineId, context) => readProjectionForMachine(machineId, context, 'settings'),
        });
      }
      return execute(request);
  };
  return {
    settingsDeclarationAction: run,
    settingsDeclarationWriteRefusal: async request => readActionFailureEnvelope(await run({ ...request, refusalOnly: true,
      executeOwnerAction: async () => ({ ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' }) })),
  };
}
