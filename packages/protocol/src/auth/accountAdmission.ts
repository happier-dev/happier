import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { HostedTermsAcceptanceSchema } from './hostedTermsAcceptance.js';
import { TeamInvitationTokenV1Schema } from '../teams/invitationToken.js';

/** Bounded fresh-Account admission supplied by an explicit Team invitation journey. */
export const TeamInvitationAccountAdmissionV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('team_invitation'),
  token: TeamInvitationTokenV1Schema,
}));

export type TeamInvitationAccountAdmissionV1 = z.infer<
  typeof TeamInvitationAccountAdmissionV1Schema
>;

const mtlsPlainProvisionChoice = () => z.optional(z.literal(true));

/** The initiating Home and optional Team selected for direct certificate sign-in. */
export const MtlsDirectHomeSignInInputV1Schema = lazyZodSchema(() => z.strictObject({
  teamId: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(512))),
  admission: z.optional(TeamInvitationAccountAdmissionV1Schema),
  credentialKind: z.optional(z.literal('terminal')),
  provisionPlain: mtlsPlainProvisionChoice(),
}));

/** Explicit creation choices for a certificate sign-in at an Account Service. */
export const MtlsDirectoryPlainSignInOptionsV1Schema = lazyZodSchema(() => z.strictObject({
  provisionPlain: mtlsPlainProvisionChoice(),
  termsAcceptance: z.optional(HostedTermsAcceptanceSchema),
}));

export const MtlsDirectSignInInputV1Schema = lazyZodSchema(() => z.union([
  MtlsDirectHomeSignInInputV1Schema,
  z.extend(MtlsDirectoryPlainSignInOptionsV1Schema, { credentialKind: z.literal('account_directory') }),
  z.strictObject({
    credentialKind: z.literal('account_directory'),
    provisionE2ee: z.literal(true),
    proofHash: z.string().check(z.regex(/^[0-9a-f]{64}$/)),
  }),
]));
