import { z } from '../zodRuntimePolicy.js';

export const MCP_OAUTH_AUTHORIZE_PATH = '/oauth/mcp/authorize';
export const MCP_OAUTH_APPROVAL_PROFILE_ELIGIBILITY_PATH = '/oauth/mcp/approval-profile-eligibility';

export const McpOAuthWebConsentEncryptedContentV1Schema = z.strictObject({
    encrypted_content: z.optional(z.literal('via_home')),
    encrypted_content_proof: z.string().check(z.minLength(1), z.maxLength(128)),
    token_id: z.string().check(z.uuid()),
});
export type McpOAuthWebConsentEncryptedContentV1 = z.infer<typeof McpOAuthWebConsentEncryptedContentV1Schema>;

export const McpOAuthWebConsentRefusalReasonV1Schema = z.enum([
    'access_selection_required',
    'approval_profile_changed',
    'approval_profile_not_owner_exclusive',
    'approval_profile_unavailable',
    'consent_expired',
    'client_metadata_timeout',
    'encrypted_content_unavailable',
    'invalid_access_selection',
]);

export const McpOAuthWebConsentRefusalV1Schema = z.object({
    error: z.string(),
    reason: z.optional(McpOAuthWebConsentRefusalReasonV1Schema),
});

export const McpOAuthWebConsentInfoV1Schema = z.object({
    clientName: z.string(),
    nameOrigin: z.literal('app'),
    returnsTo: z.object({ host: z.string(), loopback: z.boolean() }),
    resource: z.string(),
    scope: z.optional(z.string()),
    expiresAt: z.string(),
    tokenLifetimeDays: z.number().check(z.int(), z.positive()),
});

export const McpOAuthWebConsentResumeV1Schema = z.extend(McpOAuthWebConsentInfoV1Schema, {
    consentToken: z.string().check(z.minLength(1)),
});

export const McpOAuthWebConsentRedirectV1Schema = z.object({ redirectUrl: z.string() });

const McpOAuthApprovalProfileEligibilityReasonV1Schema = z.enum(['not_owner_exclusive', 'profile_unavailable']);
const McpOAuthApprovalProfileEligibilityV1Schema = z.discriminatedUnion('ownerExclusive', [
    z.object({ profileId: z.string(), ownerExclusive: z.literal(true) }),
    z.object({ profileId: z.string(), ownerExclusive: z.literal(false), reason: McpOAuthApprovalProfileEligibilityReasonV1Schema }),
]);

export const McpOAuthApprovalProfileEligibilityReplyV1Schema = z.object({
    profiles: z.array(McpOAuthApprovalProfileEligibilityV1Schema),
    unlistedReason: z.literal('profile_unavailable'),
});

export type McpOAuthApprovalProfileEligibilityReplyV1 = z.infer<typeof McpOAuthApprovalProfileEligibilityReplyV1Schema>;
export type McpOAuthApprovalProfileEligibilityReasonV1 = z.infer<typeof McpOAuthApprovalProfileEligibilityReasonV1Schema>;
export type McpOAuthWebConsentInfoV1 = z.infer<typeof McpOAuthWebConsentInfoV1Schema>;
export type McpOAuthWebConsentRefusalReasonV1 = z.infer<typeof McpOAuthWebConsentRefusalReasonV1Schema>;
export type McpOAuthWebConsentRefusalV1 = z.infer<typeof McpOAuthWebConsentRefusalV1Schema>;
