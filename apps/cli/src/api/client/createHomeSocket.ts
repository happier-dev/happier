import { createHappierSocket, type CreateHappierSocketParams } from '@happier-dev/sync-client/socket/createHappierSocket';

import { readHomeCarrierAdmissionHeaders } from '@/utils/proxy/homeCarrierAdmission';
import { resolveHomeSocketTransport } from '@/utils/proxy/resolveHomeTransportForUrl';
import { forgetSavedHttpHomeAnswer } from './savedHttpHomeAnswer';

/** Every socket to a Home: it connects through the selected transport, and losing it makes signed requests ask who answers. */
export function createHomeSocket(
  params: CreateHappierSocketParams, readEnv: () => NodeJS.ProcessEnv,
): ReturnType<typeof createHappierSocket> {
  const extraHeaders = readHomeCarrierAdmissionHeaders(params.endpoint);
  const connection = createHappierSocket({
    ...params,
    ...(extraHeaders ? { engineOptions: { ...params.engineOptions, extraHeaders } } : {}),
    resolveSocketTransport: signal => resolveHomeSocketTransport(params.endpoint, readEnv(), signal, params.token),
  });
  // A Home that names itself can still refuse the socket, for example while it restarts.
  const forgetAnswer = () => forgetSavedHttpHomeAnswer(params.endpoint);
  connection.socket.on('connect_error', forgetAnswer);
  // Also when this process closes it, for example on a new network where another machine has the address.
  connection.socket.on('disconnect', forgetAnswer);
  // Disposal removes the listeners before it closes the socket.
  return { ...connection, transport: { ...connection.transport, destroy: async () => { forgetAnswer(); await connection.transport.destroy(); } } };
}
