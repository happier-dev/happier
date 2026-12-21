import { isNativeTlsErrorCode } from '@happier-dev/cli-common/deploymentHealth/tlsError';

export { isNativeTlsErrorCode };

export function isNativeHomeTlsErrorCode(code: string, encrypted: boolean): boolean {
  return (encrypted && code.startsWith('ERR_SSL_')) || isNativeTlsErrorCode(code, encrypted);
}
