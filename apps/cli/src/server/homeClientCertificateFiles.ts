import { createPrivateKey, X509Certificate } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { HomeClientCertificateFailureReasonSchema, type HomeClientCertificateFailureReason } from '@happier-dev/protocol/diagnostics/doctorSnapshot';
import { readExplicitServerTlsOrigin } from '@happier-dev/protocol/server/urls/serverUrlComparableKey';

import { HttpStatusError } from '@/api/client/httpStatusError';
import { resolveAbsolutePathFromWorkingDirectory } from '@/utils/path/expandHomeDirPath';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

export type HomeClientCertificateFiles = Readonly<{
  origin: string;
  certificatePath: string;
  keyPath: string;
}>;

const unavailableReasons = {
  missing: 'This Home needs a certificate, and this computer has none it can use: none is set up, or its file is missing.',
  unreadable: 'The configured Home certificate or private key cannot be read by this user.',
  invalid_chain: 'The configured Home certificate chain is invalid.',
  invalid_key: 'The configured Home private key cannot be used.',
  expired: 'The configured Home certificate chain is outside its validity period.',
  key_mismatch: 'The configured Home private key does not match the certificate.',
  invalid_configuration: 'Configure an HTTPS API origin, certificate chain file and private key file together.',
  rejected: 'The Home gateway refused the configured client certificate.',
  handshake_closed: 'The Home gateway closed the connection before the Home answered. Try again; if it keeps happening, ask whoever runs the gateway.',
  managed_identity_unavailable: 'The managed Home certificate is unavailable to this process. Ask your administrator for a supported identity or an authorized certificate and private key file.',
} satisfies Record<HomeClientCertificateFailureReason, string>;

export function formatHomeCertificateFailureReason(reason: HomeClientCertificateFailureReason): string {
  return unavailableReasons[reason];
}

/** The reason with the way to repair it. Some reasons already name theirs: a dropped connection says nothing against the files. */
export function describeHomeCertificateFailure(
  reason: HomeClientCertificateFailureReason,
  serverId: string | undefined,
  options?: Readonly<{ restartServiceAfterChoosingFiles: boolean }>,
): string {
  const message = formatHomeCertificateFailureReason(reason);
  if (serverId === undefined || reason === 'managed_identity_unavailable' || reason === 'handshake_closed') return message;
  const repair = reason === 'missing' ? 'Choose the certificate and key files with ' : 'Replace the certificate and key files, or choose others with ';
  return `${message} ${repair}`
    + `\`${readCliToolName()} server set --server-id ${serverId} --client-certificate <pem> --client-key <pem>\``
    + (options?.restartServiceAfterChoosingFiles ? ' and then restart the service.' : '.');
}

export const HOME_GATEWAY_REFUSAL_REASON = 'gateway_refusal';

export function describeHomeGatewayRefusal(status: number): string {
  return `The Home gateway refused the connection (HTTP ${status}). The reason is unknown. `
    + 'Check this computer’s client certificate and ask the gateway operator to check its logs and confirm that it trusts yours.';
}

export function describeHomeCertificateActionFailure(cause: ActionFailureCauseV1 | undefined, serverId: string | undefined): string | undefined {
  if (cause?.errorCode === 'home_readiness_refused' && 'nativeErrorReason' in cause
    && cause.nativeErrorReason === HOME_GATEWAY_REFUSAL_REASON && cause.httpStatus !== null) {
    return describeHomeGatewayRefusal(cause.httpStatus);
  }
  const reason = cause?.errorCode === 'client_certificate_unavailable' && 'nativeErrorReason' in cause
    ? HomeClientCertificateFailureReasonSchema.safeParse(cause.nativeErrorReason).data : undefined;
  return reason ? describeHomeCertificateFailure(reason, serverId) : undefined;
}

export class ConfiguredHomeGatewayRefusal extends HttpStatusError {
  readonly code = 'home_readiness_refused';
  readonly reason = HOME_GATEWAY_REFUSAL_REASON;
  readonly retryable = true;
  readonly failureCause: ActionFailureCauseV1;

  constructor(readonly status: 400 | 401 | 403) {
    super(status, describeHomeGatewayRefusal(status));
    this.failureCause = { phase: 'dispatch', errorClass: 'Error', errorCode: this.code,
      nativeErrorReason: this.reason, httpStatus: status };
  }
}

export class HomeClientCertificateUnavailableError extends Error {
  readonly code = 'client_certificate_unavailable';
  readonly ok = false;
  readonly errorCode = this.code;
  readonly error = this.message;
  readonly failureCause: ActionFailureCauseV1;

  constructor(readonly reason: HomeClientCertificateFailureReason, httpStatus: number | null = null) {
    super(formatHomeCertificateFailureReason(reason));
    this.name = 'HomeClientCertificateUnavailableError';
    this.failureCause = { phase: 'dispatch', errorClass: 'Error', errorCode: this.code, nativeErrorReason: reason, httpStatus };
  }
}

export function readProtectedHomeConnectionFailure(
  error: unknown,
  certificateConfigured = true,
): HomeClientCertificateUnavailableError | undefined {
  let cause = error;
  let handshakeClosed = false;
  while (cause instanceof Error) {
    if ('code' in cause && typeof cause.code === 'string') {
      switch (cause.code) {
        case 'ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED':
          return new HomeClientCertificateUnavailableError(certificateConfigured ? 'rejected' : 'missing');
        case 'ERR_SSL_TLSV1_ALERT_CERTIFICATE_REQUIRED':
          if (!certificateConfigured) return new HomeClientCertificateUnavailableError('missing');
          break;
        case 'ERR_SSL_SSLV3_ALERT_BAD_CERTIFICATE':
        case 'ERR_SSL_SSLV3_ALERT_CERTIFICATE_EXPIRED':
        case 'ERR_SSL_SSLV3_ALERT_CERTIFICATE_REVOKED':
        case 'ERR_SSL_TLSV1_ALERT_UNKNOWN_CA':
          if (certificateConfigured) return new HomeClientCertificateUnavailableError('rejected');
          break;
        case 'UND_ERR_SOCKET':
        case 'ECONNRESET':
          // A gateway can drop a TLS connection without returning an alert
          // to the HTTP adapter. Without verified evidence, stay on this route.
          handshakeClosed = true;
          break;
      }
    }
    if (cause === cause.cause) break;
    cause = cause.cause;
  }
  return certificateConfigured && handshakeClosed ? new HomeClientCertificateUnavailableError('handshake_closed') : undefined;
}

export function readHomeHttpsOrigin(value: string | URL): string | null {
  return readExplicitServerTlsOrigin(value, true);
}

export function prepareHomeClientCertificateFiles(
  apiUrl: string,
  certificatePath: string | undefined,
  keyPath: string | undefined,
): HomeClientCertificateFiles | undefined {
  if (certificatePath === undefined && keyPath === undefined) return undefined;
  const origin = readHomeHttpsOrigin(apiUrl);
  const absoluteCertificate = resolveAbsolutePathFromWorkingDirectory(certificatePath ?? '');
  const absoluteKey = resolveAbsolutePathFromWorkingDirectory(keyPath ?? '');
  if (!origin || !absoluteCertificate || !absoluteKey) {
    throw new HomeClientCertificateUnavailableError('invalid_configuration');
  }
  return { origin, certificatePath: absoluteCertificate, keyPath: absoluteKey };
}

export function readDeclaredHomeCertificateOrigin(value: unknown): string | undefined {
  return typeof value === 'object' && value !== null && 'origin' in value
    && typeof value.origin === 'string' && readHomeHttpsOrigin(value.origin) === value.origin
    ? value.origin : undefined;
}

export function parseHomeClientCertificateFiles(value: unknown): HomeClientCertificateFiles | undefined {
  if (value === undefined) return undefined;
  const origin = readDeclaredHomeCertificateOrigin(value);
  if (!origin || typeof value !== 'object' || value === null
    || !('certificatePath' in value) || typeof value.certificatePath !== 'string' || !isAbsolute(value.certificatePath)
    || !('keyPath' in value) || typeof value.keyPath !== 'string' || !isAbsolute(value.keyPath)) {
    throw new HomeClientCertificateUnavailableError('invalid_configuration');
  }
  return { origin, certificatePath: value.certificatePath, keyPath: value.keyPath };
}

async function readCredentialFile(path: string, signal?: AbortSignal): Promise<Buffer | null> {
  try {
    return await readFile(path, { signal });
  } catch (error) {
    signal?.throwIfAborted();
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return null;
    throw new HomeClientCertificateUnavailableError('unreadable');
  }
}

export async function readHomeClientCertificateFileRevisions(files: HomeClientCertificateFiles): Promise<readonly [Stats | null, Stats | null]> {
  const revision = async (path: string) => {
    try { return await stat(path); } catch { return null; }
  };
  return await Promise.all([revision(files.certificatePath), revision(files.keyPath)]);
}

function parseCertificateChain(cert: Buffer): X509Certificate[] {
  try {
    const pem = cert.toString('utf8');
    const block = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/gu;
    const certificates = (pem.match(block) ?? []).map(value => new X509Certificate(value));
    // Export tools write descriptive text around the blocks, as TLS itself accepts. A leftover marker is a cut-off block.
    if (certificates.length === 0 || /-----(?:BEGIN|END) CERTIFICATE-----/u.test(pem.replace(block, ''))) throw new Error();
    for (let index = 1; index < certificates.length; index += 1) {
      const leaf = certificates[index - 1]!;
      const issuer = certificates[index]!;
      if (!leaf.checkIssued(issuer) || !leaf.verify(issuer.publicKey)) throw new Error();
    }
    return certificates;
  } catch {
    throw new HomeClientCertificateUnavailableError('invalid_chain');
  }
}

function parsePrivateKey(key: Buffer) {
  try {
    return createPrivateKey(key);
  } catch {
    throw new HomeClientCertificateUnavailableError('invalid_key');
  }
}

export async function readHomeClientCertificateIdentity(files: HomeClientCertificateFiles, signal?: AbortSignal) {
  const [cert, key] = await Promise.all([
    readCredentialFile(files.certificatePath, signal),
    readCredentialFile(files.keyPath, signal),
  ]);
  signal?.throwIfAborted();
  const chain = cert === null ? null : parseCertificateChain(cert);
  const privateKey = key === null ? null : parsePrivateKey(key);
  const validFrom = chain ? Math.max(...chain.map(item => Date.parse(item.validFrom))) : -Infinity;
  const validTo = chain ? Math.min(...chain.map(item => Date.parse(item.validTo))) : Infinity;
  assertHomeClientCertificateValidity({ validFrom, validTo });
  if (!cert || !key || !chain || !privateKey) throw new HomeClientCertificateUnavailableError('missing');
  if (!chain[0]!.checkPrivateKey(privateKey)) throw new HomeClientCertificateUnavailableError('key_mismatch');
  return { cert, key, validFrom, validTo };
}

export function assertHomeClientCertificateValidity(identity: Readonly<{ validFrom: number; validTo: number }>): void {
  const now = Date.now();
  if (!(now >= identity.validFrom && now < identity.validTo)) {
    throw new HomeClientCertificateUnavailableError('expired');
  }
}
