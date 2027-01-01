import { createHappierSocket, type CreateHappierSocketParams } from '@happier-dev/sync-client/socket/createHappierSocket';

import { readHomeCarrierAdmissionHeaders } from '@/utils/proxy/homeCarrierAdmission';
import { resolveHomeSocketTransport } from '@/utils/proxy/resolveHomeTransportForUrl';
import { forgetSavedHttpHomeAnswer } from './savedHttpHomeAnswer';
import { readHttpStatus } from './httpStatusError';
import { configuration } from '@/configuration';

/** Every socket to a Home: it connects through the selected transport, and losing it makes signed requests ask who answers. */
export function createHomeSocket(
  params: CreateHappierSocketParams, readEnv: () => NodeJS.ProcessEnv,
): ReturnType<typeof createHappierSocket> {
  const extraHeaders = readHomeCarrierAdmissionHeaders(params.endpoint);
  const serverId = configuration.activeServerId;
  let current = params.token;
  let retryToken: string | undefined;
  const connection = createHappierSocket({
    ...params,
    ...(extraHeaders ? { engineOptions: { ...params.engineOptions, extraHeaders } } : {}),
    resolveToken: async () => {
      current = retryToken ?? await params.resolveToken?.() ?? current;
      return current;
    },
    resolveSocketTransport: signal => resolveHomeSocketTransport(params.endpoint, readEnv(), signal, current),
  });
  // A Home that names itself can still refuse the socket, for example while it restarts.
  const forgetAnswer = () => forgetSavedHttpHomeAnswer(params.endpoint);
  connection.socket.on('connect_error', forgetAnswer);
  // Also when this process closes it, for example on a new network where another machine has the address.
  connection.socket.on('disconnect', forgetAnswer);
  const transport = connection.transport;
  let attempt: { cancellation: AbortController; result: Promise<void> } | undefined;
  return { ...connection, transport: {
    ...transport,
    connect() {
      if (attempt) return attempt.result;
      const cancellation = new AbortController();
      const result = transport.connect().catch(async (error: unknown) => {
        if (readHttpStatus(error) !== 401 || !(error instanceof Error) || !('data' in error)) throw error;
        const body = error.data;
        if (!body || typeof body !== 'object' || !('error' in body) || body.error !== 'invalid-token') throw error;
        const { readRefusedSignInHome, renewRefusedStoredSignIn } = await import('@/auth/refreshStoredCredentials');
        const home = readRefusedSignInHome(params.endpoint);
        if (!home || serverId !== configuration.activeServerId || cancellation.signal.aborted) throw error;
        const next = await renewRefusedStoredSignIn(serverId, current, home);
        cancellation.signal.throwIfAborted();
        if (!next) throw error;
        retryToken = next.token;
        try {
          await transport.connect();
        } finally {
          retryToken = undefined;
        }
      }).finally(() => { if (attempt?.cancellation === cancellation) attempt = undefined; });
      attempt = { cancellation, result };
      return result;
    },
    async disconnect(options) {
      attempt?.cancellation.abort();
      await transport.disconnect(options);
    },
    async destroy() {
      attempt?.cancellation.abort();
      forgetAnswer();
      await transport.destroy();
    },
  } };
}
