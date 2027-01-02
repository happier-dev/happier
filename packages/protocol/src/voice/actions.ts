import { VOICE_SPAWN_NAMED_MODEL_GUIDANCE, voiceSendAskWhichSession } from '../actions/actionInputVoiceGuidance.js';
import { loadActionSpecsModuleFromNodeSync } from '../actions/lazyActionSpecValue.js';
import { z } from '../zodRuntimePolicy.js';
import type { ActionSpec } from '../actions/specs/definition.js';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1, type ActionId } from '../actions/actionIds.js';
import { readNonEmptyString, readRecord } from '../inputs/inputRecords.js';
import { withoutClientActionInput } from '../actions/clientActionInput.js';
import { VoiceHeldItemV1Schema, type VoiceHeldItemV1 } from '../actions/specs/session/messages.js';
import { pluginJsonValuesEqual } from '../plugins/contributions/jsonSchemaValues.js';
import { hasSessionInputContentV1 } from '../sessions/messages/sessionInputAuthoringV1.js';
import type { VoiceActionTransport } from '../actions/actionSpecs.js';

type VoiceActionSpecsSyncModule = Readonly<{
  projectVoiceActionToolParameters: typeof import('../actions/actionSpecs.js').projectVoiceActionToolParameters;
  listVoiceActionBlockSpecs: (transport: VoiceActionTransport) => readonly ActionSpec[];
  findVoiceExecutionActionSpec: (id: string, transport: VoiceActionTransport) => ActionSpec | undefined;
  findVoiceExecutionActionSpecByName: (name: string, transport: VoiceActionTransport) => ActionSpec | undefined;
}>;
let cachedVoiceActionSpecsModule: VoiceActionSpecsSyncModule | undefined;

function loadVoiceActionSpecsSync(): VoiceActionSpecsSyncModule {
  if (cachedVoiceActionSpecsModule) return cachedVoiceActionSpecsModule;
  const fromNode = loadActionSpecsModuleFromNodeSync<VoiceActionSpecsSyncModule>();
  if (fromNode) {
    cachedVoiceActionSpecsModule = fromNode;
    return cachedVoiceActionSpecsModule;
  }
  if (typeof require === 'function') {
    // Metro binds a literal require to its module ID while keeping the catalog lazy.
    cachedVoiceActionSpecsModule = require('../actions/actionSpecs.js') as VoiceActionSpecsSyncModule;
    return cachedVoiceActionSpecsModule;
  }
  throw new Error('Voice ActionSpec catalog cannot be loaded synchronously in this runtime');
}
import { zodSchemaToJsonSchemaObject } from '../actions/actionInputJsonSchema.js';
import { describeActionForVoiceTool, getVoiceActionToolName } from '../actions/actionVoiceToolSummary.js';
import { PluginJsonValueV2Schema } from '../plugins/contributions/jsonSchema.js';
import { actionInputIssueFailure, actionInputValidationFailure } from '../actions/executor/actionInputValidation.js';

export { getVoiceActionToolName };

type VoiceActionInputFailure = ReturnType<typeof actionInputValidationFailure> & Readonly<{
  details?: Readonly<{ nextStep?: typeof voiceSendAskWhichSession | typeof INVALID_VOICE_ACTION_MESSAGE }>;
}>;

function readVoiceSendRecipient(input: unknown) {
  const { sessionTitle, serverId, sessionId } = readRecord(input);
  return {
    sessionTitle: sessionTitle === null ? null : readNonEmptyString(sessionTitle),
    serverId: readNonEmptyString(serverId),
    sessionId: readNonEmptyString(sessionId),
  };
}

type VoiceSendRecipient = ReturnType<typeof readVoiceSendRecipient>;

type VoiceSendContent = Readonly<{ message?: string; heldItem?: VoiceHeldItemV1 | null }>;
type VoiceSendTarget = Readonly<{ recipient: VoiceSendRecipient; content: VoiceSendContent }>;
type VoiceSendAttempt = VoiceSendTarget & Readonly<{ index: number; failure?: VoiceActionInputFailure }>;
type HeldVoiceSend = VoiceSendTarget & Readonly<{ issueCount?: number; corrected?: boolean }>;

function readVoiceSendTarget(input: unknown, failure?: VoiceActionInputFailure): VoiceSendTarget {
  const recipient = readVoiceSendRecipient(input);
  const { message, heldItem } = readRecord(input);
  return {
    recipient,
    content: {
      message: typeof message === 'string' && (!failure || hasSessionInputContentV1({ text: message, attachmentCount: 0 }))
        ? message : undefined,
      // Only a valid call establishes that no held item was intended.
      heldItem: heldItem === undefined ? (failure ? undefined : null) : VoiceHeldItemV1Schema.safeParse(heldItem).data,
    },
  };
}

function matchesHeldContent(held: VoiceSendContent, attempt: VoiceSendContent, exact: boolean) {
  if (exact && (held.message === undefined || held.heldItem === undefined)) return false;
  return pluginJsonValuesEqual({
    message: held.message ?? null,
    heldItem: held.heldItem ?? null,
  }, {
    message: held.message === undefined ? null : attempt.message,
    heldItem: held.heldItem === undefined ? null : attempt.heldItem,
  });
}

function recipientMismatch(first: VoiceSendRecipient, repair: VoiceSendRecipient) {
  if (first.sessionTitle !== repair.sessionTitle) return 'sessionTitle';
  if (first.serverId !== repair.serverId) return 'serverId';
  if (first.sessionId !== repair.sessionId) return 'sessionId';
}

function canNameMissingRecipient(first: VoiceSendRecipient, repair: VoiceSendRecipient) {
  return first.sessionTitle === undefined && typeof repair.sessionTitle === 'string'
    && recipientMismatch({ ...first, sessionTitle: repair.sessionTitle }, repair) === undefined;
}

function finishVoiceSendRepair(
  failure: VoiceActionInputFailure,
  nextStep: NonNullable<VoiceActionInputFailure['details']>['nextStep'],
): VoiceActionInputFailure {
  return failure.details ? { ...failure, details: { ...failure.details, nextStep } } : failure;
}

/** Keep all sends in a refused batch until each is admitted or the person speaks again. */
export function createVoiceSendRecipientRepair() {
  let held: HeldVoiceSend[] = [];
  let refusedChangedSend = false;
  return {
    admit(attempts: readonly VoiceSendAttempt[], batchFailed: boolean):
      Readonly<{ index?: number; failure: VoiceActionInputFailure }> | undefined {
      if (!attempts.length) return;
      const remaining = [...held];
      const take = (matches: (entry: HeldVoiceSend) => boolean) => {
        const index = remaining.findIndex(matches);
        return index === -1 ? undefined : remaining.splice(index, 1)[0];
      };
      const paired: (HeldVoiceSend | undefined)[] = [];
      const pair = (matchesRecipient: (first: VoiceSendRecipient, repair: VoiceSendRecipient) => boolean, exact: boolean) => {
        for (const [index, { recipient, content }] of attempts.entries()) {
          if (remaining.length === 0) return;
          if (paired[index]) continue;
          // A loose match cannot borrow a complete send that still lacks its own retry.
          if (!exact && remaining.some(entry => matchesHeldContent(entry.content, content, true))) continue;
          paired[index] = take(entry => matchesRecipient(entry.recipient, recipient) && matchesHeldContent(entry.content, content, exact));
        }
      };
      const sameRecipient = (first: VoiceSendRecipient, repair: VoiceSendRecipient) => recipientMismatch(first, repair) === undefined;
      // Reserve complete sends across the answer before binding any corrections.
      pair(sameRecipient, true);
      pair(canNameMissingRecipient, true);
      pair(sameRecipient, false);
      pair(canNameMissingRecipient, false);

      const unpaired = attempts.find((_, index) => !paired[index]);
      const changed = remaining.length > 0 && unpaired !== undefined;
      if (!batchFailed && !changed) {
        held = remaining;
        if (held.length === 0) refusedChangedSend = false;
        return;
      }

      let stalled: { index: number; failure: VoiceActionInputFailure } | undefined;
      let firstRefusalOrCorrection = false;
      held = remaining.concat(attempts.flatMap(({ index, recipient, content, failure }, position) => {
        const previous = paired[position];
        if (changed && !previous) return [];
        const issueCount = failure ? failure.details?.issues.length ?? 0 : previous?.issueCount;
        if (failure) {
          if (previous?.issueCount === undefined) firstRefusalOrCorrection = true;
          else if (issueCount !== undefined && issueCount >= previous.issueCount) {
            stalled ??= { index, failure: finishVoiceSendRepair(failure,
              recipient.sessionTitle === undefined ? voiceSendAskWhichSession : INVALID_VOICE_ACTION_MESSAGE) };
          }
        }
        // Finishing a sibling's repair earns one continuation while the batch is still withheld.
        const correctedNow = !failure && previous?.issueCount !== undefined && !previous.corrected;
        if (correctedNow) firstRefusalOrCorrection = true;
        return [{
          recipient,
          content: {
            message: previous?.content.message ?? content.message,
            heldItem: previous?.content.heldItem === undefined ? content.heldItem : previous.content.heldItem,
          },
          issueCount,
          corrected: previous?.corrected || correctedNow,
        }];
      }));
      if (changed) {
        const original = remaining.find(entry => sameRecipient(entry.recipient, unpaired.recipient)
          || canNameMissingRecipient(entry.recipient, unpaired.recipient))
          ?? remaining.find(entry => entry.recipient.sessionTitle === undefined) ?? remaining[0];
        const mismatch = canNameMissingRecipient(original.recipient, unpaired.recipient)
          ? undefined : recipientMismatch(original.recipient, unpaired.recipient);
        const missing = original.recipient.sessionTitle === undefined && mismatch !== undefined;
        const failure = actionInputIssueFailure(...remaining.map(({ recipient, content: { message, heldItem } }) => {
          const fields = message === undefined ? 'heldItem' : heldItem === undefined ? 'message' : 'message and heldItem';
          const repeat = message !== undefined || heldItem !== undefined
            ? `repeat the first valid ${fields} you gave for it unchanged.` : undefined;
          return {
            code: 'custom',
            path: [mismatch ?? 'message'],
            message: recipient.sessionTitle === undefined
              ? "The refused call didn't say which Session. Use the name the person said; if they meant the open Session or you aren't sure, ask them."
                + (repeat ? ` When you name the Session, ${repeat}` : '')
              : repeat
                ? `For ${JSON.stringify(recipient)}, ${repeat}`
                : 'Keep the recipient of the refused call. To message another Session, ask the person first.',
          };
        }));
        const stop = missing || refusedChangedSend;
        refusedChangedSend = true;
        return { failure: stop ? finishVoiceSendRepair(failure,
          mismatch === undefined ? INVALID_VOICE_ACTION_MESSAGE : voiceSendAskWhichSession) : failure };
      }
      return firstRefusalOrCorrection ? undefined : stalled;
    },
    complete() {
      held = [];
      refusedChangedSend = false;
    },
  };
}

export type VoiceSendRecipientRepair = ReturnType<typeof createVoiceSendRecipientRepair>;

export const VOICE_ACTION_FUNCTION_NAME = 'happier_voice_action' as const;
/** Generic built-in Action carrier. Contributed Actions keep action.invoke. */
export const VOICE_ACTION_EXECUTE_TOOL_NAME = 'action_execute' as const;
export const VoiceActionExecuteInputSchema = z.strictObject({
  actionId: z.string().check(z.trim(), z.minLength(1)),
  input: z.optional(z.unknown()),
});

export type VoiceAssistantAction = Readonly<{
  t: string;
  args: unknown;
}>;

type VoiceActionSchemaEntry = Readonly<{
  toolName: string;
  inputSchema: z.ZodMiniType;
}>;

function unwrapVoiceActionSchema(schema: z.core.$ZodType): z.core.$ZodType {
  let current = schema;

  for (;;) {
    if (current instanceof z.ZodMiniOptional) {
      current = current._zod.def.innerType;
      continue;
    }
    if (current instanceof z.ZodMiniDefault) {
      current = current._zod.def.innerType;
      continue;
    }
    if (current instanceof z.ZodMiniNullable) {
      current = current._zod.def.innerType;
      continue;
    }
    if (current instanceof z.ZodMiniPipe) {
      current = current._zod.def.in;
      continue;
    }
    break;
  }

  return current;
}

function listVoiceActionSchemaEntries(): VoiceActionSchemaEntry[] {
  return loadVoiceActionSpecsSync().listVoiceActionBlockSpecs('mounted_client').flatMap((spec) => {
    const toolName = spec.bindings?.voiceClientToolName;
    if (!toolName) return [];
    return [{ toolName, inputSchema: readVoiceActionInputSchema(spec) }];
  });
}

function buildVoiceAssistantActionSchema(): z.ZodMiniType<VoiceAssistantAction> {
  const wrapped = z.object({
    t: z.literal(VOICE_ACTION_EXECUTE_TOOL_NAME),
    args: VoiceActionExecuteInputSchema.check(z.refine(args => {
      const route = resolveVoiceActionRoute(VOICE_ACTION_EXECUTE_TOOL_NAME, args);
      return route.ok && readVoiceActionInputSchema(route.spec).safeParse(route.input).success;
    })),
  });
  const named = listVoiceActionSchemaEntries().map(({ toolName, inputSchema }) =>
    z.object({ t: z.literal(toolName), args: inputSchema }));
  return z.discriminatedUnion('t', [wrapped, ...named]) as z.ZodMiniType<VoiceAssistantAction>;
}

let memoizedVoiceAssistantActionSchema: z.ZodMiniType<VoiceAssistantAction> | undefined;
function getVoiceAssistantActionSchema(): z.ZodMiniType<VoiceAssistantAction> {
  if (!memoizedVoiceAssistantActionSchema) {
    memoizedVoiceAssistantActionSchema = buildVoiceAssistantActionSchema();
  }
  return memoizedVoiceAssistantActionSchema;
}

export const VoiceAssistantActionSchema: z.ZodMiniType<VoiceAssistantAction> = z.lazy(() => getVoiceAssistantActionSchema());

let voiceActionFunctionTool: ReturnType<typeof buildVoiceActionFunctionTool> | undefined;
function buildVoiceActionFunctionTool() {
  return {
    name: VOICE_ACTION_FUNCTION_NAME,
    description: `Execute one Happier Voice Action and wait for its settled result. For spawnSession, put spokenModelName in args on both the first call and a label retry. ${VOICE_SPAWN_NAMED_MODEL_GUIDANCE}`,
    // Advertise transport, not the whole catalog. searchActionSpecs/getActionSpec
    // provide the canonical sectioned schemas on demand; the decoder below
    // still validates args against the selected Action before executing it.
    inputSchema: PluginJsonValueV2Schema.parse(zodSchemaToJsonSchemaObject(z.strictObject({
      t: z.string(),
      args: z.record(z.string(), z.unknown()),
    }))),
  };
}

/** Native transport of the same published Action inputs consumed by the Voice host. */
export function getVoiceActionFunctionTool() {
  return voiceActionFunctionTool ??= buildVoiceActionFunctionTool();
}

function buildVoiceActionFunctionTools() {
  const catalog = loadVoiceActionSpecsSync();
  const named = catalog.listVoiceActionBlockSpecs('mounted_client').flatMap(spec => {
    const name = getVoiceActionToolName(spec);
    if (!name || spec.prompting?.voiceToolSchema !== 'inline') return [];
    return [{
      name,
      description: describeActionForVoiceTool(spec),
      inputSchema: PluginJsonValueV2Schema.parse(catalog.projectVoiceActionToolParameters(spec)),
    }];
  });
  return Object.freeze([getVoiceActionFunctionTool(), ...named]);
}

let voiceActionFunctionTools: ReturnType<typeof buildVoiceActionFunctionTools> | undefined;

export function getVoiceActionFunctionTools() {
  return voiceActionFunctionTools ??= buildVoiceActionFunctionTools();
}

function readVoiceActionInputSchema(spec: ActionSpec): z.ZodMiniType {
  return spec.surfaceBindings?.voice?.inputSchema ?? spec.inputSchema;
}

export function resolveVoiceActionRoute(
  name: string,
  parameters: unknown,
  transport: VoiceActionTransport = 'mounted_client',
) {
  return resolveVoiceActionRouteWith(name, parameters, (identity, wrapped) => {
    const catalog = loadVoiceActionSpecsSync();
    return wrapped
      ? catalog.findVoiceExecutionActionSpec(identity, transport)
      : catalog.findVoiceExecutionActionSpecByName(identity, transport);
  });
}

type FindVoiceActionSpec = (identity: string, wrapped: boolean) => ActionSpec | undefined;

function resolveVoiceActionRouteWith(name: string, parameters: unknown, findSpec: FindVoiceActionSpec) {
  const wrapped = name === VOICE_ACTION_EXECUTE_TOOL_NAME;
  const envelope = wrapped ? VoiceActionExecuteInputSchema.safeParse(parameters) : undefined;
  if (envelope?.success === false) return actionInputValidationFailure(envelope.error);
  const spec = findSpec(envelope?.data.actionId ?? name, wrapped);
  if (!spec) return actionInputIssueFailure({ code: 'unknown_action', path: wrapped ? ['actionId'] : ['t'] });
  const toolName = spec.bindings?.voiceClientToolName;
  const rawInput = envelope ? envelope.data.input : parameters;
  const input = wrapped && (rawInput === undefined || (toolName && rawInput === null)) ? {} : rawInput;
  return { ok: true as const, spec, input, toolName, wrapped };
}

function coerceVoiceActionScalarStrings(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry) => coerceVoiceActionScalarStrings(entry));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, coerceVoiceActionScalarStrings(entry)]),
    );
  }
  if (typeof value !== 'string') return value;

  if (value === 'true') return true;
  if (value === 'false') return false;
  if (value === 'null') return null;
  if (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(value)) {
    const parsedNumber = Number(value);
    if (Number.isFinite(parsedNumber)) return parsedNumber;
  }
  return value;
}

function splitVoiceActionListString(value: string): string[] {
  return value
    .split(/[\n,]/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function coerceVoiceActionValueForSchema(value: unknown, schema: z.core.$ZodType): unknown {
  // Only what the Action refuses is repaired: message text "404" stays text.
  if (z.safeParse(schema, value).success) return value;
  const core = unwrapVoiceActionSchema(schema);

  if (core instanceof z.ZodMiniObject) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return coerceVoiceActionScalarStrings(value);
    }
    const shape = core.shape;
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => {
        const fieldSchema = shape[key];
        return [key, fieldSchema ? coerceVoiceActionValueForSchema(entry, fieldSchema) : coerceVoiceActionScalarStrings(entry)];
      }),
    );
  }

  if (core instanceof z.ZodMiniArray) {
    const elementSchema = core._zod.def.element;
    const items = Array.isArray(value)
      ? value
      : typeof value === 'string'
        ? splitVoiceActionListString(value)
        : null;
    if (!items) return coerceVoiceActionScalarStrings(value);
    return items.map((entry) => coerceVoiceActionValueForSchema(entry, elementSchema));
  }

  if (core instanceof z.ZodMiniUnion || core instanceof z.ZodMiniDiscriminatedUnion) {
    const options = core._zod.def.options;
    for (const option of options) {
      const candidate = coerceVoiceActionValueForSchema(value, option);
      if (z.safeParse(option, candidate).success) return candidate;
    }
  }

  return coerceVoiceActionScalarStrings(value);
}

function readTransportArguments(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value) as unknown; } catch { return value; }
}

export function decodeVoiceActionRequest(
  rawAction: unknown,
  transport: VoiceActionTransport = 'mounted_client',
) {
  return decodeWithVoiceActionRoute(rawAction, (name, input) => resolveVoiceActionRoute(name, input, transport));
}

/** Classify a request against an already selected Voice Action without loading the complete catalog. */
export function decodeVoiceActionRequestForSpec(rawAction: unknown, spec: ActionSpec) {
  return decodeWithVoiceActionRoute(rawAction, (name, input) => resolveVoiceActionRouteWith(
    name,
    input,
    (identity, wrapped) => spec.surfaces.voice
      && (identity === spec.id || (!wrapped && identity === getVoiceActionToolName(spec)))
      ? spec
      : undefined,
  ));
}

type DecodedVoiceAction = Readonly<{ actionId: ActionId; input: unknown; action: VoiceAssistantAction }>;
type VoiceActionDecodeResult = DecodedVoiceAction | VoiceActionInputFailure;

function decodeWithVoiceActionRoute(
  rawAction: unknown,
  resolveRoute: (name: string, input: unknown) => ReturnType<typeof resolveVoiceActionRouteWith>,
  noteSend?: (target: VoiceSendTarget, failure?: VoiceActionInputFailure) => void,
): VoiceActionDecodeResult {
  const name = rawAction && typeof rawAction === 'object' && 't' in rawAction && typeof rawAction.t === 'string'
    ? rawAction.t.trim() : '';
  const rawArgs = rawAction && typeof rawAction === 'object' && 'args' in rawAction ? rawAction.args : undefined;
  // Some providers JSON-encode the argument object within the call envelope.
  const route = resolveRoute(name, readTransportArguments(rawArgs));
  if (!route.ok) return route;
  const inputSchema = readVoiceActionInputSchema(route.spec);
  const requested = route.wrapped && route.toolName ? readTransportArguments(route.input) : route.input;
  // A call acts on the device it runs on; it learns of no other device, so an id here is made up.
  const candidate = route.spec.clientActionDomainInputSchema ? withoutClientActionInput(requested) : requested;
  const direct = inputSchema.safeParse(candidate);
  const parsed = !direct.success && route.toolName
    ? inputSchema.safeParse(coerceVoiceActionValueForSchema(candidate, inputSchema)) : direct;
  const actionId = route.spec.id as ActionId;
  if (!parsed.success) {
    const failure = actionInputValidationFailure(parsed.error);
    if (actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1) noteSend?.(readVoiceSendTarget(candidate, failure), failure);
    return failure;
  }
  const input = parsed.data;
  if (actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1) noteSend?.(readVoiceSendTarget(input));
  const action = route.wrapped || !route.toolName
    ? { t: VOICE_ACTION_EXECUTE_TOOL_NAME, args: { actionId, input } }
    : { t: route.toolName, args: input };
  return { actionId, input, action };
}

/** Validate a whole provider answer before admitting a recipient repair and its sibling sends. */
export function decodeVoiceActionRequests(
  rawActions: readonly unknown[],
  transport?: VoiceActionTransport,
  sendRepair?: VoiceSendRecipientRepair,
): readonly VoiceActionDecodeResult[] {
  return decodeVoiceActionBatch(rawActions, transport, sendRepair).parsed;
}

function decodeVoiceActionBatch(
  rawActions: readonly unknown[],
  transport: VoiceActionTransport = 'mounted_client',
  sendRepair?: VoiceSendRecipientRepair,
): Readonly<{ parsed: readonly VoiceActionDecodeResult[]; refusedSessionSend: boolean }> {
  const sends: VoiceSendAttempt[] = [];
  const parsed = rawActions.map((raw, index) => decodeWithVoiceActionRoute(
    raw, (name, input) => resolveVoiceActionRoute(name, input, transport),
    sendRepair ? (target, failure) => sends.push({ ...target, index, failure }) : undefined,
  ));
  const refusal = sendRepair?.admit(sends, parsed.some(entry => 'ok' in entry));
  if (refusal) {
    if (refusal.index === undefined) {
      for (const { index } of sends) parsed[index] = refusal.failure;
    } else {
      parsed[refusal.index] = refusal.failure;
    }
  }
  return { parsed, refusedSessionSend: refusal !== undefined || sends.some(({ failure }) => failure !== undefined) };
}

// Reuse the Session question from Action input hints.
const VOICE_SEND_RECIPIENT_QUESTION = 'Which session?';

// This pre-execution refusal belongs here: no executable Action exists for the
// client tool-result presenter. Validator diagnostics never become speech.
export const INVALID_VOICE_ACTION_MESSAGE = "I couldn't run that action because its request was invalid. Please try again.";

/** Decode structured requests at the existing Voice Action boundary, independent of transport. */
export function decodeVoiceAssistantActions(
  rawActions: readonly unknown[],
  assistantText = '',
  priorFailure?: VoiceActionInputFailure,
  transport?: VoiceActionTransport,
  sendRepair?: VoiceSendRecipientRepair,
): Readonly<{ assistantText: string; actions: VoiceAssistantAction[] }> & (
  Readonly<{
    invalidActionBlock: true;
    failure: VoiceActionInputFailure;
    callFailures: readonly (VoiceActionInputFailure | null)[];
    stopRepair: boolean;
    refusedSessionSend: boolean;
  }>
  | Readonly<{ invalidActionBlock?: never; failure?: never }>
) {
  const { parsed, refusedSessionSend } = decodeVoiceActionBatch(rawActions, transport, sendRepair);
  const actions = parsed.flatMap(entry => 'ok' in entry ? [] : [entry.action]);
  const failure = parsed.find((entry): entry is VoiceActionInputFailure => 'ok' in entry)
    ?? (actions.length === 0 ? priorFailure : undefined);
  // Preserve the existing all-or-nothing request decoding.
  if (failure) {
    const nextStep = parsed.find((entry): entry is VoiceActionInputFailure => 'ok' in entry && entry.details?.nextStep !== undefined)
      ?.details?.nextStep;
    return {
      assistantText: nextStep === voiceSendAskWhichSession ? VOICE_SEND_RECIPIENT_QUESTION : INVALID_VOICE_ACTION_MESSAGE,
      stopRepair: nextStep !== undefined,
      refusedSessionSend,
      actions: [],
      invalidActionBlock: true,
      failure,
      callFailures: parsed.map(entry => 'ok' in entry ? entry : null),
    };
  }
  return { assistantText: assistantText.trim(), actions };
}
