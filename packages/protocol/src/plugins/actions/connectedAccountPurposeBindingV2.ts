import type { PluginJsonSchemaV2 } from '../contributions/publicTypes.js';
import { ConnectedAccountActionFormSharedSelectionV1Schema, connectedAccountActionFormSelectionV1JsonSchema } from '../../connect/connectedAccountPurposeBindings.js';
import { expandDeclaredInputAlternatives, resolveDeclaredInputLeaves } from './inputSchemaTraversal.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { InputPathSchema, readInputPath } from '../../inputs/inputPredicates.js';
import { ConnectedAccountPurposeIdSchema } from '../../connect/connectedAccountPurposeIdentity.js';

/** An exact credential-ref field mapped to one declared Connected Account purpose. */
export const PluginActionConnectedAccountPurposeBindingV2Schema = lazyZodSchema(() => z.strictObject({
  path: InputPathSchema,
  /** Optional list of exact selections for one finite Action, such as targets.[].account. */
  manyPath: z.optional(InputPathSchema),
  /** Alternative input arms select the same purpose through exactly one of these paths. */
  alternativePaths: z.optional(z.array(InputPathSchema)),
  purpose: ConnectedAccountPurposeIdSchema,
  /** The Action only needs the reference and connection state of one explicit Account. */
  referenceAndStateOnly: z.optional(z.literal(true)),
  /** Companion path for a machine-native service selection instead of an account ref. */
  nativeServicePath: z.optional(InputPathSchema),
}));
export type PluginActionConnectedAccountPurposeBindingV2 = z.infer<typeof PluginActionConnectedAccountPurposeBindingV2Schema>;

/** The declared selectors shared by approval, schema compaction, and execution. */
export function readConnectedAccountPurposeBindingSelectors({
  path, alternativePaths, nativeServicePath, manyPath,
}: PluginActionConnectedAccountPurposeBindingV2) {
  const accountPaths = [path, ...(alternativePaths ?? [])];
  return {
    accountPaths, nativeServicePath, manyPath,
    allPaths: [...accountPaths, ...(nativeServicePath ? [nativeServicePath] : []), ...(manyPath ? [manyPath] : [])],
  };
}

/** One declaration is traversable when every representable input arm is an object. */
export function declaresTraversableObjectInput(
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

type ConnectedAccountSelectionOptions = Readonly<{ teamSharesOnly: true }>;

let sharedSelectionSchemaKey: string | undefined;
let teamSelectionSchemaKey: string | undefined;

function isExactConnectedAccountSelectionInputLeaf(
  inputLeaf: PluginJsonSchemaV2,
  options?: ConnectedAccountSelectionOptions,
): boolean {
  if (inputLeaf.anyOf !== undefined) {
    sharedSelectionSchemaKey ??= canonicalDeclaredSchemaJson(connectedAccountActionFormSelectionV1JsonSchema());
    teamSelectionSchemaKey ??= canonicalDeclaredSchemaJson(connectedAccountActionFormSelectionV1JsonSchema({ teamSharesOnly: true }));
    const candidate = canonicalDeclaredSchemaJson(inputLeaf);
    if (candidate === teamSelectionSchemaKey
      || (!options?.teamSharesOnly && candidate === sharedSelectionSchemaKey)) return true;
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

export function isExactOrNullableConnectedAccountSelectionInputLeaf(
  inputLeaf: PluginJsonSchemaV2,
): boolean {
  return isExactOrNullableSelection(inputLeaf);
}

function isExactOrNullableSelection(
  inputLeaf: PluginJsonSchemaV2,
  options?: ConnectedAccountSelectionOptions,
): boolean {
  if (isExactConnectedAccountSelectionInputLeaf(inputLeaf, options)) return true;
  const alternatives = inputLeaf.oneOf ?? inputLeaf.anyOf;
  return alternatives?.length === 2
    && alternatives.some((alternative) => (
      alternative.type === 'null'
    ))
    && alternatives.some(leaf => isExactConnectedAccountSelectionInputLeaf(leaf, options)) === true;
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

export function hasValidPurposeBindingInputLeaves(
  inputSchema: PluginJsonSchemaV2,
  binding: PluginActionConnectedAccountPurposeBindingV2,
  options?: ConnectedAccountSelectionOptions,
): boolean {
  const { accountPaths, nativeServicePath, manyPath, allPaths } = readConnectedAccountPurposeBindingSelectors(binding);
  if (manyPath) {
    if (nativeServicePath || accountPaths.length > 1) return false;
    const [listPath, itemPath, ...extra] = manyPath.split('.[].');
    if (!listPath || !itemPath || extra.length) return false;
    const listLeaves = resolveDeclaredInputLeaves(inputSchema, listPath, 'conditional-field');
    const refs = resolveDeclaredInputLeaves(inputSchema, manyPath, 'review-field');
    const scalar = resolveDeclaredInputLeaves(inputSchema, binding.path, 'conditional-field');
    return !!listLeaves?.every(leaf => leaf.type === 'array')
      && !!refs?.every(leaf => isExactConnectedAccountSelectionInputLeaf(leaf, options))
      && !!scalar?.every(leaf => isExactOrNullableSelection(leaf, options))
      && declaredInputLeavesAgree(scalar);
  }
  if (!nativeServicePath && accountPaths.length === 1) {
    const leaves = resolveDeclaredInputLeaves(inputSchema, binding.path);
    return leaves !== null && leaves.every(leaf => isExactOrNullableSelection(leaf, options))
      && declaredInputLeavesAgree(leaves);
  }
  const selections = resolveDeclaredSelections(inputSchema, allPaths.map(path => path.split('.')));
  if (selections.length === 0 || !selections.every(leaves => {
    const selected = leaves.flatMap((leaf, index) => leaf === undefined ? [] : [{ leaf, index }]);
    if (selected.length !== 1) return false;
    const selection = selected[0]!;
    return selection.index < accountPaths.length ? isExactConnectedAccountSelectionInputLeaf(selection.leaf, options)
      : isExactQualifiedServiceInputLeaf(selection.leaf);
  })) return false;
  const accounts = selections.flatMap(leaves => leaves.slice(0, accountPaths.length).flatMap(leaf => leaf ? [leaf] : []));
  const services = selections.flatMap(leaves => leaves.slice(accountPaths.length).flatMap(leaf => leaf ? [leaf] : []));
  return (accounts.length === 0 || declaredInputLeavesAgree(accounts))
    && (services.length === 0 || declaredInputLeavesAgree(services));
}

export const PERSONAL_ACCOUNT_SHARE_NOT_RETAINABLE = 'personal_account_share_not_retainable';

export function readRetainedAccountSelectionIssue(
  schema: PluginJsonSchemaV2 | undefined,
  bindings: readonly PluginActionConnectedAccountPurposeBindingV2[] | undefined,
  input: unknown,
): Readonly<{ path: readonly string[]; code: typeof PERSONAL_ACCOUNT_SHARE_NOT_RETAINABLE; message: string }> | undefined {
  if (!schema) return;
  for (const binding of bindings ?? []) {
    const path = readConnectedAccountPurposeBindingSelectors(binding).accountPaths.find(path => {
      const selection = ConnectedAccountActionFormSharedSelectionV1Schema.safeParse(readInputPath(input, path));
      return selection.success && selection.data.teamId === null;
    });
    if (path && hasValidPurposeBindingInputLeaves(schema, binding, { teamSharesOnly: true })) {
      return { path: path.split('.'), code: PERSONAL_ACCOUNT_SHARE_NOT_RETAINABLE,
        message: 'Use your own connected account or an account shared by a Team.' };
    }
  }
}

export function purposeBindingIdentityIssues(bindings: readonly PluginActionConnectedAccountPurposeBindingV2[]): readonly Readonly<{
  index: number; field: 'path' | 'purpose';
}>[] {
  const paths = new Set<string>();
  const purposes = new Set<string>();
  const issues: { index: number; field: 'path' | 'purpose' }[] = [];
  bindings.forEach((binding, index) => {
    const { allPaths } = readConnectedAccountPurposeBindingSelectors(binding);
    let duplicatePath = false;
    for (const path of allPaths) {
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
  options?: ConnectedAccountSelectionOptions,
): boolean {
  if (purposeBindings.length === 0) return true;

  if (purposeBindingIdentityIssues(purposeBindings).length > 0) return false;

  const traversableInputSchema = declaresTraversableObjectInput(inputSchema)
    ? inputSchema
    : undefined;
  if (!traversableInputSchema) return false;
  return purposeBindings.every((binding) => {
    return hasValidPurposeBindingInputLeaves(traversableInputSchema, binding, options);
  });
}
