import { sameStrictJsonValue, StrictJsonValueSchema, type JsonValue } from '../json/strictJsonValue.js';
import type { ActionSpec } from './actionSpecs.js';
import { matchesConfidentialInputPath, readActionSecretInputPaths, registerAuthoredActionInputHints } from './actionInputHintsRuntime.js';
import { ARTIFACT_EXPORT_ACTION_ID_V1, ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1 } from '../artifacts/artifactActionIdsV1.js';
import { WIDGET_INSTANCE_ACTION_IDS_V1 } from '../widgets/instanceIdsV1.js';
import { ActionInputPathSchema, type ActionInputFieldHint, type ActionInputHints } from './actionInputHints.js';
import { isUrlJsonSchemaFormat, zodSchemaToJsonSchemaObject, type JsonSchemaObject } from './actionInputJsonSchema.js';
import { readActionSchemaTopLevelFieldNames } from './actionCliProjection.js';
import { completeFixedInputFields, fixedInputVisibility } from '../inputs/inputFieldRuntime.js';
import { InputPrimitiveSchema, type InputPredicate } from '../inputs/inputPredicates.js';
import { SESSION_ID_INPUT_OPTIONS_SOURCE_ID } from '../inputs/inputTypes.js';
import { dereferenceSchemaNode } from '../plugins/actions/inputSchemaTraversal.js';

const localInputKinds = {
  machine: /^(?:machine|machines|membershipMachines|deviceOverride)$|(?:[Mm]achine|[Dd]evice)Ids?$/u,
  session: /^(?:session|boundSession|conversationSessionAddress|lifetimeSession|sessionChoice|sourceSession|targetSession)$|[Ss]ession(?:Ids?|Ref)$/u,
  account: /^(?:account|accountGrants|accountSettings|profile|profiles|profileSelections)$|(?:[Aa]ccount|[Pp]rofile)Ids?$/u,
  connection: /^(?:providerConnection|connectedAccountBinding|connectedAccountTarget|connectedAccountModel)$|[Cc]onnectionIds?$/u,
  credential: /^(?:brokerCredential|providerSigningSecret|connectedAccountCredentialMutation|credential|credentials|credentialTeamSelection|hostedCredential|requiredTeamCredential|secretBindings|secretReferenceOverlay|secretValues|secrets|selectedSecrets|targetCredential|teamCredential|teamCredentialBindings|teamCredentialModel|teamCredentialResources)$|(?:[Cc]redential|[Ss]ecret)(?:Ids?|Ref|ResourceIds?|SlotId)$/u,
  environment: /^(?:env|envByPlatform|envPatch|environmentVariables|extraEnvironmentVariables)$/u,
  folder: /^(?:cwd|directory|directoryHint|folder|path|paths|projectRoot|workspaceRoot|workspaceSessionRelativeCwd|selectPaths|replaceConflictPaths)$|[Ff]olderIds?$|(?:[Aa]rchive|[Ff]ile|[Ff]older|[Nn]ew|[Oo]ut|[Oo]utput|[Pp]arent|[Pp]revious|[Rr]oot|[Ss]ource|[Tt]arget|[Uu]pload|[Ww]orktree)Paths?$/u,
  team: /^(?:team|teamGrants)$|[Tt]eam(?:Ids?|MembershipId)$/u,
  project: /^(?:project|projectContext|projectScope|workspace)$|(?:[Pp]roject|[Ww]orkspace)(?:Ids?|Key|Ref|RefId|SourceId)$/u,
} as const;

function declaresInputPath(schema: JsonSchemaObject, path: readonly string[]): boolean {
  const [field, ...rest] = path;
  if (field === undefined) return true;
  if (isSchema(schema.items) && declaresInputPath(schema.items, path)) return true;
  return objectAlternatives(schema).some(arm => {
    const declared = isSchema(arm.properties) && Object.hasOwn(arm.properties, field) ? arm.properties[field] : undefined;
    // A record's free key leads to declared fields, but its own name says nothing about its value.
    const child = declared ?? (rest.length > 0 ? arm.additionalProperties : undefined);
    return isSchema(child) && declaresInputPath(child, rest);
  });
}

/** Read local kinds in the Action's input grammar, including declared fields inside structured inputs. */
export function readActionInputLocalKinds(spec: ActionSpec | undefined) {
  const authorInputSchema = spec?.clientActionDomainInputSchema ?? spec?.inputSchema;
  const schema = authorInputSchema && zodSchemaToJsonSchemaObject(authorInputSchema, { unrepresentable: 'any' });
  const confidential = spec ? readActionSecretInputPaths(spec, {}, { includeInactive: true }).map(path => path.split('.')) : [];
  return {
    schema,
    isSessionTarget: (path: readonly string[]) => spec?.sessionTarget?.field === path.join('.'),
    read(fullPath: readonly string[]): keyof typeof localInputKinds | undefined {
      if (confidential.some(path => matchesConfidentialInputPath(path, fullPath))) return 'credential';
      const path = fullPath.filter(segment => segment !== '[]' && !/^\d+$/u.test(segment));
      // Everything below an environment is a value its author typed, whatever its variable is called.
      const environment = path.findIndex((segment, index) => localInputKinds.environment.test(segment)
        && (index === 0 || (schema && declaresInputPath(schema, path.slice(0, index + 1)))));
      if (environment !== -1) return 'environment';
      const field = path.at(-1);
      if (!field) return undefined;
      const key = path.join('.');
      if (spec?.sessionTarget?.field === key) return 'session';
      if (path.length > 1 && (!schema || !declaresInputPath(schema, path))
        && !spec?.inputHints?.fields.some(hint => hint.path === key || hint.path === fullPath.join('.'))) return undefined;
      // These schemas already scope their paths to the recipient workspace or Widget input.
      if (key === 'path' && (spec?.id === ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1 || spec?.id === ARTIFACT_EXPORT_ACTION_ID_V1)) return undefined;
      if (key === 'paths' && WIDGET_INSTANCE_ACTION_IDS_V1.some(id => id === spec?.id)) return undefined;
      return (Object.keys(localInputKinds) as (keyof typeof localInputKinds)[]).find(kind => localInputKinds[kind].test(field));
    },
  };
}

function isSchema(value: unknown): value is JsonSchemaObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function objectAlternatives(schema: JsonSchemaObject): readonly JsonSchemaObject[] {
  if (isSchema(schema.properties)) return [schema];
  const alternatives = schema.anyOf ?? schema.oneOf;
  if (!Array.isArray(alternatives)) return [schema];
  return alternatives.flatMap(arm => isSchema(arm) ? objectAlternatives(arm) : []);
}

/** An undeclared key reads in sentence case ("expiresAt" → "Expires at"); a declared schema title always wins. */
function fieldTitle(path: string): string {
  const words = path.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A switch that can only be on names that one value: off leaves the key out. */
function onlySwitchValue(schema: JsonSchemaObject): Pick<ActionInputFieldHint, 'options'> {
  return typeof schema.const === 'boolean' ? { options: [{ value: schema.const, label: String(schema.const) }] } : {};
}

function fieldPresentation(position: JsonSchemaObject, root: JsonSchemaObject): Pick<ActionInputFieldHint, 'widget' | 'options' | 'listSeparator'> {
  const schema = dereferenceSchemaNode(position, root, 'bare');
  // Composable literal unions declare the same choices as a string enum.
  const alternatives = schema.anyOf ?? schema.oneOf;
  if (!schema.$ref && !schema.allOf && Array.isArray(alternatives) && alternatives.length > 0
    && alternatives.every(arm => isSchema(arm) && typeof arm.const === 'string' && arm.const.length > 0)) {
    return { widget: 'select', options: alternatives.map(arm => ({ value: arm.const as string, label: arm.const as string })) };
  }
  // The full input parser still owns constraints, branches and opaque values.
  if (schema.$ref || schema.anyOf || schema.oneOf || schema.allOf || Array.isArray(schema.type)) return { widget: 'json' };
  const choices = Array.isArray(schema.enum) && schema.enum.length > 0
    && schema.enum.every(value => typeof value === 'string' && value.length > 0) ? schema.enum : undefined;
  if (choices) return { widget: 'select', options: choices.map(value => ({ value, label: value })) };
  if (schema.enum) return { widget: 'json' };
  switch (schema.type) {
    case 'string': return { widget: isUrlJsonSchemaFormat(schema.format) ? 'url' : 'text' };
    case 'boolean': return { widget: 'boolean', ...onlySwitchValue(schema) };
    case 'number': return { widget: 'number' };
    case 'integer': return { widget: 'integer' };
    case 'array': {
      if (!isSchema(schema.items)) return { widget: 'json' };
      const itemSchema = dereferenceSchemaNode(schema.items, root, 'bare');
      if (itemSchema.type !== 'string') return { widget: 'json' };
      const item = fieldPresentation(itemSchema, root);
      return item.widget === 'select' ? { widget: 'multiselect', options: item.options }
        : item.widget === 'text' || item.widget === 'url' ? { widget: 'text_list', listSeparator: 'newline' } : { widget: 'json' };
    }
    default: return { widget: 'json' };
  }
}

/** Find the required operands that distinguish each arm supplying a fixed field. */
function fixedFieldRequirement(
  key: string, alternatives: readonly JsonSchemaObject[], prefix: string, root: JsonSchemaObject,
): InputPredicate | undefined {
  const declaring = alternatives.filter(arm => isSchema(arm.properties) && Object.hasOwn(arm.properties, key));
  const otherArms = alternatives.filter(arm => !declaring.includes(arm));
  if (otherArms.length === 0 || !declaring.every(arm => Array.isArray(arm.required) && arm.required.includes(key))) return;
  const selectors: InputPredicate[] = [];
  for (const arm of declaring) {
    const required = Array.isArray(arm.required) ? arm.required : [];
    let selector: InputPredicate | undefined;
    for (const name of required) {
      if (typeof name !== 'string' || name === key || name.includes('.')) continue;
      const path = prefix ? `${prefix}.${name}` : name;
      if (!ActionInputPathSchema.safeParse(path).success) continue;
      const property = isSchema(arm.properties) && arm.properties[name];
      if (!isSchema(property)) continue;
      const fixed = InputPrimitiveSchema.safeParse(dereferenceSchemaNode(property, root, 'bare').const);
      const excludesOtherArms = otherArms.every(other => {
        if (!isSchema(other.properties) || !Object.hasOwn(other.properties, name)) return other.additionalProperties === false;
        const candidate = other.properties[name];
        if (!fixed.success || !isSchema(candidate)) return false;
        const alternative = dereferenceSchemaNode(candidate, root, 'bare');
        return Object.hasOwn(alternative, 'const') && !sameStrictJsonValue(alternative.const, fixed.data);
      });
      if (!excludesOtherArms) continue;
      if (fixed.success) {
        selector = { op: 'eq', path, value: fixed.data };
        break;
      }
      const schema = dereferenceSchemaNode(property, root, 'bare');
      if (schema.type === 'object' || schema.type === 'array') selector ??= { op: 'truthy', path };
    }
    if (selector === undefined) return;
    selectors.push(selector);
  }
  return selectors.length === 1 ? selectors[0] : { op: 'or', any: selectors };
}

/** Presentation only: authored semantics win; the unchanged schema admits complete inputs. */
export function deriveActionInputHints(
  schema: JsonSchemaObject | undefined,
  authored: ActionInputHints | undefined,
  hideFixedFields = true,
): ActionInputHints | undefined {
  if (!schema) return authored;
  const authoredFields = authored?.fields ?? [];
  const fields = [...authoredFields];
  let changed = false;
  const appendFields = (position: JsonSchemaObject, prefix: string, parentRequired: boolean): void => {
    // Authored fields that name one union arm's properties choose that arm: the form is that shape, with its own
    // widgets, and the other arms stay for callers that pass complete inputs.
    const authoredHere = new Set(authoredFields.filter(field => !prefix || field.path.startsWith(`${prefix}.`))
      .map(field => (prefix ? field.path.slice(prefix.length + 1) : field.path).split('.')[0]!));
    const allAlternatives = objectAlternatives(position);
    const chosen = authoredHere.size === 0 ? [] : allAlternatives.filter(arm => isSchema(arm.properties)
      && [...authoredHere].every(key => Object.prototype.hasOwnProperty.call(arm.properties, key)));
    const alternatives = chosen.length > 0 ? chosen : allAlternatives;
    const properties = new Map<string, JsonSchemaObject[]>();
    for (const alternative of alternatives) {
      if (!isSchema(alternative.properties)) continue;
      for (const [key, property] of Object.entries(alternative.properties)) {
        if (!isSchema(property)) continue;
        const variants = properties.get(key) ?? [];
        variants.push(property);
        properties.set(key, variants);
      }
    }
    for (const [key, variants] of properties) {
      const path = prefix ? `${prefix}.${key}` : key;
      // A literal dotted key is not a nested path in the shared input grammar.
      if (key.includes('.') || !ActionInputPathSchema.safeParse(path).success) continue;
      const property = variants[0]!;
      const requiredHere = alternatives.every(alternative => Array.isArray(alternative.required) && alternative.required.includes(key));
      const required = parentRequired && requiredHere;
      const authoredIndex = fields.findIndex(field => field.path === path);
      const fixedProperty = dereferenceSchemaNode(property, schema, 'bare');
      const hasOneValue = Object.hasOwn(fixedProperty, 'const')
        && variants.every(variant => sameStrictJsonValue(fixedProperty.const, dereferenceSchemaNode(variant, schema, 'bare').const));
      if (hideFixedFields && hasOneValue) {
        const fixed = StrictJsonValueSchema.safeParse(fixedProperty.const);
        const common = variants.length === alternatives.length;
        // An authored branch-specific field can be the person's way to select that arm.
        // Inside an optional group, the group itself brings the value once the person fills any of it.
        const requiredWhen = authoredIndex !== -1 ? undefined
          : parentRequired ? common ? undefined : fixedFieldRequirement(key, alternatives, prefix, schema)
            : requiredHere ? { op: 'truthy' as const, path: prefix } : undefined;
        // An authored optional value is a choice the person makes or leaves; only a required one has nothing to choose.
        if (fixed.success && (required || requiredWhen || (common && authoredIndex === -1))) {
          const field: ActionInputFieldHint = {
            ...fields[authoredIndex],
            path,
            title: fields[authoredIndex]?.title ?? fieldTitle(key),
            widget: fields[authoredIndex]?.widget ?? fieldPresentation(property, schema).widget,
            defaultValue: required || requiredWhen ? fixed.data : undefined,
            ...(requiredWhen ? { requiredWhen } : {}),
            visibleWhen: fixedInputVisibility(path),
          };
          if (authoredIndex === -1) fields.push(field);
          else fields[authoredIndex] = field;
          changed = true;
          continue;
        }
      }
      if (authoredIndex !== -1) {
        const field = fields[authoredIndex]!;
        if (hasOneValue && field.widget === 'boolean' && !field.options) {
          fields[authoredIndex] = { ...field, ...onlySwitchValue(fixedProperty) };
          changed = true;
        }
        continue;
      }
      if (authoredFields.some(field => field.path.startsWith(`${path}.`))) {
        // Retain the author's nested editor and fill its uncovered siblings,
        // without introducing an overlapping whole-object control.
        appendFields(variants.length === 1 ? variants[0]! : { anyOf: variants }, path, required);
        continue;
      }
      fields.push({
        path,
        title: typeof property.title === 'string' && property.title.trim() ? property.title : fieldTitle(key),
        ...(typeof property.description === 'string' && property.description.trim() ? { description: property.description } : {}),
        ...(alternatives.length > 1 ? { widget: 'json' as const } : fieldPresentation(property, schema)),
        ...(required ? { required: true } : {}),
      });
    }
  };
  appendFields(schema, '', true);
  return changed || fields.length !== authoredFields.length ? { ...authored, fields } : authored;
}

/** Supply missing constants for the arm selected by concrete, bound operands. */
export function completeActionSchemaConditionalInput(
  schema: JsonSchemaObject,
  input: Record<string, JsonValue>,
): Record<string, JsonValue> {
  if (isSchema(schema.properties) || (!Array.isArray(schema.anyOf) && !Array.isArray(schema.oneOf))) return input;
  // With no authored hints, this projection only declares top-level fields.
  const fields = deriveActionInputHints(schema, undefined)?.fields
    .filter(field => field.requiredWhen && !Object.hasOwn(input, field.path));
  return fields?.length ? completeFixedInputFields(fields, input) : input;
}

function withDerivedHints<T extends Readonly<{ inputSchema: ActionSpec['inputSchema']; inputHints?: ActionInputHints }>>(
  spec: T,
  readAuthoredHints = () => spec.inputHints,
  hideFixedFields = true,
  readSessionTargetField: () => string | undefined = () => undefined,
): T {
  const projected = { ...spec };
  registerAuthoredActionInputHints(projected, readAuthoredHints);
  Object.defineProperty(projected, 'inputHints', {
    configurable: true,
    enumerable: true,
    get() {
      // Prepare once on demand for this immutable catalog row, never eagerly
      // project the complete Action schema graph during Protocol module load.
      const derived = deriveActionInputHints(
        zodSchemaToJsonSchemaObject(spec.inputSchema, { unrepresentable: 'any' }), readAuthoredHints(), hideFixedFields,
      );
      // The declaration identifies the operational operand, including nested ones;
      // names alone cannot distinguish it from provenance or compare-and-set ids.
      const targetField = readSessionTargetField();
      const value = derived && targetField ? { ...derived, fields: derived.fields.map(field =>
        field.path === targetField && !field.inputType && !field.options
          && (!field.optionsSourceId || field.optionsSourceId === 'sessions')
          && (field.widget === 'text' || field.widget === 'json' || field.widget === 'select')
          ? { ...field, widget: 'select' as const, optionsSourceId: SESSION_ID_INPUT_OPTIONS_SOURCE_ID, allowCustomValue: field.allowCustomValue ?? true }
          : field) } : derived;
      Object.defineProperty(projected, 'inputHints', { value, enumerable: true });
      return value;
    },
  });
  return projected;
}

/** Complete the canonical and distinct caller-shape facets at their single owner. */
export function completeActionInputHints(spec: ActionSpec): ActionSpec {
  let completed: ActionSpec;
  // Read the completed row lazily: contextual defaults have their own catalog owner.
  const readSessionTargetField = () => spec.sessionTarget?.field
    ?? (completed.contextualDefaults?.sessionId === 'current_session' ? 'sessionId' : undefined);
  const api = spec.surfaceBindings?.api;
  const agent = spec.surfaceBindings?.agent;
  const mcp = spec.surfaceBindings?.mcp;
  const voice = spec.surfaceBindings?.voice;
  const toolHints = (binding: NonNullable<NonNullable<ActionSpec['surfaceBindings']>['agent']>) => withDerivedHints(binding, () => {
    const fields = readActionSchemaTopLevelFieldNames(binding.inputSchema);
    const authored = binding.inputHints ?? spec.inputHints;
    return fields && authored
      ? { ...authored, fields: authored.fields.filter(field => fields.has(field.path.split('.')[0]!)) }
      : authored;
  }, true, readSessionTargetField);
  const cli = spec.cli;
  completed = withDerivedHints({
    ...spec,
    ...(cli ? { cli: withDerivedHints({ ...cli,
      inputSchema: cli.inputSchema ?? spec.inputSchema,
    }, () => cli.inputHints ?? spec.inputHints, false, readSessionTargetField) } : {}),
    ...(spec.surfaceBindings ? { surfaceBindings: { ...spec.surfaceBindings,
      ...(agent ? { agent: toolHints(agent) } : {}),
      ...(mcp ? { mcp: toolHints(mcp) } : {}),
      // Hints written for Voice stay as written; its other forms offer only what they still ask for.
      ...(voice && !voice.inputHints ? { voice: toolHints(voice) } : {}),
      ...(api ? { api: withDerivedHints({ ...api, inputHints: api.inputHints ?? spec.inputHints }, undefined, true, readSessionTargetField) } : {}),
    } } : {}),
  }, undefined, true, readSessionTargetField);
  return completed;
}
