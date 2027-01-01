import { createAnswerReadSchema, exactAnswerPart } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ApprovalProfileIdV1Schema } from '../actions/approvalProfileIdV1.js';
import { AccountEncryptionModeSchema } from '../features/payload/capabilities/encryptionCapabilities.js';
import { z } from '../zodRuntimePolicy.js';
import { AccountApiTokenLabelSourceV1Schema, ApiTokenApprovalProfileBindingV1Schema, ApiTokenGrantReadV1Schema, ApiTokenGrantV1Schema } from './apiTokenGrantSchemaV1.js';
import { EmbedConfigV1Schema } from '../embed/embedConfigV1.js';
import { EmbedSessionRecipientBindingSchema, EmbedSessionRecipientStateV1Schema } from '../embed/embedSessionRecipientBindingSchemasV1.js';
import { DeploymentDeploySemanticInputV1Schema } from '../deployments/deploymentDeployIntentV1.js';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { ContentPublicKeyFingerprintSchema } from '../machines/identity/contentPublicKeyFingerprint.js';
import { SessionDataKeyEnvelopeBytesV1Schema } from '../sessions/encryption/sessionDataKeyEnvelopes.js';
import { SessionIdSchema } from '../sessions/idsV1.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { PrivateLabelReadV1Schema, PrivateLabelStoredV1Schema, parsePrivateLabelStoredV1 } from '../crypto/privateLabelSchemaV1.js';
import { AccountApiTokenBearerV1Schema, ApiTokenContentPublicKeySchema, ApiTokenHomeIdentitySchema, ApiTokenXWingContentPublicKeySchema,
  ApiTokenUuidV4Schema, accountApiTokenCanonicalBytesSchema } from './accountApiTokenCredentialV1.js';
export { AccountApiTokenBearerV1Schema, AccountApiTokenCredentialV1Schema, EncryptedAccountApiTokenCredentialV1Schema, formatAccountApiTokenCredentialV1,
  parseAccountApiTokenBearerV1, parseAccountApiTokenCredentialV1, type AccountApiTokenCredentialV1,
  type ParsedAccountApiTokenBearerV1 } from './accountApiTokenCredentialV1.js';

const AccountApiTokenIdV1Schema = lazyZodSchema(() => z.string().check(z.uuid()));
const AccountApiTokenInstantV1Schema = lazyZodSchema(() => z.string().check(z.iso.datetime({ offset: true }), z.maxLength(64)));
const AccountApiTokenDisplayPrefixV1Schema = lazyZodSchema(() => z.string().check(z.regex(/^hap_v1_[0-9a-f]{8}$/u)));
/** The client-owned plaintext input bound before an Account label is sealed. */
export const AccountApiTokenLabelV1Schema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(256)));
export function accountApiTokenLabelBindingV1(tokenId: string) {
  return { entity: 'account_api_token', field: 'label', id: tokenId } as const;
}

/** Opaque sealed content material. No recovery, content or wrapping secret is transported. */
export const AccountApiTokenEncryptionAccessV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  serverIdentityId: ApiTokenHomeIdentitySchema,
  contentPublicKey: ApiTokenContentPublicKeySchema,
  wrappedContentPrivateKey: accountApiTokenCanonicalBytesSchema(72, 'base64url'),
}));
export type AccountApiTokenEncryptionAccessV1 = z.infer<typeof AccountApiTokenEncryptionAccessV1Schema>;

export const AccountApiTokenEncryptionAccessV2Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(2),
  serverIdentityId: ApiTokenHomeIdentitySchema,
  contentPublicKey: ApiTokenContentPublicKeySchema,
  accountXWingPublicKey: ApiTokenXWingContentPublicKeySchema,
  wrappedContentMaterial: accountApiTokenCanonicalBytesSchema(104, 'base64url'),
}));
export type AccountApiTokenEncryptionAccessV2 = z.infer<typeof AccountApiTokenEncryptionAccessV2Schema>;

/**
 * An Embed and a limited token carry no Account key. Their own recipient receives the key of each Session the owner
 * allows. A limited token's binding also states everything the owner lets it do.
 */
export const AccountApiTokenEmbedEncryptionAccessSchema = lazyZodSchema(() => z.strictObject({
  v: z.literal(3),
  serverIdentityId: ApiTokenHomeIdentitySchema,
  contentPublicKey: ApiTokenContentPublicKeySchema,
  embedSessionRecipientPublicKey: ApiTokenXWingContentPublicKeySchema,
  /** Absent once a scope change dropped a proof its owner couldn't renew. */
  embedSessionRecipientBinding: z.optional(EmbedSessionRecipientBindingSchema),
}));

export const AccountApiTokenEncryptionAccessSchema = lazyZodSchema(() => z.discriminatedUnion('v', [
  AccountApiTokenEncryptionAccessV1Schema,
  AccountApiTokenEncryptionAccessV2Schema,
  AccountApiTokenEmbedEncryptionAccessSchema,
]));
export type AccountApiTokenEncryptionAccess = z.infer<typeof AccountApiTokenEncryptionAccessSchema>;

export const AccountApiTokenCreateEncryptionV1Schema = lazyZodSchema(() => z.strictObject({
  access: AccountApiTokenEncryptionAccessSchema,
}));
export type AccountApiTokenCreateEncryptionV1 = z.infer<typeof AccountApiTokenCreateEncryptionV1Schema>;

export { AccountApiTokenLabelSourceV1Schema, type AccountApiTokenLabelSourceV1 } from './apiTokenGrantSchemaV1.js';

/** A non-secret, Account-scoped token projection suitable for Settings lists. */
export const AccountApiTokenSummaryV1Schema = lazyZodSchema(() => z.strictObject({
  tokenId: AccountApiTokenIdV1Schema,
  label: exactAnswerPart(PrivateLabelReadV1Schema),
  labelSource: z.optional(AccountApiTokenLabelSourceV1Schema),
  displayPrefix: AccountApiTokenDisplayPrefixV1Schema,
  createdAt: AccountApiTokenInstantV1Schema,
  lastUsedAt: z.nullable(AccountApiTokenInstantV1Schema),
  expiresAt: z.nullable(AccountApiTokenInstantV1Schema),
  hasEncryptionAccess: z.boolean(),
  hasUnattendedTeamAccess: z.boolean(),
  grant: exactAnswerPart(ApiTokenGrantReadV1Schema),
  parentTokenId: z.nullable(AccountApiTokenIdV1Schema),
  activeChildCount: z.number().check(z.int(), z.nonnegative()),
  embedConfig: z.nullable(EmbedConfigV1Schema),
  /** The saved Embed has no bearer credential after Account recovery. */
  keyMissing: z.optional(z.literal(true)),
  /** An Embed's or limited token's own key for current encrypted Sessions; absent when it has none. */
  embedSessionRecipient: z.optional(exactAnswerPart(EmbedSessionRecipientStateV1Schema)),
}));
export type AccountApiTokenSummaryV1 = z.infer<typeof AccountApiTokenSummaryV1Schema>;

/** Deployment choice is intent; authenticated token preparation produces consent. */
export const AccountApiTokenDeploymentInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...DeploymentDeploySemanticInputV1Schema.shape,
  deployApproval: z.optional(z.enum(['automatic', 'ask'])),
}));
export type AccountApiTokenDeploymentInputV1 = z.infer<typeof AccountApiTokenDeploymentInputV1Schema>;

const AccountApiTokenCreateGrantV1Schema = lazyZodSchema(() => ApiTokenGrantV1Schema.check(z.refine(
  grant => grant.approvalProfileUpdating === undefined && grant.approvalProfileUnavailable === undefined,
  'Only Home marks a credential as updating or unavailable.',
)));

/** The Account is derived from verified credential provenance, never this input. */
export const AccountApiTokensCreateHttpInputV1Schema = lazyZodSchema(() => z.strictObject({
  tokenId: ApiTokenUuidV4Schema,
  label: PrivateLabelStoredV1Schema,
  expiresAt: z.optional(z.nullable(AccountApiTokenInstantV1Schema)),
  encryption: z.optional(AccountApiTokenCreateEncryptionV1Schema),
  authorizeUnattendedTeamAccess: z.optional(z.boolean()),
  grant: z.optional(AccountApiTokenCreateGrantV1Schema),
  parentTokenId: z.optional(AccountApiTokenIdV1Schema),
  embedConfig: z.optional(EmbedConfigV1Schema),
  deployment: z.optional(AccountApiTokenDeploymentInputV1Schema),
}));
const ApiTokenAuthoredOrPreparedLabelV1Schema = lazyZodSchema(() =>
  z.union([AccountApiTokenLabelV1Schema, PrivateLabelStoredV1Schema]));
export const AccountApiTokensCreateActionInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...AccountApiTokensCreateHttpInputV1Schema.shape,
  label: ApiTokenAuthoredOrPreparedLabelV1Schema,
}));
export type AccountApiTokensCreateHttpInputV1 = z.infer<typeof AccountApiTokensCreateHttpInputV1Schema>;
export type AccountApiTokensCreateActionInputV1 = z.infer<typeof AccountApiTokensCreateActionInputV1Schema>;

export const AccountApiTokenApprovalProfileUpdateV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.enum(['bind', 'retry']),
  binding: ApiTokenApprovalProfileBindingV1Schema,
  actions: ApiTokenGrantV1Schema.shape.actions,
  actionPolicy: ApiTokenGrantV1Schema.shape.actionPolicy,
}));
export type AccountApiTokenApprovalProfileUpdateV1 = z.infer<typeof AccountApiTokenApprovalProfileUpdateV1Schema>;

const RemoteAssistantProofSchema = z.string().check(z.minLength(1), z.maxLength(128));
const accountApiTokenProfileProofsShape = {
  oauthEncryptedContentProof: z.optional(RemoteAssistantProofSchema),
  embedSessionRecipientBinding: z.optional(EmbedSessionRecipientBindingSchema),
};

export function accountApiTokenApprovalProfileHttpInputSchemaV1(kind: AccountApiTokenApprovalProfileUpdateV1['kind']) {
  return z.strictObject({
    tokenId: AccountApiTokenIdV1Schema,
    profileUpdate: z.extend(AccountApiTokenApprovalProfileUpdateV1Schema, { kind: z.literal(kind) }),
    ...accountApiTokenProfileProofsShape,
  });
}

/** Gives a saved profile's current rules to every key that save stopped. Keys on another profile are not touched. */
export const AccountApiTokensReapplyProfileHttpInputV1Schema = lazyZodSchema(() => z.strictObject({
  profileUpdate: z.extend(AccountApiTokenApprovalProfileUpdateV1Schema, { kind: z.literal('retry') }),
  proofs: z.optional(z.array(z.strictObject({ tokenId: AccountApiTokenIdV1Schema, ...accountApiTokenProfileProofsShape }))),
}));
export type AccountApiTokensReapplyProfileHttpInputV1 = z.infer<typeof AccountApiTokensReapplyProfileHttpInputV1Schema>;
export const AccountApiTokensReapplyProfileHttpOutputV1Schema = lazyZodSchema(() => z.strictObject({ updatedCount: z.int().check(z.minimum(0)) }));
export const AccountApiTokensReapplyProfileHttpOutputV1AnswerSchema: typeof AccountApiTokensReapplyProfileHttpOutputV1Schema =
  createAnswerReadSchema(AccountApiTokensReapplyProfileHttpOutputV1Schema);
export type AccountApiTokensReapplyProfileHttpOutputV1 = z.infer<typeof AccountApiTokensReapplyProfileHttpOutputV1Schema>;

/** Keyholding hosts resolve the saved profile and prepare its exact revision. */
export const AccountApiTokenApprovalProfileActionInputV1Schema = lazyZodSchema(() => z.strictObject({
  tokenId: AccountApiTokenIdV1Schema,
  profileId: ApprovalProfileIdV1Schema,
}));
export type AccountApiTokenApprovalProfileActionInputV1 = z.infer<typeof AccountApiTokenApprovalProfileActionInputV1Schema>;

const ACCOUNT_API_TOKEN_UPDATE_CHANGE_REQUIRED = 'An update must contain at least one change.';

function accountApiTokenUpdateInputShape<T extends z.ZodMiniType>(label: T) {
  return {
    tokenId: AccountApiTokenIdV1Schema,
    /** Refreshes this token's evidence from the authenticated present person, never input evidence. */
    authorizeUnattendedTeamAccess: z.optional(z.literal(true)),
    label: z.optional(label),
    grant: z.optional(ApiTokenGrantV1Schema),
    embedConfig: z.optional(z.nullable(EmbedConfigV1Schema)),
    deployment: z.optional(z.nullable(AccountApiTokenDeploymentInputV1Schema)),
  };
}

function hasAccountApiTokenUpdateChange(value: Readonly<{ label?: unknown; grant?: unknown; embedConfig?: unknown;
  deployment?: unknown; authorizeUnattendedTeamAccess?: true }>): boolean {
  return value.label !== undefined || value.grant !== undefined || value.embedConfig !== undefined
    || value.deployment !== undefined || value.authorizeUnattendedTeamAccess === true;
}

function apiTokenUpdateHttpInputSchemaV1(allowProfileUpdate: boolean) {
  return z.strictObject({
    ...accountApiTokenUpdateInputShape(PrivateLabelStoredV1Schema),
    /** The person's Manage control owns giving or withdrawing OAuth encrypted-content consent. */
    oauthEncryptedContent: z.optional(z.nullable(z.literal('via_home'))),
    /** The person's proof of the connection's resulting rules (`createRemoteAssistantConsentProofV2`). */
    oauthEncryptedContentProof: z.optional(RemoteAssistantProofSchema),
    /**
     * The owner's proof for an Embed whose targets change, from the App or computer holding the
     * content root. Alone, it renews a limited token's statement when the owner's computers change. Null drops a proof that host can't renew; the Embed then needs a new key.
     */
    embedSessionRecipientBinding: z.optional(z.nullable(EmbedSessionRecipientBindingSchema)),
    profileUpdate: z.optional(allowProfileUpdate ? AccountApiTokenApprovalProfileUpdateV1Schema : z.never()),
  }).check(
    z.refine(value => value.profileUpdate !== undefined || hasAccountApiTokenUpdateChange(value) || value.oauthEncryptedContent !== undefined
      || value.embedSessionRecipientBinding !== undefined || value.oauthEncryptedContentProof !== undefined,
      ACCOUNT_API_TOKEN_UPDATE_CHANGE_REQUIRED),
    z.refine(value => value.profileUpdate === undefined || (!hasAccountApiTokenUpdateChange(value) && value.oauthEncryptedContent === undefined),
      'Apply an approval profile separately from other token edits.'),
    z.refine(value => value.oauthEncryptedContent !== 'via_home' || value.oauthEncryptedContentProof !== undefined,
      'Turning the consent on needs the connection proof.'),
  );
}
export const AccountApiTokensUpdateHttpInputV1Schema = lazyZodSchema(() => apiTokenUpdateHttpInputSchemaV1(true));
export const AccountApiTokensUpdateEffectHttpInputV1Schema = lazyZodSchema(() => apiTokenUpdateHttpInputSchemaV1(false));
export type AccountApiTokensUpdateHttpInputV1 = z.infer<typeof AccountApiTokensUpdateHttpInputV1Schema>;
export const AccountApiTokensUpdateActionInputV1Schema = lazyZodSchema(() =>
  z.strictObject(accountApiTokenUpdateInputShape(ApiTokenAuthoredOrPreparedLabelV1Schema))
    .check(z.refine(hasAccountApiTokenUpdateChange, ACCOUNT_API_TOKEN_UPDATE_CHANGE_REQUIRED)));
export type AccountApiTokensUpdateActionInputV1 = z.infer<typeof AccountApiTokensUpdateActionInputV1Schema>;

export const AccountApiTokensUpdateActionOutputV1Schema = lazyZodSchema(() => z.strictObject({ apiToken: AccountApiTokenSummaryV1Schema }));
export const AccountApiTokensUpdateActionOutputV1AnswerSchema: typeof AccountApiTokensUpdateActionOutputV1Schema =
  createAnswerReadSchema(AccountApiTokensUpdateActionOutputV1Schema);
export type AccountApiTokensUpdateActionOutputV1 = z.infer<typeof AccountApiTokensUpdateActionOutputV1Schema>;

export const AccountApiTokenChildCreateRequestV1Schema = lazyZodSchema(() => z.strictObject({
  tokenId: ApiTokenUuidV4Schema,
  label: PrivateLabelStoredV1Schema,
  expiresAt: AccountApiTokenInstantV1Schema,
  grant: ApiTokenGrantV1Schema,
  requireCreatedByChildTokenId: z.optional(AccountApiTokenIdV1Schema),
  /** On an encrypted Account: the keys of the Sessions the grant names, sealed to the new token by its maker. */
  sessionKeys: z.optional(z.array(z.strictObject({
    sessionId: asProtocolZod(SessionIdSchema), encryptedDataKey: SessionDataKeyEnvelopeBytesV1Schema,
  }))),
}));
export type AccountApiTokenChildCreateRequestV1 = z.infer<typeof AccountApiTokenChildCreateRequestV1Schema>;
export const AccountApiTokenChildRevokeRequestV1Schema = lazyZodSchema(() => z.strictObject({ tokenId: AccountApiTokenIdV1Schema }));
export type AccountApiTokenChildRevokeRequestV1 = z.infer<typeof AccountApiTokenChildRevokeRequestV1Schema>;
export const AccountApiTokenSelfV1Schema = lazyZodSchema(() => z.strictObject({
  accountId: z.string().check(z.minLength(1)),
  accountEncryptionMode: AccountEncryptionModeSchema,
  credentialId: AccountApiTokenIdV1Schema,
  parentTokenId: z.nullable(AccountApiTokenIdV1Schema),
  expiresAt: z.nullable(AccountApiTokenInstantV1Schema),
  grant: exactAnswerPart(ApiTokenGrantReadV1Schema),
  embedConfig: z.nullable(EmbedConfigV1Schema),
}));
export const AccountApiTokenSelfV1AnswerSchema: typeof AccountApiTokenSelfV1Schema =
  createAnswerReadSchema(AccountApiTokenSelfV1Schema);
export type AccountApiTokenSelfV1 = z.infer<typeof AccountApiTokenSelfV1Schema>;

export const ACCOUNT_API_TOKEN_EMBED_CHILD_LABEL_RECIPIENT_V1 = 'embed-child-label' as const;
export const AccountApiTokenSelfQueryV1Schema = lazyZodSchema(() => z.strictObject({
  recipient: z.optional(z.literal(ACCOUNT_API_TOKEN_EMBED_CHILD_LABEL_RECIPIENT_V1)),
}));
const AccountApiTokenEmbedChildLabelSelfV1Schema = lazyZodSchema(() => z.strictObject({
  ...AccountApiTokenSelfV1Schema.shape,
  accountEncryptionMode: z.literal('e2ee'),
  parentTokenId: z.null(),
  childLabelRecipient: z.strictObject({
    publicKey: accountApiTokenCanonicalBytesSchema(XWING_DRAFT11_PUBLIC_KEY_BYTES, 'base64'),
    bindingFingerprint: ContentPublicKeyFingerprintSchema,
  }),
}));
export const AccountApiTokenSelfResponseV1Schema = lazyZodSchema(() => z.union([
  AccountApiTokenSelfV1Schema,
  AccountApiTokenEmbedChildLabelSelfV1Schema,
]));

/**
 * `token` is the sole plaintext bearer disclosure. The strict nested summary
 * intentionally makes later read/revoke results unable to carry a secret.
 */
export const AccountApiTokensCreateActionOutputV1Schema = lazyZodSchema(() => z.strictObject({
  token: AccountApiTokenBearerV1Schema,
  apiToken: AccountApiTokenSummaryV1Schema,
}).check(z.superRefine((value, context) => {
  if (!value.token.startsWith(`hap_v1_${value.apiToken.tokenId}_`)) {
    context.addIssue({
      code: "custom",
      path: ['token'],
      message: 'The one-time bearer must match the returned API-token summary.',
    });
  }
})));
export const AccountApiTokensCreateActionOutputV1AnswerSchema: typeof AccountApiTokensCreateActionOutputV1Schema =
  createAnswerReadSchema(AccountApiTokensCreateActionOutputV1Schema);
export type AccountApiTokensCreateActionOutputV1 = z.infer<typeof AccountApiTokensCreateActionOutputV1Schema>;

/** Observers receive the existing non-secret summary, never the one-time bearer. */
export function projectAccountApiTokenCreationObservation(value: unknown): Readonly<{ apiToken: AccountApiTokenSummaryV1 }> {
  // Pre-envelope terminal Approval rows contain the old string label. The
  // storage owner opts into its existing legacy read policy; current HTTP
  // schemas below still validate every other field and the one-time bearer.
  if (typeof value === 'object' && value !== null && 'apiToken' in value
    && typeof value.apiToken === 'object' && value.apiToken !== null && 'label' in value.apiToken) {
    const legacyLabel = AccountApiTokenLabelV1Schema.safeParse(value.apiToken.label);
    const parsedLabel = legacyLabel.success
      ? parsePrivateLabelStoredV1(legacyLabel.data, { allowLegacyPlaintext: true }) : null;
    if (parsedLabel?.kind === 'legacy_plain') {
      value = { ...value, apiToken: { ...value.apiToken, label: PrivateLabelReadV1Schema.parse({
        content: parsedLabel.stored.content, recipientEnvelope: null, legacyPlaintext: true,
      }) } };
    }
  }
  const output = AccountApiTokensCreateActionOutputV1Schema.safeParse(value);
  // Approval history already holds the safe summary. Re-observing it must not
  // require (or recover) the one-shot bearer that was deliberately discarded.
  return output.success ? { apiToken: output.data.apiToken }
    : AccountApiTokensUpdateActionOutputV1Schema.parse(value);
}

export const AccountApiTokensListActionInputV1Schema = lazyZodSchema(() => z.strictObject({
  includeChildren: z.optional(z.literal(true)),
  tokenId: z.optional(AccountApiTokenIdV1Schema),
}));
export type AccountApiTokensListActionInputV1 = z.infer<typeof AccountApiTokensListActionInputV1Schema>;

/** List projections are summaries only and can never re-disclose a bearer. */
export const AccountApiTokensListActionOutputV1Schema = lazyZodSchema(() => z.strictObject({
  tokens: z.array(AccountApiTokenSummaryV1Schema),
}));
export const AccountApiTokensListActionOutputV1AnswerSchema: typeof AccountApiTokensListActionOutputV1Schema =
  createAnswerReadSchema(AccountApiTokensListActionOutputV1Schema);
export type AccountApiTokensListActionOutputV1 = z.infer<typeof AccountApiTokensListActionOutputV1Schema>;

export const AccountApiTokensRevokeActionInputV1Schema = lazyZodSchema(() => z.strictObject({
  tokenId: AccountApiTokenIdV1Schema,
}));
export type AccountApiTokensRevokeActionInputV1 = z.infer<typeof AccountApiTokensRevokeActionInputV1Schema>;

export const AccountApiTokensRevokeActionOutputV1Schema = lazyZodSchema(() => z.strictObject({
  revoked: z.boolean(),
}));
export const AccountApiTokensRevokeActionOutputV1AnswerSchema: typeof AccountApiTokensRevokeActionOutputV1Schema =
  createAnswerReadSchema(AccountApiTokensRevokeActionOutputV1Schema);
export type AccountApiTokensRevokeActionOutputV1 = z.infer<typeof AccountApiTokensRevokeActionOutputV1Schema>;

export const AccountApiTokensRevokeAllActionInputV1Schema = lazyZodSchema(() => z.strictObject({}));
export type AccountApiTokensRevokeAllActionInputV1 = z.infer<typeof AccountApiTokensRevokeAllActionInputV1Schema>;

export const AccountApiTokensRevokeAllActionOutputV1Schema = lazyZodSchema(() => z.strictObject({
  revokedCount: z.number().check(z.int(), z.nonnegative()),
  revokedTokenIds: z.optional(z.array(ApiTokenUuidV4Schema)),
}));
export const AccountApiTokensRevokeAllActionOutputV1AnswerSchema: typeof AccountApiTokensRevokeAllActionOutputV1Schema =
  createAnswerReadSchema(AccountApiTokensRevokeAllActionOutputV1Schema);
export type AccountApiTokensRevokeAllActionOutputV1 = z.infer<typeof AccountApiTokensRevokeAllActionOutputV1Schema>;

/** Authenticated endpoints below the Action boundary; the Account is never a URL or body selector. */
export const ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1 = '/v1/auth/api-tokens/create';
export const ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1 = '/v1/auth/api-tokens/list';
export const ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1 = '/v1/auth/api-tokens/revoke';
export const ACCOUNT_API_TOKENS_REVOKE_ALL_HTTP_PATH_V1 = '/v1/auth/api-tokens/revoke-all';
export const ACCOUNT_API_TOKEN_INTROSPECTION_HTTP_PATH_V1 = '/v1/auth/api-tokens/introspect';
export const ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1 = '/v1/auth/api-tokens/update';
export const ACCOUNT_API_TOKENS_REAPPLY_PROFILE_HTTP_PATH_V1 = '/v1/auth/api-tokens/reapply-profile';
export const ACCOUNT_API_TOKEN_CHILDREN_CREATE_HTTP_PATH_V1 = '/v1/auth/api-tokens/children/create';
export const ACCOUNT_API_TOKEN_CHILDREN_REVOKE_HTTP_PATH_V1 = '/v1/auth/api-tokens/children/revoke';
export const ACCOUNT_API_TOKEN_SELF_HTTP_PATH_V1 = '/v1/auth/api-tokens/self';
export const SESSION_CREATION_AUTHORIZATION_HEADER_V1 = 'x-happier-session-creation-authorization' as const;
/**
 * The canonical request is under 100 bytes. One KiB still admits a fully
 * escaped token plus ordinary JSON formatting while preventing this fixed-size
 * authentication envelope from inheriting the server's unrelated 100 MiB
 * application-body ceiling.
 */
export const ACCOUNT_API_TOKEN_INTROSPECTION_MAX_BODY_BYTES_V1 = 1_024;

/** The PAT is a subject credential; the authenticated daemon Account is transport provenance. */
export const AccountApiTokenIntrospectionRequestV1Schema = lazyZodSchema(() => z.strictObject({
  token: AccountApiTokenBearerV1Schema,
}));
export type AccountApiTokenIntrospectionRequestV1 = z.infer<typeof AccountApiTokenIntrospectionRequestV1Schema>;

/** Minimal PAT principal returned only after authenticated Account-bound introspection. */
export const AccountApiTokenIntrospectionSuccessV1Schema = lazyZodSchema(() => z.strictObject({
  accountId: z.string().check(z.minLength(1)),
  principalId: z.string().check(z.minLength(1)),
  credentialId: AccountApiTokenIdV1Schema,
  expiresAt: z.nullable(AccountApiTokenInstantV1Schema),
  authority: z.literal('account_automation'),
  grant: ApiTokenGrantReadV1Schema,
  parentTokenId: z.nullable(AccountApiTokenIdV1Schema),
  embedConfig: z.nullable(EmbedConfigV1Schema),
}).check(z.superRefine((value, context) => {
  if (value.principalId !== value.accountId) {
    context.addIssue({
      code: "custom",
      path: ['principalId'],
      message: 'The introspected principal must be bound to its Account.',
    });
  }
})));
export type AccountApiTokenIntrospectionSuccessV1 = z.infer<typeof AccountApiTokenIntrospectionSuccessV1Schema>;

/** Opaque PAT-subject rejection emitted only after the daemon connection is authenticated. */
export const AccountApiTokenIntrospectionSubjectFailureV1Schema = lazyZodSchema(() => z.strictObject({
  error: z.literal('invalid_token'),
}));
export type AccountApiTokenIntrospectionSubjectFailureV1 = z.infer<
  typeof AccountApiTokenIntrospectionSubjectFailureV1Schema
>;

/** Closed connection-authentication failures emitted before the PAT body is admitted. */
export const AccountApiTokenIntrospectionConnectionFailureV1Schema = lazyZodSchema(() => z.strictObject({
  error: z.enum(['Missing authorization header', 'authentication_failed', 'Authentication failed']),
}));
export type AccountApiTokenIntrospectionConnectionFailureV1 = z.infer<
  typeof AccountApiTokenIntrospectionConnectionFailureV1Schema
>;

/** A scoped Embed parent was admitted, and the Session key holder still owes its envelope. */
export const SESSION_EMBED_KEY_PENDING_ERROR = 'session_key_pending' as const;
/** An Embed's key or changed targets came without the owner's proof for them. */
export const EMBED_SESSION_BINDING_REQUIRED_ERROR = 'embed_session_binding_required' as const;

export const AccountApiTokensServerErrorV1Schema = lazyZodSchema(() => z.strictObject({
  error: z.enum([
    'invalid_request', 'invalid_token', 'present_user_required', 'account-disabled',
    'api_token_required', 'api_token_id_conflict',
    'api_token_encryption_unavailable', 'api_token_encryption_stale',
    'api_token_encryption_not_ready',
    'api_token_label_invalid', 'api_token_label_mode_mismatch',
    'api_token_label_recipient_envelope_rejected',
    'api_token_child_forbidden', 'api_token_child_invalid',
    'credential_scope_denied', 'credential_origin_denied', 'model_not_granted',
    SESSION_EMBED_KEY_PENDING_ERROR, EMBED_SESSION_BINDING_REQUIRED_ERROR,
    'approval_profile_changed', 'approval_profile_unavailable', 'approval_profile_not_owner_exclusive',
    'credential_authentication_evidence_limit',
    'credential_authentication_evidence_unavailable', 'team_authentication_required',
    'database_transaction_conflict_exhausted', 'database_transaction_timeout', 'database_connection_unavailable',
  ]),
  statusCode: z.optional(z.literal(503)),
}).check(z.superRefine((value, context) => {
  const databaseFailure = value.error === 'database_transaction_conflict_exhausted'
    || value.error === 'database_transaction_timeout'
    || value.error === 'database_connection_unavailable';
  if (databaseFailure !== (value.statusCode === 503)) {
    context.addIssue({
      code: 'custom',
      path: ['statusCode'],
      message: 'Database availability failures require the exact HTTP 503 status projection.',
    });
  }
})));
export const AccountApiTokensServerErrorV1AnswerSchema: typeof AccountApiTokensServerErrorV1Schema =
  createAnswerReadSchema(AccountApiTokensServerErrorV1Schema);
export type AccountApiTokensServerErrorV1 = z.infer<typeof AccountApiTokensServerErrorV1Schema>;

export const AccountApiTokenEncryptionAccessRequestV1Schema = lazyZodSchema(() => z.strictObject({}));
export const AccountApiTokenEncryptionAccessResponseV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), accountId: z.string().check(z.minLength(1)), tokenId: ApiTokenUuidV4Schema,
  encryptionAccess: AccountApiTokenEncryptionAccessSchema,
}));
export type AccountApiTokenEncryptionAccessResponseV1 = z.infer<typeof AccountApiTokenEncryptionAccessResponseV1Schema>;
export const ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1 = '/v1/auth/api-tokens/encryption-access';
