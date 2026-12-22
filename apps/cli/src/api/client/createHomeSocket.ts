import { createHappierSocket, type CreateHappierSocketParams } from '@happier-dev/sync-client/socket/createHappierSocket';

import { resolveHomeSocketTransport } from '@/utils/proxy/resolveHomeTransportForUrl';
import { forgetSavedHttpHomeAnswer } from './savedHttpHomeAnswer';

/** Every socket to a Home: it connects through the selected transport, and losing it makes signed requests ask who answers. */
export function createHomeSocket(
  params: CreateHappierSocketParams, readEnv: () => NodeJS.ProcessEnv,
): ReturnType<typeof createHappierSocket> {
  const connection = createHappierSocket({
    ...params, resolveSocketTransport: signal => resolveHomeSocketTransport(params.endpoint, readEnv(), signal, params.token),
  });
  // A Home that names itself can still refuse the socket, for example while it restarts.
  connection.socket.on('connect_error', () => forgetSavedHttpHomeAnswer(params.endpoint));
  connection.socket.on('disconnect', reason => {
    if (reason !== 'io client disconnect') forgetSavedHttpHomeAnswer(params.endpoint);
  });
  return connection;
}
