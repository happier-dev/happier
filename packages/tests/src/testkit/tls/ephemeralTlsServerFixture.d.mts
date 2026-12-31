import type { SecureContext } from 'node:tls';

export type EphemeralTlsServerFixture = Readonly<{
  directoryPath: string;
  caCertificatePath: string;
  leafCertificatePath: string;
  privateKeyPath: string;
  secureContext: SecureContext;
  cleanup(): Promise<void>;
}>;

export declare function createEphemeralTlsServerFixture(
  input?: Readonly<{
    additionalDnsNames?: readonly string[];
    additionalIpAddresses?: readonly string[];
    usage?: 'server' | 'client';
    /** RSA with 2048 bits when absent. */
    keys?: 'P-384';
  }>,
): Promise<EphemeralTlsServerFixture>;

export declare function certificateSerialNumber(): string;
