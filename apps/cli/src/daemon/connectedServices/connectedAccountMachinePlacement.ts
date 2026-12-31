import {
  CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED,
  CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED_MESSAGE,
  readPersonalConnectedAccountSessionRefusalV1,
} from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';

export function readConnectedAccountAuthenticationMode(service: QualifiedConnectedAccountRef['service'], modeId: string) {
  return readCurrentContributionRegistry().connectedAccountDescriptorsById
    .get(buildQualifiedPluginContributionKey(service))?.definition.authentication.modes.find(mode => mode.id === modeId);
}

export function readPersonalConnectedAccountMachineRefusal(
  account: Pick<QualifiedConnectedAccountRef, 'service'>, authenticationModeId: string | null, ownMachine: boolean,
) {
  if (ownMachine || authenticationModeId === null) return undefined;
  const mode = readConnectedAccountAuthenticationMode(account.service, authenticationModeId);
  return mode && readPersonalConnectedAccountSessionRefusalV1(mode, ownMachine);
}

export class ConnectedAccountOwnMachineRequiredError extends Error {
  readonly code = CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED;

  constructor() {
    super(CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED_MESSAGE);
    this.name = 'ConnectedAccountOwnMachineRequiredError';
  }
}

export function assertPersonalConnectedAccountMachinePlacement(
  account: Pick<QualifiedConnectedAccountRef, 'service'>, authenticationModeId: string | null, ownMachine: boolean,
): void {
  if (readPersonalConnectedAccountMachineRefusal(account, authenticationModeId, ownMachine)) {
    throw new ConnectedAccountOwnMachineRequiredError();
  }
}
