import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';

/** C41 signs the complete existing Machine RPC envelope, including this private payload. */
export const SessionRequesterInstallationSealedBootstrapV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('installation_sealed_v1'),
  installationId: z.string().check(z.trim(), z.minLength(1)),
  ciphertext: z.string().check(z.regex(/^[A-Za-z0-9_-]+$/u)),
}));

/**
 * The one destination-owner rule for requester sign-ins. The rotated content root (C2)
 * reaches only an installation verified to belong to the requester's own Account. Another
 * person's installation, or one whose owner is unknown, receives the rest; for an E2EE
 * Account the one-request invocation transport and scoped inputs carry the work (D1).
 */
export function projectRequesterCredentialsForDestinationV1<T extends Readonly<{ rotatedContent?: unknown }>>(
  credentials: T,
  destination: Readonly<{ requesterAccountId: string; destinationOwnerAccountId: string | undefined }> | undefined,
): T | Omit<T, 'rotatedContent'> {
  const ownDestination = destination !== undefined && destination.destinationOwnerAccountId === destination.requesterAccountId;
  if (!credentials.rotatedContent || ownDestination) return credentials;
  const { rotatedContent: _ownAccountOnly, ...scoped } = credentials;
  return scoped;
}
