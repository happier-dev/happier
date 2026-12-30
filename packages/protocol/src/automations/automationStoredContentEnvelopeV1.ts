import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';

import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { ACCOUNT_ML_DSA_65_SIGNATURE_BYTES } from '../crypto/accountMlDsa65WireSizes.js';
import { decodeBase64, readCanonicalPaddedBase64DecodedLength } from '../crypto/base64.js';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, XWING_BOX_V1_OVERHEAD_BYTES } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { ContentPublicKeyFingerprintSchema } from '../machines/identity/contentPublicKeyFingerprint.js';
import { canonicalMachineInstallationKeySchema } from '../machines/identity/installationKeySchemas.js';
import { PluginJsonValueV2Schema } from '../plugins/contributions/publicTypes.js';

const UTF8_ENCODER = new TextEncoder();

/**
 * Foundational Automation stored-content bounds and envelope. These are shared
 * by every Automation persistence owner — Event admission, the Run execution
 * recipe, the session-start request envelope, and the trigger definition — so
 * they live below the Event module rather than inside it.
 */
export const MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES = 256 * 1024;
export const MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES = 512 * 1024;

export const ENCRYPTED_STORED_CONTENT_SCHEMA = z.strictObject({
  t: z.literal('encrypted'),
  c: z.string().check(z.minLength(1)),
});
export const PLAIN_STORED_CONTENT_SCHEMA = z.strictObject({ t: z.literal('plain'), v: PluginJsonValueV2Schema });

const triggerRecipientBox = () => ({
  recipientFingerprint: ContentPublicKeyFingerprintSchema,
  sealedContent: z.string().check(z.refine(value => {
    const length = readCanonicalPaddedBase64DecodedLength(value);
    return length !== null && length > XWING_BOX_V1_OVERHEAD_BYTES
      && decodeBase64(value.slice(0, 4))[0] === ENCRYPTED_DATA_KEY_OTHER_TAG;
  })),
});

export const AutomationTriggerInstallationRecipientV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ...triggerRecipientBox(), signature: canonicalMachineInstallationKeySchema(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES) }),
  z.strictObject({ ...triggerRecipientBox(), keptTag: canonicalMachineInstallationKeySchema(32) }),
]));

export const AutomationEncryptedTriggerEvidenceEnvelopeV1Schema = lazyZodSchema(() => z.strictObject({
  ...ENCRYPTED_STORED_CONTENT_SCHEMA.shape,
  installationRecipient: z.optional(AutomationTriggerInstallationRecipientV1Schema),
}).check(z.superRefine((value, context) =>
  addAutomationStoredEnvelopeUtf8LimitIssue(value, context, 'Stored trigger evidence exceeds its UTF-8 byte limit'))));
export type AutomationEncryptedTriggerEvidenceEnvelopeV1 = z.infer<typeof AutomationEncryptedTriggerEvidenceEnvelopeV1Schema>;

export function addAutomationStoredEnvelopeUtf8LimitIssue(
  value: unknown,
  context: z.core.$RefinementCtx,
  message: string,
): void {
  if (UTF8_ENCODER.encode(createCanonicalJsonSigningInput(value)).byteLength > MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES) {
    context.addIssue({ code: "custom", message });
  }
}

/** Shared envelope shape; each persistence owner supplies its own resource boundary. */
export const StoredContentEnvelopeV1Schema = lazyZodSchema(() => z.discriminatedUnion('t', [
  PLAIN_STORED_CONTENT_SCHEMA,
  ENCRYPTED_STORED_CONTENT_SCHEMA,
]));

export const AutomationStoredContentEnvelopeV1Schema = lazyZodSchema(() => StoredContentEnvelopeV1Schema.check(z.superRefine((value, context) => {
  addAutomationStoredEnvelopeUtf8LimitIssue(
    value,
    context,
    'Stored Automation envelope exceeds its UTF-8 byte limit',
  );
})));
export type AutomationStoredContentEnvelopeV1 = z.infer<typeof AutomationStoredContentEnvelopeV1Schema>;
export const AutomationStoredContentEnvelopeV1ReadSchema = createStoredReadSchema(AutomationStoredContentEnvelopeV1Schema);
