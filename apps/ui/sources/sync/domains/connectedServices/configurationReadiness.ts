import {
  requiresConnectedAccountConfigurationRevisionV1,
  type PluginConnectedAccountAuthenticationModeV2,
} from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import type {
  QualifiedConnectedAccountProfileV4,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type { CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/connect/configurationActionsV1';

type ServiceConfigurationRead = ReturnType<typeof CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1['connectedServices.configuration.get']['parse']>;
export type ConnectedAccountServiceConfigurationStatusByModeId = Readonly<
  Record<string, ServiceConfigurationRead['configuration']['status'] | Readonly<{ failure: unknown }> | undefined>
>;

export function isConnectedAccountServiceConfigurationBlocked(
  statusByModeId: ConnectedAccountServiceConfigurationStatusByModeId | undefined,
  modeId: string,
): boolean {
  return statusByModeId?.[modeId] !== 'ready';
}

export function isConnectedAccountConfigurationBlocked(input: Readonly<{
  account: Pick<QualifiedConnectedAccountProfileV4, 'configurationReady'>;
  authenticationMode: PluginConnectedAccountAuthenticationModeV2 | null;
  serviceConfigurationStatusByModeId?: ConnectedAccountServiceConfigurationStatusByModeId;
}>): boolean {
  const mode = input.authenticationMode;
  if (!mode) return !input.account.configurationReady;
  if (mode.configuration?.scope === 'service') {
    return isConnectedAccountServiceConfigurationBlocked(
      input.serviceConfigurationStatusByModeId,
      mode.id,
    );
  }
  return requiresConnectedAccountConfigurationRevisionV1(mode)
    && !input.account.configurationReady;
}
