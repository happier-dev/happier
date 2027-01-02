import type { PublicActionInputById } from '../actions/actionSpecs.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { compilePluginJsonSchema, isValidPluginJsonSchemaValue } from '../plugins/actions/jsonSchemaValidation.js';
import { pluginJsonValuesEqual } from '../plugins/contributions/jsonSchemaValues.js';
import { normalizeStrictJsonValue, type JsonValue } from '../json/strictJsonValue.js';
import { qualifyPluginContributionReferenceV1, type PluginContributionIdentityV1 } from '../plugins/contributionIdentity.js';
import type { PluginInputTypeContributionV1 } from '../plugins/contributions/inputTypes.js';
import { InputOptionSchema, InputOptionsEmptyActionSchema, type InputOption, type InputFieldHint, type InputOptionsEmptyAction } from './inputFields.js';
import type { ActionExecutorDeps, ActionExecutorContext } from '../actions/executor/types.js';
import type { ActionExecuteResult } from '../actions/actionExecutionResult.js';
import { UsageQuerySchema, normalizeUsageQuery } from './usageQuery.js';
import { projectNativeJsonValueForTransport } from '../json/strictJsonValue.js';
import type { HostInputTypeReferenceV1, InputTypeReferenceV1 } from './inputTypes.js';
import { inputTypeOptionsSourceId } from './inputTypes.js';
import { VoiceTrackedSessionAddressV1Schema } from '../sessions/follow/voiceTrackedSessionAddressV1.js';
import { WorkspaceRefV1Schema } from '../workspaces/workspaceRefV1.js';
import { MachineTargetV1Schema } from '../machines/machineAccessV1.js';
import { normalizeAuthoredExecutableParticipantSelectionV1 } from '../discussions/executableParticipants.js';
import { SharedSavedSecretReferenceSelectionV1Schema } from '../account/settings/savedSecretReferenceV1.js';
import { HostedWorkerSecretPinV1Schema } from '../account/settings/savedSecretResourceContentSchemaV1.js';

type AvailableOptionIndex = Readonly<{
  primitives: ReadonlySet<string | number | boolean | null>;
  nonPrimitives: readonly unknown[];
}>;

function buildAvailableOptionIndex(
  options: readonly Pick<InputOption, 'value' | 'disabled'>[],
): AvailableOptionIndex {
  const primitives = new Set<string | number | boolean | null>();
  const nonPrimitives: unknown[] = [];
  for (let i = 0; i < options.length; i += 1) {
    const option = options[i]!;
    if (option.disabled) continue;
    const value = option.value;
    if (value === null || typeof value === 'string' || typeof value === 'boolean') {
      primitives.add(value);
    } else if (typeof value === 'number') {
      primitives.add(value === 0 ? 0 : value);
    } else {
      nonPrimitives.push(value);
    }
  }
  return { primitives, nonPrimitives };
}

function isValueInAvailableOptionIndex(value: unknown, index: AvailableOptionIndex): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return index.primitives.has(value);
  }
  if (typeof value === 'number') {
    return index.primitives.has(value === 0 ? 0 : value);
  }
  return index.nonPrimitives.some(candidate => pluginJsonValuesEqual(candidate, value));
}

function isInputOptionAvailable(value: unknown, options: readonly Pick<InputOption, 'value' | 'disabled'>[]): boolean {
  return options.some(option => !option.disabled && pluginJsonValuesEqual(option.value, value));
}

/** Host schemas do not acquire a plugin occurrence or contributed Resource. */
export function validateHostInputTypeValue(reference: HostInputTypeReferenceV1, value: unknown, options?: readonly InputOption[]): ReturnType<typeof validateInputTypeValue> {
  if (options && !isInputOptionAvailable(value, options)) {
    return { status: 'invalid', reasonCode: 'input_type_option_invalid' };
  }
  if (reference.hostType === 'hostedWorkerSecret') {
    const pinned = HostedWorkerSecretPinV1Schema.safeParse(value);
    return pinned.success ? { status: 'valid', value: pinned.data }
      : { status: 'invalid', reasonCode: 'input_type_value_invalid' };
  }
  if (reference.hostType === 'savedSecretReference') {
    const selected = SharedSavedSecretReferenceSelectionV1Schema.safeParse(value);
    return selected.success ? { status: 'valid', value: selected.data }
      : { status: 'invalid', reasonCode: 'input_type_value_invalid' };
  }
  if (reference.hostType === 'usageQuery') {
    if (reference.field) {
      const parsed = UsageQuerySchema.shape[reference.field].safeParse(value);
      return parsed.success ? { status: 'valid', value: projectNativeJsonValueForTransport(
        normalizeUsageQuery({ [reference.field]: parsed.data })[reference.field]) }
        : { status: 'invalid', reasonCode: 'input_type_value_invalid' };
    }
    const parsed = UsageQuerySchema.safeParse(value);
    return parsed.success ? { status: 'valid', value: projectNativeJsonValueForTransport(normalizeUsageQuery(parsed.data)) }
      : { status: 'invalid', reasonCode: 'input_type_value_invalid' };
  }
  if (reference.hostType === 'agentParticipant') {
    const participant = normalizeAuthoredExecutableParticipantSelectionV1(value);
    return participant ? { status: 'valid', value: projectNativeJsonValueForTransport(participant) }
      : { status: 'invalid', reasonCode: 'input_type_value_invalid' };
  }
  if (reference.hostType === 'homeId' || reference.hostType === 'savedHealthSourceId'
    || (reference.hostType === 'machine' && reference.field === 'machineId')) {
    return typeof value === 'string' && (reference.hostType === 'savedHealthSourceId' || value.length > 0)
      ? { status: 'valid', value }
      : { status: 'invalid', reasonCode: 'input_type_value_invalid' };
  }
  const parsed = reference.hostType === 'session'
    ? VoiceTrackedSessionAddressV1Schema.safeParse(value)
    : reference.hostType === 'machine' ? MachineTargetV1Schema.safeParse(value) : WorkspaceRefV1Schema.safeParse(value);
  return parsed.success ? { status: 'valid', value: projectNativeJsonValueForTransport(parsed.data) }
    : { status: 'invalid', reasonCode: 'input_type_value_invalid' };
}

/** The existing options request is also the finite Resource query carrier. */
export type InputTypeOptionsQueryV1 = Readonly<Pick<PublicActionInputById['action.options.resolve'],
  'draftInput' | 'fieldPath' | 'query' | 'cursor'>>;

export type ResolvedInputTypeV1 = Readonly<{
  identity: PluginContributionIdentityV1;
  occurrenceId: string;
  definition: PluginInputTypeContributionV1;
}>;

/** A consuming field narrows the type's values; it owns any explicitly declared source. */
export function readInputFieldOptionsSourceId(field: Pick<InputFieldHint, 'inputType' | 'optionsSourceId'>): string | undefined {
  // These host pickers produce a schema-validated value without an inventory.
  // Explicit field constraints still take precedence over the type's default.
  const type = field.inputType;
  if (!field.optionsSourceId && type && 'hostType' in type
    && (type.hostType === 'agentParticipant' || type.hostType === 'savedSecretReference' || type.hostType === 'hostedWorkerSecret'
      || type.hostType === 'usageQuery' && type.field === undefined)) return undefined;
  return field.optionsSourceId ?? (field.inputType ? inputTypeOptionsSourceId(field.inputType) : undefined);
}

/** Schema-only types and exact native refs do not invent a discovery prerequisite. */
export function readInputFieldOptionsConstraint(
  field: Pick<InputFieldHint, 'allowCustomValue' | 'options' | 'optionsSourceId' | 'connectedAccountOptions'> & Partial<Pick<InputFieldHint, 'widget'>>,
  type?: Pick<ResolvedInputTypeV1, 'definition'> | null,
  viewerPurpose = false, selection: Readonly<{ contextBound?: boolean; value?: JsonValue }> = {}): Readonly<{ kind: 'none' }> | Readonly<{ kind: 'static'; options: readonly InputOption[] }> | Readonly<{ kind: 'dynamic' }> {
  // The binder owns followed values. Choices constrain own selections, and an empty
  // collection selects nothing (Usage's All), so neither needs a choice inventory.
  if (selection.contextBound
    || field.widget === 'multiselect' && Array.isArray(selection.value) && selection.value.length === 0)
    return { kind: 'none' };
  if (field.allowCustomValue === true) return { kind: 'none' };
  if (type?.definition.options) return { kind: 'dynamic' };
  if (field.options !== undefined) return { kind: 'static', options: field.options };
  if (field.optionsSourceId || field.connectedAccountOptions && !viewerPurpose) return { kind: 'dynamic' };
  return { kind: 'none' };
}

/** Schema admission can precede discovery without claiming that choices are resolved. */
export function validateInputFieldSchema(params: Readonly<{
  field: InputFieldHint; value: JsonValue; type?: ResolvedInputTypeV1 | null;
}>): ReturnType<typeof validateInputTypeValue> | Readonly<{ status: 'unavailable'; reasonCode: string }> {
  const { field, value, type } = params;
  const reference = field.inputType;
  if (field.allowCustomValue === true && (!reference || 'hostType' in reference) && typeof value !== 'string')
    return { status: 'invalid', reasonCode: 'input_type_value_invalid' };
  const values = field.widget === 'multiselect' && Array.isArray(value) ? value : [value];
  if (reference && 'pluginId' in reference && (!type || type.identity.pluginId !== reference.pluginId
    || type.identity.localId !== reference.localId)) return { status: 'unavailable', reasonCode: 'input_type_unavailable' };
  let admitted: JsonValue = value;
  if (reference) {
    const normalized: JsonValue[] = [];
    for (const selected of values) {
      const result = 'hostType' in reference ? validateHostInputTypeValue(reference, selected)
        : validateInputTypeValue(type!, selected);
      if (result.status !== 'valid') return result;
      normalized.push(result.value);
    }
    admitted = field.widget === 'multiselect' && Array.isArray(value) ? normalized : normalized[0]!;
  }
  return { status: 'valid', value: admitted };
}

/** The values a field's choices must contain: a multiselect carries several, any other field one. */
export function readInputFieldSelectedValues(field: Pick<InputFieldHint, 'widget'>, value: JsonValue): readonly JsonValue[] {
  return field.widget === 'multiselect' && Array.isArray(value) ? value : [value];
}

/**
 * Full admission fails closed until every declared choice constraint is available. A `storedValue`
 * was admitted when it was written. Dynamic options guide selection in the editor;
 * the renderer owns the stored reference's availability.
 */
export function validateInputFieldValue(params: Readonly<{
  field: InputFieldHint; value: JsonValue; type?: ResolvedInputTypeV1 | null;
  options?: readonly Pick<InputOption, 'value' | 'disabled'>[]; viewerPurpose?: boolean; contextBound?: boolean;
  storedValue?: boolean;
}>): ReturnType<typeof validateInputFieldSchema> {
  const schema = validateInputFieldSchema(params);
  if (schema.status !== 'valid') return schema;
  if (params.contextBound) return schema;
  const constraint = readInputFieldOptionsConstraint(params.field, params.type, params.viewerPurpose, params);
  if (params.field.allowCustomValue === true && constraint.kind === 'none') return schema;
  const options = constraint.kind === 'static' ? constraint.options : params.storedValue ? undefined : params.options;
  if (constraint.kind === 'dynamic' && options === undefined && !params.storedValue)
    return { status: 'unavailable', reasonCode: 'input_type_options_unavailable' };
  const values = readInputFieldSelectedValues(params.field, params.value);
  const fieldOptions = params.field.allowCustomValue === true ? undefined : params.field.options;
  if (fieldOptions && values.some(selected => !isInputOptionAvailable(selected, fieldOptions)))
    return { status: 'invalid', reasonCode: 'input_type_option_invalid' };
  if (options && values.some(selected => !isInputOptionAvailable(selected, options)))
    return { status: 'invalid', reasonCode: 'input_type_option_invalid' };
  return schema;
}

/** Presentation projects the same admission; it never adds a second choice rule. */
export function narrowInputFieldOptions(params: Readonly<{ field: InputFieldHint; type?: ResolvedInputTypeV1 | null;
  options?: readonly InputOption[]; candidates?: readonly InputOption[] }>): readonly InputOption[] {
  const candidates = params.candidates ?? params.field.options ?? params.options ?? [];
  if (candidates.length === 0) return [];
  const { field, type } = params;
  const reference = field.inputType;
  if (reference && 'pluginId' in reference && (!type || type.identity.pluginId !== reference.pluginId
    || type.identity.localId !== reference.localId)) {
    return [];
  }
  const constraint = readInputFieldOptionsConstraint(field, type);
  const options = constraint.kind === 'static' ? constraint.options : params.options;
  if (constraint.kind === 'dynamic' && options === undefined) {
    return [];
  }
  const checkConstraints = !(field.allowCustomValue === true && constraint.kind === 'none');
  const fieldOptions = checkConstraints && field.allowCustomValue !== true ? field.options : undefined;
  const fieldIndex = fieldOptions ? buildAvailableOptionIndex(fieldOptions) : null;
  const optionsIndex = checkConstraints && options ? buildAvailableOptionIndex(options) : null;
  const compiledPluginSchema = reference && !('hostType' in reference) && type
    ? compilePluginJsonSchema(type.definition.valueSchema)
    : null;

  const narrowed: InputOption[] = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const option = candidates[i]!;
    const rawValue = option.value;
    if (field.allowCustomValue === true && (!reference || 'hostType' in reference) && typeof rawValue !== 'string') continue;
    if (reference) {
      if ('hostType' in reference) {
        if (validateHostInputTypeValue(reference, rawValue).status !== 'valid') continue;
      } else if (!compiledPluginSchema || !isValidPluginJsonSchemaValue(compiledPluginSchema, rawValue)) {
        continue;
      }
    }
    if (fieldIndex && !isValueInAvailableOptionIndex(rawValue, fieldIndex)) continue;
    if (optionsIndex && !isValueInAvailableOptionIndex(rawValue, optionsIndex)) continue;
    narrowed.push(option);
  }
  return narrowed;
}

/** The same value/schema/options admission applies to picker and headless values. */
export function validateInputTypeValue(type: ResolvedInputTypeV1, value: unknown,
  options?: readonly InputOption[]): Readonly<{ status: 'valid'; value: JsonValue }> | Readonly<{ status: 'invalid'; reasonCode: string }> {
  const validate = compilePluginJsonSchema(type.definition.valueSchema);
  if (!isValidPluginJsonSchemaValue(validate, value)) return { status: 'invalid', reasonCode: 'input_type_value_invalid' };
  if (options && !isInputOptionAvailable(value, options)) {
    return { status: 'invalid', reasonCode: 'input_type_option_invalid' };
  }
  return { status: 'valid', value: normalizeStrictJsonValue(value) };
}

const InputOptionListSchema = lazyZodSchema(() => z.array(InputOptionSchema));

/** Resource payloads are typed options, never the built-in inventory coercion dialect. */
export function readInputTypeOptions(type: ResolvedInputTypeV1, payload: unknown): readonly InputOption[] | null {
  const parsed = InputOptionListSchema.safeParse(payload);
  if (!parsed.success) return null;
  const validate = compilePluginJsonSchema(type.definition.valueSchema);
  return parsed.data.every(option => isValidPluginJsonSchemaValue(validate, option.value)) ? parsed.data : null;
}

export function inputTypeResourceReference(type: ResolvedInputTypeV1): PluginContributionIdentityV1 | null {
  return type.definition.options
    ? qualifyPluginContributionReferenceV1(type.definition.options.resource, type.identity.pluginId) : null;
}

const InputTypeOptionsPageSchema = lazyZodSchema(() => z.strictObject({
  options: InputOptionListSchema,
  nextCursor: z.optional(z.string()),
  emptyAction: z.optional(InputOptionsEmptyActionSchema),
}));

/** Shared Resource admission; source selection remains in the single options resolver. */
export async function resolveInputTypeOptions(params: Readonly<{
  deps: Pick<ActionExecutorDeps, 'resolveInputType' | 'readInputTypeResource'>;
  ctx: ActionExecutorContext;
  identity: InputTypeReferenceV1;
  sessionId?: string;
  query?: InputTypeOptionsQueryV1;
  readFailure: (result: unknown) => Extract<ActionExecuteResult, { ok: false }> | null;
}>): Promise<Extract<ActionExecuteResult, { ok: false }> | Readonly<{
  ok: true;
  result: readonly InputOption[];
  optionsSourceId?: null;
  nextCursor?: string;
  emptyAction?: InputOptionsEmptyAction;
}>> {
  const { deps, ctx, identity } = params;
  if ('hostType' in identity) return ctx.signal?.aborted
    ? { ok: false, errorCode: 'input_type_retired', error: 'input_type_retired' }
    : { ok: true, result: [], optionsSourceId: null };
  if (!deps.resolveInputType) {
    return { ok: false, errorCode: 'input_type_unavailable', error: 'input_type_unavailable' };
  }
  const type = await deps.resolveInputType(identity, ctx);
  if (!type || type.identity.pluginId !== identity.pluginId || type.identity.localId !== identity.localId) {
    return { ok: false, errorCode: 'input_type_unavailable', error: 'input_type_unavailable' };
  }
  const resource = inputTypeResourceReference(type);
  if (!resource) return { ok: true, result: [], optionsSourceId: null };
  if (!deps.readInputTypeResource) return { ok: false, errorCode: 'input_type_options_unavailable', error: 'input_type_options_unavailable' };
  const result = await deps.readInputTypeResource({ type, resource, context: ctx,
    ...(params.sessionId ? { sessionId: params.sessionId } : {}),
    ...(params.query ? { query: params.query } : {}) });
  const failure = params.readFailure(result);
  if (failure) return failure;
  const current = await deps.resolveInputType(identity, ctx);
  if (ctx.signal?.aborted || !current || current.occurrenceId !== type.occurrenceId) {
    return { ok: false, errorCode: 'input_type_retired', error: 'input_type_retired' };
  }
  const page = Array.isArray(result) ? { options: result } : result;
  const parsedPage = InputTypeOptionsPageSchema.safeParse(page);
  const options = parsedPage.success ? readInputTypeOptions(type, parsedPage.data.options) : null;
  if (!parsedPage.success || options === null) {
    return { ok: false, errorCode: 'input_type_options_invalid', error: 'input_type_options_invalid' };
  }
  const { nextCursor, emptyAction } = parsedPage.data;
  return { ok: true, result: options,
    ...(nextCursor === undefined ? {} : { nextCursor }),
    ...(emptyAction !== undefined && parsedPage.data.options.length === 0
      && nextCursor === undefined && params.query?.cursor === undefined ? { emptyAction } : {}),
  };
}
