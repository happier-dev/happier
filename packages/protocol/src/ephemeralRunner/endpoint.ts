import { exactAnswerPart } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { BOX_BUNDLE_MIN_BYTES, BOX_BUNDLE_PUBLIC_KEY_BYTES } from '../crypto/boxBundleFormat.js';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, XWING_BOX_V1_OVERHEAD_BYTES } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { isValidBoxBundlePublicKey } from '../crypto/boxPublicKeyValidation.js';
import { StoredJsonContentEnvelopeSchema } from '../storage/storedJsonContentEnvelope.js';
import { ABSOLUTE_WORKSPACE_PATH_MAX_LENGTH, AbsoluteWorkspacePathSchema } from '../workspaces/locationSchema.js';
import {
  MachineInstallationMlDsa65PublicKeySchema,
  MachineInstallationProofV1Schema,
  MachineInstallationStatementSignatureSchema,
  MachineInstallationXWingPublicKeySchema,
} from '../machines/identity/installationKeySchemas.js';
import { decodeCanonicalBase64UrlFixedLength } from '../machines/peer/mediation/strictBase64Url.js';
import {
  RunnerActivationBindingV1Schema,
  RunnerActivationSignatureSchema,
  type RunnerActivationBindingV1,
  RunnerPublicKeySchema,
  RunnerResourceIdSchema,
} from './activation.js';

export const RunnerClaimPayloadV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  purpose: z.literal('happier.ephemeral-session-runner.claim'),
  binding: RunnerActivationBindingV1Schema,
  installation: z.strictObject({
    installationId: RunnerResourceIdSchema,
    /** Names the computer in its Machine row; nothing is checked with it. */
    publicKey: RunnerPublicKeySchema,
    /** Checks the proof here and every later statement of this computer. */
    mlDsa65PublicKey: MachineInstallationMlDsa65PublicKeySchema,
    /** The creator seals both Runner packets to this key; the activation key signs it here. */
    installationXWingPublicKey: MachineInstallationXWingPublicKeySchema,
    proof: (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(MachineInstallationProofV1Schema),
  }),
  protocolEpoch: z.literal(1),
}));
export type RunnerClaimPayloadV1 = z.infer<typeof RunnerClaimPayloadV1Schema>;

export const RunnerClaimV1Schema = lazyZodSchema(() => z.strictObject({
  payload: RunnerClaimPayloadV1Schema,
  /** By the activation key; `verifyRunnerClaimV1` in runnerStatements.ts checks it and the computer's own proof. */
  signature: RunnerActivationSignatureSchema,
}));
export type RunnerClaimV1 = z.infer<typeof RunnerClaimV1Schema>;

// These are the exact runtime facts the endpoint can authoritatively observe.
// The creator freezes them into the reviewed launch manifest and derives both
// Session and Machine metadata from that one reviewed value. The Home may relay
// the signed envelope but never supplies replacement metadata.
const RUNNER_ENDPOINT_HOST_MAX_LENGTH = 255;
const RUNNER_ENDPOINT_CLI_VERSION_MAX_LENGTH = 191;
export const RunnerEndpointMachineFactsV1Schema = lazyZodSchema(() => z.strictObject({
  host: z.string().check(z.minLength(1), z.maxLength(RUNNER_ENDPOINT_HOST_MAX_LENGTH)),
  platform: z.enum(['darwin', 'linux', 'win32']),
  happyCliVersion: z.string().check(z.minLength(1), z.maxLength(RUNNER_ENDPOINT_CLI_VERSION_MAX_LENGTH), z.refine((value) => value.trim() === value)),
  happyHomeDir: AbsoluteWorkspacePathSchema,
  homeDir: AbsoluteWorkspacePathSchema,
}));
export type RunnerEndpointMachineFactsV1 = z.infer<typeof RunnerEndpointMachineFactsV1Schema>;

export const RunnerEndpointFactsContentV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  directory: AbsoluteWorkspacePathSchema,
  machine: RunnerEndpointMachineFactsV1Schema,
}));
export type RunnerEndpointFactsContentV1 = z.infer<typeof RunnerEndpointFactsContentV1Schema>;

// Encrypted facts contain compact UTF-8 JSON. A UTF-16 string unit needs at
// most six JSON escape bytes, so this bounds decoding to the strict schema's
// complete accepted input rather than introducing a separate request limit.
const ENDPOINT_FACTS_MAX_JSON_BYTES = JSON.stringify({
  v: 1,
  directory: '',
  machine: { host: '', platform: 'linux', happyCliVersion: '', happyHomeDir: '', homeDir: '' },
}).length + (
  ABSOLUTE_WORKSPACE_PATH_MAX_LENGTH * 3
  + RUNNER_ENDPOINT_HOST_MAX_LENGTH
  + RUNNER_ENDPOINT_CLI_VERSION_MAX_LENGTH
) * 6;
const ENDPOINT_FACTS_MAX_CIPHER_CHARACTERS = Math.ceil((ENDPOINT_FACTS_MAX_JSON_BYTES
  + Math.max(BOX_BUNDLE_MIN_BYTES, XWING_BOX_V1_OVERHEAD_BYTES)) * 8 / 6);

export function createRunnerEndpointFactsBoxContextV1(binding: RunnerActivationBindingV1): Uint8Array {
  return new TextEncoder().encode(createCanonicalJsonSigningInput(binding));
}

function readRunnerEndpointFactsBox(value: string) {
  return decodeCanonicalBase64UrlFixedLength(value, Math.floor(value.length * 6 / 8));
}

function isClassicalRunnerEndpointFactsBox(bytes: Uint8Array): boolean {
  return bytes.length > BOX_BUNDLE_MIN_BYTES && bytes.length <= ENDPOINT_FACTS_MAX_JSON_BYTES + BOX_BUNDLE_MIN_BYTES
    && isValidBoxBundlePublicKey(bytes.subarray(0, BOX_BUNDLE_PUBLIC_KEY_BYTES));
}

function isXWingRunnerEndpointFactsBox(bytes: Uint8Array): boolean {
  return bytes[0] === ENCRYPTED_DATA_KEY_OTHER_TAG && bytes.length > XWING_BOX_V1_OVERHEAD_BYTES
    && bytes.length <= ENDPOINT_FACTS_MAX_JSON_BYTES + XWING_BOX_V1_OVERHEAD_BYTES;
}

export const RunnerEndpointFactsStoredContentV1Schema = lazyZodSchema(() => z.discriminatedUnion('t', [
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(StoredJsonContentEnvelopeSchema._zod.def.options[0], { v: RunnerEndpointFactsContentV1Schema })),
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(StoredJsonContentEnvelopeSchema._zod.def.options[1], {
    // The pipe stops oversized input before base64 decoding and key validation.
    c: z.pipe(z.string().check(z.maxLength(ENDPOINT_FACTS_MAX_CIPHER_CHARACTERS)), z.string().check(z.refine((value) => {
      const bytes = readRunnerEndpointFactsBox(value);
      return bytes !== null && (isClassicalRunnerEndpointFactsBox(bytes) || isXWingRunnerEndpointFactsBox(bytes));
    }, 'Endpoint facts must use a canonical sealed box bundle'))),
  })),
]));

export const RunnerEndpointFactsPayloadV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  purpose: z.literal('happier.ephemeral-session-runner.endpoint-facts'),
  claim: RunnerClaimPayloadV1Schema,
  content: RunnerEndpointFactsStoredContentV1Schema,
}).check(z.refine(({ claim, content }) => {
  const recipient = claim.binding.endpointFactsRecipient;
  if (recipient.mode === 'plain' || content.t === 'plain') return true;
  const bytes = readRunnerEndpointFactsBox(content.c);
  if (!bytes) return false;
  // Classical bundles start with an arbitrary public-key byte. The signed binding
  // selects the parser, so a failed X-Wing parse cannot fall back to a legacy box.
  return recipient.accountRecipient ? isXWingRunnerEndpointFactsBox(bytes) : isClassicalRunnerEndpointFactsBox(bytes);
}, 'Endpoint facts must match the activation recipient')));
export type RunnerEndpointFactsPayloadV1 = z.infer<typeof RunnerEndpointFactsPayloadV1Schema>;

export const RunnerEndpointFactsV1Schema = lazyZodSchema(() => z.strictObject({
  payload: exactAnswerPart(RunnerEndpointFactsPayloadV1Schema),
  installationSignature: MachineInstallationStatementSignatureSchema,
}));
export type RunnerEndpointFactsV1 = z.infer<typeof RunnerEndpointFactsV1Schema>;
