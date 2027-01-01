import { lazyDefinition, lazyZodSchema } from '../../lazyZodSchema.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { z } from '../../zodRuntimePolicy.js';
import { BrowserActiveTargetV1Schema } from '../events/activeTarget.js';
import { SecretFillScopeV1Schema } from '../../computer/v1.js';
import { SavedSecretReferenceV1Schema } from '../../profiles/secretReferenceOverlayV1.js';
import {
  BrowserDialogInputEventV1Schema,
  BrowserDownloadInputEventV1Schema,
  BrowserFileChooserInputEventV1Schema,
  BrowserFileDropInputEventV1Schema,
  BrowserUploadFileV1Schema,
} from '../input/v1.js';

import { BrowserSemanticAdapterKindV1Schema } from '../adapters/kinds.js';
import { BrowserDiagnosticsEvalRequestV1Schema } from '../diagnostics/v1.js';
import { actionInputRefinementMessage } from '../../actions/executor/actionInputValidation.js';
import { BrowserAutomationErrorCodeV1Schema } from './errors.js';
import { normalizeBrowserAutomationLocator, parseLocator } from './locators.js';
import { BrowserReviewedFormV1Schema } from './reviewedForm.js';
import { BrowserAutomationFidelityV1Schema } from './fidelity.js';
import {
  BrowserAutomationActionKindV1Schema,
  BrowserAutomationMutatingActionKindV1Schema,
  BrowserAutomationReadOnlyActionKindV1Schema,
  type BrowserAutomationActionKindV1,
  type BrowserAutomationMutatingActionKindV1,
  type BrowserAutomationReadOnlyActionKindV1,
} from './kinds.js';
export {
  BrowserAutomationActionKindV1Schema,
  BrowserAutomationMutatingActionKindV1Schema,
  BrowserAutomationReadOnlyActionKindV1Schema,
  type BrowserAutomationActionKindV1,
  type BrowserAutomationMutatingActionKindV1,
  type BrowserAutomationReadOnlyActionKindV1,
} from './kinds.js';
import { BrowserHttpUrlV1Schema } from '../url.js';
import { rejectUnsafeBrowserEgressKeys } from '../diagnostics/egress/keyRejection.js';
import {
  redactBrowserAutomationActionResultDetails,
  redactBrowserAutomationTimelineDetails,
} from './redaction.js';

export {
  BrowserAutomationErrorCodeV1Schema,
  type BrowserAutomationErrorCodeV1,
} from './errors.js';
export {
  BrowserAutomationFidelityV1Schema,
  type BrowserAutomationFidelityV1,
} from './fidelity.js';
export {
  redactBrowserAutomationActionResultDetails,
  redactBrowserAutomationTimelineDetails,
} from './redaction.js';

const IdSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
const NonNegativeIntSchema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative()));
const PositiveTimeoutMsSchema = lazyZodSchema(() => z.number().check(z.int(), z.positive()));

/** Exact observed browser field; never the generic automation payload/value bag. */
export const BrowserFocusedCredentialTargetV1Schema = lazyZodSchema(() => z.strictObject({
  browserSessionId: IdSchema,
  viewId: IdSchema,
  tabId: IdSchema,
  frameId: IdSchema,
  documentId: IdSchema,
  navigationGeneration: NonNegativeIntSchema,
  origin: z.string().check(z.url(), z.refine(value => {
    try {
      const url = new URL(value);
      return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === value;
    } catch { return false; }
  }, { message: 'Credential entry requires an exact HTTP origin' })),
  field: z.strictObject({ fieldId: IdSchema, focusId: IdSchema, locator: IdSchema }),
}));
export type BrowserFocusedCredentialTargetV1 = z.infer<typeof BrowserFocusedCredentialTargetV1Schema>;

const BrowserSecretFillSubmitV1Schema = lazyZodSchema(() =>
  z.strictObject({ controlId: IdSchema, locator: IdSchema, label: IdSchema, consequence: IdSchema }));

/** A saved Workflow only describes which field to look for and which reference to preselect. */
export const WorkflowBrowserSecretFillInputV1Schema = lazyZodSchema(() => z.strictObject({
  browserSessionId: z.optional(IdSchema),
  viewId: z.optional(IdSchema),
  locator: IdSchema,
  savedSecretReference: SavedSecretReferenceV1Schema,
}));

/** Existing Session requests keep the legacy sessionId encoding. A Run never carries that field. */
const SessionBrowserSecretFillRequestV1Schema = lazyZodSchema(() => z.extend(SecretFillScopeV1Schema, {
  ...BrowserFocusedCredentialTargetV1Schema.shape,
  executionOrigin: z.optional(z.never()),
  submit: z.optional(BrowserSecretFillSubmitV1Schema),
}));

export const RunBrowserSecretFillRequestV1Schema = lazyZodSchema(() => z.strictObject({
  ...BrowserFocusedCredentialTargetV1Schema.shape,
  serverId: IdSchema, machineId: IdSchema, purpose: IdSchema,
  executionOrigin: z.strictObject({ kind: z.literal('run'), runId: IdSchema, invocationRecordId: IdSchema }),
  savedSecretReference: SavedSecretReferenceV1Schema,
  startRecipientProof: z.optional(z.strictObject({ installationId: IdSchema, receipt: IdSchema })),
  sessionId: z.optional(z.never()),
  submit: z.optional(z.never()),
}));
export type RunBrowserSecretFillRequestV1 = z.infer<typeof RunBrowserSecretFillRequestV1Schema>;

export const BrowserAutomationSecretFillRequestV1Schema = lazyZodSchema(() => z.union([
  SessionBrowserSecretFillRequestV1Schema, RunBrowserSecretFillRequestV1Schema,
]));
export type BrowserAutomationSecretFillRequestV1 = z.infer<typeof BrowserAutomationSecretFillRequestV1Schema>;

const BROWSER_AUTOMATION_ADAPTER_CAPABILITY_KINDS_V1 = [
  'snapshot',
  'semanticSnapshot',
  'locatorQuery',
  'navigate',
  'click',
  'tap',
  'type',
  'press',
  'scroll',
  'hover',
  'upload',
  'drag',
  'waitFor',
  'check',
  'evaluate',
  'elementPicker',
  'screenshotReference',
  'recording',
  'trustedInput',
  'crossOriginFrameAccess',
] as const;

export const BrowserAutomationAdapterCapabilityKindV1Schema = lazyZodSchema(() =>
  z.enum(BROWSER_AUTOMATION_ADAPTER_CAPABILITY_KINDS_V1),
);
export type BrowserAutomationAdapterCapabilityKindV1 = z.infer<
  typeof BrowserAutomationAdapterCapabilityKindV1Schema
>;

const MUTATING_ACTIONS = new Set<string>(BrowserAutomationMutatingActionKindV1Schema.options);

export function isBrowserAutomationMutatingActionKind(
  actionKind: BrowserAutomationActionKindV1,
): actionKind is BrowserAutomationMutatingActionKindV1 {
  return MUTATING_ACTIONS.has(actionKind);
}

/** A successful response to this request gives the caller page content for its next edit. */
export function isBrowserAutomationPageObservationV1(
  { actionKind, payload }: Pick<BrowserAutomationActionRequestV1, 'actionKind' | 'payload'>,
): boolean {
  return actionKind === 'snapshot' || actionKind === 'semanticSnapshot' || actionKind === 'queryElements' && payload?.form === true;
}

const TimelineDetailsSchema = lazyZodSchema(() => z
  .record(z.string(), z.unknown()).check(z.superRefine((details, context) => rejectUnsafeBrowserEgressKeys(details, context, {
    message: 'Browser automation timeline data must not contain inline screenshots, diagnostics bundles, bodies, payloads, cookies, tokens, or storage values.',
  }))));

export const BrowserAutomationRequesterKindV1Schema = lazyZodSchema(() => z.enum(['user', 'agent', 'plugin', 'system']));
export type BrowserAutomationRequesterKindV1 = z.infer<typeof BrowserAutomationRequesterKindV1Schema>;

/**
 * Action payloads cannot grant human input authority; only the host context can. A payload can only lower it: a present
 * person's request that says an agent acts, like a step of Voice in a shared tab, stays under the agent's input rules.
 */
export function resolveBrowserAutomationActionRequester(
  requestedBy: BrowserAutomationRequesterKindV1,
  authority: unknown,
): 'user' | 'agent' | null {
  if (requestedBy !== 'user') return 'agent';
  return authority === 'present_user' ? 'user' : null;
}

export const BrowserAutomationRequesterRefV1Schema = lazyZodSchema(() => z.strictObject({
    kind: z.string().check(z.trim(), z.minLength(1)),
    id: IdSchema,
  }));
export type BrowserAutomationRequesterRefV1 = z.infer<typeof BrowserAutomationRequesterRefV1Schema>;

export const BrowserAutomationControllerKindV1Schema = lazyZodSchema(() => z.enum(['none', 'human', 'agent', 'system']));
export type BrowserAutomationControllerKindV1 = z.infer<typeof BrowserAutomationControllerKindV1Schema>;

export const BrowserAutomationJavaScriptDialogKindV1Schema = lazyZodSchema(() => z.enum(['alert', 'confirm', 'prompt']));
export type BrowserAutomationJavaScriptDialogKindV1 = z.infer<
  typeof BrowserAutomationJavaScriptDialogKindV1Schema
>;

/** One exact page question answered within the containing approved Action; otherwise dismiss. */
export const BrowserAutomationJavaScriptDialogResponseV1Schema = lazyZodSchema(() => z.strictObject({
  kind: BrowserAutomationJavaScriptDialogKindV1Schema,
  message: z.string(),
  accept: z.boolean(),
  promptText: z.optional(z.string()),
}).check(z.refine(response => response.promptText === undefined || response.kind === 'prompt' && response.accept,
  { message: 'Prompt text is only valid when accepting a prompt' })));
export type BrowserAutomationJavaScriptDialogResponseV1 = z.infer<typeof BrowserAutomationJavaScriptDialogResponseV1Schema>;

// These new payloads share the human-input operands; legacy automation payloads keep their
// established shapes. Executable operands remain closed at the request admission boundary.
const interactionPayloadSchemas: Readonly<Partial<Record<BrowserAutomationActionKindV1, z.ZodMiniType>>> = {
  clipboardRead: z.strictObject({}),
  clipboardCut: z.strictObject({}),
  clipboardWrite: z.strictObject({ text: z.string() }),
  answerDialog: z.omit(BrowserDialogInputEventV1Schema, { kind: true, target: true, sequence: true }),
  download: z.omit(BrowserDownloadInputEventV1Schema, { kind: true, target: true, sequence: true }),
  getInteractionState: z.strictObject({}),
};
const chooserUploadPayloadSchema = z.omit(BrowserFileChooserInputEventV1Schema, {
  kind: true, target: true, sequence: true,
});
const dropUploadPayloadSchema = z.extend(z.omit(BrowserFileDropInputEventV1Schema, {
  kind: true, target: true, sequence: true,
}), {
  x: z.number().check(z.nonnegative()), y: z.number().check(z.nonnegative()),
});

const browserWaitConditionSchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('text_changed'),
  since: z.optional(z.number().check(z.int(), z.nonnegative(), z.maximum(0xffff_ffff))),
}));
export type BrowserWaitCondition = z.infer<typeof browserWaitConditionSchema>;

export function browserAutomationInteractionPayloadSchema(actionKind: BrowserAutomationActionKindV1, payload: Readonly<Record<string, unknown>>) {
  return actionKind === 'upload'
    ? 'chooserId' in payload ? chooserUploadPayloadSchema : 'x' in payload ? dropUploadPayloadSchema : undefined
    : interactionPayloadSchemas[actionKind];
}

export const BrowserCheckPayloadV1Schema = lazyZodSchema(() => {
  const match = z.enum(['contains', 'equals']);
  const expect = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('visible') }),
    z.strictObject({ kind: z.literal('hidden') }),
    z.strictObject({ kind: z.literal('text'), match, value: z.string() }),
    z.strictObject({ kind: z.literal('url'), match, value: z.string() }),
    z.strictObject({ kind: z.literal('value'), value: z.string() }),
    z.strictObject({ kind: z.literal('checked'), value: z.boolean() }),
    z.strictObject({ kind: z.literal('count'), value: NonNegativeIntSchema }),
  ]);
  return z.strictObject({
    locator: z.optional(z.union([z.string(), z.record(z.string(), z.unknown())])),
    expect,
  }).check(z.superRefine((payload, context) => {
    if (payload.expect.kind === 'url' ? payload.locator !== undefined : !normalizeBrowserAutomationLocator(payload)) {
      context.addIssue({ code: 'custom', path: ['locator'], message: 'A locator is required for element checks and omitted for URL checks.' });
    }
  }));
});
export type BrowserCheckExpectationV1 = z.infer<typeof BrowserCheckPayloadV1Schema>['expect'];

const BrowserCheckReasonV1Schema = lazyZodSchema(() => z.enum([
  'no matching element', 'no visible matching element', 'protected element',
  'element has no value', 'element has no checked', 'the value was different',
]));
export type BrowserCheckReasonV1 = z.infer<typeof BrowserCheckReasonV1Schema>;

export const BrowserCheckOutcomeV1Schema = lazyZodSchema(() => z.strictObject({
  met: z.boolean(),
  expected: z.string(),
  observed: z.string(),
  reason: z.optional(BrowserCheckReasonV1Schema),
}));
export type BrowserCheckOutcomeV1 = z.infer<typeof BrowserCheckOutcomeV1Schema>;

/** A printable key with no shortcut modifiers enters a character, just like Type. */
export function readBrowserPrintablePressKey(payload: Readonly<Record<string, unknown>>): string | undefined {
  const { key, modifiers } = payload;
  return typeof key === 'string' && [...key].length === 1 && !/\p{C}/u.test(key)
    && (modifiers === undefined || Array.isArray(modifiers) && modifiers.every(modifier => modifier === 'shift'))
    ? key : undefined;
}

const BrowserAutomationActionRequestFieldsSchema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    automationRequestId: IdSchema.check(z.describe(
      'Use a new ID for each new step, including repeated input. A deferred approval can replay its recorded result while the receipt is retained. Reusing an ID for direct input can execute the step again.')),
    browserSessionId: IdSchema,
    viewId: IdSchema,
    navigationGeneration: NonNegativeIntSchema,
    requestedBy: BrowserAutomationRequesterKindV1Schema,
    requesterRef: BrowserAutomationRequesterRefV1Schema,
    actionKind: BrowserAutomationActionKindV1Schema,
    payload: z._default(z.optional(z.record(z.string(), z.unknown())), {}),
    dialogResponse: z.optional(BrowserAutomationJavaScriptDialogResponseV1Schema),
    timeoutMs: z.optional(PositiveTimeoutMsSchema),
  }));

function checkBrowserAutomationActionRequest(
  request: BrowserAutomationActionInputV1, context: z.core.$RefinementCtx,
): void {
  if (request.navigationGeneration === undefined && (request.requestedBy !== 'system' || request.requesterRef.kind !== 'workflow')) {
    context.addIssue({ code: 'custom', path: ['navigationGeneration'], message: 'A navigation generation is required outside Workflow replay.' });
  }
  if (request.timeoutMs === undefined && request.requestedBy !== 'user' && request.actionKind !== 'check') {
    context.addIssue({ code: 'custom', path: ['timeoutMs'], message: 'Automation requires a caller deadline.' });
  }
  const payloadSchema = request.actionKind === 'check' ? BrowserCheckPayloadV1Schema
    : browserAutomationInteractionPayloadSchema(request.actionKind, request.payload);
  if (payloadSchema) {
    const parsed = payloadSchema.safeParse(request.payload);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        context.addIssue({ code: 'custom', path: ['payload', ...issue.path], message: issue.message });
      }
    }
  }
  if (request.actionKind === 'waitFor' && request.payload.condition !== undefined) {
    if (!browserWaitConditionSchema.safeParse(request.payload.condition).success) {
      context.addIssue({ code: 'custom', path: ['payload', 'condition'], message: 'Invalid Browser wait condition.' });
    }
  }
  if (request.dialogResponse && !isBrowserAutomationMutatingActionKind(request.actionKind)) {
    context.addIssue({ code: 'custom', path: ['dialogResponse'], message: 'Dialog responses require a mutating Browser Action' });
  }
  if (request.actionKind !== 'evaluate') return;

  const payload = request.payload;
  const evalRequest = payload.diagnosticsEvalRequest;
  const parsedEvalRequest = BrowserDiagnosticsEvalRequestV1Schema.safeParse(evalRequest);
  if (!parsedEvalRequest.success) {
    context.addIssue({
      code: "custom",
      path: ['payload', 'diagnosticsEvalRequest'],
      message: 'Browser automation eval actions must carry a BRW-10 diagnostics eval request.',
    });
    return;
  }
  if (parsedEvalRequest.data.viewId !== request.viewId) {
    context.addIssue({
      code: "custom",
      path: ['payload', 'diagnosticsEvalRequest', 'viewId'],
      message: 'Diagnostics eval request viewId must match the automation request viewId.',
    });
  }
  if (parsedEvalRequest.data.navigationGeneration !== request.navigationGeneration) {
    context.addIssue({
      code: "custom",
      path: ['payload', 'diagnosticsEvalRequest', 'navigationGeneration'],
      message: 'Diagnostics eval request navigationGeneration must match the automation request generation.',
    });
  }
}

export const BrowserAutomationActionRequestV1Schema = lazyZodSchema(() =>
  BrowserAutomationActionRequestFieldsSchema.check(z.superRefine(checkBrowserAutomationActionRequest)));
export type BrowserAutomationActionRequestV1 = z.infer<typeof BrowserAutomationActionRequestV1Schema>;
export type BrowserAutomationActionInputV1 = Omit<z.infer<typeof BrowserAutomationActionRequestFieldsSchema>, 'navigationGeneration'> & {
  navigationGeneration?: number;
};

/** Such operands can be resolved again in a new document without carrying an old element or position. */
export function hasPortableBrowserAutomationOperandsV1(
  { actionKind, payload, dialogResponse }: Pick<BrowserAutomationActionRequestV1, 'actionKind' | 'payload' | 'dialogResponse'>,
): boolean {
  if (dialogResponse || 'x' in payload || 'y' in payload || 'reviewedClick' in payload) return false;
  const locator = normalizeBrowserAutomationLocator(payload);
  if (locator?.strategy === 'read-only') return false;
  switch (actionKind) {
    case 'navigate': case 'reload': case 'goBack': case 'goForward':
    case 'getStatus': case 'snapshot': case 'semanticSnapshot': case 'getInteractionState':
    case 'type': case 'press': case 'scroll':
      return true;
    case 'queryElements': return payload.form !== true && (locator !== null || payload.reviewForm === 'press');
    case 'check': return locator !== null || BrowserCheckPayloadV1Schema.safeParse(payload).data?.expect.kind === 'url';
    case 'waitFor': case 'click': case 'tap': case 'hover': case 'focus': case 'select': case 'setValue':
      return locator !== null;
    case 'drag': {
      if ('phase' in payload) return false;
      const endpoints = [payload.from ?? payload.source ?? payload.locator, payload.to ?? payload.target ?? payload.destination];
      return endpoints.every(endpoint => {
        const operand = readRecord(endpoint);
        const target = normalizeBrowserAutomationLocator({ locator: endpoint });
        return !('x' in operand || 'y' in operand) && target !== null && target.strategy !== 'read-only';
      });
    }
    default:
      return false;
  }
}

/** The same request for one kind. An intersection with a loose shape would let a misplaced field through unsaid. */
export function createBrowserAutomationActionInputSchema<const TActionKind extends BrowserAutomationActionKindV1>(actionKind: TActionKind) {
  return lazyZodSchema(() => z.strictObject({
    ...BrowserAutomationActionRequestFieldsSchema.shape,
    navigationGeneration: z.optional(NonNegativeIntSchema),
    actionKind: z.literal(actionKind),
    ...(actionKind === 'check' ? { payload: BrowserCheckPayloadV1Schema } : {}),
  }).check(z.superRefine(checkBrowserAutomationActionRequest)));
}

export const BrowserReviewedClickPayloadV1Schema = lazyZodSchema(() => z.strictObject({
  reviewedClick: z.strictObject({
    locator: z.string().check(z.trim(), z.minLength(1), z.describe('The button that sends the form, as a locator.')),
    field: z.optional(z.strictObject({
      locator: z.string().check(z.trim(), z.minLength(1), z.describe('One field you filled in that form, as a locator.')),
      value: z.string().check(z.describe('The value that field has now.')),
    })),
  }),
}));

/** The Browser's observed form, carried intact by the approval and compared when it sends. */
export const BrowserExactReviewedClickPayloadV1Schema = lazyZodSchema(() => z.strictObject({
  reviewedClick: z.looseObject({
    locator: z.string().check(z.trim(), z.minLength(1)),
    form: BrowserReviewedFormV1Schema,
    formReviewId: z.string().check(z.trim(), z.minLength(1)),
  }),
}));

export function voiceBrowserLocatorSchema() {
  // Built per field: a shared instance would reach the model as an unresolved reference.
  // CSS has no selector for text. Refused here, before anybody is asked about a step that can only miss.
  const quotesText = /:(?!lang\()[\w-]+\(\s*["']/u;
  return z.string().check(z.trim(), z.minLength(1),
    z.refine(value => {
      const parsed = parseLocator(value);
      return parsed.strategy !== 'css' || !quotesText.test(parsed.selector.replace(/\[[^\]]*\]/gu, ''));
    }, actionInputRefinementMessage('A CSS selector cannot match text. Name the element as role=link[name="New request"] with the role and name a page read returned, or as text=New request.')),
    z.describe('One element on the page: role=textbox[name="Name"] or role=button[name="Send"] with the role and name a page read returned, text=Send, or the `selector` from that read. A click or tap needs exactly one visible match.'));
}

const voicePayloadSchemas = lazyDefinition(() => {
  const locator = voiceBrowserLocatorSchema;
  const point = () => ({ x: z.number(), y: z.number() });
  const modifiers = () => z.optional(z.array(z.enum(['alt', 'control', 'meta', 'shift'])));
  const press = () => ({ button: z.optional(z.enum(['left', 'right', 'middle'])),
    clickCount: z.optional(z.union([z.literal(1), z.literal(2)])), modifiers: modifiers() });
  const empty = () => z.strictObject({});
  return {
    getStatus: empty(),
    snapshot: empty(),
    semanticSnapshot: empty(),
    getInteractionState: empty(),
    cancelActive: empty(),
    queryElements: z.strictObject({ locator: locator() }),
    waitFor: z.strictObject({ locator: locator(), condition: z.optional(browserWaitConditionSchema) }),
    check: BrowserCheckPayloadV1Schema,
    focus: z.strictObject({ locator: locator() }),
    navigate: z.strictObject({ url: BrowserHttpUrlV1Schema }),
    click: BrowserReviewedClickPayloadV1Schema,
    tap: z.union([z.strictObject({ locator: locator(), ...press() }), z.strictObject({ ...point(), ...press() })]),
    hover: z.union([z.strictObject({ locator: locator() }), z.strictObject(point())]),
    type: z.strictObject({ text: z.string(), locator: z.optional(locator()) }),
    press: z.strictObject({ key: z.string().check(z.minLength(1), z.describe('A key name such as Enter, Tab, Escape or a.')),
      modifiers: modifiers(), locator: z.optional(locator()) }),
    scroll: z.strictObject({ deltaY: z.number().check(z.describe('Pixels; positive scrolls down.')),
      deltaX: z.optional(z.number()), locator: z.optional(locator()), x: z.optional(z.number()), y: z.optional(z.number()) }),
    select: z.strictObject({ locator: locator(), value: z.string() }),
    setValue: z.strictObject({ locator: locator(), value: z.string() }),
    drag: z.strictObject({ from: z.union([locator(), z.strictObject(point())]), to: z.union([locator(), z.strictObject(point())]) }),
  } satisfies Partial<Record<BrowserAutomationActionKindV1 | 'cancelActive', z.ZodMiniType>>;
});

/**
 * What Voice supplies for one page Action, in the fields the page driver reads. The mounted share supplies the
 * address and requester. A call may leave out the deadline: it bounds only waiting for a page element, and ten
 * seconds is about as long as a person on a call sits through silence.
 */
export type VoiceBrowserAutomationOperandsV1 = Readonly<{ payload: Readonly<Record<string, unknown>>; timeoutMs?: number }>;
export function voiceBrowserAutomationOperandsV1Schema(kind: keyof typeof voicePayloadSchemas) {
  const payload: z.ZodMiniType = voicePayloadSchemas[kind];
  const timeoutMs = z.optional(z.number().check(z.int(), z.positive(),
    z.describe('How long to wait for the page, in milliseconds.')));
  return z.strictObject({
    payload: z.safeParse(payload, {}).success ? z._default(z.optional(payload), {}) : payload,
    timeoutMs: kind === 'check' ? timeoutMs : z._default(timeoutMs, 10_000),
  });
}

export const BrowserAutomationActionStatusV1Schema = lazyZodSchema(() => z.enum([
  'succeeded',
  'failed',
  'interrupted',
  'canceled',
  'timed_out',
  'stale',
  'policy_denied',
  'unsupported',
]));
export type BrowserAutomationActionStatusV1 = z.infer<typeof BrowserAutomationActionStatusV1Schema>;

/**
 * Managed Chromium dismisses page dialogs by default. An approved Action may answer one matching
 * kind/message via dialogResponse. Observations are untrusted page content and pass through the
 * existing result/timeline redactor; prompt defaults and submitted answers are never reported.
 * Responses share the containing Action's deadline; no pending-dialog registry is needed.
 */
const ObservedJavaScriptDialogKindSchema = lazyZodSchema(() => z.enum([
  ...BrowserAutomationJavaScriptDialogKindV1Schema.options, 'beforeunload', 'unknown',
]));

export const BrowserAutomationJavaScriptDialogSummaryV1Schema = lazyZodSchema(() => z.strictObject({
    count: z.number().check(z.int(), z.positive()),
    kinds: z.array(ObservedJavaScriptDialogKindSchema).check(z.minLength(1), z.maxLength(ObservedJavaScriptDialogKindSchema.options.length)),
    handling: z.enum(['dismissed', 'accepted', 'mixed']),
    dialogs: z.optional(z.array(z.strictObject({
      kind: ObservedJavaScriptDialogKindSchema,
      message: z.string(),
      handling: z.enum(['dismissed', 'accepted']),
    }))),
  }));
export type BrowserAutomationJavaScriptDialogSummaryV1 = z.infer<
  typeof BrowserAutomationJavaScriptDialogSummaryV1Schema
>;

export { BrowserReviewedFormV1Schema, serializeBrowserReviewedFormV1, type BrowserReviewedFormV1 } from './reviewedForm.js';

/** Explicitly approved content reads; never copied into timeline/diagnostic summaries. */
export const BrowserInteractionResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('clipboard'), text: z.string() }),
  z.strictObject({
    kind: z.literal('download'),
    downloadId: BrowserDownloadInputEventV1Schema.shape.downloadId,
    name: z.string(),
    offset: BrowserDownloadInputEventV1Schema.shape.offset,
    dataBase64: BrowserUploadFileV1Schema.shape.dataBase64,
    eof: z.boolean(),
  }),
  /** `locator` names what sends the form, when a tap or a key was stopped before it (`payload.reviewForm`). */
  z.strictObject({ kind: z.literal('form'), form: BrowserReviewedFormV1Schema, locator: z.optional(z.string()) }),
  z.strictObject({
    kind: z.literal('submission'),
    /** What the page showed after a reviewed click: the form gone or emptied, a form error, or neither. */
    outcome: z.enum(['accepted', 'refused', 'unconfirmed']),
    messages: z.array(z.string()),
  }),
]));
export type BrowserInteractionResultV1 = z.infer<typeof BrowserInteractionResultV1Schema>;

export const BrowserAutomationActionResultV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    automationRequestId: IdSchema,
    status: BrowserAutomationActionStatusV1Schema,
    durationMs: NonNegativeIntSchema,
    adapterKind: BrowserSemanticAdapterKindV1Schema,
    fidelity: BrowserAutomationFidelityV1Schema,
    trustedInput: z.boolean(),
    navigationGenerationBefore: NonNegativeIntSchema,
    navigationGenerationAfter: NonNegativeIntSchema,
    controlEpochBefore: NonNegativeIntSchema,
    controlEpochAfter: NonNegativeIntSchema,
    errorCode: z.optional(BrowserAutomationErrorCodeV1Schema),
    diagnostics: z._default(z.optional(TimelineDetailsSchema), {}),
    resultSummary: z._default(z.optional(TimelineDetailsSchema), {}),
    interactionResult: z.optional(BrowserInteractionResultV1Schema),
    check: z.optional(BrowserCheckOutcomeV1Schema),
  }));
export type BrowserAutomationActionResultV1 = z.infer<typeof BrowserAutomationActionResultV1Schema>;

/** An issued effect lost its acknowledgement; engine result metadata is not known. */
export const BrowserAutomationInterruptedResultV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  status: z.literal('interrupted'),
  completion: z.literal('unknown'),
  automationRequestId: z.optional(IdSchema),
}));

/**
 * Canceling is a command over the active automation set, not a result for one
 * request. Caller provenance remains host-stamped at the action admission
 * boundary, so this contract carries only the target browser view.
 */
export const BrowserAutomationCancelActiveInputV1Schema = lazyZodSchema(() => z.strictObject({
  browserSessionId: IdSchema,
  viewId: IdSchema,
}));
export type BrowserAutomationCancelActiveInputV1 = z.infer<
  typeof BrowserAutomationCancelActiveInputV1Schema
>;

export const BrowserAutomationCancelActiveResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('outcome', [
  z.strictObject({
    v: z.literal(1),
    outcome: z.literal('canceled'),
    canceledCount: z.number().check(z.int(), z.positive()),
    // Cancel acknowledgement reports drain certainty, never rollback of dispatched effects.
    completion: z._default(z.enum(['stopped', 'uncertain']), 'uncertain'),
  }),
  z.strictObject({
    v: z.literal(1),
    outcome: z.literal('no_active'),
    canceledCount: z.literal(0),
  }),
  z.strictObject({
    v: z.literal(1),
    outcome: z.literal('owner_mismatch'),
    canceledCount: z.literal(0),
  }),
]));
export type BrowserAutomationCancelActiveResultV1 = z.infer<
  typeof BrowserAutomationCancelActiveResultV1Schema
>;

export const BrowserAutomationTimelineEntryV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    timelineEntryId: IdSchema,
    automationRequestId: IdSchema,
    browserSessionId: IdSchema,
    viewId: IdSchema,
    actionKind: BrowserAutomationActionKindV1Schema,
    requesterKind: BrowserAutomationRequesterKindV1Schema,
    status: BrowserAutomationActionStatusV1Schema,
    adapterKind: BrowserSemanticAdapterKindV1Schema,
    fidelity: BrowserAutomationFidelityV1Schema,
    trustedInput: z.boolean(),
    queuedAtMs: NonNegativeIntSchema,
    startedAtMs: z.optional(NonNegativeIntSchema),
    finishedAtMs: z.optional(NonNegativeIntSchema),
    durationMs: z.optional(NonNegativeIntSchema),
    navigationGenerationBefore: NonNegativeIntSchema,
    navigationGenerationAfter: NonNegativeIntSchema,
    controlEpochBefore: NonNegativeIntSchema,
    controlEpochAfter: NonNegativeIntSchema,
    targetSummary: z._default(z.optional(TimelineDetailsSchema), {}),
    resultSummary: z._default(z.optional(TimelineDetailsSchema), {}),
    reasonCode: z.optional(BrowserAutomationErrorCodeV1Schema),
  }));
export type BrowserAutomationTimelineEntryV1 = z.infer<typeof BrowserAutomationTimelineEntryV1Schema>;

export const BrowserAutomationTimelineV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    browserSessionId: IdSchema,
    viewId: IdSchema,
    // When present, retention is reported by the producer, not chosen on the wire.
    maxEntries: z.optional(z.number().check(z.int(), z.positive())),
    entries: z.array(BrowserAutomationTimelineEntryV1Schema),
  }).check(z.superRefine((timeline, context) => {
    if (timeline.maxEntries !== undefined && timeline.entries.length > timeline.maxEntries) {
      context.addIssue({
        code: "custom",
        path: ['entries'],
        message: 'Browser automation timelines must not exceed maxEntries.',
      });
    }
  })));
export type BrowserAutomationTimelineV1 = z.infer<typeof BrowserAutomationTimelineV1Schema>;

/**
 * Who currently drives a browser view, and the epoch that a human takeover bumps.
 *
 * `activeAutomationRequestId` is the single-flight fact: at most one mutating automation action
 * runs per view, and its presence is what `controller: 'agent'` means. There is deliberately no
 * lease here — an action lease existed until 2026-08-23 with no minting path, which made every
 * mutating verb undispatchable. Concurrency is single-flight, consent is the action-approval
 * danger floor, and human takeover is the human-input cancel path.
 */
export const BrowserAutomationControllerStateV1Schema = lazyZodSchema(() => z.strictObject({
    browserSessionId: IdSchema,
    viewId: IdSchema,
    controller: BrowserAutomationControllerKindV1Schema,
    controlEpoch: NonNegativeIntSchema,
    activeAutomationRequestId: z.optional(IdSchema),
    activeActionKind: z.optional(BrowserAutomationActionKindV1Schema),
    activeTarget: z.optional(BrowserActiveTargetV1Schema),
    interruptionSettling: z.optional(z.boolean()),
    uncertain: z.optional(z.boolean()),
    /** Advisory privacy projection; only the source/input owner can release its observation hold. */
    confidentialityHeld: z.optional(z.boolean()),
  }));
export type BrowserAutomationControllerStateV1 = z.infer<typeof BrowserAutomationControllerStateV1Schema>;

export const BrowserAutomationActionCapabilityV1Schema = lazyZodSchema(() => z.strictObject({
    available: z._default(z.optional(z.boolean()), false),
    fidelity: z._default(z.optional(BrowserAutomationFidelityV1Schema), 'unavailable'),
    trustedInput: z._default(z.optional(z.boolean()), false),
    disabledReasons: z._default(z.optional(z.array(z.string().check(z.trim(), z.minLength(1)))), []),
  }));
export type BrowserAutomationActionCapabilityV1 = z.infer<typeof BrowserAutomationActionCapabilityV1Schema>;

const UNAVAILABLE_AUTOMATION_ACTION_CAPABILITY: BrowserAutomationActionCapabilityV1 = {
  available: false,
  fidelity: 'unavailable',
  trustedInput: false,
  disabledReasons: [],
};

export const DEFAULT_BROWSER_AUTOMATION_ACTION_CAPABILITIES = Object.fromEntries(
  BROWSER_AUTOMATION_ADAPTER_CAPABILITY_KINDS_V1.map((kind) => [kind, UNAVAILABLE_AUTOMATION_ACTION_CAPABILITY]),
) as Record<BrowserAutomationAdapterCapabilityKindV1, BrowserAutomationActionCapabilityV1>;

export const BrowserAutomationActionCapabilityMapV1Schema = lazyZodSchema(() => z.strictObject({
    snapshot: z._default(z.optional(BrowserAutomationActionCapabilityV1Schema), UNAVAILABLE_AUTOMATION_ACTION_CAPABILITY),
    semanticSnapshot: z._default(z.optional(BrowserAutomationActionCapabilityV1Schema), UNAVAILABLE_AUTOMATION_ACTION_CAPABILITY),
    locatorQuery: z._default(z.optional(BrowserAutomationActionCapabilityV1Schema), UNAVAILABLE_AUTOMATION_ACTION_CAPABILITY),
    navigate: z._default(z.optional(BrowserAutomationActionCapabilityV1Schema), UNAVAILABLE_AUTOMATION_ACTION_CAPABILITY),
    click: z._default(z.optional(BrowserAutomationActionCapabilityV1Schema), UNAVAILABLE_AUTOMATION_ACTION_CAPABILITY),
    tap: z._default(z.optional(BrowserAutomationActionCapabilityV1Schema), UNAVAILABLE_AUTOMATION_ACTION_CAPABILITY),
    type: z._default(z.optional(BrowserAutomationActionCapabilityV1Schema), UNAVAILABLE_AUTOMATION_ACTION_CAPABILITY),
    press: z._default(z.optional(BrowserAutomationActionCapabilityV1Schema), UNAVAILABLE_AUTOMATION_ACTION_CAPABILITY),
    scroll: z._default(z.optional(BrowserAutomationActionCapabilityV1Schema), UNAVAILABLE_AUTOMATION_ACTION_CAPABILITY),
    hover: z._default(z.optional(BrowserAutomationActionCapabilityV1Schema), UNAVAILABLE_AUTOMATION_ACTION_CAPABILITY),
    upload: z._default(z.optional(BrowserAutomationActionCapabilityV1Schema), UNAVAILABLE_AUTOMATION_ACTION_CAPABILITY),
    drag: z._default(z.optional(BrowserAutomationActionCapabilityV1Schema), UNAVAILABLE_AUTOMATION_ACTION_CAPABILITY),
    waitFor: z._default(z.optional(BrowserAutomationActionCapabilityV1Schema), UNAVAILABLE_AUTOMATION_ACTION_CAPABILITY),
    check: z._default(z.optional(BrowserAutomationActionCapabilityV1Schema), UNAVAILABLE_AUTOMATION_ACTION_CAPABILITY),
    evaluate: z._default(z.optional(BrowserAutomationActionCapabilityV1Schema), UNAVAILABLE_AUTOMATION_ACTION_CAPABILITY),
    elementPicker: z._default(z.optional(BrowserAutomationActionCapabilityV1Schema), UNAVAILABLE_AUTOMATION_ACTION_CAPABILITY),
    screenshotReference: z._default(z.optional(BrowserAutomationActionCapabilityV1Schema), UNAVAILABLE_AUTOMATION_ACTION_CAPABILITY),
    recording: z._default(z.optional(BrowserAutomationActionCapabilityV1Schema), UNAVAILABLE_AUTOMATION_ACTION_CAPABILITY),
    trustedInput: z._default(z.optional(BrowserAutomationActionCapabilityV1Schema), UNAVAILABLE_AUTOMATION_ACTION_CAPABILITY),
    crossOriginFrameAccess: z._default(z.optional(BrowserAutomationActionCapabilityV1Schema), UNAVAILABLE_AUTOMATION_ACTION_CAPABILITY),
  }));
export type BrowserAutomationActionCapabilityMapV1 = z.infer<
  typeof BrowserAutomationActionCapabilityMapV1Schema
>;

export const BrowserInjectedRuntimeModuleV1Schema = lazyZodSchema(() => z.enum([
  'diagnostics',
  'automation',
  'picker',
  'annotations',
]));
export type BrowserInjectedRuntimeModuleV1 = z.infer<typeof BrowserInjectedRuntimeModuleV1Schema>;

export const BrowserInjectedRuntimeCommandMessageV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    kind: z.literal('browser.injectedRuntime.command'),
    runtimeId: IdSchema,
    collectorId: IdSchema,
    nonce: IdSchema,
    browserSessionId: IdSchema,
    viewId: IdSchema,
    navigationGeneration: NonNegativeIntSchema,
    frameId: z.optional(IdSchema),
    commandId: IdSchema,
    capabilityVersion: z.string().check(z.trim(), z.minLength(1)),
    module: BrowserInjectedRuntimeModuleV1Schema,
    commandName: z.string().check(z.trim(), z.minLength(1)),
    payload: z._default(z.optional(z.record(z.string(), z.unknown())), {}),
  }));
export type BrowserInjectedRuntimeCommandMessageV1 = z.infer<
  typeof BrowserInjectedRuntimeCommandMessageV1Schema
>;

export const BrowserInjectedRuntimeResultMessageV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    kind: z.literal('browser.injectedRuntime.result'),
    phase: z.optional(z.enum(['target', 'complete'])),
    activeTarget: z.optional(BrowserActiveTargetV1Schema),
    runtimeId: IdSchema,
    collectorId: IdSchema,
    nonce: IdSchema,
    browserSessionId: IdSchema,
    viewId: IdSchema,
    navigationGeneration: NonNegativeIntSchema,
    frameId: z.optional(IdSchema),
    commandId: IdSchema,
    capabilityVersion: z.string().check(z.trim(), z.minLength(1)),
    module: BrowserInjectedRuntimeModuleV1Schema,
    ok: z.boolean(),
    fidelity: z.literal('injectedPage'),
    trusted: z.literal(false),
    stale: z._default(z.optional(z.boolean()), false),
    durationMs: NonNegativeIntSchema,
    errorCode: z.optional(BrowserAutomationErrorCodeV1Schema),
    data: z._default(z.optional(TimelineDetailsSchema), {}),
  }));
export type BrowserInjectedRuntimeResultMessageV1 = z.infer<
  typeof BrowserInjectedRuntimeResultMessageV1Schema
>;
