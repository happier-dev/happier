import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { z } from '../zodRuntimePolicy.js';

/** Version of the published Happier Cloud Terms of Service accepted during signup. */
export const HAPPIER_CLOUD_TERMS_VERSION = '2026-12-06' as const;
export const HAPPIER_CLOUD_TERMS_REQUIRED_MESSAGE = 'Accept the Happier Cloud Terms, then try again.';

export const HostedTermsAcceptanceSchema = z.strictObject({
  version: z.literal(HAPPIER_CLOUD_TERMS_VERSION),
});

export type HostedTermsAcceptance = z.infer<typeof HostedTermsAcceptanceSchema>;

/** A versioned assent proof kept in private preview intent until Vault admission. */
export const BackupVaultPreviewConsentSchema = z.strictObject({
    version: z.iso.date(),
    previewProof: z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/u)),
});
export const BackupVaultTermsAcceptanceSchema = z.union([HostedTermsAcceptanceSchema, BackupVaultPreviewConsentSchema]);
export type BackupVaultTermsAcceptance = z.infer<typeof BackupVaultTermsAcceptanceSchema>;

export const HostedTermsOptInContextSchema = z.enum([
    'hosted_secret_delegation', 'always_on', 'cloud_machine', 'provider_key_attachment', 'backup_vault', 'team_creation',
]);
export type HostedTermsOptInContext = z.infer<typeof HostedTermsOptInContextSchema>;
/** An optional list of context names on a hosted Terms refusal. The response body retains its original code. */
export const HOSTED_TERMS_OPT_IN_CONTEXTS_HEADER = 'x-happier-hosted-terms-contexts';
export function parseHostedTermsOptInContextsHeader(value: string | null): readonly HostedTermsOptInContext[] {
    const contexts = z.array(HostedTermsOptInContextSchema).safeParse(value?.split(','));
    return contexts.success ? [...new Set(contexts.data)] : [];
}

export const HostedTermsOptInInputSchema = z.strictObject({
    context: HostedTermsOptInContextSchema,
    termsAcceptance: HostedTermsAcceptanceSchema,
});
export const HostedTermsOptInStatusSchema = createAnswerReadSchema(z.strictObject({ accepted: z.boolean() }));
