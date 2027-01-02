import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { BrokerEntrySuccessV1Schema, BrokerSavedSecretReportPurposeV1Schema, computeBrokerEntryDigestV1, SignedBrokerEntryV1Schema } from '../../broker/brokerEntryV1.js';
import { SavedSecretPasskeySourceV1Schema } from './savedSecretPasskeySourceV1.js';
export { SavedSecretPasskeySourceV1Schema, type SavedSecretPasskeySourceV1 } from './savedSecretPasskeySourceV1.js';
export { parseSavedSecretPasskeyImportV1, type SavedSecretPasskeyImportResultV1 } from './savedSecretPasskeyImportV1.js';

import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';
import {
  ACCOUNT_SCOPED_SECRETBOX_NONCE_BYTES,
  ACCOUNT_SCOPED_SECRETBOX_OVERHEAD_BYTES,
} from '../../crypto/accountScopedCipherEnvelope.js';
import { SecretStringV1Schema } from '../../crypto/settingsSecretStringSchemasV1.js';
import { SavedSecretSchema } from '../../profiles/backendProfileSchema.js';
import { PluginIdSchema } from '../../plugins/pluginId.js';
import { PluginWebhookEndpointIdV1Schema } from '../../plugins/webhooks/endpointV1.js';
import { PluginContributionIdentityV1Schema } from '../../plugins/contributionIdentity.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { PluginSecretSourceFieldV1Schema } from '../../plugins/contributions/secretSources.js';
import { PluginSettingFieldIdV2Schema } from '../../plugins/contributions/settings.js';
import { QualifiedConnectedAccountRefSchema } from '../../connect/qualifiedConnectedAccountPersistence.js';
import { ConnectedServiceCredentialRevisionV1Schema } from '../../connect/connectedServiceSchemas.js';
import { QualifiedConnectedAccountCredentialValuesV1Schema } from '../../connect/qualifiedConnectedAccountCredentialPayloadV1.js';
import {
  ACCOUNT_SETTINGS_MAX_SAVED_SECRETS_BYTES,
  inspectAccountSettingValueBounds,
} from './catalog/accountSettingBounds.js';
import {
  SAVED_SECRET_REF_MAX_LENGTH_V1,
  SavedSecretResourceIdV1Schema,
  SHARED_SAVED_SECRET_REF_V1_PREFIX,
} from './savedSecretReferenceV1.js';

const textEncoder = new TextEncoder();
const MAX_JSON_ESCAPED_UTF8_BYTES_PER_CODE_UNIT_V1 = 6;
const SAVED_SECRET_RESOURCE_ID_MAX_CODE_UNITS_V1 =
  SAVED_SECRET_REF_MAX_LENGTH_V1 - SHARED_SAVED_SECRET_REF_V1_PREFIX.length;
const ENCRYPTED_PAYLOAD_FIXED_JSON_UTF8_BYTES_V1 = textEncoder.encode(JSON.stringify({
  v: 1,
  resourceId: '',
  mode: 'e2ee',
  content: null,
})).byteLength - 'null'.length;

/**
 * The persisted Action/HTTP shape is deliberately independent of the
 * crypto implementation. The crypto owner imports this exact schema for
 * sealing/opening, while browser-safe Action discovery needs only admission.
 */
export const SAVED_SECRET_RESOURCE_MAX_CONTENT_JSON_UTF8_BYTES_V1 =
  ACCOUNT_SETTINGS_MAX_SAVED_SECRETS_BYTES;
export const SAVED_SECRET_RESOURCE_MAX_ENCRYPTED_PAYLOAD_UTF8_BYTES_V1 =
  SAVED_SECRET_RESOURCE_MAX_CONTENT_JSON_UTF8_BYTES_V1
  + ENCRYPTED_PAYLOAD_FIXED_JSON_UTF8_BYTES_V1
  + (MAX_JSON_ESCAPED_UTF8_BYTES_PER_CODE_UNIT_V1
    * SAVED_SECRET_RESOURCE_ID_MAX_CODE_UNITS_V1);
export const SAVED_SECRET_RESOURCE_MAX_CIPHERTEXT_BYTES_V1 =
  ACCOUNT_SCOPED_SECRETBOX_NONCE_BYTES
  + ACCOUNT_SCOPED_SECRETBOX_OVERHEAD_BYTES
  + SAVED_SECRET_RESOURCE_MAX_ENCRYPTED_PAYLOAD_UTF8_BYTES_V1;
export const SAVED_SECRET_RESOURCE_MAX_CIPHERTEXT_BASE64_LENGTH_V1 = 4 * Math.ceil((
  SAVED_SECRET_RESOURCE_MAX_CIPHERTEXT_BYTES_V1
) / 3);

export const SavedSecretExternalSourceV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('external'),
  contribution: asProtocolZod(PluginContributionIdentityV1Schema),
  account: z.string().check(z.minLength(1)),
  reference: z.string().check(z.minLength(1)),
  metadata: z.optional(z.omit(PluginSecretSourceFieldV1Schema, { account: true, reference: true })),
}));
export type SavedSecretExternalSourceV1 = Readonly<z.infer<typeof SavedSecretExternalSourceV1Schema>>;
export const SavedSecretResourceSourceV1Schema = lazyZodSchema(() => z.union([
  SavedSecretExternalSourceV1Schema, SavedSecretPasskeySourceV1Schema,
]));
export type SavedSecretResourceSourceV1 = Readonly<z.infer<typeof SavedSecretResourceSourceV1Schema>>;

/** Value-free row metadata; never credential selection or disclosure authority. */
export const SavedSecretStorageDescriptorV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('value') }),
  z.strictObject({ kind: z.literal('passkey') }),
  z.strictObject({ kind: z.literal('external'), provider: asProtocolZod(PluginContributionIdentityV1Schema),
    providerLabel: z.optional(z.string().check(z.trim(), z.minLength(1))) }),
  z.strictObject({ kind: z.literal('connectedAccount') }),
]));
export type SavedSecretStorageDescriptorV1 = Readonly<z.infer<typeof SavedSecretStorageDescriptorV1Schema>>;

const CreatedByPluginSchema = lazyZodSchema(() => z.optional(z.strictObject({
  pluginId: z.string().check(z.refine(value => PluginIdSchema.safeParse(value).success)),
  secretId: z.string().check(z.refine(value => PluginSettingFieldIdV2Schema.safeParse(value).success)),
})));

export const HostedWorkerSecretServiceV1Schema = z.enum(['voice', 'always_on', 'hosted_home']);
export type HostedWorkerSecretServiceV1 = z.infer<typeof HostedWorkerSecretServiceV1Schema>;

export const HostedWorkerSecretPurposeV1Schema = z.enum([
  'voice_mint',
  'webhook_ingress',
  'channel_status_notice',
  ...BrokerSavedSecretReportPurposeV1Schema.options,
  'cloud_machine_wake',
  'cloud_session',
  'api_deploy',
  'hosted_home_provision',
  'growth_gsc_sync',
  'growth_x_publish',
  'growth_linkedin_publish',
  'growth_bluesky_publish',
  'growth_instagram_publish',
  'growth_facebook_pages_publish',
  'growth_threads_publish',
  'growth_devto_publish',
]);
export type HostedWorkerSecretPurposeV1 = z.infer<typeof HostedWorkerSecretPurposeV1Schema>;

export const HostedWorkerSecretConsentV1Schema = lazyZodSchema(() => z.strictObject({
  service: HostedWorkerSecretServiceV1Schema,
  purpose: HostedWorkerSecretPurposeV1Schema,
}));
export type HostedWorkerSecretConsentV1 = Readonly<z.infer<typeof HostedWorkerSecretConsentV1Schema>>;

/**
 * The one list of consents an end-to-end encrypted Account may grant as a plaintext Saved Secret (the owner's
 * explicit disclosure for consented hosted credential readers). The Saved Secret owner admits by it; a surface that
 * would offer saving such a token asks it first instead of offering a Save the owner can only refuse.
 *
 * A `linkedLogin` secret holds only a link to a connected account, never its value, so it may also carry the consents
 * an armed workflow uses: the encrypted Account copies the key for the Home when that workflow is armed.
 */
export function isHostedWorkerConsentAllowedOnE2eeAccount(consent: HostedWorkerSecretConsentV1, linkedLogin = false): boolean {
  if (linkedLogin && (consent.service === 'always_on' && consent.purpose === 'cloud_machine_wake'
    || consent.service === 'hosted_home' && consent.purpose === 'hosted_home_provision')) return true;
  return consent.service === 'always_on'
    && (consent.purpose === 'api_deploy' || consent.purpose === 'data_view_query'
      || consent.purpose === 'telegram_automation_result' || consent.purpose === 'cloud_session'
      || consent.purpose.startsWith('growth_'));
}

export const HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1 = { service: 'always_on', purpose: 'api_deploy' } as const;

export function isHostedDeploymentSavedSecretConsentV1(consent: HostedWorkerSecretConsentV1): boolean {
  return consent.service === HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1.service
    && consent.purpose === HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1.purpose;
}

type BrokerSavedSecretReportPurposeV1 = z.infer<typeof BrokerSavedSecretReportPurposeV1Schema>;
export type BrokerHostedSavedSecretConsentV1 = Readonly<{
  service: typeof HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1.service;
  purpose: typeof HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1.purpose | BrokerSavedSecretReportPurposeV1;
}>;

export function isBrokerHostedSavedSecretConsentV1(consent: HostedWorkerSecretConsentV1): consent is BrokerHostedSavedSecretConsentV1 {
  return isHostedDeploymentSavedSecretConsentV1(consent)
    || (consent.service === HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1.service
      && BrokerSavedSecretReportPurposeV1Schema.safeParse(consent.purpose).success);
}

/** Apply the same purpose default to signed entries and their catalog marker. */
export function readBrokerSavedSecretConsentV1(ref: Readonly<{ purpose?: BrokerSavedSecretReportPurposeV1 }>): BrokerHostedSavedSecretConsentV1 {
  return { service: HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1.service,
    purpose: ref.purpose ?? HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1.purpose };
}

export const HomeCloudSessionEmailEndpointV1Schema = lazyZodSchema(() => z.strictObject({
  mailbox: z.string().check(z.minLength(1)),
  receivingAddress: z.string().check(z.minLength(1)),
}));
export type HomeCloudSessionEmailEndpointV1 = Readonly<z.infer<typeof HomeCloudSessionEmailEndpointV1Schema>>;

export function isHomeCloudSessionConsent(consent: HostedWorkerSecretConsentV1): boolean {
  return consent.service === 'always_on' && consent.purpose === 'cloud_session';
}

const HomeCloudSessionCredentialCopyV1Schema = lazyZodSchema(() => z.strictObject({
  credentialRevision: ConnectedServiceCredentialRevisionV1Schema,
  values: QualifiedConnectedAccountCredentialValuesV1Schema,
}));
export type HomeCloudSessionCredentialCopyV1 = Readonly<z.infer<typeof HomeCloudSessionCredentialCopyV1Schema>>;

/** One consented saved secret, pinned to the revision whose consent the person saw. */
export const HostedWorkerSecretPinV1Schema = lazyZodSchema(() => z.strictObject({
  resourceId: SavedSecretResourceIdV1Schema,
  resourceRevision: z.number().check(z.int(), z.minimum(1), z.maximum(Number.MAX_SAFE_INTEGER)),
}));
export type HostedWorkerSecretPinV1 = Readonly<z.infer<typeof HostedWorkerSecretPinV1Schema>>;

const SavedSecretBrokerDigestV1Schema = lazyZodSchema(() => z.pick(BrokerEntrySuccessV1Schema, { entryDigest: true }));
const SavedSecretBrokerMarkerV1Schema = lazyZodSchema(() => z.extend(SavedSecretBrokerDigestV1Schema, {
  purpose: z.optional(BrokerSavedSecretReportPurposeV1Schema),
}));

export const SavedSecretBrokerEntryV1Schema = lazyZodSchema(() => z.extend(SavedSecretBrokerDigestV1Schema, {
  signedEntry: SignedBrokerEntryV1Schema,
}).check(z.refine(({ entryDigest, signedEntry }) => 'savedSecret' in signedEntry.entry.ref
  && computeBrokerEntryDigestV1(signedEntry.entry) === entryDigest)));
export type SavedSecretBrokerEntryV1 = Readonly<z.infer<typeof SavedSecretBrokerEntryV1Schema>>;

export function projectSavedSecretBrokerMarkerV1(entry: SavedSecretBrokerEntryV1) {
  const { ref } = entry.signedEntry.entry;
  return { entryDigest: entry.entryDigest, ...('savedSecret' in ref && ref.purpose ? { purpose: ref.purpose } : {}) };
}

export function matchesSavedSecretBrokerMarkerV1(
  marker: z.infer<typeof SavedSecretBrokerMarkerV1Schema> | undefined,
  entry: SavedSecretBrokerEntryV1 | undefined,
): boolean {
  const expected = entry ? projectSavedSecretBrokerMarkerV1(entry) : undefined;
  return marker?.entryDigest === expected?.entryDigest && marker?.purpose === expected?.purpose;
}

const InlineSavedSecretResourceContentV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  name: SavedSecretSchema.shape.name,
  kind: SavedSecretSchema.shape.kind._zod.def.innerType,
  value: SecretStringV1Schema.shape.value._zod.def.innerType,
  /**
   * Explicit service/purpose-scoped consent for server-side hosted worker reads (default empty/denied).
   * A hosted worker read is authorized ONLY when the exact `(service, purpose)` pair is listed here.
   */
  hostedWorkerConsents: z.optional(z.array(HostedWorkerSecretConsentV1Schema)),
  brokerEntry: z.optional(SavedSecretBrokerEntryV1Schema),
  /** Legacy boolean field kept optional for backwards-compatible parsing of older rows. */
  allowHostedWorkerUse: z.optional(z.boolean()),
  createdByPlugin: CreatedByPluginSchema,
}));

export const SavedSecretResourceContentV1Schema = lazyZodSchema(() => z.union([
  InlineSavedSecretResourceContentV1Schema,
  z.strictObject({ v: z.literal(4), name: SavedSecretSchema.shape.name,
    kind: SavedSecretSchema.shape.kind._zod.def.innerType,
    brokerEntry: z.optional(SavedSecretBrokerEntryV1Schema), createdByPlugin: CreatedByPluginSchema }),
  z.strictObject({ v: z.literal(2), name: SavedSecretSchema.shape.name,
    kind: SavedSecretSchema.shape.kind._zod.def.innerType, source: SavedSecretExternalSourceV1Schema,
    createdByPlugin: CreatedByPluginSchema }),
  z.strictObject({ v: z.literal(2), name: SavedSecretSchema.shape.name, kind: z.literal('other'),
    source: SavedSecretPasskeySourceV1Schema, createdByPlugin: CreatedByPluginSchema }),
  z.strictObject({ v: z.literal(3), name: SavedSecretSchema.shape.name,
    kind: z.literal('token'),
    source: z.strictObject({ kind: z.literal('qualified-connected-account'), ref: asProtocolZod(QualifiedConnectedAccountRefSchema) }),
    hostedWorkerConsents: z.array(HostedWorkerSecretConsentV1Schema),
    cloudSessionCredential: z.optional(HomeCloudSessionCredentialCopyV1Schema),
    cloudSessionEmailEndpoints: z.optional(z.record(PluginWebhookEndpointIdV1Schema, HomeCloudSessionEmailEndpointV1Schema)),
    /**
     * Happier made this entry itself to hold the person's Allow for Cloud Sessions, so the Home removes it with that
     * Allow. The Home drops the mark when the person renames the entry; no one can add it to an existing one.
     */
    createdForCloudSession: z.optional(z.literal(true)),
    createdByPlugin: CreatedByPluginSchema }),
]).check(z.superRefine((content, context) => {
  if ((content.v === 1 || content.v === 3) && content.hostedWorkerConsents?.some(
    grant => grant.purpose === 'cloud_session' && (content.v !== 3 || grant.service !== 'always_on'),
  )) {
    context.addIssue({
      code: 'custom',
      path: ['hostedWorkerConsents'],
      message: 'Cloud Session consent requires an always-on qualified Connected Account',
    });
  }
  if (content.v === 3 && !content.hostedWorkerConsents.some(isHomeCloudSessionConsent)) {
    if (content.cloudSessionCredential) {
      context.addIssue({ code: 'custom', path: ['cloudSessionCredential'], message: 'Cloud Session consent is required' });
    }
    if (content.cloudSessionEmailEndpoints) {
      context.addIssue({ code: 'custom', path: ['cloudSessionEmailEndpoints'], message: 'Cloud Session consent is required' });
    }
  }
  const issue = inspectAccountSettingValueBounds(
    content,
    SAVED_SECRET_RESOURCE_MAX_CONTENT_JSON_UTF8_BYTES_V1,
  );
  if (issue) context.addIssue({ code: "custom", message: issue.message });
})));

export type SavedSecretResourceContentV1 = Readonly<
  z.infer<typeof SavedSecretResourceContentV1Schema>
>;

export const StoredSavedSecretResourceValueV1Schema: z.ZodMiniType<SavedSecretResourceContentV1> = lazyZodSchema(() => {
  const canonical = SavedSecretResourceContentV1Schema;
  const known = new Set(canonical._zod.def.options.flatMap(option => Object.keys(option.shape)));
  return z.pipe(z.record(z.string(), z.unknown()), z.transform((value, context): SavedSecretResourceContentV1 => {
    const stored = Object.entries(value);
    const parsed = canonical.safeParse(Object.fromEntries(stored.filter(([key]) => known.has(key))));
    const bounds = inspectAccountSettingValueBounds(value, SAVED_SECRET_RESOURCE_MAX_CONTENT_JSON_UTF8_BYTES_V1);
    if (!parsed.success || bounds) {
      context.issues.push({ code: 'custom', input: value, message: bounds?.message ?? 'Invalid Saved Secret content' });
      return z.NEVER;
    }
    return { ...Object.fromEntries(stored.filter(([key]) => !known.has(key))), ...parsed.data };
  }));
});

export function describeSavedSecretResourceContentV1(content: SavedSecretResourceContentV1): SavedSecretStorageDescriptorV1 {
  if (content.v === 1 || content.v === 4) return { kind: 'value' };
  if (content.v === 3) return { kind: 'connectedAccount' };
  return content.source.kind === 'passkey' ? { kind: 'passkey' }
    : { kind: 'external', provider: content.source.contribution };
}

const CanonicalPaddedBase64Schema = lazyZodSchema(() => z.string().check(z.minLength(1), z.maxLength(SAVED_SECRET_RESOURCE_MAX_CIPHERTEXT_BASE64_LENGTH_V1), z.refine((value) => {
  try {
    const decoded = decodeBase64(value, 'base64');
    return decoded.byteLength >= (
      ACCOUNT_SCOPED_SECRETBOX_NONCE_BYTES + ACCOUNT_SCOPED_SECRETBOX_OVERHEAD_BYTES
    ) && decoded.byteLength <= SAVED_SECRET_RESOURCE_MAX_CIPHERTEXT_BYTES_V1
      && encodeBase64(decoded, 'base64') === value;
  } catch {
    return false;
  }
}, 'Expected canonical padded base64')));

/**
 * The key of an encrypted Account as its Home may read it: written by the person's own device when they allow scheduled
 * and Cloud starts, in the same save as the encrypted value. Only such a start in the Home reads it. No device and no
 * computer does, not even when the encrypted value can't be opened: else a Home could put its own key in its place.
 */
const SavedSecretHomeCopyV1Schema = lazyZodSchema(() => z.strictObject({
  consent: z.strictObject({ service: z.literal('always_on'), purpose: z.literal('cloud_session') }),
  value: SecretStringV1Schema.shape.value._zod.def.innerType,
}));

const savedSecretResourceStoredContent = (value: z.ZodMiniType<SavedSecretResourceContentV1>, reading = false) => {
  const envelope = reading ? z.object : z.strictObject;
  return z.discriminatedUnion('t', [
    envelope({
      t: z.literal('plain'),
      v: value,
      ownerProof: z.optional(z.unknown()),
      storage: z.optional(SavedSecretStorageDescriptorV1Schema),
      broker: z.optional(SavedSecretBrokerMarkerV1Schema),
    }),
    envelope({
      t: z.literal('encrypted'),
      c: CanonicalPaddedBase64Schema,
      storage: z.optional(SavedSecretStorageDescriptorV1Schema),
      homeCopy: z.optional(SavedSecretHomeCopyV1Schema),
      broker: z.optional(SavedSecretBrokerMarkerV1Schema),
    }),
  ]).check(z.refine(content => {
    if (content.t === 'encrypted') return !(content.broker && content.homeCopy);
    if (content.v.v === 1 && content.v.brokerEntry) return false;
    return matchesSavedSecretBrokerMarkerV1(content.broker, content.v.v === 4 ? content.v.brokerEntry : undefined);
  }));
};

export const SavedSecretResourceStoredContentV1Schema = lazyZodSchema(() => savedSecretResourceStoredContent(SavedSecretResourceContentV1Schema));
export const SavedSecretResourceExistingEnvelopeV1Schema: z.ZodMiniType<SavedSecretResourceStoredContentV1> =
  lazyZodSchema(() => savedSecretResourceStoredContent(StoredSavedSecretResourceValueV1Schema, true));

export type SavedSecretResourceStoredContentV1 = Readonly<
  z.infer<typeof SavedSecretResourceStoredContentV1Schema>
>;
