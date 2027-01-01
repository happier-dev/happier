import { maxCodeUnits } from '../strings/maxCodeUnits.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { createAnswerReadSchema, createStoredReadSchema } from '../json/storedReadSchema.js';
import type { RecoverySelectedResealHistory } from '../auth/recoveryHistoryV1.js';
import { asProtocolZod } from "../plugins/actions/internalProtocolZodAdapter.js";

import {
  getAccountScopedBlobCiphertextLengthV2,
  isAccountScopedBlobCiphertextForKind,
  openAccountScopedBlobCiphertext,
  sealAccountScopedBlobCiphertext,
  type AccountScopedContentCryptoMaterial,
  type AdmittedAccountWritePolicy,
} from '../crypto/accountScopedCipher.js';
import { MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES } from './automationEventV1.js';
import {
  AutomationHostIdentifierV1Schema,
  AutomationIdV1Schema,
} from './automationIdV1.js';

import { ActionFailureCauseV1Schema, SAVED_CONTENT_AUTHORSHIP_REQUIRED, type ActionFailureCauseV1 } from '../actions/actionFailureCauseV1.js';

const utf8Encoder = new TextEncoder();

export const AUTOMATION_RUN_FAILURE_DETAIL_ACCOUNT_SCOPED_BLOB_KIND_V1 =
  'automation_run_failure_detail' as const;

/** Structural error codes remain public; this bounded string is Run-private. */
export const MAX_AUTOMATION_RUN_FAILURE_DETAIL_CODE_UNITS_V1 = 4_000;

export const AutomationRunFailureDetailCorrespondenceV1Schema = lazyZodSchema(() => z.strictObject({
  automationId: asProtocolZod(AutomationIdV1Schema),
  runId: asProtocolZod(AutomationHostIdentifierV1Schema),
}));
export type AutomationRunFailureDetailCorrespondenceV1 = z.infer<
  typeof AutomationRunFailureDetailCorrespondenceV1Schema
>;

export const AutomationRunFailureDetailStoredPayloadV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  correspondence: AutomationRunFailureDetailCorrespondenceV1Schema,
  detail: z.string().check(z.minLength(1), maxCodeUnits(MAX_AUTOMATION_RUN_FAILURE_DETAIL_CODE_UNITS_V1)),
  failureCause: z.catch(z.optional(ActionFailureCauseV1Schema), undefined),
}));
export type AutomationRunFailureDetailStoredPayloadV1 = z.infer<
  typeof AutomationRunFailureDetailStoredPayloadV1Schema
>;

export const AUTOMATION_RUN_FAILURE_DETAIL_MAX_ENCRYPTED_CIPHERTEXT_UTF8_BYTES_V1 =
  getAccountScopedBlobCiphertextLengthV2(
    MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES,
  );

/**
 * One private, Account-mode-correct Run terminal-detail carrier. The server
 * validates known outer fields and purpose on read; a device with Account
 * material alone opens its detail and verifies its Run correspondence.
 */
export const AutomationRunFailureDetailStoredEnvelopeV1Schema = lazyZodSchema(() => z.discriminatedUnion('t', [
  z.strictObject({
    t: z.literal('plain'),
    v: AutomationRunFailureDetailStoredPayloadV1Schema,
  }),
  z.strictObject({
    t: z.literal('encrypted'),
    c: z.string().check(z.minLength(1)),
  }),
]).check(z.superRefine((value, context) => {
  if (value.t === 'encrypted') {
    if (
      utf8Encoder.encode(value.c).byteLength
      > AUTOMATION_RUN_FAILURE_DETAIL_MAX_ENCRYPTED_CIPHERTEXT_UTF8_BYTES_V1
    ) {
      context.addIssue({
        code: "custom",
        path: ['c'],
        message: 'Automation Run failure-detail ciphertext exceeds the maximum stored size',
      });
    }
    return;
  }

  try {
    const serialized = JSON.stringify(value);
    if (utf8Encoder.encode(serialized).byteLength > MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES) {
      context.addIssue({
        code: "custom",
        path: ['v'],
        message: 'Automation Run failure detail exceeds the maximum stored size',
      });
    }
  } catch {
    context.addIssue({
      code: "custom",
      path: ['v'],
      message: 'Automation Run failure detail is not serializable',
    });
  }
})));
export type AutomationRunFailureDetailStoredEnvelopeV1 = z.infer<
  typeof AutomationRunFailureDetailStoredEnvelopeV1Schema
>;

export type AutomationRunFailureDetailStoredContentOpenFailureV1 =
  | Readonly<{ kind: 'materialUnavailable' }>
  | Readonly<{ kind: 'contentInvalid' }>
  | Readonly<{ kind: 'modeMismatch' }>;

export type AutomationRunFailureDetailStoredContentOuterValidationV1 =
  | Readonly<{
      kind: 'available';
      envelope: AutomationRunFailureDetailStoredEnvelopeV1;
    }>
  | Exclude<
      AutomationRunFailureDetailStoredContentOpenFailureV1,
      Readonly<{ kind: 'materialUnavailable' }>
    >;

export type AutomationRunFailureDetailStoredContentOpenResultV1 =
  | Readonly<{
      kind: 'available';
      correspondence: AutomationRunFailureDetailCorrespondenceV1;
      detail: string;
      failureCause?: ActionFailureCauseV1;
    }>
  | AutomationRunFailureDetailStoredContentOpenFailureV1;

type AutomationRunFailureDetailStoredEnvelopeSealModeV1 =
  | Readonly<{ mode: 'plain' }>
  | Readonly<{
      mode: 'e2ee';
      material: AccountScopedContentCryptoMaterial;
      writePolicy: AdmittedAccountWritePolicy;
      randomBytes: (length: number) => Uint8Array;
    }>;

export function isAutomationRunFailureDetailCiphertextV1(ciphertext: string): boolean {
  return isAccountScopedBlobCiphertextForKind({
    kind: AUTOMATION_RUN_FAILURE_DETAIL_ACCOUNT_SCOPED_BLOB_KIND_V1,
    ciphertext,
  });
}

/** Server-safe outer admission: no Account content is opened here. */
export function validateAutomationRunFailureDetailStoredEnvelopeOuterForModeV1(
  params: Readonly<{
    mode: 'plain' | 'e2ee';
    envelope: unknown;
  }>,
): AutomationRunFailureDetailStoredContentOuterValidationV1 {
  const envelope = createStoredReadSchema(AutomationRunFailureDetailStoredEnvelopeV1Schema).safeParse(params.envelope);
  if (!envelope.success) return { kind: 'contentInvalid' };
  if (
    (params.mode === 'plain' && envelope.data.t !== 'plain')
    || (params.mode === 'e2ee' && envelope.data.t !== 'encrypted')
  ) {
    return { kind: 'modeMismatch' };
  }
  if (
    envelope.data.t === 'encrypted'
    && !isAutomationRunFailureDetailCiphertextV1(envelope.data.c)
  ) {
    return { kind: 'contentInvalid' };
  }
  return { kind: 'available', envelope: envelope.data };
}

/** The worker-side owner that seals one Run-bound failure detail before settlement. */
export function sealAutomationRunFailureDetailStoredEnvelopeV1(params: Readonly<{
  correspondence: AutomationRunFailureDetailCorrespondenceV1;
  detail: string;
  failureCause?: ActionFailureCauseV1;
}> & AutomationRunFailureDetailStoredEnvelopeSealModeV1): AutomationRunFailureDetailStoredEnvelopeV1 {
  const payload = AutomationRunFailureDetailStoredPayloadV1Schema.parse({
    v: 1,
    correspondence: params.correspondence,
    detail: params.detail,
    ...(params.failureCause === undefined ? {} : { failureCause: params.failureCause }),
  });
  if (params.mode === 'plain') {
    return AutomationRunFailureDetailStoredEnvelopeV1Schema.parse({ t: 'plain', v: payload });
  }
  return AutomationRunFailureDetailStoredEnvelopeV1Schema.parse({
    t: 'encrypted',
    c: sealAccountScopedBlobCiphertext({
      writePolicy: params.writePolicy,
      kind: AUTOMATION_RUN_FAILURE_DETAIL_ACCOUNT_SCOPED_BLOB_KIND_V1,
      material: params.material,
      payload,
      randomBytes: params.randomBytes,
    }),
  });
}

/** Device-only reader; it verifies mode and ciphertext purpose before opening. */
export function openAutomationRunFailureDetailStoredEnvelopeV1(params: Readonly<{
  mode: 'plain' | 'e2ee';
  envelope: unknown;
  material?: AccountScopedContentCryptoMaterial;
  predecessorHistory?: RecoverySelectedResealHistory;
}>): AutomationRunFailureDetailStoredContentOpenResultV1 {
  const outer = validateAutomationRunFailureDetailStoredEnvelopeOuterForModeV1(params);
  if (outer.kind !== 'available') return outer;

  let rawPayload: unknown;
  if (outer.envelope.t === 'plain') {
    rawPayload = outer.envelope.v;
  } else {
    if (!params.material) return { kind: 'materialUnavailable' };
    const opened = openAccountScopedBlobCiphertext({
      kind: AUTOMATION_RUN_FAILURE_DETAIL_ACCOUNT_SCOPED_BLOB_KIND_V1,
      material: params.material,
      ciphertext: outer.envelope.c,
      predecessorHistory: params.predecessorHistory,
    });
    if (!opened) return { kind: 'contentInvalid' };
    rawPayload = opened.value;
  }

  const payload = createStoredReadSchema(AutomationRunFailureDetailStoredPayloadV1Schema).safeParse(rawPayload);
  return payload.success
    ? {
        kind: 'available',
        correspondence: payload.data.correspondence,
        detail: payload.data.detail,
        ...(payload.data.failureCause === undefined ? {} : { failureCause: payload.data.failureCause }),
      }
    : { kind: 'contentInvalid' };
}

/** Exact storage refusal sidecar, disclosed only to the Run owner. */
export const AutomationRunPreExecutionFailureV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  automationId: asProtocolZod(AutomationIdV1Schema),
  envelope: z.nullable(z.string()),
})));
export type AutomationRunPreExecutionFailureV1 = z.infer<typeof AutomationRunPreExecutionFailureV1Schema>;

export type AutomationRunPreExecutionFailureDetailCodeV1 = 'target_unavailable' | 'invalid_input' | typeof SAVED_CONTENT_AUTHORSHIP_REQUIRED;

export function isAutomationRunPreExecutionFailureDetailCodeV1(code: unknown): code is AutomationRunPreExecutionFailureDetailCodeV1 {
  return code === 'target_unavailable' || code === 'invalid_input' || code === SAVED_CONTENT_AUTHORSHIP_REQUIRED;
}

/** Parses one stored string before mode/purpose validation at a reader boundary. */
export function parseAutomationRunFailureDetailStoredEnvelopeV1(
  serialized: unknown,
): AutomationRunFailureDetailStoredEnvelopeV1 | null {
  if (
    typeof serialized !== 'string'
    || utf8Encoder.encode(serialized).byteLength > MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES
  ) {
    return null;
  }
  try {
    const parsed = createStoredReadSchema(AutomationRunFailureDetailStoredEnvelopeV1Schema).safeParse(
      JSON.parse(serialized),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
