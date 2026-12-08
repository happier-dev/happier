import { isNodeTlsCertificateErrorCode } from '@happier-dev/protocol/connectivity/nodeTlsCertificateErrorCode';

export function isNativeTlsErrorCode(code: string, encrypted: boolean): boolean {
    return (code === 'EPROTO' && encrypted) || code.startsWith('ERR_TLS_') || isNodeTlsCertificateErrorCode(code);
}
