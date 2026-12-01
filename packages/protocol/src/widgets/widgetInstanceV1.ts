import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import { normalizeStrictJsonValue, StrictJsonValueSchema, type JsonValue } from '../json/strictJsonValue.js';
import { PluginContributionIdentityV1Schema } from '../plugins/contributionIdentity.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import type { InputFieldHint } from '../inputs/inputFields.js';
import { InputPathSchema } from '../inputs/inputPredicates.js';
import { resolveEffectiveInputFields, writeInputPath } from '../inputs/inputFieldRuntime.js';
import { ConnectedAccountPurposeIdSchema } from '../connect/connectedAccountPurposeIdentity.js';
import { WidgetDefinitionV1Schema } from './widgetDefinitionV1.js';
import { UiSurfaceNetworkRequestV1Schema } from '../plugins/contributions/ui/hostedHtmlCapabilitiesV1.js';
import { USAGE_BUILTIN_WIDGET_IDS_V1 } from './builtinWidgetDescriptorV1.js';
import { USAGE_QUERY_INPUT_FIELDS } from '../inputs/usageQuery.js';
import { VoiceTrackedSessionAddressV1Schema } from '../sessions/follow/voiceTrackedSessionAddressV1.js';

const id = z.string().check(z.trim(), z.minLength(1));
export const WidgetDefinitionRefV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('installed'), surface: asProtocolZod(PluginContributionIdentityV1Schema) }),
  z.strictObject({ kind: z.literal('builtin'), id }),
  z.strictObject({ kind: z.literal('artifact'), artifactId: id }),
  // Explicit Session audience copy. It never makes an Account-private Artifact readable.
  z.strictObject({ kind: z.literal('inline'), definition: z.lazy(() => WidgetDefinitionV1Schema) }),
]));
export type WidgetDefinitionRefV1 = z.infer<typeof WidgetDefinitionRefV1Schema>;
export const WidgetInputBindingV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('value'), value: StrictJsonValueSchema }),
  z.strictObject({ kind: z.literal('context'), slot: id }),
  z.strictObject({ kind: z.literal('viewer'), purpose: ConnectedAccountPurposeIdSchema }),
]));
export type WidgetInputBindingV1 = z.infer<typeof WidgetInputBindingV1Schema>;
export const WidgetInputBindingsV1Schema = lazyZodSchema(() => z.record(InputPathSchema, WidgetInputBindingV1Schema));
export type WidgetInputBindingsV1 = z.infer<typeof WidgetInputBindingsV1Schema>;
/** Whole replacement remains the default; selected writes leave other current choices alone. */
export function setWidgetInputBindingsV1(current: WidgetInputBindingsV1, next: WidgetInputBindingsV1, paths?: readonly string[]): WidgetInputBindingsV1 {
  if (paths === undefined) return next;
  const selected = new Set(paths);
  return { ...current, ...Object.fromEntries(Object.entries(next).filter(([path]) => selected.has(path))) };
}
/** A reset intent removes exact saved paths from the owner's current bindings. */
export function resetWidgetInputBindingsV1(bindings: WidgetInputBindingsV1, paths?: readonly string[]): WidgetInputBindingsV1 {
  if (paths === undefined) return {};
  const removed = new Set(paths);
  return Object.fromEntries(Object.entries(bindings).filter(([path]) => !removed.has(path)));
}
export const WidgetInstanceV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), id, definition: WidgetDefinitionRefV1Schema,
  bindings: WidgetInputBindingsV1Schema, displayName: z.optional(id),
  /** Guest-frame egress only; the renderer's installed authority remains the ceiling. */
  networkOverride: z.optional(UiSurfaceNetworkRequestV1Schema),
}));
export type WidgetInstanceV1 = z.infer<typeof WidgetInstanceV1Schema>;

/** Identity only: a surface reference never supplies data access or an executable target. */
export const WidgetSurfaceRefV1Schema = lazyZodSchema(() => z.strictObject({
  serverId: id, accountId: id,
  /** Explicit attached Artifact binding; it grants no access and is not stored owner identity. */
  artifactId: z.optional(id),
  owner: z.pipe(z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('home') }),
    z.strictObject({ kind: z.literal('sessionBoard'), sessionId: id }),
    z.strictObject({ kind: z.literal('companion'), sessionId: id }),
    z.strictObject({ kind: z.literal('workBoard'), boardId: id }),
    z.strictObject({ kind: z.literal('project'), projectId: id, layoutId: z.optional(id) }),
    z.strictObject({ kind: z.literal('pluginArea'), pluginId: id, pageId: id, area: id, layoutId: z.optional(id) }),
    z.strictObject({ kind: z.literal('corePage'), pageId: id, area: id, layoutId: z.optional(id) }),
  ]), z.transform(owner => {
    if (owner.kind !== 'project' || owner.layoutId !== 'overview') return owner;
    // The stock Project layout keeps its original omitted-default Artifact identity.
    const canonical = { ...owner };
    delete canonical.layoutId;
    return canonical;
  })),
}));
export type WidgetSurfaceRefV1 = z.infer<typeof WidgetSurfaceRefV1Schema>;
export const WidgetInstanceRefV1Schema = lazyZodSchema(() => z.strictObject({ surface: WidgetSurfaceRefV1Schema, instanceId: id }));
export type WidgetInstanceRefV1 = z.infer<typeof WidgetInstanceRefV1Schema>;

/** Opaque, qualified reference identity shared by composer writers and dispatch readers. */
export function formatWidgetInstanceRefKeyV1(ref: WidgetInstanceRefV1): string {
  return JSON.stringify(WidgetInstanceRefV1Schema.parse(ref));
}

export function parseWidgetInstanceRefKeyV1(key: string): WidgetInstanceRefV1 | null {
  let value: unknown;
  try { value = JSON.parse(key); } catch { return null; }
  const parsed = WidgetInstanceRefV1Schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
export const WidgetDefinitionRefV1StoredSchema = createStoredReadSchema(WidgetDefinitionRefV1Schema);
export const WidgetInputBindingV1StoredSchema = createStoredReadSchema(WidgetInputBindingV1Schema);
export const WidgetInputBindingsV1StoredSchema = createStoredReadSchema(WidgetInputBindingsV1Schema);
export const WidgetInstanceV1StoredSchema = createStoredReadSchema(WidgetInstanceV1Schema);
export const WidgetSurfaceRefV1StoredSchema = createStoredReadSchema(WidgetSurfaceRefV1Schema);
export const WidgetInstanceRefV1StoredSchema = createStoredReadSchema(WidgetInstanceRefV1Schema);

export type WidgetInputIssueV1 = Readonly<{
  path: string; status: 'selection_required' | 'invalid' | 'unavailable' | 'denied'; reasonCode: string;
}>;
export type WidgetBindingResolutionV1 =
  | Readonly<{ status: 'ready'; input: Readonly<Record<string, JsonValue>> }>
  | Readonly<{ status: WidgetInputIssueV1['status']; fields: readonly WidgetInputIssueV1[] }>;
export type WidgetBindingResolutionInputV1 = Readonly<{
  instance: WidgetInstanceV1; fields: readonly InputFieldHint[];
  context: Readonly<Record<string, readonly JsonValue[]>>;
  viewerValues: Readonly<Record<string, JsonValue>>;
  /** Read-only intent projection for discovering an exact target; never full execution admission. */
  resolvePaths?: readonly string[];
  validateValue(field: InputFieldHint, value: JsonValue): Readonly<{ status: 'valid' }> | Readonly<{
    status: 'invalid' | 'unavailable' | 'denied'; reasonCode: string;
  }>;
}>;

function projectWidgetBindingsV1(options: Pick<WidgetBindingResolutionInputV1, 'instance' | 'fields' | 'context' | 'viewerValues'> &
  Partial<Pick<WidgetBindingResolutionInputV1, 'validateValue' | 'resolvePaths'>>) {
  let instance = WidgetInstanceV1StoredSchema.parse(options.instance);
  // Earlier in-program Usage copies declared the whole query, including unused presentation
  // inputs (and accounting scope on Sources). Keep saved intent but resolve only consumed fields;
  // unrelated undeclared paths still fail normal binding admission.
  const definition = instance.definition;
  if (definition.kind === 'builtin' && USAGE_BUILTIN_WIDGET_IDS_V1.some(id => id === definition.id)) {
    const retired = USAGE_QUERY_INPUT_FIELDS.filter(field => !options.fields.some(declared => declared.path === field.path)).map(field => field.path);
    const bindings = Object.fromEntries(Object.entries(instance.bindings).filter(([path]) => !retired.includes(path)));
    instance = { ...instance, bindings };
  }
  const paths = options.resolvePaths ? new Set(options.resolvePaths) : null;
  const fields = paths ? options.fields.filter(field => paths.has(field.path)) : options.fields;
  let input: Record<string, unknown> = {};
  const values = new Map<string, JsonValue>();
  const unresolved = new Map<string, string>();
  const issues: WidgetInputIssueV1[] = [];
  const declared = new Set(fields.map((field) => field.path));
  for (const path of paths ?? []) {
    if (!declared.has(path)) issues.push({ path, status: 'invalid', reasonCode: 'widget_input_undeclared' });
  }
  for (const field of fields) {
    const binding = instance.bindings[field.path];
    if (!binding) { unresolved.set(field.path, 'widget_input_missing'); continue; }
    if (field.widget === 'secret') {
      issues.push({ path: field.path, status: 'invalid', reasonCode: 'widget_secret_binding_forbidden' });
      continue;
    }
    if (field.contextMode === 'own' && binding.kind === 'context') {
      issues.push({ path: field.path, status: 'invalid', reasonCode: 'widget_context_binding_forbidden' });
      continue;
    }
    let value: JsonValue | undefined;
    if (binding.kind === 'value') value = binding.value;
    else if (binding.kind === 'viewer') value = options.viewerValues[field.path];
    else {
      const candidates = options.context[binding.slot] ?? [];
      if (candidates.length === 1) {
        value = candidates[0];
        const type = field.inputType;
        // Session surfaces supply a qualified address. UsageQuery is scoped to the current Account and uses only its Session ID.
        if (binding.slot === 'session' && type && 'hostType' in type && type.hostType === 'usageQuery' && type.field === 'session'
          && value !== null && typeof value === 'object' && !Array.isArray(value)) {
          const address = VoiceTrackedSessionAddressV1Schema.safeParse(value);
          if (address.success) value = address.data.sessionId;
        }
      } else unresolved.set(field.path, candidates.length ? 'widget_context_ambiguous' : 'widget_context_missing');
    }
    if (value === undefined) {
      if (!unresolved.has(field.path)) unresolved.set(field.path, 'widget_viewer_selection_missing');
      continue;
    }
    values.set(field.path, value);
    input = writeInputPath(input, field.path, value);
    // Visibility controls the form, not admission of values forwarded to execution.
    const validation = options.validateValue?.(field, value);
    if (validation && validation.status !== 'valid') issues.push({ path: field.path, ...validation });
  }
  return { instance, paths, fields, input, values, unresolved, issues, declared };
}

/** Readable declared draft values only; this projection does not admit a read or effect. */
export function projectWidgetBindingInputV1(options: Pick<WidgetBindingResolutionInputV1, 'instance' | 'fields' | 'context' | 'viewerValues'>): Readonly<Record<string, JsonValue>> {
  return normalizeStrictJsonValue(projectWidgetBindingsV1(options).input) as Readonly<Record<string, JsonValue>>;
}

/** Resolve intent, never credentials or authority. Host admission runs again for every effect. */
export function resolveWidgetBindingsV1(options: WidgetBindingResolutionInputV1): WidgetBindingResolutionV1 {
  const { instance, paths, fields, input, values, unresolved, issues, declared } = projectWidgetBindingsV1(options);
  for (const field of resolveEffectiveInputFields({ inputHints: { fields: [...fields] } }, input)) {
    const binding = instance.bindings[field.path];
    if (field.widget === 'secret' && binding) continue;
    if (field.contextMode === 'own' && binding?.kind === 'context') continue;
    const value = values.get(field.path);
    if (value === undefined) {
      if (field.required || binding) issues.push({ path: field.path, status: 'selection_required', reasonCode: unresolved.get(field.path) ?? 'widget_input_missing' });
      continue;
    }
  }
  for (const path of Object.keys(instance.bindings)) {
    if (paths && !paths.has(path)) continue;
    if (!declared.has(path)) issues.push({ path, status: 'invalid', reasonCode: 'widget_input_undeclared' });
  }
  if (issues.length) {
    const status = (['denied', 'invalid', 'unavailable', 'selection_required'] as const)
      .find((candidate) => issues.some((issue) => issue.status === candidate))!;
    return { status, fields: issues };
  }
  return { status: 'ready', input: normalizeStrictJsonValue(input) as Readonly<Record<string, JsonValue>> };
}
