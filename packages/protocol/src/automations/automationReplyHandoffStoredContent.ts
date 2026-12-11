import { z } from '../zodRuntimePolicy.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import type { RecoverySelectedResealHistory } from '../auth/recoveryHistoryV1.js';

import {
  openAccountScopedBlobCiphertext,
  sealAccountScopedBlobCiphertext,
  type AccountScopedContentCryptoMaterial,
  type AdmittedAccountWritePolicy,
} from '../crypto/accountScopedCipher.js';
import type { AutomationEventReplyContextV1 } from './automationEventJsonBoundsV1.js';
import {
  AutomationConversationReplyContextStoredPayloadV1Schema,
  AutomationConversationReplyContextStoredV1Schema,
  AutomationRunResultStoredPayloadV1Schema,
  AutomationRunResultStoredV1Schema,
  validateAutomationReplyHandoffStoredEnvelopeOuterForModeV1,
  type AutomationConversationReplyContextCorrespondenceV1,
  type AutomationReplyHandoffStoredContentOpenFailureV1,
  type AutomationRunResultCorrespondenceV1,
  type AutomationRunResultV1,
} from './automationEventV1.js';

type AutomationReplyHandoffStoredEnvelopeSealModeV1 =
  | Readonly<{ mode: 'plain' }>
  | Readonly<{
      mode: 'e2ee';
      material: AccountScopedContentCryptoMaterial;
      writePolicy: AdmittedAccountWritePolicy;
      randomBytes: (length: number) => Uint8Array;
    }>;

type AutomationReplyHandoffStoredContentOpenResultV1<TPayload> =
  | Readonly<{ kind: 'available'; payload: TPayload }>
  | AutomationReplyHandoffStoredContentOpenFailureV1;

/**
 * Parses the serialized Run result envelope from its persistence boundary.
 * Known fields are validated and unknown fields dropped for all consumers. Current
 * result content has no synthetic transport ceiling; the legacy summary arm
 * retains its historical bound in that schema.
 */
export function parseAutomationRunResultStoredEnvelopeV1(serialized: unknown) {
  if (typeof serialized !== 'string') {
    return null;
  }
  try {
    const parsed = createStoredReadSchema(AutomationRunResultStoredV1Schema).safeParse(JSON.parse(serialized));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function openAutomationReplyHandoffStoredEnvelopeV1<TPayload>(params: Readonly<{
  mode: 'plain' | 'e2ee';
  material?: AccountScopedContentCryptoMaterial;
  predecessorHistory?: RecoverySelectedResealHistory;
  envelope: unknown;
  kind: 'automation_run_result' | 'automation_conversation_reply_context';
  payloadSchema: z.ZodMiniType<TPayload>;
}>): AutomationReplyHandoffStoredContentOpenResultV1<TPayload> {
  const outer = validateAutomationReplyHandoffStoredEnvelopeOuterForModeV1({
    content: params.kind === 'automation_run_result' ? 'result' : 'replyContext',
    mode: params.mode,
    envelope: params.envelope,
  });
  if (outer.kind !== 'available') return outer;
  const envelope = outer.envelope;

  let rawPayload: unknown;
  if (envelope.t === 'plain') {
    rawPayload = envelope.v;
  } else {
    if (!params.material) return { kind: 'materialUnavailable' };
    const opened = openAccountScopedBlobCiphertext({
      kind: params.kind,
      material: params.material,
      ciphertext: envelope.c,
      predecessorHistory: params.predecessorHistory,
    });
    if (!opened) return { kind: 'contentInvalid' };
    rawPayload = opened.value;
  }
  const payload = createStoredReadSchema(params.payloadSchema).safeParse(rawPayload);
  return payload.success
    ? { kind: 'available', payload: payload.data }
    : { kind: 'contentInvalid' };
}

export function sealAutomationRunResultStoredEnvelopeV1(params: Readonly<{
  correspondence: AutomationRunResultCorrespondenceV1;
  result: AutomationRunResultV1;
}> & AutomationReplyHandoffStoredEnvelopeSealModeV1) {
  const payload = AutomationRunResultStoredPayloadV1Schema.parse({
    v: 1,
    correspondence: params.correspondence,
    result: params.result,
  });
  if (params.mode === 'plain') {
    return AutomationRunResultStoredV1Schema.parse({ t: 'plain', v: payload });
  }
  return AutomationRunResultStoredV1Schema.parse({
    t: 'encrypted',
    c: sealAccountScopedBlobCiphertext({
      writePolicy: params.writePolicy,
      kind: 'automation_run_result',
      material: params.material,
      payload,
      randomBytes: params.randomBytes,
    }),
  });
}

export function openAutomationRunResultStoredEnvelopeV1(params: Readonly<{
  mode: 'plain' | 'e2ee';
  material?: AccountScopedContentCryptoMaterial;
  predecessorHistory?: RecoverySelectedResealHistory;
  envelope: unknown;
}>): (
  | Readonly<{
      kind: 'available';
      correspondence: AutomationRunResultCorrespondenceV1;
      result: AutomationRunResultV1;
    }>
  | AutomationReplyHandoffStoredContentOpenFailureV1
) {
  const opened = openAutomationReplyHandoffStoredEnvelopeV1({
    ...params,
    kind: 'automation_run_result',
    payloadSchema: AutomationRunResultStoredPayloadV1Schema,
  });
  if (opened.kind !== 'available') return opened;
  return {
    kind: 'available',
    correspondence: opened.payload.correspondence,
    result: opened.payload.result,
  };
}

export function sealAutomationConversationReplyContextStoredEnvelopeV1(params: Readonly<{
  correspondence: AutomationConversationReplyContextCorrespondenceV1;
  opaqueContext: AutomationEventReplyContextV1;
}> & AutomationReplyHandoffStoredEnvelopeSealModeV1) {
  const payload = AutomationConversationReplyContextStoredPayloadV1Schema.parse({
    v: 1,
    correspondence: params.correspondence,
    opaqueContext: params.opaqueContext,
  });
  if (params.mode === 'plain') {
    return AutomationConversationReplyContextStoredV1Schema.parse({ t: 'plain', v: payload });
  }
  return AutomationConversationReplyContextStoredV1Schema.parse({
    t: 'encrypted',
    c: sealAccountScopedBlobCiphertext({
      writePolicy: params.writePolicy,
      kind: 'automation_conversation_reply_context',
      material: params.material,
      payload,
      randomBytes: params.randomBytes,
    }),
  });
}

export function openAutomationConversationReplyContextStoredEnvelopeV1(params: Readonly<{
  mode: 'plain' | 'e2ee';
  material?: AccountScopedContentCryptoMaterial;
  envelope: unknown;
}>): (
  | Readonly<{
      kind: 'available';
      correspondence: AutomationConversationReplyContextCorrespondenceV1;
      opaqueContext: AutomationEventReplyContextV1;
    }>
  | AutomationReplyHandoffStoredContentOpenFailureV1
) {
  const opened = openAutomationReplyHandoffStoredEnvelopeV1({
    ...params,
    kind: 'automation_conversation_reply_context',
    payloadSchema: AutomationConversationReplyContextStoredPayloadV1Schema,
  });
  if (opened.kind !== 'available') return opened;
  return {
    kind: 'available',
    correspondence: opened.payload.correspondence,
    opaqueContext: opened.payload.opaqueContext,
  };
}
