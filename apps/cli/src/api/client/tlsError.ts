import { isNodeTlsCertificateErrorCode } from '@happier-dev/protocol/connectivity/nodeTlsCertificateErrorCode';
import { isNativeTlsErrorCode } from '@happier-dev/cli-common/deploymentHealth/tlsError';

export { isNativeTlsErrorCode };

export function isNativeHomeTlsErrorCode(code: string, encrypted: boolean): boolean {
  return (encrypted && code.startsWith('ERR_SSL_')) || isNativeTlsErrorCode(code, encrypted);
}

export function formatHomeTlsFailureMessage(code: string | undefined, serverUrl: string): string {
  const origin = URL.canParse(serverUrl) ? new URL(serverUrl).origin : undefined;
  // Match the trust and recovery language used by the App's Home connection screen.
  return origin && isNodeTlsCertificateErrorCode(code ?? '')
    ? `This computer doesn’t trust the Home’s own certificate at ${origin}. Ask the person who runs it.`
    : 'The TLS connection to the Home could not be verified.';
}
