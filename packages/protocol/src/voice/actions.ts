import { VOICE_SPAWN_NAMED_MODEL_GUIDANCE } from '../actions/actionInputVoiceGuidance.js';
import { loadActionSpecsModuleFromNodeSync } from '../actions/lazyActionSpecValue.js';
import { z } from '../zodRuntimePolicy.js';
import type { ActionSpec } from '../actions/specs/definition.js';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1, type ActionId } from '../actions/actionIds.js';
import { readNonEmptyString, readRecord } from '../inputs/inputRecords.js';
import { withoutClientActionInput } from '../actions/clientActionInput.js';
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

type VoiceActionInputFailure = ReturnType<typeof actionInputValidationFailure>;

function readVoiceSendRecipient(input: unknown) {
  const { sessionTitle, serverId, sessionId } = readRecord(input);
  return {
    sessionTitle: sessionTitle === null ? null : readNonEmptyString(sessionTitle),
    serverId: readNonEmptyString(serverId),
    sessionId: readNonEmptyString(sessionId),
  };
}

type VoiceSendRecipient = ReturnType<typeof readVoiceSendRecipient>;

function recipientMismatch(first: VoiceSendRecipient, repair: VoiceSendRecipient) {
  if (first.sessionTitle === undefined
    ? typeof repair.sessionTitle !== 'string'
    : first.sessionTitle !== repair.sessionTitle) return 'sessionTitle';
  if (first.serverId !== repair.serverId) return 'serverId';
  if (first.sessionId !== repair.sessionId) return 'sessionId';
}

/** Keep the recipient of a malformed send until its repair is admitted or the person speaks again. */
export function createVoiceSendRecipientRepair() {
  let refused: VoiceSendRecipient | undefined;
  return {
    recordRefusal(input: unknown) {
      refused ??= readVoiceSendRecipient(input);
    },
    admit(inputs: readonly unknown[]): VoiceActionInputFailure | undefined {
      if (!refused) return;
      let firstMismatch: ReturnType<typeof recipientMismatch>;
      for (const input of inputs) {
        const mismatch = recipientMismatch(refused, readVoiceSendRecipient(input));
        if (mismatch === undefined) {
          refused = undefined;
          return;
        }
        firstMismatch ??= mismatch;
      }
      if (!firstMismatch) return;
      return actionInputIssueFailure({
        code: 'custom',
        path: [firstMismatch],
        message: refused.sessionTitle === undefined
          ? "The refused call didn't say which Session. Use the name the person said; if they meant the open Session or you aren't sure, ask them."
          : 'Keep the recipient of the refused call. To message another Session, ask the person first.',
      });
    },
    complete() {
      refused = undefined;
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

function isDecodedSessionSend(entry: VoiceActionDecodeResult): entry is DecodedVoiceAction & {
  actionId: typeof SESSION_MESSAGE_SEND_ACTION_ID_V1;
} {
  return 'actionId' in entry && entry.actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1;
}

function decodeWithVoiceActionRoute(
  rawAction: unknown,
  resolveRoute: (name: string, input: unknown) => ReturnType<typeof resolveVoiceActionRouteWith>,
  sendRepair?: VoiceSendRecipientRepair,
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
    if (actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1) sendRepair?.recordRefusal(candidate);
    return actionInputValidationFailure(parsed.error);
  }
  const input = parsed.data;
  const action = route.wrapped || !route.toolName
    ? { t: VOICE_ACTION_EXECUTE_TOOL_NAME, args: { actionId, input } }
    : { t: route.toolName, args: input };
  return { actionId, input, action };
}

/** Validate a whole provider answer before admitting a recipient repair and its sibling sends. */
export function decodeVoiceActionRequests(
  rawActions: readonly unknown[],
  transport: VoiceActionTransport = 'mounted_client',
  sendRepair?: VoiceSendRecipientRepair,
): readonly VoiceActionDecodeResult[] {
  const parsed = rawActions.map(raw => decodeWithVoiceActionRoute(
    raw, (name, input) => resolveVoiceActionRoute(name, input, transport), sendRepair,
  ));
  if (!sendRepair || parsed.some(entry => 'ok' in entry)) return parsed;
  const refusal = sendRepair.admit(parsed.filter(isDecodedSessionSend).map(entry => entry.input));
  return refusal ? parsed.map(entry => isDecodedSessionSend(entry) ? refusal : entry) : parsed;
}

// This pre-execution refusal belongs here: no executable Action exists for the
// client tool-result presenter. Validator diagnostics never become speech.
const INVALID_VOICE_ACTION_MESSAGE = "I couldn't run that action because its request was invalid. Please try again.";

/** Decode structured requests at the existing Voice Action boundary, independent of transport. */
export function decodeVoiceAssistantActions(
  rawActions: readonly unknown[],
  assistantText = '',
  priorFailure?: VoiceActionInputFailure,
  transport?: VoiceActionTransport,
  sendRepair?: VoiceSendRecipientRepair,
): Readonly<{ assistantText: string; actions: VoiceAssistantAction[] }> & (
  Readonly<{ invalidActionBlock: true; failure: VoiceActionInputFailure; callFailures: readonly (VoiceActionInputFailure | null)[] }>
  | Readonly<{ invalidActionBlock?: never; failure?: never }>
) {
  const parsed = decodeVoiceActionRequests(rawActions, transport, sendRepair);
  const actions = parsed.flatMap(entry => 'ok' in entry ? [] : [entry.action]);
  const failure = parsed.find((entry): entry is VoiceActionInputFailure => 'ok' in entry)
    ?? (actions.length === 0 ? priorFailure : undefined);
  // Preserve the existing all-or-nothing request decoding.
  if (failure) {
    return {
      assistantText: INVALID_VOICE_ACTION_MESSAGE,
      actions: [],
      invalidActionBlock: true,
      failure,
      callFailures: parsed.map(entry => 'ok' in entry ? entry : null),
    };
  }
  return { assistantText: assistantText.trim(), actions };
}
