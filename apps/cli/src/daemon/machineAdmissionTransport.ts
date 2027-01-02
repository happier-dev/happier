import type { ReplaceFindingContext } from './local/services/databaseFindings/openWorktreeDatabaseFindingPublication';
import type { CliActionMachineAdmissionTransport } from '@/session/actions/createCliActionExecutorFromCredentials';
import type { ActionExecutorDeps } from '@happier-dev/protocol';
import type { RequesterConfidentialActionInputsExecutor } from './surfaces/confidentialSecretFill';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import type { createWorktreeDatabaseFindingPublisher } from './local/services/databaseFindings/openWorktreeDatabaseFindingPublication';

/** A local process has no authority to substitute Account admission for this socket. */
export class MachineAdmissionTransportUnavailableError extends Error {
  readonly code = 'machine_admission_transport_unavailable';

  constructor() {
    super('Protected Session input requires the authenticated daemon Machine admission transport. Run this operation through the daemon public Action endpoint, or use the host Session input admission bridge. No input was admitted; retry with the same input identity after the transport is available.');
    this.name = 'MachineAdmissionTransportUnavailableError';
  }
}

type DaemonMachineAdmissionBinding = Readonly<{
  serverId: string;
  accountId?: string;
  transport: CliActionMachineAdmissionTransport;
  resolveServiceFindingHomeIdentity?: () => string | null;
  openServiceDatabaseFinding?: ReturnType<typeof createWorktreeDatabaseFindingPublisher>;
  replaceServiceDatabaseFinding?(request: Readonly<{
    homeId: string; machineId: string; managedServiceId: string; accountId: string;
    start: Parameters<ReplaceFindingContext>[0];
  }>): Promise<boolean>;
  clientActionExecute?: ActionExecutorDeps['clientActionExecute'];
  readBrowserCredentialTarget?: ActionExecutorDeps['readBrowserCredentialTarget'];
  confidentialSecretFill?: ActionExecutorDeps['confidentialSecretFill'];
  confidentialActionInputs?: RequesterConfidentialActionInputsExecutor;
  resolveSessionSecretRequestTarget?: ActionExecutorDeps['resolveSessionSecretRequestTarget'];
}>;
let currentTransport: DaemonMachineAdmissionBinding | null = null;

/** The daemon installs its current Machine socket once for process-local Action ingress. */
export function installDaemonMachineAdmissionTransport(
  binding: DaemonMachineAdmissionBinding,
): () => void {
  if (currentTransport) throw new Error('daemon_machine_admission_transport_already_installed');
  currentTransport = binding;
  return () => {
    if (currentTransport === binding) currentTransport = null;
  };
}

export function getDaemonMachineAdmissionTransport(serverId: string, accountId?: string): CliActionMachineAdmissionTransport | null {
  if (currentTransport?.serverId !== serverId) return null;
  // Account Follow dispatch can carry a retained requester from another Account.
  return accountId === undefined || currentTransport.accountId === accountId ? currentTransport.transport : null;
}

export function getDaemonServiceDatabaseFindingPublisher(
  homeIdentityId: string,
): DaemonMachineAdmissionBinding['openServiceDatabaseFinding'] {
  return currentTransport?.resolveServiceFindingHomeIdentity?.() === homeIdentityId
    ? currentTransport.openServiceDatabaseFinding
    : undefined;
}

export function getDaemonServiceDatabaseFindingReplacement(homeIdentityId: string) {
  return currentTransport?.resolveServiceFindingHomeIdentity?.() === homeIdentityId
    ? currentTransport.replaceServiceDatabaseFinding
    : undefined;
}

export function getDaemonClientActionExecutor(serverId: string): ActionExecutorDeps['clientActionExecute'] {
  return currentTransport?.serverId === serverId ? currentTransport.clientActionExecute : undefined;
}

export function getDaemonBrowserCredentialTargetReader(serverId: string): ActionExecutorDeps['readBrowserCredentialTarget'] {
  return currentTransport?.serverId === serverId ? currentTransport.readBrowserCredentialTarget : undefined;
}

export function getDaemonConfidentialSecretFillExecutor(serverId: string): ActionExecutorDeps['confidentialSecretFill'] {
  return currentTransport?.serverId === serverId ? currentTransport.confidentialSecretFill : undefined;
}

export function getDaemonConfidentialActionInputsExecutor(serverId: string,
  operationContext?: SavedSecretOperationContextV1): ActionExecutorDeps['confidentialActionInputs'] {
  const execute = currentTransport?.serverId === serverId ? currentTransport.confidentialActionInputs : undefined;
  return execute ? args => execute(args, operationContext) : undefined;
}

export function getDaemonSessionSecretRequestTargetResolver(serverId: string): ActionExecutorDeps['resolveSessionSecretRequestTarget'] {
  return currentTransport?.serverId === serverId ? currentTransport.resolveSessionSecretRequestTarget : undefined;
}
