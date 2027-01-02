import { classifyServerEndpointError, isNetworkConnectionErrorCode } from './classifyServerEndpointError';
import { formatHomeTlsFailureMessage, isNativeHomeTlsErrorCode } from './tlsError';

export const CLI_HOME_UNREACHABLE_MESSAGE =
  'Can’t reach the selected Home. Check its address and your connection, then try again.';

/** Use a transport diagnostic only when the cause chain supplies the evidence for it. */
export function readHomeTransportFailure(error: unknown, serverUrl: string) {
  const seen = new Set<Error>();
  let ordinaryTransport = true;
  let tlsCode: string | undefined;
  for (let cause = error; cause instanceof Error && !seen.has(cause); cause = cause.cause) {
    const code = 'code' in cause && typeof cause.code === 'string' ? cause.code : undefined;
    // The saved-Home error deliberately shares Node's refused-connection retry code.
    if (cause.name === 'SavedHttpHomeUnavailableError' && code === 'ECONNREFUSED') {
      return { kind: 'saved', error: cause, message: cause.message } as const;
    }
    const nativeTls = code !== undefined && isNativeHomeTlsErrorCode(code, serverUrl.startsWith('https:'));
    const axiosTransport = 'isAxiosError' in cause && cause.isAxiosError === true && !('response' in cause && cause.response);
    ordinaryTransport &&= !('errorCode' in cause) && (!code || nativeTls || isNetworkConnectionErrorCode(code))
      && (cause.constructor === Error || cause.constructor === TypeError || cause.constructor === AggregateError
        || (code === 'UND_ERR_SOCKET' && cause.name === 'SocketError') || axiosTransport);
    if (nativeTls) tlsCode ??= code;
    seen.add(cause);
    if (cause.cause != null) continue;
    if (!ordinaryTransport) return undefined;
    if (tlsCode) return { kind: 'tls', message: formatHomeTlsFailureMessage(tlsCode, serverUrl) } as const;
    const { transportCode } = classifyServerEndpointError(cause, { allowMessageHeuristics: false, allowRetryableHint: false });
    if (transportCode && transportCode !== 'ERR_NETWORK') {
      return { kind: 'unreachable', message: CLI_HOME_UNREACHABLE_MESSAGE } as const;
    }
  }
  return undefined;
}
