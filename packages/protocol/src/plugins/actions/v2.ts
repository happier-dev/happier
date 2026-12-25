import { maxCodeUnits } from '../../strings/maxCodeUnits.js';
import { PluginActionWidgetMetricV1Schema } from '../../widgets/pluginActionWidgetMetricV1.js';
import { deriveActionInputHints } from '../../actions/schemaInputHints.js';
export { PluginActionInvocationBindingV1Schema, type PluginActionInvocationBindingV1 } from './invocationBindingV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { InputOptionValueSchema } from '../../inputs/inputFields.js';
import { connectedAccountActionFormSelectionV1JsonSchema } from '../../connect/connectedAccountPurposeBindings.js';
import { QualifiedConnectedAccountRefSchema } from '../../connect/qualifiedConnectedAccountPersistence.js';

import {
  PluginActionDangerLevelV2Schema,
  PluginActionIconV2Schema,
  PluginActionSurfaceV2Schema,
  type PluginActionDangerLevelV2,
  type PluginActionSurfaceV2,
} from './vocabulary.js';
import type { ActionDefinitionSlashV1 } from '../../actions/actionDefinitionV1.js';
import { ActionContextualDefaultsSchema } from '../../actions/contextualDefaults.js';
import { ActionReturnsContentV1Schema, ActionToolExposureSchema, type ActionExecutionPlacement } from '../../actions/metadata.js';
import { InputPredicateSchema } from '../../inputs/inputPredicates.js';
import { ActionOperationDeclarationV1Schema } from '../../actions/operations/v1.js';
import { ActionSessionTargetDeclarationV1Schema, isActionSessionReadSetV1 } from '../../actions/sessionTargetV1.js';
import {
  createActionInputHintsSchemasWithoutOptionsSource,
  normalizeActionInputHintsText,
  ActionInputPathSchema,
  type ActionInputWidget,
  type ActionInputHints,
} from '../../actions/actionInputHints.js';
import { PluginActionConnectedAccountPurposeBindingV2Schema, type PluginActionConnectedAccountPurposeBindingV2 } from './connectedAccountPurposeBindingV2.js';
export { PluginActionConnectedAccountPurposeBindingV2Schema, type PluginActionConnectedAccountPurposeBindingV2 } from './connectedAccountPurposeBindingV2.js';
import { PluginHostAccessRequestIdV2Schema, PluginOptionalStringSchema } from '../_shared.js';
import {
  PluginAvailabilityDescriptorV2Schema,
  PluginJsonSchemaV2Schema,
  PluginJsonValueV2Schema,
  PluginLocalizedStringV2Schema,
  resolvePluginLocalizedStringV2Text,
  type PluginJsonSchemaV2,
  type PluginLocalizedStringV2,
} from '../contributions/publicTypes.js';
import { PluginContributionLocalIdSchema, PluginContributionOperationRoleV1Schema } from '../contributionIdentity.js';
import { PluginUiTargetedContributionPointRefV1Schema } from '../ui/targetedContributions.js';
import {
  PluginClientExecutionPlatformsV1Schema,
  PluginClientExecutionReferenceV1Schema,
} from '../contributions/clientExecution.js';
import { asProtocolZod } from "./internalProtocolZodAdapter.js";
import { expandDeclaredInputAlternatives, resolveDeclaredInputLeaves } from './inputSchemaTraversal.js';
export { resolveDeclaredInputLeaves } from './inputSchemaTraversal.js';
export { PluginJsonSchemaV2Schema, type PluginJsonSchemaV2 as PluginJsonSchema } from '../contributions/publicTypes.js';
export type { PluginJsonValueV2 as PluginJsonValue } from '../contributions/publicTypes.js';
export {
  PluginActionDangerLevelV2Schema,
  PluginActionSurfaceV2Schema,
  type PluginActionDangerLevelV2,
  type PluginActionSurfaceV2,
};

export const PluginActionDefinitionExamplesV1Schema = lazyZodSchema(() => z.strictObject({
    voice: z.optional(z.strictObject({
        argsExample: z.optional(z.string().check(z.minLength(1))),
      })),
    mcp: z.optional(z.strictObject({
        argsExample: z.optional(z.string().check(z.minLength(1))),
      })),
    sdk: z.optional(z.strictObject({
        codeExample: z.optional(z.string().check(z.minLength(1))),
      })),
  }));
export type PluginActionDefinitionExamplesV1 = z.infer<typeof PluginActionDefinitionExamplesV1Schema>;

export const PluginActionScopeV2Schema = lazyZodSchema(() => z.enum([
  'global',
  'settings',
  'agent',
  'session',
  'message',
  'transcript',
  'executionRun',
  'toolResult',
  'workspace',
  'machine',
]));
export type PluginActionScopeV2 = z.infer<typeof PluginActionScopeV2Schema>;

/**
 * One contributed Action has one explicit execution realm. The client tuple
 * identifies the exact client activation module entitled to register it.
 */
export const PluginActionExecutionV2Schema = lazyZodSchema(() => z.discriminatedUnion('target', [
  z.strictObject({
    target: z.literal('daemon'),
  }),
  z.strictObject({
    target: z.literal('account'),
    account: PluginClientExecutionReferenceV1Schema,
    /** Retain ordinary UI authoring when invoked from a UI host; headless hosts remain portable. */
    invokingUi: z.optional(z.literal(true)),
    /** A matching Agent invocation needs the invoking App to finish authoring. */
    agentInvokingUi: z.optional(z.strictObject({
      when: InputPredicateSchema,
      preparation: z.optional(z.strictObject({
        point: asProtocolZod(PluginUiTargetedContributionPointRefV1Schema),
        role: PluginContributionOperationRoleV1Schema,
      })),
    })),
    /**
     * This plugin's Machine work that reads its Account data. On a computer without the person's encryption key,
     * their App runs this Action first, and what it names travels inside the sealed request.
     */
    requestDataFor: z.optional(z.strictObject({
      actions: z.optional(z.array(asProtocolZod(PluginContributionLocalIdSchema))),
      resources: z.optional(z.array(asProtocolZod(PluginContributionLocalIdSchema))),
      serviceLaunchEnvironments: z.optional(z.array(asProtocolZod(PluginContributionLocalIdSchema))),
    })),
  }),
  z.strictObject({
    target: z.literal('client'),
    client: PluginClientExecutionReferenceV1Schema,
    platforms: PluginClientExecutionPlatformsV1Schema,
  }),
]));
export type PluginActionExecutionV2 = z.infer<typeof PluginActionExecutionV2Schema>;

/** The declared realm's existing host Action placement, shared by discovery adapters. */
export function resolvePluginActionExecutionPlacementV2(execution: PluginActionExecutionV2): ActionExecutionPlacement {
  return execution.target === 'daemon' ? 'machine' : execution.target;
}

export const PluginActionDeclaredExecutionV2Schema = PluginActionExecutionV2Schema;

export const PluginActionPlacementV2Schema = lazyZodSchema(() => z.enum([
  'primary',
  'secondary',
  'rowAction',
  'contextMenu',
  'commandPalette',
  'toolbar',
  'detailsPanel',
  'composer.primary',
  'composer.more',
  'composer.slash',
  'message.menu',
]));
export type PluginActionPlacementV2 = z.infer<typeof PluginActionPlacementV2Schema>;

/**
 * Ordered semantic destinations for one Action. This is intentionally distinct
 * from the legacy generic `ActionSpec.placements` taxonomy retained by the
 * CLI's normalization shell. An explicit empty collection declares
 * authenticated mounted-UI-only reachability; omitting this optional field is
 * no placement decision, and a raw UI declaration that omits it is rejected.
 */
export const PluginActionPlacementBindingsV2Schema = lazyZodSchema(() => z.array(
  PluginActionPlacementV2Schema,
).check(z.maxLength(11), z.superRefine((bindings, context) => {
  const seen = new Set<PluginActionPlacementV2>();
  bindings.forEach((binding, index) => {
    if (seen.has(binding)) {
      context.addIssue({
        code: "custom",
        path: [index],
        message: 'Duplicate Action placement binding.',
      });
    }
    seen.add(binding);
  });
})));
export type PluginActionPlacementBindingsV2 = z.infer<
  typeof PluginActionPlacementBindingsV2Schema
>;

export { PluginActionIconV2Schema } from './vocabulary.js';

const PluginActionSlashTokenV2Schema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(2), z.maxLength(128), z.regex(/^\/\S+$/u, 'Composer slash tokens must begin with "/" and contain no whitespace.')));

/**
 * Bounded composer-command presentation metadata for a contributed Action.
 * The Action remains the sole execution owner; this only declares slash-picker
 * presentation for UI-mounted actions.
 */
export const PluginActionSlashV2Schema = lazyZodSchema(() => z.strictObject({
  tokens: z.array(PluginActionSlashTokenV2Schema).check(z.minLength(1), z.maxLength(8), z.superRefine((tokens, ctx) => {
    const seen = new Set<string>();
    tokens.forEach((token, index) => {
      if (seen.has(token)) {
        ctx.addIssue({ code: "custom", path: [index], message: 'Duplicate composer slash token.' });
      }
      seen.add(token);
    });
  })),
}));
export type PluginActionSlashV2 = z.infer<typeof PluginActionSlashV2Schema>;

/**
 * Identifies surfaces that participate in host placement discovery. The
 * `plugin` surface is the only trusted programmatic surface; every other
 * current surface retains its presentation contract, so this helper must not
 * be used to manufacture a placement.
 */
export function pluginActionRequiresPlacement(
  surfaces: readonly PluginActionSurfaceV2[],
): boolean {
  return surfaces.includes('ui');
}

export function pluginActionRequiresConfirmationPresentation(
  surfaces: readonly PluginActionSurfaceV2[],
  dangerLevel: PluginActionDangerLevelV2,
): boolean {
  return dangerLevel !== 'safe' && surfaces.some((surface) => surface !== 'plugin');
}

export const PluginActionAvailabilityV2Schema = PluginAvailabilityDescriptorV2Schema;
export type PluginActionAvailabilityV2 = z.infer<typeof PluginActionAvailabilityV2Schema>;

export const PLUGIN_ACTION_CONFIRMATION_PRESENTATION_LIMITS_V2 = Object.freeze({
  titleUtf16Units: 1_024,
  bodyUtf16Units: 4_096,
});

function createPluginActionConfirmationPresentationTextSchema(maxUtf16Units: number) {
  return z.union([
    z.string().check(z.trim(), z.minLength(1), maxCodeUnits(maxUtf16Units)),
    z.strictObject({
      key: z.string().check(z.trim(), z.minLength(1), maxCodeUnits(maxUtf16Units)),
      fallback: z.string().check(z.trim(), z.minLength(1), maxCodeUnits(maxUtf16Units)),
    }),
  ]);
}

const PluginActionConfirmationTitleV2Schema = createPluginActionConfirmationPresentationTextSchema(
  PLUGIN_ACTION_CONFIRMATION_PRESENTATION_LIMITS_V2.titleUtf16Units,
);
const PluginActionConfirmationBodyV2Schema = createPluginActionConfirmationPresentationTextSchema(
  PLUGIN_ACTION_CONFIRMATION_PRESENTATION_LIMITS_V2.bodyUtf16Units,
);

/** Statically reviewed operands; values come only from the admitted Action input. */
export const PluginActionConfirmationInputFieldV2Schema = lazyZodSchema(() => z.strictObject({
  path: ActionInputPathSchema,
  title: PluginActionConfirmationTitleV2Schema,
  /** An authored reading of exact string values. The admitted operand remains unchanged. */
  valueLabels: z.optional(z.record(z.string(), PluginActionConfirmationTitleV2Schema)),
  preview: z.optional(z.strictObject({
    kind: z.literal('postThread'),
    /** Exact account operands on the same input item as the post parts. */
    accountPaths: z.optional(z.array(ActionInputPathSchema).check(z.minLength(1))),
    length: z.optional(z.strictObject({
      max: z.int().check(z.positive()),
      unit: z.enum(['chars', 'graphemes', 'weighted']),
    })),
  })),
}));
export type PluginActionConfirmationInputFieldV2 = z.infer<typeof PluginActionConfirmationInputFieldV2Schema>;

const confirmationPresentationShape = {
  title: PluginActionConfirmationTitleV2Schema,
  body: z.optional(PluginActionConfirmationBodyV2Schema),
  confirmLabel: z.optional(PluginActionConfirmationTitleV2Schema),
  inputFields: z.optional(z.array(PluginActionConfirmationInputFieldV2Schema)),
};

export const PluginActionConfirmationV2Schema = lazyZodSchema(() => z.strictObject({
  ...confirmationPresentationShape,
  /** Alternate wording and operands selected from the redacted admitted input. */
  variant: z.optional(z.strictObject({ when: InputPredicateSchema, ...confirmationPresentationShape })),
  /** The plugin's mounted control presents the exact input before the host press. */
  mountedReview: z.optional(z.literal('exact_input')),
}));
export type PluginActionConfirmationV2 = z.infer<typeof PluginActionConfirmationV2Schema>;

/** Flat predicates apply everywhere; the scoped form preserves automation defaults. */
export const PluginActionConfirmationWhenV2Schema = lazyZodSchema(() => z.union([
  InputPredicateSchema,
  z.strictObject({
    presentUserUi: z.union([z.boolean(), InputPredicateSchema]),
    cli: z.optional(z.union([z.boolean(), InputPredicateSchema])),
    default: z.optional(InputPredicateSchema),
  }),
]));
export type PluginActionConfirmationWhenV2 = z.infer<typeof PluginActionConfirmationWhenV2Schema>;

// Only the purpose-derived field capability may offer Connected Account choices.
// Other typed choices still carry strict JSON through the neutral value owner.
const PluginActionStaticOptionValueV2Schema = lazyZodSchema(() => InputOptionValueSchema.check(z.refine(value => !QualifiedConnectedAccountRefSchema.safeParse(value).success, { message: 'Static Connected Account choices require the purpose-derived field capability.' })));

const PluginActionInputHintsSchemasV2 = createActionInputHintsSchemasWithoutOptionsSource(
  PluginLocalizedStringV2Schema,
  PluginActionStaticOptionValueV2Schema,
);

/** Plugin authors have no arbitrary option-source selector. */
export const PluginActionInputHintsV2Schema = PluginActionInputHintsSchemasV2.hintsSchema;
export type PluginActionInputHintsV2 = z.infer<typeof PluginActionInputHintsV2Schema>;

/**
 * One explicit credential-ref input path to one declared Connected Account
 * purpose. Host adapters consume this mapping; field names and request order
 * are never authorization inputs.
 */
/** One declaration is traversable when every representable input arm is an object. */
function declaresTraversableObjectInput(
  inputSchema: PluginJsonSchemaV2 | undefined,
): boolean {
  if (!inputSchema) return false;
  const arms = expandDeclaredInputAlternatives(inputSchema);
  return arms.length > 0 && arms.every((arm) => arm.type === 'object');
}

function canonicalDeclaredSchemaJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalDeclaredSchemaJson).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entryValue]) => entryValue !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries.map(([key, entryValue]) => (
      `${JSON.stringify(key)}:${canonicalDeclaredSchemaJson(entryValue)}`
    )).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * A bound credential-ref path carries one declaration, not per-arm variants: an
 * arm that narrows the service, the account, or the leaf's nullability differently
 * would let one representable input request a credential the binding never proved.
 */
function declaredInputLeavesAgree(leaves: readonly PluginJsonSchemaV2[]): boolean {
  const [first, ...rest] = leaves;
  if (!first) return false;
  const canonicalFirst = canonicalDeclaredSchemaJson(first);
  return rest.every((leaf) => canonicalDeclaredSchemaJson(leaf) === canonicalFirst);
}

let teamCapableSelectionSchemaKey: string | undefined;

function isExactConnectedAccountSelectionInputLeaf(
  inputLeaf: PluginJsonSchemaV2,
): boolean {
  if (inputLeaf.anyOf !== undefined) {
    teamCapableSelectionSchemaKey ??= canonicalDeclaredSchemaJson(connectedAccountActionFormSelectionV1JsonSchema());
    if (canonicalDeclaredSchemaJson(inputLeaf) === teamCapableSelectionSchemaKey) return true;
  }
  if (
    inputLeaf.type !== 'object'
    || inputLeaf.additionalProperties !== false
    || !inputLeaf.properties
    || Object.keys(inputLeaf.properties).length !== 2
    || !inputLeaf.required
    || inputLeaf.required.length !== 2
    || !inputLeaf.required.includes('service')
    || !inputLeaf.required.includes('accountId')
  ) return false;
  const service = inputLeaf.properties.service;
  const accountId = inputLeaf.properties.accountId;
  if (!service || !isExactQualifiedServiceInputLeaf(service)) return false;
  return accountId?.type === 'string';
}

function isExactQualifiedServiceInputLeaf(service: PluginJsonSchemaV2): boolean {
  const alternatives = expandDeclaredInputAlternatives(service);
  if (alternatives.length !== 1 || alternatives[0] !== service) {
    return alternatives.every(isExactQualifiedServiceInputLeaf);
  }
  if (
    service.type !== 'object'
    || service.additionalProperties !== false
    || !service.properties
    || Object.keys(service.properties).length !== 2
    || !service.required
    || service.required.length !== 2
    || !service.required.includes('pluginId')
    || !service.required.includes('localId')
  ) return false;
  return [service.properties.pluginId, service.properties.localId].every((identity) => (
    identity?.type === 'string'
    || identity?.type === undefined && typeof identity?.const === 'string'
  ));
}

function isExactOrNullableConnectedAccountSelectionInputLeaf(
  inputLeaf: PluginJsonSchemaV2,
): boolean {
  if (isExactConnectedAccountSelectionInputLeaf(inputLeaf)) return true;
  const alternatives = inputLeaf.oneOf ?? inputLeaf.anyOf;
  return alternatives?.length === 2
    && alternatives.some((alternative) => (
      alternative.type === 'null'
    ))
    && alternatives.some(isExactConnectedAccountSelectionInputLeaf) === true;
}

/** Paths sharing an object traverse its union arms together, never independently. */
function resolveDeclaredSelections(
  inputSchema: PluginJsonSchemaV2,
  paths: readonly (readonly string[])[],
): readonly (readonly (PluginJsonSchemaV2 | undefined)[])[] {
  if (paths.every(path => path.length === 0)) return [paths.map(() => inputSchema)];
  return expandDeclaredInputAlternatives(inputSchema).flatMap((arm) => {
    let selections: (PluginJsonSchemaV2 | undefined)[][] = [paths.map(path => path.length === 0 ? arm : undefined)];
    const groups = new Map<string, { index: number; remaining: readonly string[] }[]>();
    paths.forEach(([segment, ...remaining], index) => {
      if (segment === undefined) return;
      const group = groups.get(segment) ?? [];
      group.push({ index, remaining });
      groups.set(segment, group);
    });
    for (const [segment, group] of groups) {
      const property = arm.type === 'object' ? arm.properties?.[segment] : undefined;
      const nested = property ? resolveDeclaredSelections(property, group.map(entry => entry.remaining)) : [group.map(() => undefined)];
      selections = selections.flatMap(selection => nested.map(leaves => {
        const result = [...selection];
        group.forEach((entry, index) => { result[entry.index] = leaves[index]; });
        return result;
      }));
    }
    return selections;
  });
}

function hasValidPurposeBindingInputLeaves(
  inputSchema: PluginJsonSchemaV2,
  binding: PluginActionConnectedAccountPurposeBindingV2,
): boolean {
  if (binding.manyPath) {
    if (binding.nativeServicePath || binding.alternativePaths?.length) return false;
    const [listPath, itemPath, ...extra] = binding.manyPath.split('.[].');
    if (!listPath || !itemPath || extra.length) return false;
    const listLeaves = resolveDeclaredInputLeaves(inputSchema, listPath, 'conditional-field');
    const refs = resolveDeclaredInputLeaves(inputSchema, binding.manyPath, 'review-field');
    const scalar = resolveDeclaredInputLeaves(inputSchema, binding.path, 'conditional-field');
    return !!listLeaves?.every(leaf => leaf.type === 'array')
      && !!refs?.every(isExactConnectedAccountSelectionInputLeaf)
      && !!scalar?.every(isExactOrNullableConnectedAccountSelectionInputLeaf)
      && declaredInputLeavesAgree(scalar);
  }
  if (!binding.nativeServicePath && !binding.alternativePaths?.length) {
    const leaves = resolveDeclaredInputLeaves(inputSchema, binding.path);
    return leaves !== null && leaves.every(isExactOrNullableConnectedAccountSelectionInputLeaf)
      && declaredInputLeavesAgree(leaves);
  }
  const accountPaths = [binding.path, ...(binding.alternativePaths ?? [])];
  const paths = [...accountPaths, ...(binding.nativeServicePath ? [binding.nativeServicePath] : [])];
  const selections = resolveDeclaredSelections(inputSchema, paths.map(path => path.split('.')));
  if (selections.length === 0 || !selections.every(leaves => {
    const selected = leaves.flatMap((leaf, index) => leaf === undefined ? [] : [{ leaf, index }]);
    if (selected.length !== 1) return false;
    const selection = selected[0]!;
    return selection.index < accountPaths.length ? isExactConnectedAccountSelectionInputLeaf(selection.leaf)
      : isExactQualifiedServiceInputLeaf(selection.leaf);
  })) return false;
  const accounts = selections.flatMap(leaves => leaves.slice(0, accountPaths.length).flatMap(leaf => leaf ? [leaf] : []));
  const services = selections.flatMap(leaves => leaves.slice(accountPaths.length).flatMap(leaf => leaf ? [leaf] : []));
  return (accounts.length === 0 || declaredInputLeavesAgree(accounts))
    && (services.length === 0 || declaredInputLeavesAgree(services));
}

function purposeBindingIdentityIssues(bindings: readonly PluginActionConnectedAccountPurposeBindingV2[]): readonly Readonly<{
  index: number; field: 'path' | 'purpose';
}>[] {
  const paths = new Set<string>();
  const purposes = new Set<string>();
  const issues: { index: number; field: 'path' | 'purpose' }[] = [];
  bindings.forEach((binding, index) => {
    const declaredPaths = [binding.path, ...(binding.alternativePaths ?? []), ...(binding.nativeServicePath ? [binding.nativeServicePath] : []),
      ...(binding.manyPath ? [binding.manyPath] : [])];
    let duplicatePath = false;
    for (const path of declaredPaths) {
      if (paths.has(path)) duplicatePath = true;
      paths.add(path);
    }
    if (duplicatePath) issues.push({ index, field: 'path' });
    if (purposes.has(binding.purpose)) issues.push({ index, field: 'purpose' });
    purposes.add(binding.purpose);
  });
  return issues;
}

/**
 * Verifies the bounded, exact declaration shared by Action inputs and
 * Automation Event source configs. Every representable arm proves an exact
 * credential selection or an explicitly declared native service. Consumers never infer
 * credential authority from field names or value shapes.
 */
export function hasValidPluginConnectedAccountPurposeBindingsV2(
  inputSchema: PluginJsonSchemaV2 | undefined,
  purposeBindings: readonly PluginActionConnectedAccountPurposeBindingV2[],
): boolean {
  if (purposeBindings.length === 0) return true;

  if (purposeBindingIdentityIssues(purposeBindings).length > 0) return false;

  const traversableInputSchema = declaresTraversableObjectInput(inputSchema)
    ? inputSchema
    : undefined;
  if (!traversableInputSchema) return false;
  return purposeBindings.every((binding) => {
    return hasValidPurposeBindingInputLeaves(traversableInputSchema, binding);
  });
}

function widgetMatchesInputLeaf(
  field: Readonly<{ widget: ActionInputWidget; connectedAccountOptions?: true; inputType?: unknown }>,
  inputLeaf: PluginJsonSchemaV2,
): boolean {
  if (field.connectedAccountOptions === true) {
    // A nullable credential selection preserves optional setup inputs.
    return field.widget === 'select' && isExactOrNullableConnectedAccountSelectionInputLeaf(inputLeaf);
  }
  // Typed choices carry schema-admitted JSON, not only the incumbent string dialect.
  // The target's pre-dispatch input admission also enforces the resolved type schema.
  if (field.inputType && field.widget === 'select') return true;
  if (field.inputType && field.widget === 'multiselect') return inputLeaf.type === 'array';
  // Public DSL unions and literals need not emit an explicit type. Each union
  // arm must support the widget; this refinement does not change credential
  // leaf traversal or the exact Connected Account checks above.
  const alternatives = expandDeclaredInputAlternatives(inputLeaf);
  if (alternatives.length !== 1 || alternatives[0] !== inputLeaf) {
    return alternatives.every((alternative) => widgetMatchesInputLeaf(field, alternative));
  }
  let type = inputLeaf.type;
  if (type === undefined) {
    const literal = inputLeaf.const;
    if (typeof literal === 'string') type = 'string';
    else if (typeof literal === 'boolean') type = 'boolean';
    else if (typeof literal === 'number') type = Number.isInteger(literal) ? 'integer' : 'number';
  }
  switch (field.widget) {
    case 'text':
    case 'url':
    case 'secret':
    case 'textarea':
    case 'select':
      return type === 'string';
    case 'number':
      return type === 'number' || type === 'integer';
    case 'integer':
      return type === 'integer';
    case 'text_list':
    case 'multiselect':
      return inputLeaf.type === 'array' && !Array.isArray(inputLeaf.items) && inputLeaf.items?.type === 'string';
    case 'boolean':
      return type === 'boolean';
    case 'date_range':
      return type === 'object';
    case 'database_values':
      return type === 'array';
    case 'json':
      return true;
  }
}

function resolvePluginLocalizedActionInputText(value: PluginLocalizedStringV2): string {
  return resolvePluginLocalizedStringV2Text(value);
}

/**
 * Plugins author localized presentation facts; the Action catalog projects one
 * resolved descriptor used by every host presentation surface.
 */
export function normalizePluginActionInputHintsV2(
  inputHints: PluginActionInputHintsV2 | undefined,
  inputSchema?: PluginJsonSchemaV2,
  resolveText = resolvePluginLocalizedActionInputText,
): ActionInputHints | undefined {
  const authored = inputHints === undefined ? undefined
    : normalizeActionInputHintsText(inputHints, resolveText);
  // A field-only empty declaration opts out; form copy alone still derives fields.
  if (authored?.fields.length === 0 && authored.title === undefined
    && authored.description === undefined && authored.submitLabel === undefined) return authored;
  return deriveActionInputHints(inputSchema, authored);
}

/**
 * The host presentation of completed Action input hints: every field the schema
 * completes, with the author's own fields and form copy kept as authored so the
 * presenting host resolves their translations. Each projection producer reads this.
 */
export function overlayPluginActionAuthoredInputHintsV2(
  completed: ActionInputHints,
  authored: PluginActionInputHintsV2 | undefined,
): PluginActionInputHintsV2 {
  const authoredByPath = new Map(authored?.fields.map(field => [field.path, field]));
  return { ...completed, ...authored, fields: completed.fields.map(field => authoredByPath.get(field.path) ?? field) };
}

/** Normalizes the bounded author declaration into the incumbent Action slash field. */
export function normalizePluginActionSlashV2(
  slash: PluginActionSlashV2 | undefined,
): ActionDefinitionSlashV1 {
  return slash ? { tokens: [...slash.tokens] } : null;
}

const PluginActionToolV2Schema = lazyZodSchema(() => z.strictObject({
  name: z.string().check(z.trim(), z.minLength(1)),
  title: z.optional(PluginLocalizedStringV2Schema),
  description: z.optional(PluginLocalizedStringV2Schema),
  examples: z.optional(PluginActionDefinitionExamplesV1Schema),
  promptSnippet: PluginOptionalStringSchema,
  promptGuidelines: z.optional(z.array(z.string().check(z.trim(), z.minLength(1)))),
}));

const PluginActionCliV2Schema = lazyZodSchema(() => z.strictObject({
  path: z.array(z.string().check(z.trim(), z.minLength(1))).check(z.minLength(1)),
  aliases: z.optional(z.array(z.array(z.string().check(z.trim(), z.minLength(1))).check(z.minLength(1)))),
  visibility: z.optional(z.enum(['default', 'advanced'])),
  tmux: z.optional(z.enum(['inherit', 'required', 'forbidden'])),
}));

/** One declared operand projection shared by Action input and Event payload. */
export const PluginSubjectProjectionV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('plugin'),
  subjectKindId: asProtocolZod(PluginContributionLocalIdSchema),
  identityField: ActionInputPathSchema,
}));
export type PluginSubjectProjectionV1 = z.infer<typeof PluginSubjectProjectionV1Schema>;

export const PluginActionApprovalScopeV2Schema = lazyZodSchema(() => z.union([
  z.literal('environment'),
  z.literal('healthCheck'),
  PluginSubjectProjectionV1Schema,
]));
export type PluginActionApprovalScopeV2 = z.infer<typeof PluginActionApprovalScopeV2Schema>;

export const PluginActionContributionV2Schema = lazyZodSchema(() => z.strictObject({
  id: asProtocolZod(PluginContributionLocalIdSchema),
  title: PluginLocalizedStringV2Schema,
  /** Explicit exception for a mounted UI Action that has a real person-only reason. */
  personOnly: z.optional(z.literal(true)),
  confirmVerb: z.optional(PluginLocalizedStringV2Schema),
  irreversible: z.optional(z.literal(true)),
  description: z.optional(PluginLocalizedStringV2Schema),
  icon: z.optional(PluginActionIconV2Schema),
  scopes: z.array(PluginActionScopeV2Schema).check(z.minLength(1)),
  /** Declares the admitted Environment or plugin-owned operand for this Action. */
  approvalScope: z.optional(PluginActionApprovalScopeV2Schema),
  /** Retains executable operands only in the existing live approval waiter. */
  approvalInputCustody: z.optional(z.literal('live_only')),
  /** Confidential values consumed by the existing approval and diagnostic presenters. */
  secretInputPaths: z.optional(z.array(ActionInputPathSchema)),
  surfaces: z.array(PluginActionSurfaceV2Schema).check(z.minLength(1)),
  execution: PluginActionDeclaredExecutionV2Schema,
  operation: z.optional(ActionOperationDeclarationV1Schema),
  sessionTarget: z.optional(ActionSessionTargetDeclarationV1Schema),
  placementBindings: z.optional(PluginActionPlacementBindingsV2Schema),
  slash: z.optional(PluginActionSlashV2Schema),
  tool: z.optional(PluginActionToolV2Schema),
  cli: z.optional(PluginActionCliV2Schema),
  toolExposure: z.optional(ActionToolExposureSchema),
  inputSchema: z.optional(PluginJsonSchemaV2Schema),
  contextualDefaults: z.optional(ActionContextualDefaultsSchema),
  inputHints: z.optional(PluginActionInputHintsV2Schema),
  connectedAccountPurposeBindings: z.optional(z.array(
    PluginActionConnectedAccountPurposeBindingV2Schema,
  ).check(z.maxLength(8))),
  resultSchema: z.optional(PluginJsonSchemaV2Schema),
  widgetMetric: z.optional(PluginActionWidgetMetricV1Schema),
  availability: z.optional(PluginActionAvailabilityV2Schema),
  hostAccess: z.optional(z.array(PluginHostAccessRequestIdV2Schema).check(z.minLength(1), z.superRefine((values, ctx) => {
    const seen = new Set<string>();
    values.forEach((value, index) => {
      if (seen.has(value)) ctx.addIssue({ code: 'custom', path: [index], message: 'Duplicate hostAccess request id.' });
      seen.add(value);
    });
  }))),
  priority: z.optional(z.number().check(z.int())),
  dangerLevel: PluginActionDangerLevelV2Schema,
  readOnly: z.optional(z.union([z.boolean(), InputPredicateSchema])),
  /** Changes something that belongs to the Account it runs as; always, or for a matching input. Another person's request can't do that. */
  changesAccount: z.optional(z.union([z.boolean(), InputPredicateSchema])),
  /** Answers with the Account's own content from outside the asking Session's Project; always, or for a matching input. It
   * gets the same refusal: this is a plugin Action's own form of what `readsAccountContentV1` answers for the core Actions. */
  readsAccountContent: z.optional(z.union([z.boolean(), InputPredicateSchema])),
  // What this Action hands back from a computer: files, clipboard, downloads or screen.
  // It doesn't say whether the result holds encrypted Account content; transcripts and
  // conversation search return `none`. Never use it to decide decryption.
  returnsContent: z.optional(ActionReturnsContentV1Schema),
  confirmation: z.optional(PluginActionConfirmationV2Schema),
  confirmationWhen: z.optional(PluginActionConfirmationWhenV2Schema),
}).check(z.superRefine((value, ctx) => {
  if (value.widgetMetric && (value.dangerLevel !== 'safe' || value.readOnly !== true || !value.surfaces.includes('ui') || value.confirmation || value.confirmationWhen || !value.resultSchema)) {
    ctx.addIssue({ code: 'custom', path: ['widgetMetric'], message: 'A widget metric requires a UI-readable Action with a result schema and no confirmation.' });
  }
  if (value.operation && value.execution.target !== 'daemon') {
    ctx.addIssue({
      code: "custom",
      path: ['operation'],
      message: 'Tracked operations require daemon Action execution.',
    });
  }
  if (value.slash && !value.surfaces.includes('ui')) {
    ctx.addIssue({
      code: "custom",
      path: ['slash'],
      message: 'Composer slash metadata requires the UI Action surface.',
    });
  }
  if (pluginActionRequiresPlacement(value.surfaces) && !value.placementBindings) {
    ctx.addIssue({
      code: "custom",
      path: ['placementBindings'],
      message: 'UI plugin actions must declare an explicit placement decision.',
    });
  }
  // Confirmation also protects sensitive reads; dangerLevel describes effects,
  // not whether disclosure needs a present-user decision.
  if (pluginActionRequiresConfirmationPresentation(value.surfaces, value.dangerLevel) && !value.confirmation) {
    ctx.addIssue({
      code: "custom",
      path: ['confirmation'],
      message: 'Non-safe plugin actions must declare host confirmation metadata.',
    });
  }

  const inputSchema = value.inputSchema;
  const sessionReadSet = isActionSessionReadSetV1(value.sessionTarget);
  if (sessionReadSet && value.readOnly !== true) {
    ctx.addIssue({
      code: 'custom', path: ['sessionTarget', 'field'],
      message: 'Session read sets require an explicitly read-only Action.',
    });
  }
  const sessionTargetLeaves = value.sessionTarget && declaresTraversableObjectInput(inputSchema)
    ? resolveDeclaredInputLeaves(inputSchema!, sessionReadSet
        ? `${value.sessionTarget.field.slice(0, -1)}[]` : value.sessionTarget.field,
      sessionReadSet ? 'review-field' : 'conditional-field') : null;
  // Account-only union arms may omit the operand. Each arm declaring it must
  // declare a string arm for concrete ids supplied by the existing target front door.
  if (value.sessionTarget && (!sessionTargetLeaves?.length
    || !sessionTargetLeaves.every(leaf => expandDeclaredInputAlternatives(leaf).some(arm => arm.type === 'string')))) {
    ctx.addIssue({
      code: 'custom', path: ['sessionTarget', 'field'],
      message: 'Session target must identify a declared object input operand.',
    });
  }
  if (value.contextualDefaults) {
    if (!declaresTraversableObjectInput(inputSchema)) {
      ctx.addIssue({
        code: "custom",
        path: ['inputSchema'],
        message: 'Contextual defaults require an object inputSchema.',
      });
    } else {
      for (const [field] of Object.entries(value.contextualDefaults)) {
        const leaves = resolveDeclaredInputLeaves(inputSchema!, field);
        if (!leaves || !leaves.every((leaf) => leaf.type === 'string')) {
          ctx.addIssue({
            code: "custom",
            path: ['contextualDefaults', field],
            message: 'Contextual defaults must target a declared root string input field.',
          });
        }
      }
    }
  }
  const purposeBindings = value.connectedAccountPurposeBindings ?? [];
  for (const { index, field } of purposeBindingIdentityIssues(purposeBindings)) {
    ctx.addIssue({ code: 'custom', path: ['connectedAccountPurposeBindings', index, field],
      message: field === 'path' ? 'Connected Account credential-ref paths must map to exactly one purpose.'
        : 'Connected Account purposes must map to exactly one credential selection.' });
  }
  const traversableInputSchema = declaresTraversableObjectInput(inputSchema) ? inputSchema : undefined;
  const checkConfirmationFields = (fields: readonly PluginActionConfirmationInputFieldV2[] | undefined, prefix: readonly string[]) => {
    fields?.forEach((field, index) => {
      const parent = field.path.split('.').slice(0, -1).join('.');
      for (const accountPath of field.preview?.accountPaths ?? []) {
        const leaves = traversableInputSchema && resolveDeclaredInputLeaves(traversableInputSchema, accountPath, 'review-field');
        if (accountPath.split('.').slice(0, -1).join('.') === parent
          && leaves?.every(isExactOrNullableConnectedAccountSelectionInputLeaf)) continue;
        ctx.addIssue({
          code: 'custom',
          path: [...prefix, 'inputFields', index, 'preview', 'accountPaths'],
          message: 'Post account preview paths must identify exact account operands beside the post parts.',
        });
      }
      if (traversableInputSchema && resolveDeclaredInputLeaves(traversableInputSchema, field.path, 'review-field')) return;
      ctx.addIssue({
        code: 'custom',
        path: [...prefix, 'inputFields', index, 'path'],
        message: 'Confirmation input fields must resolve to a declared inputSchema leaf.',
      });
    });
  };
  checkConfirmationFields(value.confirmation?.inputFields, ['confirmation']);
  checkConfirmationFields(value.confirmation?.variant?.inputFields, ['confirmation', 'variant']);
  if (purposeBindings.length > 0 && !traversableInputSchema) {
    ctx.addIssue({
      code: "custom",
      path: ['inputSchema'],
      message: 'Connected Account purpose bindings require an object inputSchema.',
    });
  }
  if (traversableInputSchema) {
    purposeBindings.forEach((binding, index) => {
      if (!hasValidPurposeBindingInputLeaves(traversableInputSchema, binding)) {
        ctx.addIssue({
          code: "custom",
          path: ['connectedAccountPurposeBindings', index, 'path'],
          message: 'Connected Account purpose bindings must target one exact credential selection or declared native service in every input arm.',
        });
      }
    });
  }

  const inputHints = value.inputHints;
  if (!inputHints || inputHints.fields.length === 0) return;
  if (!traversableInputSchema) {
    ctx.addIssue({
      code: "custom",
      path: ['inputSchema'],
      message: 'Plugin Actions with input fields must declare an object inputSchema.',
    });
    return;
  }
  inputHints.fields.forEach((field, index) => {
    const nativeBinding = field.connectedAccountOptions === true
      ? purposeBindings.find(binding => binding.path === field.path && binding.nativeServicePath)
      : undefined;
    const inputLeaves = resolveDeclaredInputLeaves(traversableInputSchema, field.path,
      nativeBinding || field.visibleWhen !== undefined && field.connectedAccountOptions !== true ? 'conditional-field' : 'every-arm');
    if (!inputLeaves) {
      ctx.addIssue({
        code: "custom",
        path: ['inputHints', 'fields', index, 'path'],
        message: 'Plugin Action input fields must resolve to a declared inputSchema leaf.',
      });
      return;
    }
    if (inputLeaves.every((inputLeaf) => widgetMatchesInputLeaf(field, inputLeaf))) return;
    ctx.addIssue({
      code: "custom",
      path: ['inputHints', 'fields', index, 'widget'],
      message: 'Plugin Action input widget does not match its declared inputSchema leaf.',
    });
  });
})));
export type PluginActionContributionV2 = z.infer<typeof PluginActionContributionV2Schema>;
