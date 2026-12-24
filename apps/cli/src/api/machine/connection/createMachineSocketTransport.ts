import type { Socket } from 'socket.io-client';
import { createHomeSocket } from '@/api/client/createHomeSocket';

import type { ManagedConnectionTransport } from '@happier-dev/connection-supervisor';
import { buildMachineScopedSocketAuth } from '@happier-dev/protocol/machines/ownership/daemonOwnership';
import { buildAccountChangeRowsSocketAuthV1 } from '@happier-dev/protocol/changes';
import type { MachineInstallationProofV1 } from '@happier-dev/protocol';
import type { ManagedActivityPresenceV1 } from '@happier-dev/protocol/machines/managed/activityDecisionV1';

import type { DaemonToServerEvents, ServerToDaemonEvents } from '@/api/machine/socketTypes';
import { buildCurrentCliClientCompatibilitySocketAuth } from '@/api/clientCompatibility/cliClientCompatibility';
import { MACHINE_ACCOUNT_CHANGE_KINDS } from '@/api/machine/machineAccountChangePages';

export function createMachineSocketTransport(params: Readonly<{
  serverUrl: string;
  token: string;
  machineId: string;
  runtimeId?: string;
  cliVersion?: string;
  publicReleaseChannel?: string;
  startupSource?: string;
  serviceManaged?: boolean;
  serviceLabel?: string;
  installationId?: string;
  installationPublicKey?: string;
  installationProof?: MachineInstallationProofV1;
  takeover?: boolean;
  /** Since when this computer is unused. The Home forgets it with each connection. */
  managedActivity?: ManagedActivityPresenceV1;
  transports?: string[];
  env: NodeJS.ProcessEnv;
}>): Readonly<{
  socket: Socket<ServerToDaemonEvents, DaemonToServerEvents>;
  transport: ManagedConnectionTransport;
}> {
  const transports = params.transports ?? ['websocket', 'polling'];
  const { socket, transport } = createHomeSocket({
    endpoint: params.serverUrl,
    token: params.token,
    clientType: 'machine-scoped',
    machineId: params.machineId,
    connectTimeoutMs: 10_000,
    transports,
    authExtras: {
      ...buildMachineScopedSocketAuth(params),
      ...buildCurrentCliClientCompatibilitySocketAuth('daemon'),
      ...(params.managedActivity ? { machineAlive: { time: Date.now(), managedActivity: params.managedActivity } } : {}),
      // The daemon applies the Account change pages the server reads for this socket at fan-out.
      ...buildAccountChangeRowsSocketAuthV1(MACHINE_ACCOUNT_CHANGE_KINDS),
    },
    withCredentials: true,
    engineOptions: {
      ...(transports.length > 1 ? { tryAllTransports: true } : null),
    },
  }, () => params.env);

  return {
    socket: socket as Socket<ServerToDaemonEvents, DaemonToServerEvents>,
    transport,
  };
}
